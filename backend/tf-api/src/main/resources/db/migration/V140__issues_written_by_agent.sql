-- V140 : une issue dont un agent a écrit le texte par TaskForce (ADR-032, R159 de #570).
-- Dépend de : V16 (issues), V126 (issues.imported_from).
--
-- Un agent écrit le texte d'une tâche par le serveur MCP de TaskForce (create_issue, update_issue, ou un geste de Cortex
-- qu'il lui demande), ou par la session déléguée d'une mission. Ce texte est alors un contenu du dehors, comme celui d'une
-- issue importée : ses adresses ne deviennent pas des sources, et sa mission part avec untrusted. La marque reste quand un
-- membre change ensuite la tâche. SQL simple : la même migration tourne dans la base embarquée de l'app desktop.
ALTER TABLE issues ADD COLUMN written_by_agent BOOLEAN NOT NULL DEFAULT FALSE;
