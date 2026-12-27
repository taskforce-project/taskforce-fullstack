-- L'abonnement Stripe d'une équipe (conception des comptes et de la facturation, §4) : une organisation payée par
-- Stripe garde ici ce que les webhooks en disent. Le reste de ce qu'elle porte (V138) ne change pas de sens : `plan`
-- passe à TEAM, `seats` suit la quantité de l'abonnement, `paid_until` reste la fin de la période couverte.
-- Les anciennes tables de la facturation hébergée (`subscriptions`, `subscription_history`) restent telles quelles.
ALTER TABLE organizations
    -- Le client Stripe de l'équipe : celui qui a payé au Checkout, que le portail ouvre.
    ADD COLUMN stripe_customer_id     VARCHAR(255) UNIQUE,
    -- L'abonnement de l'équipe : un seul à la fois.
    ADD COLUMN stripe_subscription_id VARCHAR(255) UNIQUE,
    -- Le statut de l'abonnement tel que Stripe l'écrit (active, past_due, canceled...) : sans liste fermée, un statut
    -- que Stripe ajouterait ne ferait pas échouer les webhooks.
    ADD COLUMN subscription_status    VARCHAR(24),
    -- La période de cet abonnement, d'après son prix : la licence la dit, et l'app « Renews monthly on ».
    ADD COLUMN subscription_interval  VARCHAR(5) CHECK (subscription_interval IN ('MONTH', 'YEAR')),
    -- Le prochain renouvellement (UTC), quand l'abonnement se renouvelle : la licence n'a alors pas de fin, et l'app dit
    -- « Renews on ». Vide quand il est résilié, quand un paiement a échoué, et sans abonnement.
    ADD COLUMN renews_at              TIMESTAMP;

-- Les événements de Stripe déjà traités : chacun une fois, même livré deux fois. Gardés 30 jours (StripeEventRetention) :
-- Stripe ne relivre plus un événement après trois jours.
CREATE TABLE stripe_events (
    id           VARCHAR(255) PRIMARY KEY,
    type         VARCHAR(100) NOT NULL,
    received_at  TIMESTAMP    NOT NULL
);

CREATE INDEX idx_stripe_events_received_at ON stripe_events(received_at);

-- La dernière page de paiement de Stripe (Checkout) que chaque personne a ouverte depuis l'app (TeamBilling) : la
-- suivante la ferme d'abord chez Stripe, et ne s'ouvre pas tant qu'une page payée n'a pas fait arriver son abonnement
-- sur l'équipe. Sans autre donnée de la personne que son identifiant ; la purge du compte efface la ligne, et note la
-- page dans stripe_erasures pour la fermer chez Stripe.
CREATE TABLE stripe_checkouts (
    user_id     BIGINT       PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    session_id  VARCHAR(255) NOT NULL,
    opened_at   TIMESTAMP    NOT NULL
);

-- Ce qui reste à effacer chez Stripe après la purge d'un compte (GdprService, ErasedPayerSubscriptions) : le client
-- Stripe de la propriétaire d'une équipe, avec sa carte et son adresse, et l'abonnement qu'il payait ; la dernière page
-- de paiement que la personne a ouverte, qui se ferme, et le client qu'elle a payé, s'il l'a été. Écrit dans la
-- transaction de la purge, repris jusqu'à ce que Stripe l'ait fait, puis effacé. Sans autre donnée de la personne que ces
-- identifiants ; tant que la ligne est là, l'abonnement ne se relie à aucune équipe.
CREATE TABLE stripe_erasures (
    id                         BIGSERIAL    PRIMARY KEY,
    stripe_customer_id         VARCHAR(255),
    stripe_subscription_id     VARCHAR(255),
    stripe_checkout_session_id VARCHAR(255),
    -- Les tentatives manquées, et la dernière : au-delà d'une journée, chaque échec est une erreur au journal.
    attempts                   INTEGER      NOT NULL DEFAULT 0,
    created_at                 TIMESTAMP    NOT NULL,
    tried_at                   TIMESTAMP,
    CONSTRAINT stripe_erasures_something CHECK (stripe_customer_id IS NOT NULL OR stripe_subscription_id IS NOT NULL
        OR stripe_checkout_session_id IS NOT NULL)
);

CREATE INDEX idx_stripe_erasures_subscription ON stripe_erasures(stripe_subscription_id);
