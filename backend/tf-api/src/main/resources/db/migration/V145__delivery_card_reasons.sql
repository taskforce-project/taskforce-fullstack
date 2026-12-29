-- V145 : la carte d'une livraison dit pourquoi elle se demande (B2).
-- Dépend de : V96 (delivery_run_approvals), V143 (covers, choice, delivery, covered_by, used_at).
--
-- not_covered : la personne a accordé la pull request avec sa poussée, et cette demande de la pull request se pose quand
-- même ; la raison, que la carte dit en une phrase : 'late' (plus de 15 minutes après l'accord), 'changed' (une autre pull
-- request, son texte ou ses commits), 'visibility' (le dépôt n'a plus la visibilité que la personne a vue), 'rules' (les
-- règles demandent plus que la personne qui a délégué), 'used' (l'accord a déjà couvert une pull request), 'other'.
-- not_covered_by : cet accord, dont la carte dit l'heure. Sans clé étrangère, comme covered_by.
-- unshown_commits : une poussée qu'une pull request suivra, dont les commits ne tiennent pas sur la carte (plus de 100, ou
-- des messages trop longs) : combien partent. La poussée se demande seule, et la pull request après elle.
-- Les demandes d'avant V145 n'en ont pas : leur carte ne dit rien de plus qu'avant.
--
-- SQL simple : la même migration tourne dans la base embarquée de l'app desktop.
ALTER TABLE delivery_run_approvals ADD COLUMN not_covered VARCHAR(16);
ALTER TABLE delivery_run_approvals ADD COLUMN not_covered_by BIGINT;
ALTER TABLE delivery_run_approvals ADD COLUMN unshown_commits INTEGER;
