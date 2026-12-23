-- Les organisations du service en ligne (le CEO, 06/12/2026) : l'app desktop est gratuite pour une personne seule, une
-- équipe paie par personne et par mois. Une organisation porte ce que la licence de ses membres dit : son offre, ses
-- sièges, et la fin de la période qu'elle couvre (essai ou attribution à la main ici, abonnement Stripe au lot suivant).
-- « Organisation » et non « équipe » : `teams` et `team_members` (V26) sont les équipes d'un espace de travail.
-- La licence elle-même n'est pas gardée : le service la signe à chaque demande de l'app, d'après ces lignes.
CREATE TABLE organizations (
    id          BIGSERIAL    PRIMARY KEY,
    uuid        UUID         NOT NULL UNIQUE,
    -- Un caractère au moins qui ne soit pas un blanc (espace, tabulation, retour à la ligne) : la licence le porte, l'app
    -- le montre, et le backend du poste ne lit pas une licence au nom blanc.
    name        VARCHAR(120) NOT NULL CHECK (name ~ '\S'),
    -- TRIAL (l'essai), GRANTED (attribuée à la main : le pilote), TEAM (payée).
    plan        VARCHAR(16)  NOT NULL CHECK (plan IN ('TRIAL', 'GRANTED', 'TEAM')),
    seats       INTEGER      NOT NULL CHECK (seats > 0),
    -- Fin de la période couverte (UTC) : l'organisation est active avant, finie après.
    paid_until  TIMESTAMP    NOT NULL,
    created_at  TIMESTAMP    NOT NULL,
    updated_at  TIMESTAMP    NOT NULL,
    created_by  VARCHAR(255),
    updated_by  VARCHAR(255)
);

-- Les membres d'une organisation et leur rôle. Une personne n'est membre que d'une organisation à la fois : sa licence
-- n'en porte qu'une.
CREATE TABLE organization_members (
    id               BIGSERIAL    PRIMARY KEY,
    organization_id  BIGINT       NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id          BIGINT       NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    -- OWNER, ADMIN, MEMBER.
    role             VARCHAR(16)  NOT NULL CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER')),
    created_at       TIMESTAMP    NOT NULL,
    updated_at       TIMESTAMP    NOT NULL,
    created_by       VARCHAR(255),
    updated_by       VARCHAR(255)
);

CREATE INDEX idx_organization_members_organization ON organization_members(organization_id);

-- Le propriétaire d'une organisation est son membre OWNER, et il n'est écrit que là : une seule source, qui ne peut pas
-- contredire une autre. Une organisation en a un seul.
CREATE UNIQUE INDEX uq_organization_members_owner ON organization_members(organization_id) WHERE role = 'OWNER';
