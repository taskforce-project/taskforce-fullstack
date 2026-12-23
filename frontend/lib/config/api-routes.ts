/**
 * Centralisation des routes API
 * Ce fichier regroupe toutes les URLs des endpoints backend
 * Facilite la maintenance et évite les erreurs de typo
 */

/**
 * Routes d'authentification
 * Backend: @RequestMapping("/api/auth")
 */
export const AUTH_ROUTES = {
  LOGIN: "/api/auth/login",
  REGISTER: "/api/auth/register",
  /** Défi de vérification humaine, demandé au chargement du formulaire d'inscription. */
  CHALLENGE: "/api/auth/challenge",
  /** Connexion externe : URL de démarrage à demander au serveur (elle porte l'état anti-CSRF signé). */
  OAUTH_AUTHORIZE: (provider: string) => `/api/auth/oauth/${provider}/authorize`,
  /** Connexion externe : échange du code d'autorisation contre une session TaskForce. */
  OAUTH_CALLBACK: "/api/auth/oauth/callback",
  /** Connexion externe avec 2FA actif : défi scellé + code TOTP contre une session TaskForce. */
  OAUTH_TWO_FACTOR: "/api/auth/oauth/2fa",
  VERIFY_OTP: "/api/auth/verify-otp",
  RESEND_OTP: "/api/auth/resend-otp",
  FORGOT_PASSWORD: "/api/auth/forgot-password",
  RESET_PASSWORD: "/api/auth/reset-password",
  REFRESH_TOKEN: "/api/auth/refresh-token",
  LOGOUT: "/api/auth/logout",
  /** Connexion par passkey : un défi (POST), que le navigateur signe avec une passkey de ce site. */
  PASSKEY_OPTIONS: "/api/auth/passkey/options",
  /** Connexion par passkey : la réponse du navigateur contre une session TaskForce. */
  PASSKEY_LOGIN: "/api/auth/passkey/login",
} as const;

/**
 * Passkeys de la personne connectée (réglages de sécurité).
 * Backend: @RequestMapping("/api/users/me/passkeys")
 */
export const PASSKEY_ROUTES = {
  /** POST = options de création d'une passkey, à passer au navigateur. */
  OPTIONS: "/api/users/me/passkeys/options",
  /** GET = passkeys du compte ; POST = enregistre la passkey créée par le navigateur. */
  PASSKEYS: "/api/users/me/passkeys",
  /** DELETE = retire cette passkey. */
  PASSKEY: (passkeyId: string) => `/api/users/me/passkeys/${encodeURIComponent(passkeyId)}`,
} as const;

/**
 * Délégation à un agent de livraison (coding agent) - TF-AGENT-DELIVERY.
 * Backend: @RequestMapping("/api/workspaces/{slug}/delivery")
 */
export const DELIVERY_ROUTES = {
  /** Providers délégables (aujourd'hui Claude Code) pour le picker. */
  PROVIDERS: (slug: string, projectId?: number) =>
    `/api/workspaces/${slug}/delivery/providers${projectId ? `?projectId=${projectId}` : ""}`,
  /** Délègue une issue à un agent (POST). */
  DELEGATE: (slug: string, issueId: number) => `/api/workspaces/${slug}/delivery/issues/${issueId}/delegate`,
  /** Dernier run de délégation d'une issue (GET). */
  RUN: (slug: string, issueId: number) => `/api/workspaces/${slug}/delivery/issues/${issueId}/run`,
  /** Runs de délégation du workspace (GET) - vue « workflow » (agents en parallèle). */
  RUNS: (slug: string) => `/api/workspaces/${slug}/delivery/runs`,
  /** Les missions d'un projet et leurs demandes ouvertes, page par page (GET, `?page=&size=`, R166). */
  PROJECT_RUNS: (slug: string, projectId: number) => `/api/workspaces/${slug}/delivery/projects/${projectId}/runs`,
  /** Une mission d'un projet, comme une ligne de la liste (GET) : relue quand le topic du projet l'annonce. */
  PROJECT_RUN: (slug: string, projectId: number, runId: number) =>
    `/api/workspaces/${slug}/delivery/projects/${projectId}/runs/${runId}`,
  /** Ce qui attend la personne connectée (GET, R128) : ses demandes encore ouvertes, une ligne par mission. */
  OPEN_APPROVALS: (slug: string) => `/api/workspaces/${slug}/delivery/approvals/open`,
  /** Chronologie en direct d'un run après l'événement `after`, et ses demandes de validation (GET, lot 5). */
  ACTIVITY: (slug: string, runId: number, after: number) =>
    `/api/workspaces/${slug}/delivery/runs/${runId}/activity?after=${after}`,
  /** Autorise ou refuse une action de l'agent (POST, réservé à la personne qui a délégué). */
  DECIDE: (slug: string, runId: number, approvalId: number) =>
    `/api/workspaces/${slug}/delivery/runs/${runId}/approvals/${approvalId}`,
  /** Dossier de preuve d'un run, `?format=json|md` (GET, fichier sans enveloppe ; 404 pour un run de la v1). */
  EVIDENCE: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/evidence`,
  /** Les clés qui scellent les dossiers de l'instance : celle d'aujourd'hui et celles qui ont déjà scellé (GET, R159 M3). */
  EVIDENCE_KEY: (slug: string) => `/api/workspaces/${slug}/delivery/evidence/key`,
  /**
   * Où mène le lien du témoin d'un dossier (`/verify/<id>`, R159, second tour de #551, M-b) : l'espace et la mission, pour
   * qui peut lire ce dossier ; 404 sinon, sans dire pourquoi (GET).
   */
  EVIDENCE_LINK: (id: string) => `/api/evidence/links/${id}`,
  /** Les gestes de la carte de résultat (POST, R78) : fusionner la PR, l'écarter, ou relancer la mission. */
  APPLY: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/apply`,
  DISCARD: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/discard`,
  RETRY: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/retry`,
  /** « Stop » pendant le travail (POST, R138). */
  STOP: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/stop`,
  /** Une mission qui n'a rien changé : l'issue se termine (POST, rejeu de la 1.8.0). */
  DONE: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/done`,
  /** Les fichiers qu'une mission a changés, avec leurs lignes (GET, R139). */
  CHANGES: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/changes`,
  /** Le diff d'un fichier de la mission, `?path=` (GET, R139). */
  CHANGED_FILE: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/changes/file`,
  /** Remet un fichier comme avant la mission (POST, R139). */
  REVERT_FILE: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/changes/revert`,
  /** Les commentaires sur les lignes, envoyés ensemble : l'agent repart sur la même branche (POST, R139). */
  FOLLOW_UP: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/follow-up`,
  /** Une correction tapée pendant le travail (POST, R140). */
  CORRECTION: (slug: string, runId: number) => `/api/workspaces/${slug}/delivery/runs/${runId}/correction`,
  /** Serveur MCP de l'instance pour ce workspace (adresse à donner à Claude Code, pas appelée par le front). */
  MCP_SERVER: (slug: string) => `/api/workspaces/${slug}/mcp`,
  /**
   * Runner local de l'utilisateur connecté (ADR-013) : GET = état, jamais de secret ; POST = provisionner ou
   * régénérer le secret. Sans slug : l'identité d'un runner est liée à la personne, pas au workspace.
   */
  RUNNER: "/api/delivery/runners",
} as const;

/**
 * Sessions de l'app desktop de la personne connectée : l'accord donné sur /auth/desktop, puis la liste des ordinateurs
 * connectés, que les réglages de sécurité déconnectent.
 * Backend: @RequestMapping("/api/users/me/desktop-sessions")
 */
export const DESKTOP_SESSION_ROUTES = {
  /** POST = accord à l'app desktop : rend son adresse de retour, avec un code à usage unique. */
  AUTHORIZE: "/api/users/me/desktop-sessions/authorize",
  /** GET = ordinateurs connectés (jamais de jeton). */
  SESSIONS: "/api/users/me/desktop-sessions",
  /** DELETE = déconnecte cet ordinateur. */
  SESSION: (sessionId: number) => `/api/users/me/desktop-sessions/${sessionId}`,
} as const;

/**
 * La licence du poste, dans l'app desktop : ce que vaut celle que le service a signée pour l'équipe du compte.
 * Backend: @RequestMapping("/api/desktop/license") (profil desktop seulement)
 */
export const DESKTOP_LICENSE_ROUTES = {
  /** GET = l'état de la licence (FREE sans équipe), son offre, son équipe et ses échéances. */
  STATUS: "/api/desktop/license",
} as const;

/**
 * Jetons personnels de la personne connectée (lot 5) : ils ne servent qu'au serveur MCP de l'instance.
 * Backend: @RequestMapping("/api/users/me/tokens")
 */
export const ACCESS_TOKEN_ROUTES = {
  /** GET = liste (jamais de valeur), POST = création (la valeur n'est rendue qu'ici). */
  TOKENS: "/api/users/me/tokens",
  /** DELETE = révocation, effet immédiat. */
  TOKEN: (tokenId: number) => `/api/users/me/tokens/${tokenId}`,
} as const;

/**
 * Routes utilisateur (profil)
 * Backend: @RequestMapping("/api/users")
 */
export const USER_ROUTES = {
  ME: "/api/users/me",
  AVATAR: "/api/users/me/avatar",
  /** Sécurité : 2FA TOTP gérée par l'app. */
  TWO_FACTOR: "/api/users/me/2fa",
  TWO_FACTOR_SETUP: "/api/users/me/2fa/setup",
  TWO_FACTOR_CONFIRM: "/api/users/me/2fa/confirm",
  SEARCH: (q: string) => `/api/users/search?q=${encodeURIComponent(q)}`,
  /** Clôture du parcours d'onboarding (rôle + drapeau). */
  ONBOARDING: "/api/users/me/onboarding",
} as const;

/**
 * Acceptation / refus d'une assignation de tâche (assigné courant).
 * Backend: @RequestMapping("/api/me/assignments")
 */
export const ASSIGNMENT_ROUTES = {
  ACCEPT:  (issueId: number) => `/api/me/assignments/${issueId}/accept`,
  DECLINE: (issueId: number) => `/api/me/assignments/${issueId}/decline`,
} as const;

/**
 * Routes workspace
 * Backend: @RequestMapping("/api/workspaces")
 */
export const WORKSPACE_ROUTES = {
  // Liste et création
  LIST: "/api/workspaces",
  CREATE: "/api/workspaces",
  // Par slug
  BY_SLUG: (slug: string) => `/api/workspaces/${slug}`,
  /** Fichier d'espace TaskForce (zip) : l'espace, son Brain OS et les projets que la personne y voit. */
  BUNDLE: (slug: string) => `/api/workspaces/${slug}/bundle`,
  /** Crée un nouvel espace depuis un fichier d'espace TaskForce (corps `application/zip`). */
  IMPORT: "/api/workspaces/import",
  MEMBERS: (slug: string) => `/api/workspaces/${slug}/members`,
  AUDIT: (slug: string) => `/api/workspaces/${slug}/audit`,
  INVITE: (slug: string) => `/api/workspaces/${slug}/members/invite`,
  MEMBER_ROLE: (slug: string, memberId: number) => `/api/workspaces/${slug}/members/${memberId}/role`,
  MEMBER: (slug: string, memberId: number) => `/api/workspaces/${slug}/members/${memberId}`,
  // Invitations par email (PROD-3.5)
  INVITATIONS: (slug: string) => `/api/workspaces/${slug}/invitations`,
  INVITATION: (slug: string, invitationId: number) => `/api/workspaces/${slug}/invitations/${invitationId}`,
  // Redistribution de charge (PROD-1.12)
  REDISTRIBUTE_PREVIEW: (slug: string) => `/api/workspaces/${slug}/redistribute/preview`,
  REDISTRIBUTE_APPLY: (slug: string) => `/api/workspaces/${slug}/redistribute/apply`,
  // Journalisation des erreurs client (E25) - logs serveur classiques
  CLIENT_LOG: "/api/logs/client",
  // Rétrocompatibilité
} as const;

/**
 * Routes d'invitation par token (PROD-3.5)
 * Backend: InvitationController
 */
export const INVITATION_ROUTES = {
  PREVIEW: (token: string) => `/api/invitations/${token}`,
  ACCEPT: (token: string) => `/api/invitations/${token}/accept`,
  // Invitations reçues par l'utilisateur courant (bannière d'approbation in-app, sans token)
  MINE: () => `/api/invitations/mine`,
  MINE_ACCEPT: (invitationId: number) => `/api/invitations/mine/${invitationId}/accept`,
} as const;

/**
 * Routes profils de compétences (Smart Assign)
 * Backend: MemberSkillController
 */
export const SKILL_ROUTES = {
  /** Tous les profils de compétences du workspace */
  LIST:   (slug: string) => `/api/workspaces/${slug}/skills`,
  /** Profil de compétences d'un membre (GET) / upsert (PUT) */
  MEMBER: (slug: string, userId: number) => `/api/workspaces/${slug}/members/${userId}/skills`,
  /** Suggestion IA de tags de compétences à partir d'un rôle (onboarding). */
  SUGGESTIONS: (slug: string) => `/api/workspaces/${slug}/skills/suggestions`,
} as const;

/**
 * Routes disponibilité / congés (US-006)
 * Backend: MemberLeaveController @RequestMapping("/api/workspaces/{slug}/members/{userId}/leaves")
 */
export const AVAILABILITY_ROUTES = {
  /** Congés d'un membre (GET liste / POST création) */
  LEAVES: (slug: string, userId: number) => `/api/workspaces/${slug}/members/${userId}/leaves`,
  /** Un congé précis (DELETE) */
  LEAVE:  (slug: string, userId: number, leaveId: number) => `/api/workspaces/${slug}/members/${userId}/leaves/${leaveId}`,
} as const;

/**
 * Routes projets
 * Backend: @RequestMapping("/api/workspaces/{slug}/projects")
 */
export const PROJECT_ROUTES = {
  LIST:    (slug: string) => `/api/workspaces/${slug}/projects`,
  CREATE:  (slug: string) => `/api/workspaces/${slug}/projects`,
  /** Santé des opérations jour par jour (courbe du KPI « At risk ») */
  HEALTH_HISTORY: (slug: string) => `/api/workspaces/${slug}/projects/health-history`,
  /** Activité de tous les projets visibles en un appel (sparklines de la page Operations) */
  ALL_ACTIVITY:   (slug: string) => `/api/workspaces/${slug}/projects/activity`,
  BY_ID:   (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}`,
  /** Export COMPLET du projet (JSON/CSV) - issues + descriptions + commentaires + activité (P1b bêta). */
  EXPORT:  (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/export`,
  /** Fichier de projet TaskForce (zip) : le projet entier, pour le passer de la webapp à l'app desktop et inversement. */
  BUNDLE:  (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/bundle`,
  /** Crée un projet depuis un fichier de projet TaskForce (corps `application/zip`). */
  IMPORT:  (slug: string) => `/api/workspaces/${slug}/projects/import`,
  UPDATE:  (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}`,
  ARCHIVE: (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/archive`,
  FAVORITE: (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/favorite`,
  DELETE:  (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}`,
  /** Lien projet <-> dépôt de code (PUT lier/créer, DELETE délier) - TF-AGENT-DELIVERY */
  REPO:    (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/repo`,
  /** Commande de test du projet (PUT), lancée par le runner après l'agent (S1). */
  REPO_TEST_COMMAND: (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/repo/test-command`,
  /** L'objectif du projet (GET, PUT pour le poser ou le remplacer, DELETE pour le retirer) : le workflow, séance n°25, W1. */
  OBJECTIVE: (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/objective`,
  MEMBERS: (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/members`,
  MEMBER:  (slug: string, id: number, memberId: number) => `/api/workspaces/${slug}/projects/${id}/members/${memberId}`,
  LABELS:  (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/labels`,
  LABEL:   (slug: string, id: number, labelId: number) => `/api/workspaces/${slug}/projects/${id}/labels/${labelId}`,
  // Équipes associées (PROD-3.6b)
  TEAMS:   (slug: string, id: number) => `/api/workspaces/${slug}/projects/${id}/teams`,
  TEAM:    (slug: string, id: number, teamId: number) => `/api/workspaces/${slug}/projects/${id}/teams/${teamId}`,
  // Activité quotidienne (QA2-32)
} as const;

/**
 * Routes issues
 * Backend: /api/workspaces/{slug}/projects/{projectId}/issues
 */
export const ISSUE_ROUTES = {
  /** Vue My Work - issues assignées à l'utilisateur, tous projets du workspace */
  MY_ISSUES: (slug: string) => `/api/workspaces/${slug}/my-issues`,
  /** Vue My Work - cycles de tous les projets visibles, en un appel (évite un appel par projet) */
  MY_CYCLES: (slug: string) => `/api/workspaces/${slug}/my-cycles`,
  /** La recherche de la fenêtre (Ctrl+K, le « @ » et le « + » du compositeur) : par clé ou par titre, tous projets vus. */
  SEARCH: (slug: string) => `/api/workspaces/${slug}/issues/search`,
  /** Ctrl+K (R141) : les issues trouvées par ce qu'on a écrit dessous, sur les projets que la personne voit. */
  SEARCH_COMMENTS: (slug: string) => `/api/workspaces/${slug}/issues/search/comments`,
  LIST:    (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues`,
  /** Liste paginée pour l'infinite-scroll du backlog (QA2-33) */
  PAGED:   (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/paged`,
  CREATE:  (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues`,
  BY_ID:   (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}`,
  UPDATE:  (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}`,
  DELETE:  (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}`,
  ARCHIVE:   (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/archive`,
  UNARCHIVE: (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/unarchive`,
  PIN:       (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/pin`,
  STATUSES:         (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/statuses`,
  STATUS:           (slug: string, projectId: number, statusId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/statuses/${statusId}`,
  STATUSES_REORDER: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/statuses/reorder`,
  TYPES:            (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/types`,
  COMMENTS:         (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/comments`,
  COMMENT:          (slug: string, projectId: number, issueId: number, commentId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/comments/${commentId}`,
  ACTIVITY:         (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/activity`,
  SMART_ASSIGN:     (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/smart-assign`,
  SMART_ASSIGN_PREVIEW: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/smart-assign/preview`,
  SMART_ASSIGN_BULK: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/smart-assign/bulk`,
  CHILDREN:         (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/children`,
  CHECKLIST:        (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/checklist`,
  CHECKLIST_ITEM:   (slug: string, projectId: number, issueId: number, itemId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/checklist/${itemId}`,
  /** Les liens entre les issues du projet, en une lecture (GET, R166) : ses relations et ses sous-issues avec leur parent. */
  PROJECT_RELATIONS: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/relations`,
  RELATIONS:        (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/relations`,
  RELATION:         (slug: string, projectId: number, issueId: number, relationId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/relations/${relationId}`,
  WORKLOGS:         (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/worklogs`,
  WORKLOG:          (slug: string, projectId: number, issueId: number, worklogId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/worklogs/${worklogId}`,
  /** IA - génère un brouillon spec + prompt d'exécution (human-in-the-loop, rien persisté) */
  AI_SPEC:          (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/ai/spec`,
  /** IA - approuve le brouillon → persiste un node SPEC lié à l'issue */
  AI_SPEC_APPROVE:  (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/ai/spec/approve`,
} as const;

/**
 * Routes cycles
 * Backend: /api/workspaces/{slug}/projects/{projectId}/cycles
 */
export const CYCLE_ROUTES = {
  LIST:         (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles`,
  CREATE:       (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles`,
  BY_ID:        (slug: string, projectId: number, cycleId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles/${cycleId}`,
  UPDATE:       (slug: string, projectId: number, cycleId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles/${cycleId}`,
  DELETE:       (slug: string, projectId: number, cycleId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles/${cycleId}`,
  ISSUES:       (slug: string, projectId: number, cycleId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles/${cycleId}/issues`,
  ISSUE:        (slug: string, projectId: number, cycleId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/cycles/${cycleId}/issues/${issueId}`,
  // Reverse-lookup : cycles auxquels une issue est rattachée (sélecteur du sheet - CYC-03b).
  FOR_ISSUE:    (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/cycles`,
} as const;

/**
 * Routes analytics
 * Backend: /api/workspaces/{slug}/analytics
 */
export const ANALYTICS_ROUTES = {
  KPIS:       (slug: string) => `/api/workspaces/${slug}/analytics/kpis`,
  THROUGHPUT: (slug: string) => `/api/workspaces/${slug}/analytics/throughput`,
  BURNDOWN:   (slug: string) => `/api/workspaces/${slug}/analytics/burndown`,
  CAPACITY:   (slug: string) => `/api/workspaces/${slug}/analytics/capacity`,
  INSIGHTS:   (slug: string) => `/api/workspaces/${slug}/analytics/insights`,
  /** Heatmap charge équipe (US-022) : membre × jour, sur N jours */
  WORKLOAD:   (slug: string) => `/api/workspaces/${slug}/analytics/workload`,
  /** Génération de graphe par l'IA (langage naturel → spec rendue depuis les vraies séries) */
  CHART:      (slug: string) => `/api/workspaces/${slug}/analytics/chart`,
  /** Ré-exécution d'une répartition « X par Y » (rafraîchit un graphe épinglé) */
  BREAKDOWN:  (slug: string) => `/api/workspaces/${slug}/analytics/breakdown`,
  /** Graphes épinglés « Custom » (GET liste / POST épingler) */
  SAVED_CHARTS: (slug: string) => `/api/workspaces/${slug}/analytics/charts`,
  SAVED_CHART:  (slug: string, id: number) => `/api/workspaces/${slug}/analytics/charts/${id}`,
} as const;

/**
 * Cartes de dashboard épinglées - par utilisateur et par workspace.
 * Backend: @RequestMapping("/api/workspaces/{slug}/dashboard-cards")
 */
export const DASHBOARD_CARD_ROUTES = {
  /** Liste triée par position (le premier GET bootstrape les 4 cartes par défaut) / POST création */
  LIST:    (slug: string) => `/api/workspaces/${slug}/dashboard-cards`,
  CREATE:  (slug: string) => `/api/workspaces/${slug}/dashboard-cards`,
  UPDATE:  (slug: string, id: number) => `/api/workspaces/${slug}/dashboard-cards/${id}`,
  /** PUT { orderedIds } - réécrit les positions 0..n dans cet ordre */
  REORDER: (slug: string) => `/api/workspaces/${slug}/dashboard-cards/reorder`,
  DELETE:  (slug: string, id: number) => `/api/workspaces/${slug}/dashboard-cards/${id}`,
} as const;

/**
 * Workflows d'analyse IA - async, persistés, temps réel (dock « Workflows IA »).
 * Backend: /api/workspaces/{slug}/analysis & /api/workspaces/{slug}/priorities/{id}
 */
export const ANALYSIS_ROUTES = {
  /** Lancer (POST {projectId, depth}) & lister les workflows du workspace. */
  JOBS:   (slug: string) => `/api/workspaces/${slug}/analysis`,
  JOB:    (slug: string, jobId: number) => `/api/workspaces/${slug}/analysis/${jobId}`,
  /** Répondre à une question du modèle (HITL) → reprend le workflow. */
  ANSWER: (slug: string, jobId: number) => `/api/workspaces/${slug}/analysis/${jobId}/answer`,
  /** Dernier brief persisté d'un projet (situation + risques + priorités actionnables). */
  BRIEF:  (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/brief`,
  /** Actions sur une priorité. */
  PRIORITY:         (slug: string, priorityId: number) => `/api/workspaces/${slug}/priorities/${priorityId}`,
  PRIORITY_ACCEPT:  (slug: string, priorityId: number) => `/api/workspaces/${slug}/priorities/${priorityId}/accept`,
  PRIORITY_PIN:     (slug: string, priorityId: number) => `/api/workspaces/${slug}/priorities/${priorityId}/pin`,
  PRIORITY_DISMISS: (slug: string, priorityId: number) => `/api/workspaces/${slug}/priorities/${priorityId}/dismiss`,
} as const;

/**
 * Route assistant IA (QA2-16)
 * Backend: POST /api/workspaces/{slug}/assistant (variante JSON → ApiResponse<{content}>) ; l'accord d'une action
 * proposée par Cortex : POST /api/workspaces/{slug}/assistant/actions/execute ; défaire ce qu'il a créé (R77) :
 * POST /api/workspaces/{slug}/assistant/actions/undo.
 */
export const ASSISTANT_ROUTES = {
  CHAT: (slug: string) => `/api/workspaces/${slug}/assistant`,
  ACTION_EXECUTE: (slug: string) => `/api/workspaces/${slug}/assistant/actions/execute`,
  ACTION_UNDO: (slug: string) => `/api/workspaces/${slug}/assistant/actions/undo`,
  /** La réponse de la personne à une question de TaskForce (R115) : le geste reprend sur son clic. */
  ACTION_ANSWER: (slug: string) => `/api/workspaces/${slug}/assistant/actions/answer`,
  /** Arrête un tour de Cortex (R134) : le serveur coupe l'appel au modèle. */
  STOP: (slug: string) => `/api/workspaces/${slug}/assistant/stop`,
} as const;

/**
 * Banque d'évaluations de Cortex (R61, séance n°10) : les cas tirés des réponses, leurs rejeux par
 * modèle et leurs notes. Backend: @RequestMapping("/api/workspaces/{slug}/evals").
 */
export const EVAL_ROUTES = {
  BANK: (slug: string) => `/api/workspaces/${slug}/evals`,
  CASE_DRAFT: (slug: string) => `/api/workspaces/${slug}/evals/cases/draft`,
  CASES: (slug: string) => `/api/workspaces/${slug}/evals/cases`,
  CASE: (slug: string, caseId: number) => `/api/workspaces/${slug}/evals/cases/${caseId}`,
  RUNS: (slug: string) => `/api/workspaces/${slug}/evals/runs`,
  RUN: (slug: string, runId: number) => `/api/workspaces/${slug}/evals/runs/${runId}`,
  RUN_CASE: (slug: string, runId: number, caseId: number) =>
    `/api/workspaces/${slug}/evals/runs/${runId}/cases/${caseId}`,
  SETTINGS: (slug: string) => `/api/workspaces/${slug}/evals/settings`,
  /** L'histoire de la banque (R125) : ses rejeux par modèle et par date, l'origine de chaque cas et ses notes. */
  HISTORY: (slug: string) => `/api/workspaces/${slug}/evals/history`,
  /** « Bien » et « pas bien », sous une réponse (R137) ; les critères d'un cas qui les attend. */
  CASE_GOOD: (slug: string) => `/api/workspaces/${slug}/evals/cases/good`,
  CASE_BAD: (slug: string) => `/api/workspaces/${slug}/evals/cases/bad`,
  CASE_CRITERIA: (slug: string, caseId: number) => `/api/workspaces/${slug}/evals/cases/${caseId}/criteria`,
} as const;

/**
 * Les règles de l'entreprise, par couches (R157) : les lire, en écrire une en mots, la vérifier, la retirer, et
 * « What would happen? ». Backend: @RequestMapping("/api/workspaces/{slug}/rules").
 */
export const RULES_ROUTES = {
  RULES: (slug: string) => `/api/workspaces/${slug}/rules`,
  DRAFTS: (slug: string) => `/api/workspaces/${slug}/rules/drafts`,
  RULE: (slug: string, group: string) => `/api/workspaces/${slug}/rules/${encodeURIComponent(group)}`,
  CHECK: (slug: string) => `/api/workspaces/${slug}/rules/check`,
} as const;

/**
 * Les sources de l'espace (ADR-032) : les adresses du web que ses agents lisent sans demander. Tout membre les lit, les
 * propriétaires et administrateurs les tiennent. Backend: @RequestMapping("/api/workspaces/{slug}/sources").
 */
export const SOURCES_ROUTES = {
  SOURCES: (slug: string) => `/api/workspaces/${slug}/sources`,
  SOURCE: (slug: string, id: number) => `/api/workspaces/${slug}/sources/${id}`,
} as const;

/**
 * Les processus (ADR-027) : les workflows par défaut, et les processus d'un projet, leurs versions, leur vérification,
 * l'import et l'export en BPMN 2.0, la publication d'une version. Backend: @RequestMapping("/api/workspaces/{slug}")
 * de ProcessController.
 */
export const PROCESS_ROUTES = {
  DEFAULTS: (slug: string) => `/api/workspaces/${slug}/processes/defaults`,
  DEFAULT_BPMN: (slug: string, key: string) =>
    `/api/workspaces/${slug}/processes/defaults/${encodeURIComponent(key)}/bpmn`,
  /** Les processus du projet (GET) ; publier une version (POST, le modèle). */
  PROCESSES: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/processes`,
  CHECK: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/processes/check`,
  IMPORT: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/processes/import`,
  PROCESS: (slug: string, projectId: number, key: string) =>
    `/api/workspaces/${slug}/projects/${projectId}/processes/${encodeURIComponent(key)}`,
  VERSION: (slug: string, projectId: number, key: string, version: number) =>
    `/api/workspaces/${slug}/projects/${projectId}/processes/${encodeURIComponent(key)}/versions/${version}`,
  VERSION_BPMN: (slug: string, projectId: number, key: string, version: number) =>
    `/api/workspaces/${slug}/projects/${projectId}/processes/${encodeURIComponent(key)}/versions/${version}/bpmn`,
} as const;

/**
 * Où TaskForce range ce qu'il écrit (R156) : la cible de l'espace et celle d'un projet, les documents rangés et leur
 * lien. Backend: @RequestMapping("/api/workspaces/{slug}") de StorageController.
 */
export const STORAGE_ROUTES = {
  WORKSPACE: (slug: string) => `/api/workspaces/${slug}/storage`,
  PROJECT: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/storage`,
  DOCUMENT_LINK: (slug: string, documentId: number) => `/api/workspaces/${slug}/storage/documents/${documentId}/link`,
  GOOGLE_PICKER: (slug: string) => `/api/workspaces/${slug}/storage/google/picker`,
  MICROSOFT_FOLDERS: (slug: string) => `/api/workspaces/${slug}/storage/microsoft/folders`,
} as const;

/**
 * Ce que Cortex peut lire dans un espace (R125), compté et daté, pour le volet « Progress ».
 * Backend: @RequestMapping("/api/workspaces/{slug}/assistant/sources").
 */
export const CORTEX_SOURCE_ROUTES = {
  SOURCES: (slug: string) => `/api/workspaces/${slug}/assistant/sources`,
} as const;

/** Les notes de l'espace (Brain OS) : Ctrl+K les cherche, le volet les lit (R141). */
export const NOTE_ROUTES = {
  SEARCH: (slug: string) => `/api/workspaces/${slug}/brain/search`,
  BY_ID: (slug: string, id: number) => `/api/workspaces/${slug}/brain/nodes/${id}`,
} as const;

/**
 * Consommation IA (tokens) du workspace - mois courant + plafond de l'instance (illimité par défaut).
 * Backend: @RequestMapping("/api/workspaces/{slug}/ai"). État de l'IA de l'instance : GET /api/ai/status.
 */
export const AI_ROUTES = {
  STATUS: "/api/ai/status",
  USAGE: (slug: string) => `/api/workspaces/${slug}/ai/usage`,
  CONVERSATIONS: (slug: string) => `/api/workspaces/${slug}/ai/conversations`,
  CONVERSATION: (slug: string, id: number) => `/api/workspaces/${slug}/ai/conversations/${id}`,
  CONVERSATION_COMPACT: (slug: string, id: number) => `/api/workspaces/${slug}/ai/conversations/${id}/compact`,
  /** Le projet où travaille une conversation (R135), « No project » compris. */
  CONVERSATION_PROJECT: (slug: string, id: number) => `/api/workspaces/${slug}/ai/conversations/${id}/project`,
} as const;

/**
 * Ce que sait faire chaque modèle (R113) : la table de l'instance, une mesure cas par cas, le modèle de Cortex choisi.
 * Backend: @RequestMapping("/api/workspaces/{slug}/ai/models").
 */
/**
 * Le banc des modèles (R131)
 * Backend: /api/workspaces/{slug}/ai/benchmark
 */
export const AI_BENCHMARK_ROUTES = {
  MATRIX: (slug: string) => `/api/workspaces/${slug}/ai/benchmark`,
  DETAIL: (slug: string) => `/api/workspaces/${slug}/ai/benchmark/detail`,
  RUNS: (slug: string) => `/api/workspaces/${slug}/ai/benchmark/runs`,
  RUN_LOAD: (slug: string, runId: number) => `/api/workspaces/${slug}/ai/benchmark/runs/${runId}/load`,
  STOP: (slug: string) => `/api/workspaces/${slug}/ai/benchmark/stop`,
  HISTORY: (slug: string) => `/api/workspaces/${slug}/ai/benchmark/history`,
  RUN_CASE: (slug: string, runId: number, caseKey: string) =>
    `/api/workspaces/${slug}/ai/benchmark/runs/${runId}/cases/${encodeURIComponent(caseKey)}`,
  VERDICT: (slug: string, resultId: number) => `/api/workspaces/${slug}/ai/benchmark/results/${resultId}/verdict`,
  TRIALS: (slug: string) => `/api/workspaces/${slug}/ai/benchmark/trials`,
  TRIAL_LETTER: (slug: string, trialId: number, letter: string) =>
    `/api/workspaces/${slug}/ai/benchmark/trials/${trialId}/letters/${encodeURIComponent(letter)}`,
  TRIAL_CHOICE: (slug: string, trialId: number) => `/api/workspaces/${slug}/ai/benchmark/trials/${trialId}/choice`,
} as const;

export const AI_MODEL_ROUTES = {
  TABLE: (slug: string) => `/api/workspaces/${slug}/ai/models`,
  RUNS: (slug: string) => `/api/workspaces/${slug}/ai/models/runs`,
  RUN_CASE: (slug: string, runId: number, caseKey: string) =>
    `/api/workspaces/${slug}/ai/models/runs/${runId}/cases/${encodeURIComponent(caseKey)}`,
  CHOICE: (slug: string) => `/api/workspaces/${slug}/ai/models/choice`,
} as const;

/**
 * Routes notifications
 * Backend: /api/workspaces/{slug}/notifications
 */
export const NOTIFICATION_ROUTES = {
  LIST:            (slug: string) => `/api/workspaces/${slug}/notifications`,
  MARK_READ:       (slug: string, id: number) => `/api/workspaces/${slug}/notifications/${id}/read`,
  MARK_ALL_READ:   (slug: string) => `/api/workspaces/${slug}/notifications/read-all`,
  ACKNOWLEDGE:     (slug: string, id: number) => `/api/workspaces/${slug}/notifications/${id}/acknowledge`,
  ACKNOWLEDGE_ALL: (slug: string) => `/api/workspaces/${slug}/notifications/acknowledge-all`,
  /** Réglages par événement (portée compte, pas workspace). GET + PUT. */
  PREFERENCES:     "/api/me/notification-preferences",
} as const;

/**
 * Routes profil utilisateur
 * Backend: /api/workspaces/{slug}/profile
 */
export const PROFILE_ROUTES = {
  GET: (slug: string) => `/api/workspaces/${slug}/profile`,
} as const;

/**
 * Routes teams
 * Backend: /api/workspaces/{slug}/teams
 */
export const TEAM_ROUTES = {
  LIST:           (slug: string) => `/api/workspaces/${slug}/teams`,
  CREATE:         (slug: string) => `/api/workspaces/${slug}/teams`,
  BY_ID:          (slug: string, teamId: number) => `/api/workspaces/${slug}/teams/${teamId}`,
  UPDATE:         (slug: string, teamId: number) => `/api/workspaces/${slug}/teams/${teamId}`,
  DELETE:         (slug: string, teamId: number) => `/api/workspaces/${slug}/teams/${teamId}`,
  MEMBERS:        (slug: string, teamId: number) => `/api/workspaces/${slug}/teams/${teamId}/members`,
  ADD_MEMBER:     (slug: string, teamId: number) => `/api/workspaces/${slug}/teams/${teamId}/members`,
  REMOVE_MEMBER:  (slug: string, teamId: number, userId: number) => `/api/workspaces/${slug}/teams/${teamId}/members/${userId}`,
} as const;

/**
 * Routes intégrations (GitHub / Slack / Webhooks)
 * Backend: IntegrationController + WebhookController
 */
export const INTEGRATION_ROUTES = {
  GITHUB_STATUS:     (slug: string) => `/api/workspaces/${slug}/integrations/github/status`,
  GITHUB_REPOS:      (slug: string) => `/api/workspaces/${slug}/integrations/github/repos`,
  GITHUB_ISSUES:     (slug: string, repo: string) => `/api/workspaces/${slug}/integrations/github/issues?repo=${encodeURIComponent(repo)}`,
  /** Ingestion Brain OS : issues + PR d'un depot -> nodes de connaissance */
  GITHUB_SYNC:       (slug: string, repo: string) => `/api/workspaces/${slug}/integrations/github/sync?repo=${encodeURIComponent(repo)}`,
  /** Appel Axios qui renvoie l'URL d'autorisation : relative, comme les autres (base du client HTTP). */
  GITHUB_CONNECT:    (slug: string) => `/api/workspaces/${slug}/integrations/github/connect`,
  GITHUB_DISCONNECT: (slug: string) => `/api/workspaces/${slug}/integrations/github`,
  GITHUB_LINKS:      (slug: string, issueId: number) => `/api/workspaces/${slug}/integrations/github/issues/${issueId}/links`,
  GITHUB_LINK:       (slug: string, linkId: number) => `/api/workspaces/${slug}/integrations/github/links/${linkId}`,
  SLACK_STATUS:      (slug: string) => `/api/workspaces/${slug}/integrations/slack/status`,
  SLACK_CONNECT:     (slug: string) => `/api/workspaces/${slug}/integrations/slack/connect`,
  SLACK_DISCONNECT:  (slug: string) => `/api/workspaces/${slug}/integrations/slack`,
  SLACK_CHANNELS:    (slug: string) => `/api/workspaces/${slug}/integrations/slack/channels`,
  SLACK_CHANNEL:     (slug: string, channelId: number) => `/api/workspaces/${slug}/integrations/slack/channels/${channelId}`,
  /** Ingestion Brain OS : historique d'un canal -> nodes de connaissance */
  SLACK_SYNC:        (slug: string, channel: string) => `/api/workspaces/${slug}/integrations/slack/sync?channel=${encodeURIComponent(channel)}`,
  WEBHOOKS:          (slug: string) => `/api/workspaces/${slug}/webhooks`,
  WEBHOOK:           (slug: string, id: number) => `/api/workspaces/${slug}/webhooks/${id}`,
  /** Nouveau secret de signature (montré une fois) */
  WEBHOOK_SECRET:    (slug: string, id: number) => `/api/workspaces/${slug}/webhooks/${id}/secret`,
  /** Envoi immédiat de l'événement de test « ping » */
  WEBHOOK_TEST:      (slug: string, id: number) => `/api/workspaces/${slug}/webhooks/${id}/test`,
  /** 20 derniers envois d'un webhook */
  WEBHOOK_DELIVERIES:(slug: string, id: number) => `/api/workspaces/${slug}/webhooks/${id}/deliveries`,
  /** Catalogue : intégrations natives, préréglages MCP, serveurs MCP du workspace, avec leur statut */
  CATALOG:           (slug: string) => `/api/workspaces/${slug}/integrations/catalog`,
  /** Serveurs MCP externes du workspace (GET statut · POST connect · DELETE par clé) → outils live dans Cortex */
  MCP_SERVERS:       (slug: string) => `/api/workspaces/${slug}/mcp/servers`,
  MCP_SERVER:        (slug: string, key: string) => `/api/workspaces/${slug}/mcp/servers/${key}`,
  /** Outils riches (schéma d'arguments) d'un serveur MCP connecté (TF-MCP-06) → console d'actions */
  MCP_SERVER_TOOLS:  (slug: string, key: string) => `/api/workspaces/${slug}/mcp/servers/${key}/tools`,
  /** Exécute un outil MCP externe directement (TF-MCP-06), hors Cortex */
  MCP_ACTION_EXECUTE:(slug: string) => `/api/workspaces/${slug}/mcp/actions/execute`,
  /** OAuth 1-clic (TF-MCP-02) : démarre le flux, renvoie l'URL d'autorisation */
  MCP_OAUTH_START:   (slug: string, key: string) => `/api/workspaces/${slug}/mcp/servers/${key}/oauth/start`,
  /** Le retour du navigateur a gardé le code : l'app, connectée, finit la connexion de la personne qui l'a lancée */
  MCP_OAUTH_COMPLETE: "/api/mcp/oauth/complete",
  /** Import d'un projet externe (TF-MCP-04) : issues d'un connecteur MCP → projet natif */
  MCP_IMPORT:        (slug: string) => `/api/workspaces/${slug}/mcp/import`,
  /** Le geste « Connect » d'un outil (TF-J2-12) : le serveur choisit le chemin et dit la suite */
  MCP_CONNECT:       (slug: string, key: string) => `/api/workspaces/${slug}/mcp/servers/${key}/connect`,
  /** Redonner l'accord aux outils qui ont changé depuis la connexion (R158) */
  MCP_TOOLS_APPROVE: (slug: string, key: string) => `/api/workspaces/${slug}/mcp/servers/${key}/tools/approve`,
  /** Les applications d'entreprise (chemin C) : lister, enregistrer, retirer */
  MCP_APPS:          (slug: string) => `/api/workspaces/${slug}/mcp/apps`,
  MCP_APP:           (slug: string, key: string) => `/api/workspaces/${slug}/mcp/apps/${key}`,
  /** Plane (connecteur clé API → ingestion Brain OS) */
  PLANE_STATUS:      (slug: string) => `/api/workspaces/${slug}/integrations/plane/status`,
  PLANE_CONNECT:     (slug: string) => `/api/workspaces/${slug}/integrations/plane/connect`,
  PLANE_PROJECTS:    (slug: string) => `/api/workspaces/${slug}/integrations/plane/projects`,
  PLANE_SYNC:        (slug: string, project: string) => `/api/workspaces/${slug}/integrations/plane/sync?project=${encodeURIComponent(project)}`,
  PLANE_DISCONNECT:  (slug: string) => `/api/workspaces/${slug}/integrations/plane`,
} as const;

/** Routes RGPD - droits des personnes (CERT-C11). */
export const GDPR_ROUTES = {
  EXPORT:  () => `/api/gdpr/export`,
  ACCOUNT: () => `/api/gdpr/account`,
  ACCOUNT_RESTORE: () => `/api/gdpr/account/restore`,
} as const;

/**
 * Routes pièces jointes (attachments d'issue)
 * Backend: /api/workspaces/{slug}/projects/{projectId}/issues/{issueId}/attachments
 */
export const ATTACHMENT_ROUTES = {
  LIST:   (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/attachments`,
  UPLOAD: (slug: string, projectId: number, issueId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/attachments`,
  DELETE: (slug: string, projectId: number, issueId: number, attachmentId: number) => `/api/workspaces/${slug}/projects/${projectId}/issues/${issueId}/attachments/${attachmentId}`,
  /** Le nombre de pièces jointes de chaque issue du projet, en une lecture (le workflow, séance n°25, W1). */
  COUNTS: (slug: string, projectId: number) => `/api/workspaces/${slug}/projects/${projectId}/attachments/counts`,
} as const;

/**
 * Routes roadmap (issues planifiées)
 * Backend: /api/workspaces/{slug}/roadmap
 */
export const ROADMAP_ROUTES = {
  SCHEDULED: (slug: string) => `/api/workspaces/${slug}/roadmap`,
} as const;

/**
 * Toutes les routes groupées (export par défaut)
 */
export const API_ROUTES = {
  AUTH: AUTH_ROUTES,
  USER: USER_ROUTES,
  WORKSPACE: WORKSPACE_ROUTES,
  ANALYTICS: ANALYTICS_ROUTES,
} as const;

export default API_ROUTES;
