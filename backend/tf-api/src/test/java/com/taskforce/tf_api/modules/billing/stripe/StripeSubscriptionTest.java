package com.taskforce.tf_api.modules.billing.stripe;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/** Un abonnement relu dans une réponse de Stripe, quelle que soit la version d'API qui l'a écrite. */
@DisplayName("StripeSubscription : l'abonnement d'une réponse de Stripe")
class StripeSubscriptionTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static JsonNode json(String text) throws Exception {
        return JSON.readTree(text.replace('\'', '"'));
    }

    @Test
    @DisplayName("depuis 2025-03-31, la période est sur l'article : elle se lit là, avec la quantité et le prix")
    void the_period_is_on_the_item() throws Exception {
        StripeSubscription subscription = StripeSubscription.from(json("""
            {'id':'sub_1','object':'subscription','customer':'cus_1','status':'active','cancel_at_period_end':false,
             'cancel_at':null,'ended_at':null,
             'items':{'object':'list','data':[{'id':'si_1','quantity':5,'price':{'id':'price_month'},
               'current_period_start':1767225600,'current_period_end':1769904000}]},
             'metadata':{'tf_organization':'4f0c6a59-63c0-4c43-8f59-0d2b4a0b8a11','note':7}}
            """)).orElseThrow();

        assertThat(subscription.id()).isEqualTo("sub_1");
        assertThat(subscription.customerId()).isEqualTo("cus_1");
        assertThat(subscription.status()).isEqualTo("active");
        assertThat(subscription.cancelAtPeriodEnd()).isFalse();
        assertThat(subscription.cancelAt()).isNull();
        assertThat(subscription.periodStart()).isEqualTo(Instant.parse("2026-01-01T00:00:00Z"));
        assertThat(subscription.periodEnd()).isEqualTo(Instant.parse("2026-02-01T00:00:00Z"));
        assertThat(subscription.quantity()).isEqualTo(5);
        assertThat(subscription.priceId()).isEqualTo("price_month");
        assertThat(subscription.meta(StripeSubscription.ORGANIZATION)).isEqualTo("4f0c6a59-63c0-4c43-8f59-0d2b4a0b8a11");
        // Ce qui n'est pas du texte n'est pas une donnée du Checkout.
        assertThat(subscription.metadata()).doesNotContainKey("note");
    }

    @Test
    @DisplayName("avant, elle était sur l'abonnement : elle se lit aussi, et un client développé donne son identifiant")
    void the_older_shape_reads_too() throws Exception {
        StripeSubscription subscription = StripeSubscription.from(json("""
            {'id':'sub_2','object':'subscription','customer':{'id':'cus_2','object':'customer'},'status':'canceled',
             'cancel_at_period_end':true,'cancel_at':1769904000,'ended_at':1769904000,
             'current_period_start':1767225600,'current_period_end':1769904000,
             'items':{'data':[{'quantity':2,'price':{'id':'price_year'}}]},'metadata':{}}
            """)).orElseThrow();

        assertThat(subscription.customerId()).isEqualTo("cus_2");
        assertThat(subscription.cancelAtPeriodEnd()).isTrue();
        assertThat(subscription.cancelAt()).isEqualTo(Instant.parse("2026-02-01T00:00:00Z"));
        assertThat(subscription.endedAt()).isEqualTo(Instant.parse("2026-02-01T00:00:00Z"));
        assertThat(subscription.periodStart()).isEqualTo(Instant.parse("2026-01-01T00:00:00Z"));
        assertThat(subscription.periodEnd()).isEqualTo(Instant.parse("2026-02-01T00:00:00Z"));
        assertThat(subscription.meta(StripeSubscription.OWNER)).isNull();
    }

    @Test
    @DisplayName("une donnée vide ou faite de blancs ne compte pas, une autre perd ses blancs")
    void blank_metadata_does_not_count() throws Exception {
        StripeSubscription subscription = StripeSubscription.from(json("""
            {'id':'sub_3','object':'subscription','status':'active','metadata':{'tf_team':'   ','tf_owner':' kc-1 '}}
            """)).orElseThrow();

        assertThat(subscription.meta(StripeSubscription.TEAM)).isNull();
        assertThat(subscription.meta(StripeSubscription.OWNER)).isEqualTo("kc-1");
        assertThat(subscription.quantity()).isZero();
        assertThat(subscription.periodEnd()).isNull();
    }

    @Test
    @DisplayName("ce qui n'est pas un abonnement, ou n'a pas d'identifiant, n'en donne pas")
    void not_a_subscription() throws Exception {
        assertThat(StripeSubscription.from(json("{'id':'cs_1','object':'checkout.session'}"))).isEmpty();
        assertThat(StripeSubscription.from(json("{'object':'subscription','status':'active'}"))).isEmpty();
        assertThat(StripeSubscription.from(json("{'error':{'message':'No such subscription'}}"))).isEmpty();
        assertThat(StripeSubscription.from(null)).isEmpty();
    }
}
