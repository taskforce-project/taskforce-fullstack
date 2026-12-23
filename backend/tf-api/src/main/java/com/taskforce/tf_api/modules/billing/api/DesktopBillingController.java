package com.taskforce.tf_api.modules.billing.api;

import java.util.function.Supplier;

import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.taskforce.tf_api.modules.billing.dto.BillingPageResponse;
import com.taskforce.tf_api.modules.billing.dto.BillingPricesResponse;
import com.taskforce.tf_api.modules.billing.dto.DesktopCheckoutRequest;
import com.taskforce.tf_api.modules.billing.dto.DesktopPortalRequest;
import com.taskforce.tf_api.modules.billing.service.TeamBilling;
import com.taskforce.tf_api.modules.billing.service.TeamPrices;
import com.taskforce.tf_api.modules.billing.stripe.StripeApiException;
import com.taskforce.tf_api.shared.dto.ApiResponse;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Le paiement de l'équipe depuis l'app desktop, avec le jeton de sa session dans le corps, comme la licence : la page de
 * paiement de Stripe et son portail client, que l'app ouvre dans le navigateur.
 */
@Slf4j
@RestController
@Profile("!desktop")
@RequestMapping("/api/auth/desktop/billing")
@RequiredArgsConstructor
public class DesktopBillingController {

    private final TeamBilling billing;
    private final TeamPrices prices;

    /**
     * GET /api/auth/desktop/billing/prices : ce que coûte un siège, tel que Stripe le facture, sans session : les prix ne
     * sont à personne. 503 tant que le service ne les a pas lus, ou qu'ils ne sont pas ceux d'une offre d'équipe (le
     * journal dit pourquoi) : l'app dit alors que Stripe montrera le montant.
     */
    @GetMapping("/prices")
    public ResponseEntity<ApiResponse<BillingPricesResponse>> prices() {
        return prices.current()
            .map(found -> ResponseEntity.ok(ApiResponse.success(BillingPricesResponse.of(found))))
            .orElseGet(() -> ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(ApiResponse.error("The prices are not available right now")));
    }

    /**
     * POST /api/auth/desktop/billing/checkout : l'adresse de la page de paiement. 401 si la session ne vaut plus ; 403 si
     * la personne n'est pas la propriétaire de son équipe ; 409 si l'équipe paie déjà, a moins de sièges que de personnes,
     * ou si la page précédente est payée sans que son abonnement soit arrivé ; 503 si le service n'a pas ses réglages de
     * Stripe ; 502 si Stripe refuse ou ne répond pas ; 400 si le chemin de retour vers l'app n'en est pas un. Un refus
     * nomme sa raison dans {@code data.refusal}.
     */
    @PostMapping("/checkout")
    public ResponseEntity<ApiResponse<BillingPageResponse>> checkout(@Valid @RequestBody DesktopCheckoutRequest request) {
        return page(() -> billing.checkout(request.token(), request.interval(), request.seats(), request.team(),
            request.appReturn()));
    }

    /**
     * POST /api/auth/desktop/billing/portal : l'adresse du portail client de l'équipe. 409 si elle n'a pas d'abonnement ;
     * les autres réponses comme le paiement.
     */
    @PostMapping("/portal")
    public ResponseEntity<ApiResponse<BillingPageResponse>> portal(@Valid @RequestBody DesktopPortalRequest request) {
        return page(() -> billing.portal(request.token(), request.appReturn()));
    }

    private ResponseEntity<ApiResponse<BillingPageResponse>> page(Supplier<String> url) {
        try {
            return ResponseEntity.ok(ApiResponse.success(BillingPageResponse.page(url.get())));
        } catch (TeamBilling.BillingRefusedException e) {
            return ResponseEntity.status(status(e.refusal()))
                .body(ApiResponse.error(e.getMessage(), BillingPageResponse.refused(e.refusal().name())));
        } catch (StripeApiException e) {
            log.warn("Stripe could not open a billing page: {}", e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                .body(ApiResponse.error("Stripe is not answering: try again in a moment"));
        }
    }

    static HttpStatus status(TeamBilling.Refusal refusal) {
        return switch (refusal) {
            case UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
            case SESSION_ENDED -> HttpStatus.UNAUTHORIZED;
            case NOT_OWNER -> HttpStatus.FORBIDDEN;
            case ALREADY_PAYING, NO_SUBSCRIPTION, TOO_FEW_SEATS, PAYMENT_PENDING -> HttpStatus.CONFLICT;
        };
    }
}
