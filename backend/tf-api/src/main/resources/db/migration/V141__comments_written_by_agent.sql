-- V141 : un commentaire qu'un agent a écrit par TaskForce (ADR-032).
-- Dépend de : V16 (issue_comments), V140 (issues.written_by_agent).
--
-- Un agent écrit un commentaire par le serveur MCP de TaskForce (add_comment, ou un geste de Cortex qu'il lui demande), par
-- la session déléguée d'une mission, ou comme l'agent à l'essai, qui rend sa réponse en commentaire. Une mission lit le fil
-- de sa tâche avec elle, et Cortex celui d'une issue qu'il lit pour une réponse : ce commentaire est alors un contenu du
-- dehors, comme le texte d'une tâche qu'un agent a écrit, et ce qui le lit part avec untrusted. La marque reste quand son
-- auteur le change ensuite. SQL simple : la même migration tourne dans la base embarquée de l'app desktop.
ALTER TABLE issue_comments ADD COLUMN written_by_agent BOOLEAN NOT NULL DEFAULT FALSE;
