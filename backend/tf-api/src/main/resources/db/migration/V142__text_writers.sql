-- V142 : d'où vient chaque texte qu'un agent lit par TaskForce, qui l'a écrit, et ce que chaque mission a lu (ADR-032).
-- Dépend de : V16 (issues, issue_comments), V23 (cycle_issues), V51 (knowledge_nodes), V86 (delivery_runs),
-- V107 (cortex_record_events), V126 (issues.imported_from), V140 (written_by_agent).
--
-- Un texte a un niveau, du moins sûr au plus sûr : TEXT (un agent l'a écrit, un import l'a apporté, ou un modèle l'a
-- rédigé depuis un tel texte), TITLES (un modèle l'a rédigé depuis des titres ou des noms seuls, dont l'un était
-- marqué), PEOPLE (des personnes l'ont écrit). Seul le serveur le pose, et il ne descend jamais : une personne qui
-- modifie un texte garde sa marque. Une note que l'ingestion réécrit en entier, titre et contenu, prend le niveau de
-- ses nouvelles entrées.
--
-- issues : written_by_agent (V140) dit TEXT, text_from_titles dit TITLES ; le code ne lit l'un qu'avec l'autre.
-- spec_draft_origin : le pire niveau des brouillons de spec rédigés depuis la dernière approbation, null quand aucun
-- brouillon n'est connu ; l'approbation le lit et le remet à null, et ses copies (la note, la description, la
-- checklist) prennent ce niveau, TEXT sans brouillon connu.
--
-- Le run qui a écrit un texte se garde à côté de sa marque, posé seulement quand ce run est seul à l'avoir écrit : un
-- texte qu'un autre agent, un autre run ou une personne a aussi écrit n'en a pas, et compte comme un contenu du dehors
-- pour toutes les missions. Sans clé étrangère : l'id d'un run effacé ne se réutilise pas, et ne vaut plus pour aucune
-- mission.
--
-- Chaque lecture d'une mission par le serveur MCP se garde, une ligne par outil : les textes du dehors que ses réponses
-- ont rendus (une clé, une origine, un niveau), et le nombre d'appels de cet outil.
--
-- SQL simple : la même migration tourne dans la base embarquée de l'app desktop. Chaque remplissage est une mise à
-- jour par ensemble.
ALTER TABLE issues ADD COLUMN text_from_titles BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE issues ADD COLUMN text_written_by_run_id BIGINT;
ALTER TABLE issues ADD COLUMN spec_draft_origin VARCHAR(10)
    CONSTRAINT ck_issues_spec_draft_origin CHECK (spec_draft_origin IN ('PEOPLE', 'TITLES', 'TEXT'));
ALTER TABLE issue_comments ADD COLUMN written_by_run_id BIGINT;
ALTER TABLE issue_checklist_items ADD COLUMN origin VARCHAR(10) NOT NULL DEFAULT 'PEOPLE'
    CONSTRAINT ck_issue_checklist_items_origin CHECK (origin IN ('PEOPLE', 'TITLES', 'TEXT'));
ALTER TABLE issue_checklist_items ADD COLUMN written_by_run_id BIGINT;
ALTER TABLE projects ADD COLUMN origin VARCHAR(10) NOT NULL DEFAULT 'PEOPLE'
    CONSTRAINT ck_projects_origin CHECK (origin IN ('PEOPLE', 'TITLES', 'TEXT'));
ALTER TABLE knowledge_nodes ADD COLUMN origin VARCHAR(10)
    CONSTRAINT ck_knowledge_nodes_origin CHECK (origin IN ('PEOPLE', 'TITLES', 'TEXT'));
-- Ce que Cortex écrit prend le niveau de ce que sa réponse a lu, l'historique compris : le résumé d'une conversation
-- garde le pire de ce qu'il condense, null pour un résumé d'avant (un contenu du dehors). Une réponse garde le sien dans
-- ai_message.reading, une carte au dossier de la réponse.
ALTER TABLE ai_conversation ADD COLUMN summary_origin VARCHAR(10)
    CONSTRAINT ck_ai_conversation_summary_origin CHECK (summary_origin IN ('PEOPLE', 'TITLES', 'TEXT'));
-- Le brief d'une analyse garde le pire niveau de ce que le modèle a lu, que l'issue d'une priorité acceptée prend ; null
-- pour un brief d'avant (un contenu du dehors).
ALTER TABLE decision_brief ADD COLUMN origin VARCHAR(10)
    CONSTRAINT ck_decision_brief_origin CHECK (origin IN ('PEOPLE', 'TITLES', 'TEXT'));

-- Les notes d'avant : un niveau selon ce qu'elles peuvent contenir, puisque leur provenance n'a pas été gardée.
-- backfill:start
-- Une note importée (Slack, GitHub, Plane), ou rédigée par un modèle autrement que par l'ingestion (la spec d'une issue).
UPDATE knowledge_nodes SET origin = 'TEXT'
WHERE origin IS NULL AND (metadata ->> 'source' IS NOT NULL OR metadata ->> 'generatedBy' <> 'ingestion-auto');
-- Une note que Cortex a créée (create_note), que la sortie de l'outil, au dossier de ses réponses, nomme par son id. La
-- même phrase redit le titre et le domaine que le modèle a écrits, qui peuvent citer un autre id : chaque id qu'elle cite
-- est marqué, parmi les notes de l'espace du dossier, puisque trop marquer est le sens sûr. Un dossier d'avant V107 n'en
-- garde rien : sa note reste aux personnes.
UPDATE knowledge_nodes SET origin = 'TEXT'
FROM (
    SELECT DISTINCT r.workspace_id, CAST(cited.id[1] AS BIGINT) AS id
    FROM cortex_record_events e
    JOIN cortex_records r ON r.id = e.record_id
    CROSS JOIN LATERAL regexp_matches(CAST(e.data AS jsonb) ->> 'output', '\(id ([0-9]{1,18})\)', 'g') AS cited(id)
    WHERE e.type = 'action.result' AND CAST(e.data AS jsonb) ->> 'tool' = 'create_note'
      AND CAST(e.data AS jsonb) ->> 'status' = 'success'
) created
WHERE knowledge_nodes.origin IS NULL AND knowledge_nodes.id = created.id
  AND knowledge_nodes.workspace_id = created.workspace_id;
-- La note d'un cycle tient les titres de ses issues et de leurs specs : l'état léger dès que l'un d'eux porte une marque.
UPDATE knowledge_nodes SET origin = 'TITLES'
WHERE origin IS NULL AND ref_type = 'CYCLE' AND metadata ->> 'generatedBy' = 'ingestion-auto' AND EXISTS (
    SELECT 1 FROM cycle_issues ci JOIN issues i ON i.id = ci.issue_id
    WHERE ci.cycle_id = knowledge_nodes.ref_id AND (i.written_by_agent OR i.imported_from IS NOT NULL OR EXISTS (
        SELECT 1 FROM knowledge_nodes spec
        WHERE spec.workspace_id = knowledge_nodes.workspace_id AND spec.ref_type = 'ISSUE' AND spec.ref_id = i.id
          AND spec.origin IN ('TEXT', 'TITLES'))));
-- Le reste : des personnes, les gabarits et dossiers de l'ingestion (texte fixe, noms et descriptions de projets).
UPDATE knowledge_nodes SET origin = 'PEOPLE' WHERE origin IS NULL;
-- backfill:end
ALTER TABLE knowledge_nodes ALTER COLUMN origin SET DEFAULT 'PEOPLE';
ALTER TABLE knowledge_nodes ALTER COLUMN origin SET NOT NULL;

CREATE TABLE delivery_run_reads (
    id          BIGSERIAL    PRIMARY KEY,
    run_id      BIGINT       NOT NULL REFERENCES delivery_runs(id) ON DELETE CASCADE,
    tool        VARCHAR(64)  NOT NULL,
    calls       INTEGER      NOT NULL DEFAULT 0,
    origins     JSONB        NOT NULL DEFAULT '[]',
    created_at  TIMESTAMP    NOT NULL,
    updated_at  TIMESTAMP    NOT NULL,
    CONSTRAINT uq_delivery_run_reads_tool UNIQUE (run_id, tool)
);
