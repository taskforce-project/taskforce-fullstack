-- La dernière page de paiement de Stripe (Checkout) que chaque personne a ouverte depuis l'app (TeamBilling) : la
-- suivante la ferme d'abord chez Stripe, et ne s'ouvre pas tant qu'une page payée n'a pas fait arriver son abonnement
-- sur l'équipe. Sans autre donnée de la personne que son identifiant ; la purge du compte efface la ligne.
CREATE TABLE stripe_checkouts (
    user_id     BIGINT       PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    session_id  VARCHAR(255) NOT NULL,
    opened_at   TIMESTAMP    NOT NULL
);
