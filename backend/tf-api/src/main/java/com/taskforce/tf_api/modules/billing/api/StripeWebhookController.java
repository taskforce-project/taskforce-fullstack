package com.taskforce.tf_api.modules.billing.api;

import java.io.IOException;
import java.io.InputStream;
import java.time.Clock;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.taskforce.tf_api.modules.billing.service.StripeWebhookService;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.modules.billing.stripe.StripeSettings;
import com.taskforce.tf_api.modules.billing.stripe.StripeSignature;
import com.taskforce.tf_api.shared.dto.ApiResponse;
import jakarta.servlet.http.HttpServletRequest;

import lombok.extern.slf4j.Slf4j;

/**
 * Le point de réception des webhooks de Stripe (conception, §4.3), ouvert sans jeton : la signature du corps, avec le
 * secret du point de réception ({@code STRIPE_WEBHOOK_SECRET}), dit qu'il vient de Stripe. Le corps se lit en octets,
 * tel que Stripe l'a signé, et jamais au-delà de {@link #MAX_EVENT_BYTES} : la route est ouverte, et lire un corps sans
 * borne avant la signature laisserait n'importe qui remplir la mémoire. Une réponse hors 2xx fait relivrer l'événement
 * par Stripe, pendant trois jours.
 */
@Slf4j
@RestController
@Profile("!desktop")
@RequestMapping("/api/stripe")
public class StripeWebhookController {

    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * Le plus grand corps lu. Un événement de Stripe pèse quelques kilo-octets : ses listes n'y portent que leurs
     * premiers éléments.
     */
    static final int MAX_EVENT_BYTES = 256 * 1024;

    private final StripeSettings settings;
    private final StripeWebhookService webhooks;
    private final Clock clock;

    @Autowired
    public StripeWebhookController(StripeSettings settings, StripeWebhookService webhooks) {
        this(settings, webhooks, Clock.systemUTC());
    }

    StripeWebhookController(StripeSettings settings, StripeWebhookService webhooks, Clock clock) {
        this.settings = settings;
        this.webhooks = webhooks;
        this.clock = clock;
    }

    /**
     * POST /api/stripe/webhook : 200 une fois l'événement traité, ou déjà traité ; 400 si sa signature ne se vérifie pas ;
     * 503 sans secret de webhook, ou pour un événement d'un autre mode que la clé (réel ou test) ; 413 au-delà de
     * {@link #MAX_EVENT_BYTES}, sans en lire plus ; 502 si Stripe n'a pas répondu à la relecture de l'abonnement. Hors
     * 2xx, rien n'est noté, et Stripe relivre.
     */
    @PostMapping("/webhook")
    public ResponseEntity<ApiResponse<String>> receive(
        HttpServletRequest request,
        @RequestHeader(name = "Stripe-Signature", required = false) String signature
    ) {
        if (!settings.webhooksReady()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(ApiResponse.error("Stripe webhooks are not set up on this service"));
        }
        if (request.getContentLengthLong() > MAX_EVENT_BYTES) {
            return tooLarge(request.getContentLengthLong());
        }
        byte[] payload;
        // Sans longueur annoncée (envoi par morceaux), la même borne, sur ce qui arrive.
        try (InputStream in = request.getInputStream()) {
            payload = in.readNBytes(MAX_EVENT_BYTES + 1);
        } catch (IOException e) {
            return ResponseEntity.badRequest().body(ApiResponse.error("The body of this event could not be read"));
        }
        if (payload.length > MAX_EVENT_BYTES) {
            return tooLarge(-1);
        }
        return handle(payload, signature);
    }

    private static ResponseEntity<ApiResponse<String>> tooLarge(long announced) {
        log.warn("Stripe webhook refused: its body is over {} bytes{}", MAX_EVENT_BYTES,
            announced > 0 ? " (" + announced + " announced)" : "");
        return ResponseEntity.status(HttpStatus.CONTENT_TOO_LARGE)
            .body(ApiResponse.error("This event is too large"));
    }

    private ResponseEntity<ApiResponse<String>> handle(byte[] payload, String signature) {
        if (!StripeSignature.verify(payload, signature, settings.webhookSecret(), clock)) {
            log.warn("Stripe webhook refused: its signature does not verify");
            return ResponseEntity.badRequest().body(ApiResponse.error("The signature of this event does not verify"));
        }
        JsonNode event;
        try {
            event = JSON.readTree(payload);
        } catch (IOException e) {
            return ResponseEntity.badRequest().body(ApiResponse.error("This is not a Stripe event"));
        }
        if (event == null || !event.isObject()) {
            return ResponseEntity.badRequest().body(ApiResponse.error("This is not a Stripe event"));
        }
        // La clé choisit le mode des relectures : un événement de l'autre mode y serait inconnu. Refusé sans être noté, il
        // revient une fois la clé et le secret du même mode.
        JsonNode livemode = event.path("livemode");
        if (livemode.isBoolean() && livemode.asBoolean() != settings.liveMode()) {
            log.error("Stripe event {} is in {} mode, but STRIPE_SECRET_KEY is a {} key: set the key and the webhook secret "
                + "of the same mode", event.path("id").asText(""), livemode.asBoolean() ? "live" : "test",
                settings.liveMode() ? "live" : "test");
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(ApiResponse.error("This event is not in the mode of the service's key"));
        }
        try {
            StripeWebhookService.Outcome outcome = webhooks.handle(event);
            return ResponseEntity.ok(ApiResponse.success(outcome.name()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(ApiResponse.error("This is not a Stripe event"));
        } catch (StripeApiException e) {
            log.warn("Stripe event {} not handled, Stripe will send it again: {}", event.path("id").asText(""), e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                .body(ApiResponse.error("Stripe could not be read: send the event again"));
        }
    }
}
