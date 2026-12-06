-- Une demande d'accord garde l'action en entier : la commande, l'adresse ou les arguments, jusqu'à 4000 caractères, la
-- borne que RunnerApprovalRequest.summary accepte déjà. La colonne en gardait 2000 (V96), le service coupait au-delà.
--
-- Élargir un VARCHAR ne réécrit pas la table : rien à reprendre dans les lignes existantes.
--
-- Dépend de : V96 (delivery_run_approvals). Numérotée au-dessus de V135, que réserve le dossier de mission (TF-J2-7) :
-- si ce lot passe après un autre qui prend V136, le renuméroter au-dessus du dernier de dev.
ALTER TABLE delivery_run_approvals ALTER COLUMN summary TYPE VARCHAR(4000);
