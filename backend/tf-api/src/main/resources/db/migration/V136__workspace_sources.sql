-- V136 : les sources de l'espace (ADR-032, l'étape 1 : le web et les sources).
-- Dépend de : V1 (users), V13 (workspaces).
--
-- Les adresses du web qu'un propriétaire ou un administrateur de l'espace donne à ses agents. Une page dont l'adresse en
-- est une, ou qui est sous une adresse finie par « / », de même origine, est « fournie » : l'agent la lit sans demander,
-- même après une lecture du web sur une mission qui touche les données de l'entreprise. Chaque mission en emporte la liste,
-- que son dossier garde (mission.started.sources). Une adresse n'y est qu'une fois par espace ; la note dit pourquoi elle
-- y est. L'espace supprimé emporte ses sources ; la personne supprimée laisse la source sans auteur. SQL simple, sans
-- extension : la même migration tourne dans la base embarquée de l'app desktop.
CREATE TABLE workspace_sources (
    id           BIGSERIAL     PRIMARY KEY,
    workspace_id BIGINT        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    url          VARCHAR(2048) NOT NULL,
    note         VARCHAR(300),
    added_by     BIGINT        REFERENCES users(id) ON DELETE SET NULL,
    added_at     TIMESTAMP     NOT NULL,
    CONSTRAINT uq_workspace_sources_url UNIQUE (workspace_id, url)
);
