/**
 * Classement des tables par domaine fonctionnel.
 *
 * Source unique, partagée par les générateurs de documentation d'architecture
 * (`generate-schema-docs.mjs`, `generate-class-diagram.mjs`). Deux classifications séparées
 * auraient divergé, ce qui est précisément le défaut que ces scripts corrigent.
 *
 * Toute table de la base absente de ce classement fait ÉCHOUER les générateurs. C'est
 * volontaire : entre le 05/07 et le 23/07/2026, 10 tables ont été ajoutées sans jamais apparaître
 * dans la documentation, faute d'un contrôle bloquant.
 */

export const DOMAINES = [
  {
    id: "4.1", titre: "IAM et Workspace",
    intro: "Le socle multi-tenant. Toute donnée métier est rattachée à un workspace, et l'appartenance à un workspace conditionne l'accès.",
    tables: ["users", "workspaces", "workspace_members", "workspace_invitations", "teams", "team_members", "companies"],
  },
  {
    id: "4.2", titre: "Projets et Issues (coeur métier)",
    intro: "Le domaine que le cahier des charges décrit : les tâches, leur affectation, la charge et les compétences qui la conditionnent. Chaque texte qu'un agent peut lire dit d'où il vient (ADR-032, V140 et V142), par un niveau, du moins sûr au plus sûr : `TEXT` (un agent l'a écrit, un import l'a apporté, ou un modèle l'a rédigé depuis un tel texte), `TITLES` (un modèle l'a rédigé depuis des titres ou des noms seuls, dont l'un était marqué), `PEOPLE` (des personnes l'ont écrit). Seul le serveur le pose, et il ne descend jamais : une personne qui modifie un texte garde sa marque, et une approbation ne l'efface pas. Une issue le dit par `written_by_agent` (`TEXT`) et `text_from_titles` (`TITLES`), lus ensemble, et `imported_from` nomme l'outil d'où elle vient ; un commentaire par `written_by_agent` ; une ligne de liste à cocher et un projet par `origin`. `spec_draft_origin` garde le pire niveau des brouillons de spec rédigés depuis la dernière approbation : l'approbation le donne à ses copies (la note, la description, la liste à cocher), `TEXT` sans brouillon connu, puis le remet à null. Le run qui a écrit un texte (`text_written_by_run_id`, `written_by_run_id`) n'est posé que si le texte n'avait aucune marque d'agent ou portait déjà ce run ; sinon il est vidé. Sans clé étrangère : la mission de ce run ne compte pas ce qu'elle seule a écrit, toute autre mission le compte comme un contenu du dehors.",
    tables: [
      "projects", "project_members", "project_teams", "project_labels", "project_favorites",
      "issues", "issue_statuses", "issue_types", "issue_comments", "issue_activity",
      "issue_checklist_items", "issue_relations", "issue_label_assignments", "issue_worklogs",
      "issue_sequence_counters", "cycles", "cycle_issues", "attachments",
      "member_leaves", "member_skill_profiles", "assignment_events", "project_objectives",
    ],
  },
  {
    id: "4.3", titre: "IA, affectation intelligente et graphe de connaissances",
    intro: "Le moteur d'affectation et sa mémoire. `knowledge_nodes` porte les vecteurs d'embedding utilisés par la recherche sémantique, et le niveau de chaque note (`origin`, V142) : une note importée, ou rédigée par un modèle depuis un texte du dehors, est `TEXT` ; la note d'un cycle dont un titre est marqué est `TITLES` ; une note que l'ingestion réécrit en entier prend le niveau de ses nouvelles entrées. Ce que Cortex écrit prend le pire niveau de ce que sa réponse a lu, l'historique compris : la clé `origin` de `ai_message.reading` le garde pour une réponse, `ai_conversation.summary_origin` pour le résumé d'une conversation, `decision_brief.origin` pour le brief d'une analyse, que l'issue d'une priorité acceptée prend. Un résumé ou un brief d'avant V142 (null) compte comme un contenu du dehors. Le choix du modèle, ce que sait faire chaque modèle et le banc des modèles, avec ses essais à l'aveugle, sont gardés ici aussi.",
    tables: [
      "ai_conversation", "ai_message", "ai_documents", "ai_runs", "ai_generations", "ai_token_usage",
      "ai_insight_snapshots", "brain_workspaces", "knowledge_nodes", "knowledge_edges",
      "analysis_job", "decision_brief", "decision_priority", "saved_chart",
      "ai_model_choices", "model_capability_runs", "model_capability_results", "model_blind_trials", "model_blind_trial_answers",
    ],
  },
  {
    id: "4.4", titre: "Authentification et sécurité",
    intro: "Les comptes et les mots de passe sont délégués à Keycloak. L'application garde ce qu'elle gère elle-même : double authentification (TOTP), clés d'accès (passkeys), jetons d'accès personnels, sessions de l'app desktop, codes à usage unique, jetons anti-CSRF et journal d'audit.",
    tables: [
      "otp_verification", "oauth_states", "audit_logs", "user_two_factor", "user_credentials",
      "personal_access_tokens", "desktop_sessions",
    ],
  },
  {
    id: "4.5", titre: "Facturation et licences",
    intro: "Les organisations du service en ligne : une équipe, son offre (un essai, une offre donnée à la main, une offre payée), ses sièges, la fin de la période couverte, et ses membres avec leur rôle. Le nom d'une équipe n'est pas fait que de blancs : la licence le porte et l'app le montre. Une personne est dans une organisation au plus. Le service signe la licence de l'app desktop d'après elles, à chaque demande, sans la garder. Une organisation s'efface avec ses membres 90 jours après la fin de son offre ; à l'effacement d'un compte, la personne quitte la sienne ; celle qu'elle possède passe à son membre le plus ancien, un admin d'abord, et une organisation sans personne d'autre part avec le compte. Le propriétaire est le membre `OWNER`, un seul par organisation, écrit là seulement. Une équipe payée par Stripe garde son client et son abonnement Stripe, le statut de l'abonnement, sa période (au mois ou à l'année) et son prochain renouvellement, tels que les webhooks les écrivent (V141) ; seul le propriétaire paie, et une offre donnée à la main ne remplace pas un abonnement qui court. La dernière page de paiement que chaque personne a ouverte est retenue, pour qu'une seule puisse se payer à la fois. L'effacement du propriétaire efface ces identifiants et fait effacer le client chez Stripe, qui arrête l'abonnement : jusqu'à ce que Stripe l'ait fait, seuls ces identifiants restent, et la demande se refait chaque heure. Chaque événement de Stripe traité est noté une fois, et gardé 30 jours. Les abonnements de l'ancienne facturation (`subscriptions`, `subscription_history`, avant le 16/10/2026) restent en base sans que rien ne les lise. Aucune donnée de carte n'est stockée : le paiement est délégué au prestataire.",
    tables: ["organizations", "organization_members", "stripe_events", "stripe_checkouts", "stripe_erasures", "subscriptions", "subscription_history"],
  },
  {
    id: "4.6", titre: "Intégrations et communications",
    intro: "Connecteurs externes, webhooks et leurs envois, notifications et leurs préférences. Les identifiants de connecteurs sont chiffrés en base (AES-256-GCM). Une connexion appartient à une personne ; l'entreprise choisit où TaskForce range ce qu'il écrit.",
    tables: [
      "integrations", "connector_connection", "mcp_oauth_states", "webhooks", "webhook_deliveries",
      "slack_channels", "issue_github_links", "notifications", "notification_preferences",
      "connector_app", "mcp_oauth_client", "storage_targets", "stored_documents",
    ],
  },
  {
    id: "4.7", titre: "Documentation, tableaux de bord, prospects et retours",
    intro: "Pages de documentation collaborative, composition du tableau de bord par utilisateur, demandes commerciales, et retours envoyés depuis l'app.",
    tables: ["pages", "dashboard_cards", "enterprise_inquiries", "feedback"],
  },
  {
    id: "4.8", titre: "Délégation aux agents de code",
    intro: "Les tickets confiés à un agent de code (Claude Code par le runner local, ou GitHub Copilot) : chaque exécution, sa chronologie, les actions de l'agent qui attendent la décision de la personne qui a délégué, et le dossier de preuve de la mission. Ce dossier est un journal chaîné, ajouté et jamais modifié : chaque événement porte l'empreinte du précédent, et celle du dernier, posée sur `delivery_runs.evidence_root`, le scelle. Depuis TF-J2-7 (V135), le dossier tient à sa propre ligne, `mission_dossiers`, qui ne dépend que de l'espace et survit à l'issue ; ses sceaux signés (`mission_dossier_seals`), les textes gardés à côté de la chaîne (`mission_dossier_texts`) et les identifiants opaques des personnes (`mission_people`) l'accompagnent, et la base refuse de changer ou d'effacer un événement, un sceau ou la ligne du dossier : un dossier ne part qu'avec son espace. `delivery_run_reads` garde ce qu'une mission a lu par le serveur MCP, une ligne par outil (V142) : le nombre d'appels, et les textes du dehors que ses réponses ont rendus, chacun avec sa clé, d'où il vient et son niveau (`text` rendu en entier, `titles` vu par son titre seul).",
    tables: [
      "delivery_runs", "delivery_run_events", "delivery_run_approvals", "delivery_run_approval_signatures", "delivery_run_evidence",
      "delivery_run_changes", "delivery_run_commands", "delivery_run_reads", "mission_dossiers", "mission_dossier_seals", "mission_dossier_texts", "mission_people",
    ],
  },
  {
    id: "4.9", titre: "Règles du harnais, dossiers de Cortex et évaluations",
    intro: "Ce qui encadre les agents au-delà d'une mission. Les processus de l'espace, chaque version immuable avec son auteur et son empreinte. Les règles de l'espace, versionnées, jugent à la fois les actions des agents de code et les outils que Cortex veut lancer ; sans version enregistrée, la table par défaut s'applique. Les sources de l'espace sont les adresses du web que ses propriétaires et administrateurs donnent aux agents, qui les lisent sans demander (ADR-032, V139). Chaque réponse de Cortex qui appelle un outil garde un dossier chaîné, au format de celui d'une mission, et la banque d'évaluations fige des cas tirés de ces dossiers pour les rejouer avec un modèle nommé, sans jamais toucher l'espace.",
    tables: [
      "harness_rule_sets", "workspace_sources", "process_definitions", "process_versions", "cortex_records", "cortex_record_events",
      "eval_cases", "eval_runs", "eval_results", "eval_bank_settings",
    ],
  },
];

/** Tables techniques, présentes en base mais hors périmètre métier. */
export const HORS_METIER = ["flyway_schema_history"];

/** Renvoie le domaine portant une table donnée, ou `undefined`. */
export function domaineDeTable(table) {
  return DOMAINES.find((d) => d.tables.includes(table));
}
