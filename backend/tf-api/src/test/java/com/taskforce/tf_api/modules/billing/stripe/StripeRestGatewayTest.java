package com.taskforce.tf_api.modules.billing.stripe;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withResourceNotFound;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.io.IOException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mock.http.client.MockClientHttpRequest;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.test.web.client.RequestMatcher;
import org.springframework.web.client.RestTemplate;

/**
 * Ce que le service envoie à Stripe, sur un serveur simulé : aucun appel ne quitte la machine, et la clé est tirée pour
 * l'essai, jamais une vraie.
 */
@DisplayName("StripeRestGateway : les demandes faites à l'API de Stripe")
class StripeRestGatewayTest {

    private final String key = "sk_test_" + HexFormat.of().formatHex(new SecureRandom().generateSeed(16));
    private final RestTemplate http = new RestTemplate();
    private MockRestServiceServer stripe;
    private Map<String, List<String>> sent;

    @BeforeEach
    void simulateStripe() {
        stripe = MockRestServiceServer.bindTo(http).build();
        sent = new LinkedHashMap<>();
    }

    private StripeRestGateway gateway() {
        return gateway(new StripeSettings(key, "", "price_month", "price_year", false, "", "https://app.example"));
    }

    private StripeRestGateway gateway(StripeSettings settings) {
        return new StripeRestGateway(settings, http);
    }

    /** Lit le formulaire envoyé, décodé : les crochets des clés partent encodés, comme Stripe les accepte. */
    private RequestMatcher form() {
        return request -> {
            String body = ((MockClientHttpRequest) request).getBodyAsString();
            for (String pair : body.split("&")) {
                int equals = pair.indexOf('=');
                String name = URLDecoder.decode(pair.substring(0, equals), StandardCharsets.UTF_8);
                String value = URLDecoder.decode(pair.substring(equals + 1), StandardCharsets.UTF_8);
                sent.computeIfAbsent(name, k -> new ArrayList<>()).add(value);
            }
        };
    }

    private String one(String name) {
        List<String> values = sent.get(name);
        assertThat(values).as(name).hasSize(1);
        return values.get(0);
    }

    private StripeGateway.CheckoutRequest checkout(String customerId, boolean tax) {
        return new StripeGateway.CheckoutRequest("price_month", 4, customerId, "ada@example.org", "org-uuid",
            Map.of(StripeSubscription.ORGANIZATION, "org-uuid"), tax,
            "https://app.example/billing/done", "https://app.example/billing/cancelled", null, null);
    }

    @Test
    @DisplayName("une équipe qui a déjà une offre : le premier paiement attend sa fin, à la seconde près")
    void the_first_payment_waits() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions"))
            .andExpect(form())
            .andRespond(withSuccess("{\"id\":\"cs_test_2\",\"url\":\"https://checkout.stripe.com/c/pay/cs_test_2\"}",
                MediaType.APPLICATION_JSON));

        gateway().createCheckout(new StripeGateway.CheckoutRequest("price_month", 4, null, "ada@example.org", "org-uuid",
            Map.of(), false, "https://app.example/billing/done", "https://app.example/billing/cancelled",
            java.time.Instant.parse("2027-01-06T00:00:00Z"), null));

        stripe.verify();
        assertThat(one("subscription_data[trial_end]")).isEqualTo("1799193600");
    }

    @Test
    @DisplayName("la page ne se paie plus après l'heure que le service lui donne, à la seconde près")
    void the_page_expires() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions"))
            .andExpect(form())
            .andRespond(withSuccess("{\"id\":\"cs_test_3\",\"url\":\"https://checkout.stripe.com/c/pay/cs_test_3\"}",
                MediaType.APPLICATION_JSON));

        gateway().createCheckout(new StripeGateway.CheckoutRequest("price_month", 4, null, "ada@example.org", "org-uuid",
            Map.of(), false, "https://app.example/billing/done", "https://app.example/billing/cancelled", null,
            java.time.Instant.parse("2026-03-10T13:00:00Z")));

        stripe.verify();
        assertThat(one("expires_at")).isEqualTo("1773147600");
    }

    @Test
    @DisplayName("un Checkout d'abonnement : le prix et les sièges, l'équipe sur la session et sur l'abonnement")
    void a_checkout_session() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions"))
            .andExpect(method(HttpMethod.POST))
            .andExpect(header("Authorization", "Bearer " + key))
            .andExpect(header("Stripe-Version", "2025-03-31.basil"))
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_FORM_URLENCODED))
            .andExpect(form())
            .andRespond(withSuccess("{\"id\":\"cs_test_1\",\"url\":\"https://checkout.stripe.com/c/pay/cs_test_1\"}",
                MediaType.APPLICATION_JSON));

        StripeGateway.Checkout session = gateway().createCheckout(checkout(null, false));

        stripe.verify();
        assertThat(session.id()).isEqualTo("cs_test_1");
        assertThat(session.url()).isEqualTo("https://checkout.stripe.com/c/pay/cs_test_1");
        assertThat(one("mode")).isEqualTo("subscription");
        assertThat(one("line_items[0][price]")).isEqualTo("price_month");
        assertThat(one("line_items[0][quantity]")).isEqualTo("4");
        assertThat(one("success_url")).isEqualTo("https://app.example/billing/done");
        assertThat(one("cancel_url")).isEqualTo("https://app.example/billing/cancelled");
        assertThat(one("allow_promotion_codes")).isEqualTo("true");
        // La carte seule : aucun moyen de paiement qui rend l'abonnement actif avant que l'argent soit là.
        assertThat(one("payment_method_types[0]")).isEqualTo("card");
        assertThat(sent).doesNotContainKey("payment_method_types[1]");
        assertThat(one("client_reference_id")).isEqualTo("org-uuid");
        assertThat(one("customer_email")).isEqualTo("ada@example.org");
        assertThat(one("metadata[tf_organization]")).isEqualTo("org-uuid");
        assertThat(one("subscription_data[metadata][tf_organization]")).isEqualTo("org-uuid");
        // Ni essai Stripe (l'essai est une licence, sans carte), ni TVA tant que le réglage est éteint.
        assertThat(sent).doesNotContainKeys("customer", "subscription_data[trial_period_days]", "subscription_data[trial_end]",
            "expires_at", "automatic_tax[enabled]",
            "tax_id_collection[enabled]", "billing_address_collection", "customer_update[address]");
    }

    @Test
    @DisplayName("TVA allumée : la taxe automatique, le numéro de TVA, l'adresse, et le client connu qui les garde")
    void a_checkout_with_tax() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions"))
            .andExpect(form())
            .andRespond(withSuccess("{\"id\":\"cs_2\",\"url\":\"https://checkout.stripe.com/c/pay/cs_2\"}",
                MediaType.APPLICATION_JSON));

        gateway().createCheckout(checkout("cus_known", true));

        assertThat(one("customer")).isEqualTo("cus_known");
        assertThat(sent).doesNotContainKey("customer_email");
        assertThat(one("automatic_tax[enabled]")).isEqualTo("true");
        assertThat(one("tax_id_collection[enabled]")).isEqualTo("true");
        assertThat(one("billing_address_collection")).isEqualTo("required");
        assertThat(one("customer_update[address]")).isEqualTo("auto");
        assertThat(one("customer_update[name]")).isEqualTo("auto");
    }

    @Test
    @DisplayName("une réponse sans adresse de paiement en https est une erreur, pas une page à ouvrir")
    void a_checkout_without_a_page() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions"))
            .andRespond(withSuccess("{\"id\":\"cs_3\",\"url\":\"http://checkout.stripe.com/c/pay/cs_3\"}",
                MediaType.APPLICATION_JSON));

        assertThatThrownBy(() -> gateway().createCheckout(checkout(null, false))).isInstanceOf(StripeApiException.class);
    }

    @Test
    @DisplayName("le portail client : le client, l'adresse du retour, et la configuration quand elle est donnée")
    void a_portal_session() {
        stripe.expect(requestTo("https://api.stripe.com/v1/billing_portal/sessions"))
            .andExpect(method(HttpMethod.POST))
            .andExpect(form())
            .andRespond(withSuccess("{\"url\":\"https://billing.stripe.com/p/session/test_1\"}", MediaType.APPLICATION_JSON));

        String url = gateway().createPortal("cus_1", "https://app.example/billing/back", "bpc_1");

        assertThat(url).isEqualTo("https://billing.stripe.com/p/session/test_1");
        assertThat(one("customer")).isEqualTo("cus_1");
        assertThat(one("return_url")).isEqualTo("https://app.example/billing/back");
        assertThat(one("configuration")).isEqualTo("bpc_1");
    }

    @Test
    @DisplayName("sans configuration, le portail par défaut du tableau de bord")
    void a_portal_session_with_the_default_configuration() {
        stripe.expect(requestTo("https://api.stripe.com/v1/billing_portal/sessions"))
            .andExpect(form())
            .andRespond(withSuccess("{\"url\":\"https://billing.stripe.com/p/session/test_2\"}", MediaType.APPLICATION_JSON));

        gateway().createPortal("cus_1", "https://app.example/billing/back", "");

        assertThat(sent).doesNotContainKey("configuration");
    }

    @Test
    @DisplayName("un abonnement se relit ; un abonnement inconnu de Stripe (404) n'en donne pas")
    void a_subscription_is_read() {
        stripe.expect(requestTo("https://api.stripe.com/v1/subscriptions/sub_1"))
            .andExpect(method(HttpMethod.GET))
            .andExpect(header("Stripe-Version", "2025-03-31.basil"))
            .andRespond(withSuccess("{\"id\":\"sub_1\",\"object\":\"subscription\",\"status\":\"active\"}",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/subscriptions/sub_gone"))
            .andRespond(withResourceNotFound().contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":{\"message\":\"No such subscription: 'sub_gone'\"}}"));

        assertThat(gateway().subscription("sub_1")).hasValueSatisfying(s -> assertThat(s.status()).isEqualTo("active"));
        assertThat(gateway().subscription("sub_gone")).isEmpty();
        stripe.verify();
    }

    @Test
    @DisplayName("un prix se relit : montant par siège, devise, période et TVA ; un prix inconnu de Stripe n'en donne pas")
    void a_price_is_read() {
        stripe.expect(requestTo("https://api.stripe.com/v1/prices/price_month"))
            .andExpect(method(HttpMethod.GET))
            .andExpect(header("Authorization", "Bearer " + key))
            .andRespond(withSuccess("""
                {"id":"price_month","object":"price","active":true,"currency":"eur","unit_amount":1200,
                 "billing_scheme":"per_unit","tax_behavior":"exclusive",
                 "recurring":{"interval":"month","interval_count":1,"usage_type":"licensed"}}""",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/prices/price_tiers"))
            .andRespond(withSuccess("""
                {"id":"price_tiers","object":"price","active":false,"currency":"eur","unit_amount":null,
                 "billing_scheme":"tiered","recurring":{"interval":"month","interval_count":3,"usage_type":"metered"}}""",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/prices/price_gone")).andRespond(withResourceNotFound());
        stripe.expect(requestTo("https://api.stripe.com/v1/prices/price_odd"))
            .andRespond(withSuccess("{\"id\":\"price_odd\",\"object\":\"product\"}", MediaType.APPLICATION_JSON));

        assertThat(gateway().price("price_month")).contains(new StripePrice("price_month", true, "eur", 1200L,
            BillingInterval.MONTH, "per_unit", "licensed", "exclusive"));
        assertThat(gateway().price("price_tiers")).contains(new StripePrice("price_tiers", false, "eur", null, null,
            "tiered", "metered", ""));
        assertThat(gateway().price("price_gone")).isEmpty();
        assertThat(gateway().price("price_odd")).isEmpty();
        stripe.verify();
    }

    @Test
    @DisplayName("arrêter un abonnement : DELETE, tout de suite")
    void a_subscription_is_cancelled() {
        stripe.expect(requestTo("https://api.stripe.com/v1/subscriptions/sub_1"))
            .andExpect(method(HttpMethod.DELETE))
            .andRespond(withSuccess("{\"id\":\"sub_1\",\"object\":\"subscription\",\"status\":\"canceled\"}",
                MediaType.APPLICATION_JSON));

        gateway().cancelNow("sub_1");

        stripe.verify();
    }

    @Test
    @DisplayName("effacer un client : DELETE ; un client que Stripe ne connaît plus est déjà effacé")
    void a_customer_is_deleted() {
        stripe.expect(requestTo("https://api.stripe.com/v1/customers/cus_1"))
            .andExpect(method(HttpMethod.DELETE))
            .andExpect(header("Authorization", "Bearer " + key))
            .andRespond(withSuccess("{\"id\":\"cus_1\",\"object\":\"customer\",\"deleted\":true}",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/customers/cus_gone"))
            .andExpect(method(HttpMethod.DELETE))
            .andRespond(withResourceNotFound());

        gateway().deleteCustomer("cus_1");
        gateway().deleteCustomer("cus_gone");

        stripe.verify();
        assertThatThrownBy(() -> gateway().deleteCustomer("cus_1/../subscriptions"))
            .hasMessageContaining("Not a Stripe identifier");
    }

    @Test
    @DisplayName("une page de paiement relue : son état, et l'abonnement qu'elle a créé, écrit tel quel ou développé")
    void a_checkout_is_read() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_1"))
            .andExpect(method(HttpMethod.GET))
            .andRespond(withSuccess("{\"id\":\"cs_1\",\"status\":\"complete\",\"subscription\":\"sub_1\"}",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_2"))
            .andRespond(withSuccess("{\"id\":\"cs_2\",\"status\":\"complete\",\"subscription\":{\"id\":\"sub_2\"}}",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_3"))
            .andRespond(withSuccess("{\"id\":\"cs_3\",\"status\":\"open\",\"subscription\":null}",
                MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_gone")).andRespond(withResourceNotFound());

        assertThat(gateway().checkout("cs_1")).contains(new StripeGateway.CheckoutState("complete", "sub_1"));
        assertThat(gateway().checkout("cs_2")).contains(new StripeGateway.CheckoutState("complete", "sub_2"));
        StripeGateway.CheckoutState open = gateway().checkout("cs_3").orElseThrow();
        assertThat(open.open()).isTrue();
        assertThat(open.paid()).isFalse();
        assertThat(gateway().checkout("cs_gone")).isEmpty();
        stripe.verify();
    }

    @Test
    @DisplayName("une page de paiement fermée chez Stripe ; une page qui n'est plus ouverte le dit, une panne lève")
    void a_checkout_is_closed() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_1/expire"))
            .andExpect(method(HttpMethod.POST))
            .andRespond(withSuccess("{\"id\":\"cs_1\",\"status\":\"expired\"}", MediaType.APPLICATION_JSON));
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_2/expire"))
            .andRespond(withStatus(HttpStatus.BAD_REQUEST).contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":{\"message\":\"Only Checkout Sessions with a status in [\\\"open\\\"] can be expired.\"}}"));
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions/cs_3/expire"))
            .andRespond(withStatus(HttpStatus.INTERNAL_SERVER_ERROR));

        assertThat(gateway().expireCheckout("cs_1")).isTrue();
        assertThat(gateway().expireCheckout("cs_2")).isFalse();
        assertThatThrownBy(() -> gateway().expireCheckout("cs_3")).isInstanceOf(StripeApiException.class);
        assertThatThrownBy(() -> gateway().expireCheckout("cs/../x")).isInstanceOf(StripeApiException.class);
        stripe.verify();
    }

    @Test
    @DisplayName("un refus de Stripe lève, avec son message et son code, jamais la clé")
    void a_refusal_says_why() {
        stripe.expect(requestTo("https://api.stripe.com/v1/checkout/sessions"))
            .andRespond(withStatus(HttpStatus.BAD_REQUEST).contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":{\"type\":\"invalid_request_error\",\"message\":\"No such price: 'price_month'\"}}"));

        assertThatThrownBy(() -> gateway().createCheckout(checkout(null, false)))
            .isInstanceOf(StripeApiException.class)
            .hasMessageContaining("No such price: 'price_month'")
            .hasMessageContaining("400")
            .hasMessageNotContaining(key);
    }

    @Test
    @DisplayName("un Stripe qui ne répond pas lève aussi : l'appelant le dit, Stripe relivrera")
    void no_answer_says_so() {
        stripe.expect(requestTo("https://api.stripe.com/v1/subscriptions/sub_1"))
            .andRespond(withException(new IOException("connect timed out")));

        assertThatThrownBy(() -> gateway().subscription("sub_1")).isInstanceOf(StripeApiException.class)
            .hasMessageContaining("did not answer");
    }

    @Test
    @DisplayName("un identifiant qui n'en est pas un n'entre pas dans le chemin : aucune demande ne part")
    void a_bad_identifier_sends_nothing() {
        assertThatThrownBy(() -> gateway().subscription("../customers")).isInstanceOf(StripeApiException.class);
        assertThatThrownBy(() -> gateway().cancelNow(null)).isInstanceOf(StripeApiException.class);
        assertThatThrownBy(() -> gateway().createPortal("cus 1", "https://app.example/billing/back", ""))
            .isInstanceOf(StripeApiException.class);
        stripe.verify();
    }

    @Test
    @DisplayName("sans clé, aucune demande ne part")
    void no_key_sends_nothing() {
        StripeRestGateway unconfigured = gateway(new StripeSettings("", "", "", "", false, "", ""));

        assertThatThrownBy(() -> unconfigured.subscription("sub_1")).isInstanceOf(StripeApiException.class)
            .hasMessageContaining("not configured");
        stripe.verify();
    }

    @Test
    @DisplayName("le message d'erreur de Stripe se lit seul, sans le reste de la réponse")
    void the_error_message_alone() {
        assertThat(StripeRestGateway.message("{\"error\":{\"message\":\"Card declined\",\"payment_method\":{}}}"))
            .isEqualTo("Card declined");
        assertThat(StripeRestGateway.message("<html>bad gateway</html>")).isEqualTo("no message");
        assertThat(StripeRestGateway.message(null)).isEqualTo("no message");
    }
}
