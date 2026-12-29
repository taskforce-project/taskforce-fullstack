-- La marque « cochée par un agent » d'une ligne de la checklist (B2). V143 la tirait de checked_by_run_id, la mission dont
-- l'agent a coché la ligne : un agent hors d'une mission, par le serveur MCP de TaskForce (le plugin, un jeton personnel),
-- n'en a pas, et sa coche passait pour celle d'une personne. checked_by_agent la garde pour tout agent, tant que la ligne
-- reste cochée ; checked_by_run_id garde en plus la mission, quand il y en a une. Une personne qui coche ou décoche la
-- ligne la vide. Une ligne déjà cochée par une mission garde sa marque ; les autres n'en ont pas : on ne devine pas qui
-- les a cochées.
--
-- SQL simple : la même migration tourne dans la base embarquée de l'app desktop.
ALTER TABLE issue_checklist_items ADD COLUMN checked_by_agent BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE issue_checklist_items SET checked_by_agent = TRUE WHERE checked_by_run_id IS NOT NULL AND is_done = TRUE;
