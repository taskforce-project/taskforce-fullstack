-- V140 : ce qu'un agent a écrit par TaskForce, le texte d'une issue ou un commentaire (ADR-032, R159 de #570).
-- Dépend de : V16 (issues, issue_comments), V126 (issues.imported_from).
--
-- Un agent écrit le texte d'une tâche par le serveur MCP de TaskForce (create_issue, update_issue, ou un geste de Cortex
-- qu'il lui demande), ou par la session déléguée d'une mission. Ce texte est alors un contenu du dehors, comme celui d'une
-- issue importée : ses adresses ne deviennent pas des sources, et sa mission part avec untrusted. La marque reste quand un
-- membre change ensuite la tâche.
--
-- Un agent écrit un commentaire par le serveur MCP de TaskForce (add_comment, ou un geste de Cortex qu'il lui demande), par
-- la session déléguée d'une mission, ou comme l'agent à l'essai, qui rend sa réponse en commentaire. Une mission lit le fil
-- de sa tâche avec elle, et Cortex celui d'une issue qu'il lit pour une réponse : ce commentaire est alors un contenu du
-- dehors, comme le texte d'une tâche qu'un agent a écrit, et ce qui le lit part avec untrusted. La marque reste quand son
-- auteur le change ensuite.
--
-- SQL simple : la même migration tourne dans la base embarquée de l'app desktop.
ALTER TABLE issues ADD COLUMN written_by_agent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE issue_comments ADD COLUMN written_by_agent BOOLEAN NOT NULL DEFAULT FALSE;
