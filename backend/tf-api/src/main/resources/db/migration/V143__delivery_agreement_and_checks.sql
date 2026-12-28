-- V143 : une livraison, un accord ; et qui a coché une ligne de checklist, ce qu'une personne a décoché (ADR-032).
-- Dépend de : V39 (issue_checklist_items), V86 (delivery_runs), V96 (delivery_run_approvals), V142 (issue_checklist_items.origin).
--
-- 1. L'accord de la livraison. Quand la poussée d'une mission se demande et qu'une pull request la suivra, la personne
-- accorde en une fois la poussée et la pull request telle qu'elle partira, ou la poussée seule, ou rien.
-- covers : ce que la poussée couvre aussi ('pr.open'), nul pour une autre demande.
-- choice : ce que la personne a choisi, 'PUSH_AND_OPEN' ou 'PUSH_ONLY' ; nul tant qu'elle n'a pas répondu, ou pour une
-- demande qui ne couvre rien.
-- delivery : la pull request que la demande montre, en entier, telle que le runner la déclare (titre, corps, commit, base,
-- dépôt, visibilité) et son empreinte, que le serveur calcule sur ce qu'il garde.
-- covered_by : la demande de la pull request que l'accord de la poussée couvre, ce qui la passe sans carte.
-- used_at : l'accord a couvert sa pull request ; il ne sert qu'une fois.
--
-- 2. La checklist. L'agent d'une mission coche une ligne de sa propre issue sans demander : il le déclare, rien ne sort de
-- TaskForce. checked_by_run_id garde la mission dont l'agent a coché la ligne, tant qu'elle reste cochée : la fiche de
-- l'issue le montre, et les agents le lisent, à distinguer de ce qu'une personne a coché. Une personne qui coche ou décoche
-- la ligne le vide. Sans clé étrangère, comme les runs de V142 : l'id d'un run effacé ne se réutilise pas.
-- unchecked_by_person : une personne a décoché la ligne, et elle ne l'a pas recochée depuis. La session d'une mission ne
-- la recoche pas : le serveur le refuse, et seule une personne peut la recocher.
-- Les lignes d'avant V143 n'ont ni l'un ni l'autre : on ne devine pas qui les a cochées ou décochées.
--
-- SQL simple : la même migration tourne dans la base embarquée de l'app desktop.
ALTER TABLE delivery_run_approvals ADD COLUMN covers VARCHAR(32);
ALTER TABLE delivery_run_approvals ADD COLUMN choice VARCHAR(16);
ALTER TABLE delivery_run_approvals ADD COLUMN delivery JSONB;
ALTER TABLE delivery_run_approvals ADD COLUMN covered_by BIGINT;
ALTER TABLE delivery_run_approvals ADD COLUMN used_at TIMESTAMP;

ALTER TABLE issue_checklist_items ADD COLUMN checked_by_run_id BIGINT;
ALTER TABLE issue_checklist_items ADD COLUMN unchecked_by_person BOOLEAN NOT NULL DEFAULT FALSE;
