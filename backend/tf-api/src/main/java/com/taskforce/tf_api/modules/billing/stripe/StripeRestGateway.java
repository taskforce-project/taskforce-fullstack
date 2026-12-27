package com.taskforce.tf_api.modules.billing.stripe;

import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.RequestEntity;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Stripe par son API REST, sans bibliothèque : quelques appels et une signature n'en demandent pas (le code retiré le
 * 16/10 utilisait stripe-java). Les paramètres partent encodés comme un formulaire, comme Stripe les attend. La version
 * d'API est fixée ({@link #API_VERSION}) : les réponses gardent leur forme quand le compte change la sienne. Chaque appel
 * a son délai : un Stripe qui ne répond plus ne tient pas une requête sans fin.
 */
@Component
@Profile("!desktop")
public class StripeRestGateway implements StripeGateway {

    static final String API = "https://api.stripe.com/v1";
    static final String API_VERSION = "2025-03-31.basil";
    /** Un identifiant d'objet Stripe : il entre dans le chemin d'une requête, rien d'autre n'y passe. */
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9_]{3,255}");
    private static final ObjectMapper JSON = new ObjectMapper();

    private final StripeSettings settings;
    private final RestTemplate http;

    @Autowired
    public StripeRestGateway(StripeSettings settings) {
        this(settings, client());
    }

    StripeRestGateway(StripeSettings settings, RestTemplate http) {
        this.settings = settings;
        this.http = http;
    }

    private static RestTemplate client() {
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build());
        factory.setReadTimeout(Duration.ofSeconds(30));
        return new RestTemplate(factory);
    }

    @Override
    public Checkout createCheckout(CheckoutRequest request) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("mode", "subscription");
        form.add("line_items[0][price]", request.priceId());
        form.add("line_items[0][quantity]", String.valueOf(request.seats()));
        form.add("success_url", request.successUrl());
        form.add("cancel_url", request.cancelUrl());
        form.add("allow_promotion_codes", "true");
        // La carte seule, et les portefeuilles qui la portent : sans ce champ, le Checkout prend les moyens choisis dans le
        // tableau de bord, dont ceux qui se confirment des jours plus tard (un prélèvement SEPA) et rendent l'abonnement
        // actif avant que l'argent soit là.
        form.add("payment_method_types[0]", "card");
        if (request.clientReferenceId() != null) {
            form.add("client_reference_id", request.clientReferenceId());
        }
        if (request.customerId() != null) {
            form.add("customer", request.customerId());
        } else if (request.customerEmail() != null) {
            form.add("customer_email", request.customerEmail());
        }
        if (request.expiresAt() != null) {
            form.add("expires_at", String.valueOf(request.expiresAt().getEpochSecond()));
        }
        if (request.firstPaymentAt() != null) {
            // L'abonnement est à l'essai (trialing) jusque-là : la carte est prise, le premier paiement attend.
            form.add("subscription_data[trial_end]", String.valueOf(request.firstPaymentAt().getEpochSecond()));
        }
        // Sur la session et sur l'abonnement qu'elle crée : les webhooks de l'abonnement retrouvent l'équipe sans elle.
        request.metadata().forEach((key, value) -> {
            form.add("metadata[" + key + "]", value);
            form.add("subscription_data[metadata][" + key + "]", value);
        });
        if (request.automaticTax()) {
            form.add("automatic_tax[enabled]", "true");
            form.add("tax_id_collection[enabled]", "true");
            form.add("billing_address_collection", "required");
            if (request.customerId() != null) {
                // Un client déjà connu : l'adresse et le numéro de TVA saisis au Checkout s'écrivent sur lui.
                form.add("customer_update[address]", "auto");
                form.add("customer_update[name]", "auto");
            }
        }
        JsonNode session = call(HttpMethod.POST, "/checkout/sessions", form, "open a Checkout session")
            .orElseThrow(() -> new StripeApiException("Stripe answered without a Checkout session"));
        String url = session.path("url").asText("");
        if (!url.startsWith("https://")) {
            throw new StripeApiException("Stripe answered without the address of the Checkout page");
        }
        return new Checkout(session.path("id").asText(""), url);
    }

    @Override
    public Optional<CheckoutState> checkout(String sessionId) {
        return call(HttpMethod.GET, "/checkout/sessions/" + requireId(sessionId), null, "read a Checkout session")
            .map(session -> {
                JsonNode subscription = session.path("subscription");
                String id = subscription.isObject() ? subscription.path("id").asText("") : subscription.asText("");
                return new CheckoutState(session.path("status").asText(""), id.isBlank() ? null : id);
            });
    }

    @Override
    public boolean expireCheckout(String sessionId) {
        try {
            return call(HttpMethod.POST, "/checkout/sessions/" + requireId(sessionId) + "/expire",
                new LinkedMultiValueMap<>(), "close a Checkout session").isPresent();
        } catch (StripeApiException e) {
            // Stripe ne ferme qu'une page ouverte, et refuse les autres (400) : payée ou fermée entre-temps.
            if (e.getCause() instanceof RestClientResponseException refused && refused.getStatusCode().value() == 400) {
                return false;
            }
            throw e;
        }
    }

    @Override
    public String createPortal(String customerId, String returnUrl, String configuration) {
        MultiValueMap<String, String> form = new LinkedMultiValueMap<>();
        form.add("customer", requireId(customerId));
        form.add("return_url", returnUrl);
        if (configuration != null && !configuration.isBlank()) {
            form.add("configuration", configuration);
        }
        String url = call(HttpMethod.POST, "/billing_portal/sessions", form, "open a customer portal session")
            .map(session -> session.path("url").asText(""))
            .orElse("");
        if (!url.startsWith("https://")) {
            throw new StripeApiException("Stripe answered without the address of the customer portal");
        }
        return url;
    }

    @Override
    public Optional<StripeSubscription> subscription(String subscriptionId) {
        return call(HttpMethod.GET, "/subscriptions/" + requireId(subscriptionId), null, "read a subscription")
            .flatMap(StripeSubscription::from);
    }

    @Override
    public void cancelNow(String subscriptionId) {
        call(HttpMethod.DELETE, "/subscriptions/" + requireId(subscriptionId), null, "cancel a subscription");
    }

    @Override
    public Optional<StripePrice> price(String priceId) {
        return call(HttpMethod.GET, "/prices/" + requireId(priceId), null, "read a price").flatMap(StripePrice::from);
    }

    /** « Deleting customers removes all credit card details » (docs.stripe.com/api/customers/delete). */
    @Override
    public void deleteCustomer(String customerId) {
        call(HttpMethod.DELETE, "/customers/" + requireId(customerId), null, "delete a customer");
    }

    private static String requireId(String id) {
        if (id == null || !ID.matcher(id).matches()) {
            throw new StripeApiException("Not a Stripe identifier");
        }
        return id;
    }

    /**
     * Un appel à Stripe ; vide quand l'objet n'existe pas (404). Un autre refus, ou pas de réponse, lève
     * {@link StripeApiException} avec le message de Stripe.
     */
    private Optional<JsonNode> call(HttpMethod method, String path, MultiValueMap<String, String> form, String what) {
        if (settings.secretKey().isEmpty()) {
            throw new StripeApiException("Stripe is not configured on this service");
        }
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(settings.secretKey());
        headers.set("Stripe-Version", API_VERSION);
        headers.setAccept(List.of(MediaType.APPLICATION_JSON));
        if (form != null) {
            headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);
        }
        RequestEntity<MultiValueMap<String, String>> request =
            new RequestEntity<>(form, headers, method, URI.create(API + path));
        try {
            String body = http.exchange(request, String.class).getBody();
            return Optional.of(JSON.readTree(body == null ? "{}" : body));
        } catch (RestClientResponseException e) {
            if (e.getStatusCode().value() == HttpStatus.NOT_FOUND.value()) {
                return Optional.empty();
            }
            throw new StripeApiException("Stripe refused to " + what + " (" + e.getStatusCode().value() + "): "
                + message(e.getResponseBodyAsString()), e);
        } catch (ResourceAccessException e) {
            throw new StripeApiException("Stripe did not answer when asked to " + what, e);
        } catch (JsonProcessingException e) {
            throw new StripeApiException("Stripe's answer could not be read when asked to " + what, e);
        }
    }

    /** Le message d'erreur de Stripe ({@code error.message}), sans le reste de la réponse. */
    static String message(String body) {
        try {
            JsonNode error = JSON.readTree(body == null ? "{}" : body).path("error");
            String text = error.path("message").asText("");
            return text.isBlank() ? "no message" : text;
        } catch (JsonProcessingException e) {
            return "no message";
        }
    }

}
