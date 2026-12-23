package com.taskforce.tf_api.modules.licensing.domain;

import java.time.LocalDateTime;
import java.util.Set;
import java.util.UUID;

import com.taskforce.tf_api.shared.audit.AuditableEntity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * Une organisation du service en ligne : ce que paie un abonnement, par personne et par mois (le CEO, 06/12/2026). Elle
 * porte ce que la licence de ses membres dit : son offre, ses sièges, et la fin de la période couverte. L'interface
 * l'appelle une équipe ; le code ne le peut pas, {@code Team} étant l'équipe d'un espace de travail. Son propriétaire est
 * son membre {@link OrganizationRole#OWNER}, écrit là seulement (V138).
 */
@Entity
@Table(name = "organizations")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Organization extends AuditableEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** L'identifiant que la licence montre : jamais celui de la base. */
    @Column(nullable = false, unique = true, updatable = false)
    private UUID uuid;

    @Column(nullable = false, length = 120)
    private String name;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private OrganizationPlan plan;

    @Column(nullable = false)
    private int seats;

    /** Fin de la période couverte (UTC) : l'organisation est active avant. */
    @Column(name = "paid_until", nullable = false)
    private LocalDateTime paidUntil;

    /** Le client Stripe de l'équipe, quand elle a payé par Stripe : celui que le portail ouvre (V141). */
    @Column(name = "stripe_customer_id")
    private String stripeCustomerId;

    /** L'abonnement Stripe de l'équipe, un seul à la fois (V141). */
    @Column(name = "stripe_subscription_id")
    private String stripeSubscriptionId;

    /** Le statut de cet abonnement, tel que Stripe l'écrit ({@code active}, {@code past_due}, {@code canceled}...). */
    @Column(name = "subscription_status", length = 24)
    private String subscriptionStatus;

    /** La période de cet abonnement, d'après son prix : {@code MONTH} ou {@code YEAR} (V141). */
    @Column(name = "subscription_interval", length = 5)
    private String subscriptionInterval;

    /**
     * Le prochain renouvellement (UTC), quand l'abonnement se renouvelle : la licence n'a alors pas de fin. Vide quand il
     * est résilié, quand un paiement a échoué, et sans abonnement.
     */
    @Column(name = "renews_at")
    private LocalDateTime renewsAt;

    /** Les statuts d'un abonnement qui court encore : l'équipe le paie, ou Stripe relance un paiement qui a échoué. */
    private static final Set<String> RUNNING = Set.of("active", "trialing", "past_due", "unpaid");

    /** Les statuts d'un abonnement dont un paiement a échoué : Stripe relance, l'app prévient. */
    private static final Set<String> PAYMENT_FAILED = Set.of("past_due", "unpaid");

    /** L'organisation est active à cet instant (UTC). */
    public boolean activeAt(LocalDateTime now) {
        return now.isBefore(paidUntil);
    }

    /** L'équipe a un abonnement Stripe qui court : un second Checkout la ferait payer deux fois. */
    public boolean hasRunningSubscription() {
        return stripeSubscriptionId != null && running(subscriptionStatus);
    }

    /** Un abonnement dans ce statut court encore : il prélève, ou Stripe relance un paiement qui a échoué. */
    public static boolean running(String subscriptionStatus) {
        return subscriptionStatus != null && RUNNING.contains(subscriptionStatus);
    }

    /** L'abonnement se renouvelle : la licence n'a pas de fin, l'app dit quand il se renouvelle. */
    public boolean renews() {
        return renewsAt != null;
    }

    /** Un paiement de l'abonnement a échoué, et Stripe le relance : la licence a une fin, que l'app annonce. */
    public boolean paymentFailed() {
        return subscriptionStatus != null && PAYMENT_FAILED.contains(subscriptionStatus);
    }
}
