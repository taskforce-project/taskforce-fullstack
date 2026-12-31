import type { RunnerConfig } from "./config.js";
import type { Facts } from "./harness/engine/rules-engine.js";
import type { ProvidedSource } from "./harness/verifier/sources.js";
import { cut } from "./text.js";

/**
 * Ce que TaskForce garde d'un fait jugé : 4 000 unités (`RunnerEventsRequest`, `RunnerApprovalRequest`). Au-delà, le fait
 * part coupé, d'une coupe marquée (R159, L4), plutôt que de faire refuser tout le lot : un lot refusé laisse un trou, et
 * un agent qui le voudrait en ferait autant de trous que de commandes trop longues (R159, second tour, N2). Les règles,
 * elles, ont jugé le fait entier : un fait coupé ne se rejuge pas, et le vérificateur le dit.
 */
export const MAX_FACT = 4000;

/** Les faits tels qu'ils partent à TaskForce : chaque valeur au plus {@link MAX_FACT} unités. */
export function reportedFacts(facts: readonly Facts[]): Facts[] {
  return facts.map((part) => Object.fromEntries(Object.entries(part)
    .map(([key, value]) => [key, typeof value === "string" ? cut(value, MAX_FACT) : value])) as Facts);
}

/** Tâche remise par `POST /delivery/runner/claim` (miroir de `RunnerClaimResponse` côté backend). */
export interface Claim {
  runId: number;
  issueId: number;
  issueKey: string;
  title: string;
  description: string | null;
  projectId: number;
  projectName: string;
  workspaceSlug: string;
  repoFullName: string | null;
  model: string | null;
  sessionExpiresAt: string;
  /** Paquet de règles de la mission (contracts/), vérifié par son empreinte avant de lancer l'agent. */
  rules?: unknown;
  /** Commande de test du projet, lancée par le runner après l'agent (S1, R32) ; absente : aucun test lancé. */
  testCommand?: string | null;
  /** Une reprise : la personne a commenté des lignes, l'agent repart sur la même branche (R139). */
  followUp?: FollowUp | null;
  /**
   * Les sources fournies de la mission (ADR-032) : les adresses de la tâche, et les sources de l'espace. Leur présence dit
   * aussi que TaskForce garde ce que l'agent lit sur le web : un serveur plus ancien ne les donne pas, et ne recevra pas
   * l'événement de lecture, qui lui ferait refuser tout son lot.
   */
  sources?: ProvidedSource[];
  /**
   * L'outil de l'entreprise d'où l'issue a été importée, ou null pour une issue écrite dans TaskForce. Son texte a été
   * écrit par n'importe qui dans cet outil : la mission part avec un contenu du dehors en main (R158 ; R159 de #570, B2).
   * Un serveur plus ancien ne le dit pas.
   */
  importedFrom?: string | null;
  /**
   * Un agent a écrit le texte de la tâche par TaskForce, par son serveur MCP ou la session déléguée d'une mission : comme
   * celui d'une issue importée, un contenu du dehors, que la mission a en main dès son début (ADR-032). Un serveur plus
   * ancien ne le dit pas.
   */
  writtenByAgent?: boolean;
  /**
   * Un agent a écrit un commentaire de la tâche par TaskForce : la mission lit le fil avec la tâche (get_issue, que son
   * brief lui fait lire d'abord), un contenu du dehors qu'elle a en main dès son début (ADR-032). Un serveur plus ancien ne
   * le dit pas.
   */
  commentByAgent?: boolean;
  /**
   * Un modèle a rédigé le texte de la tâche depuis des titres seuls dont l'un venait du dehors, et une personne l'a
   * approuvé (ADR-032) : la mission part avec l'état léger. Un serveur plus ancien ne le dit pas.
   */
  textFromTitles?: boolean;
  /**
   * Le nom du projet vient du dehors : un agent l'a écrit, ou un import l'a apporté (ADR-032). Le brief le cite, et la
   * mission part avec l'état léger. Un serveur plus ancien ne le dit pas, ni rien de l'origine des textes qu'il rend.
   */
  projectNameMarked?: boolean;
  /**
   * Le serveur garde le résultat d'une commande sortie de la copie (`output`) : le runner le lui envoie. Un serveur plus
   * ancien ne le dit pas, et refuserait le lot : la mission compte alors la commande dès qu'elle part.
   */
  keepsCommandOutputs?: boolean;
  /**
   * Le serveur garde l'arbre du travail (contracts/README.md, « The work tree ») : le runner dit alors de quel appel et de quel
   * sous-agent vient chaque événement. Un serveur plus ancien ne le dit pas, et refuserait le lot : rien n'en part.
   */
  keepsWorkTree?: boolean;
}

/**
 * La place d'un événement dans l'arbre du travail (miroir de `RunnerEventsRequest.Work`) : le numéro de son appel d'outil dans
 * la mission, celui de son sous-agent dans l'ordre des lancements (absent : l'agent principal), et le temps que l'outil a
 * pris, tel que Claude Code le donne.
 */
export interface WorkPlace {
  call?: number;
  agent?: number;
  durationMs?: number;
  /** La place de l'événement n'a pas pu se dire, et rien d'autre ne l'accompagne : ce n'est pas l'agent principal, c'est inconnu. */
  unplaced?: true;
  /** `agent-started` : qui lance ce sous-agent, comment l'agent l'a nommé, et ce qu'il a demandé pour lui. */
  started?: {
    parent?: number; name?: string; type?: string; modelAsked?: string; background?: boolean;
    /** Le runner a vu ce sous-agent agir, jamais son lancement : qui l'a lancé, et pourquoi, ne se sait pas. */
    unseen?: true;
  };
  /** `agent-ended` : comment il a fini, tel que Claude Code le dit. */
  ended?: {
    status: "completed" | "failed" | "stopped"; durationMs?: number; actions?: number;
    tokens?: Tokens; tokensFrom?: "transcript" | "stream"; models?: string[]; compactions?: number;
  };
}

/** Des jetons, tels que Claude Code les compte ; `output` absent quand il ne le donne pas, jamais zéro. */
export interface Tokens {
  input: number;
  output?: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Ce que la mission a consommé, tel que Claude Code l'annonce (miroir de `RunnerResultRequest.Usage`) : ce n'est ni une mesure
 * de TaskForce, ni une facture. `main` : l'agent principal seul ; `models` : tout, sous-agents compris.
 */
export interface MissionUsage {
  turns?: number;
  /** Le temps que Claude Code a tourné, à l'horloge du runner. */
  durationMs?: number;
  main?: Tokens;
  models?: Array<{ model: string; input: number; output: number; cacheRead: number; cacheWrite: number; apiPriceMicroUsd?: number }>;
  /** Ce que ces jetons coûteraient au prix de l'API, en millionièmes de dollar. */
  apiPriceMicroUsd?: number;
  /** La session reprise recompte aussi la mission d'avant, et Claude Code ne dit pas la part de celle-ci. */
  includesEarlier?: true;
  /** TaskForce a refusé ces nombres : le résultat est parti sans eux, et le dossier dit qu'ils manquent. */
  unread?: true;
}

/**
 * Ce que le dossier garde d'une lecture du web (ADR-032), à son résultat : ce qui est parti (l'adresse ou la requête,
 * entière), l'empreinte de ce que l'agent a reçu, et ce que l'outil en dit.
 */
export interface ReadRecord {
  action: "web.fetch" | "web.search";
  /** Une page : l'adresse que l'agent a écrite. */
  url?: string;
  /** Une recherche : sa requête. */
  query?: string;
  /** Une page : fournie par une personne, ou trouvée par l'agent ; absent quand TaskForce n'a pas donné de sources. */
  source?: "provided" | "found";
  /** L'outil a rendu un résultat, et non une erreur. */
  ok: boolean;
  /** Ce que Claude Code dit de la page : le statut HTTP, son texte, le type du contenu, sa longueur en caractères. */
  status?: number;
  statusText?: string;
  contentType?: string;
  pageChars?: number;
  /** La taille de la page en octets, quand Claude Code la donne. */
  bytes?: number;
  /** L'adresse réellement lue, quand elle n'est pas celle que l'agent a écrite (une redirection, http passé en https). */
  finalUrl?: string;
  durationMs?: number;
  /** Une recherche : les adresses qu'elle a trouvées, 20 au plus. */
  results?: string[];
  /** Ce que l'agent a reçu : l'empreinte, en caractères et en octets, du résultat tel que sa session le garde. */
  received: { sha256: string; chars: number; bytes: number };
  /** Quand le résultat est arrivé, à l'horloge du poste. */
  at: string;
}

/** Un commentaire de la personne sur une ligne du diff. */
export interface FollowUpComment {
  path: string;
  line: number;
  /** `new` : la ligne de la version de l'agent ; `old` : une ligne qu'il a retirée. */
  side: "new" | "old";
  text: string;
}

/** Ce qu'une reprise emporte de la mission d'avant : sa branche, sa base, sa session, et les commentaires. */
export interface FollowUp {
  parentRunId: number;
  /** Le run qui a créé le dossier de travail : Claude Code range ses sessions par dossier. */
  worktreeRun: number;
  branch: string;
  base: string;
  /** La session de Claude Code à reprendre ; absente, l'agent repart du brief. */
  sessionId?: string | null;
  /** La pull request déjà ouverte : la reprise la met à jour au lieu d'en ouvrir une autre. */
  pullRequestUrl?: string | null;
  comments: FollowUpComment[];
  /**
   * Le contenu du dehors que la reprise a déjà en main, comme son dossier le dit (`mission.started.outside`) : `session`,
   * la conversation de la mission d'avant, qu'elle reprend ; `web`, une lecture du web d'une mission de sa chaîne ;
   * `taskforce`, un texte du dehors qu'une mission de sa chaîne a lu en entier par TaskForce. Toute raison compte. Un serveur
   * d'avant ne le donne pas (R159 de #570, B3).
   */
  outside?: string[] | null;
}

/** Un fichier de la mission (miroir de `RunnerChangesRequest.File` côté backend). */
export interface RunnerFileChange {
  path: string;
  status: "added" | "modified" | "deleted" | "written";
  /** null pour un binaire. */
  added: number | null;
  removed: number | null;
  binary: boolean;
  /** Le texte est coupé, ou n'a pas pu partir : le compte reste vrai, l'écran le dit. */
  truncated: boolean;
  /** Un fichier qui peut porter un secret : son texte ne quitte jamais le poste. */
  withheld: boolean;
  /** L'empreinte de ce qui a changé : même empreinte, TaskForce garde le texte déjà reçu. */
  revision: string;
  /** Le patch (dépôt) ou le contenu (dossier jetable) ; absent quand il n'a pas changé. */
  body?: string | null;
  /**
   * L'empreinte du contenu du fichier tel qu'il reste (`sha256:`) : une écriture jugée par les règles porte la même
   * quand c'est elle qui l'a écrit (TF-J2-7). Absente d'un fichier supprimé ou sensible.
   */
  sha256?: string;
}

/** Ce que la mission a changé, relevé par le runner (miroir de `RunnerChangesRequest` côté backend). */
export interface RunnerChanges {
  mode: "repo" | "scratch";
  base?: string;
  files: RunnerFileChange[];
  /** Les fichiers au-delà du plafond, comptés dans les totaux. */
  more: number;
  added: number;
  removed: number;
  /** L'état final de la mission : il entre au dossier de preuve. */
  final: boolean;
}

/** Un ordre de TaskForce pour ce poste (R139, R140). */
export interface RunnerCommand {
  commandId: number;
  runId: number;
  kind: "REVERT_FILE" | "CORRECTION";
  /** `REVERT_FILE` : le fichier à remettre comme avant, et de quoi retrouver la branche. */
  path?: string | null;
  branch?: string | null;
  base?: string | null;
  worktreeRun?: number | null;
  repoFullName?: string | null;
  rules?: unknown;
  /** `CORRECTION` : ce que la personne a tapé. */
  text?: string | null;
}

/** Ce que les règles ont dit d'un geste du runner, pour le dossier de preuve. */
export interface CommandTrace {
  action: string;
  effect: "allow" | "ask" | "deny";
  rule?: string;
}

export interface CommandResult {
  ok: boolean;
  /** Ce qui s'est passé, en mots ; montré à la personne quand le geste échoue. */
  message: string;
  /** La branche n'existe plus sur ce poste ni sur GitHub : l'action disparaît, et l'écran dit pourquoi. */
  gone?: boolean;
  commit?: string;
  commits?: number;
  pushed?: boolean;
  trace?: CommandTrace[];
  changes?: RunnerChanges;
  /** Le détail technique d'un échec : pour le dossier de preuve, jamais pour l'écran (R133). */
  detail?: string;
}

export interface RunResult {
  status: "DONE" | "FAILED";
  summary?: string;
  resultUrl?: string;
  error?: string;
  /** Une règle a refusé la mission au départ : ce n'est pas une panne (R38). */
  refused?: boolean;
  /** La branche de l'agent et ses commits, pour la carte de résultat (R78). */
  branch?: string;
  commits?: number;
  /** La session de Claude Code, pour qu'une reprise la continue (R139). */
  agentSession?: string;
  /** Les tests du projet tels que le runner les a lancés (R32) : jamais ce que l'agent en dit. */
  tests?: {
    command: string;
    ran: boolean;
    passed: boolean;
    passedCount?: number;
    total?: number;
  };
  /** Combien d'événements le runner a numérotés pour ce run : TaskForce marque ceux qui ne sont pas arrivés (TF-J2-7). */
  events?: number;
  /** La session brute de l'agent, gardée sur ce poste : le dossier la référence par son empreinte (R212). */
  session?: { id?: string; sha256: string; bytes: number };
  /** Le dernier commit de la branche de l'agent. */
  head?: string;
  /** Ce que la mission a consommé, tel que Claude Code l'annonce ; absent quand il ne l'a pas dit. */
  usage?: MissionUsage;
}

/** L'écriture d'un fichier jugée par les règles : le chemin, et l'empreinte de ce que le fichier contiendra. */
export interface WrittenFile {
  path: string;
  sha256?: string;
  bytes?: number;
}

/** Événement de la chronologie d'un run (miroir de `RunnerEventsRequest` côté backend). */
export interface RunnerEvent {
  kind: string;
  tool?: string;
  text: string;
  /** `decision` : l'effet de la règle ; `exit` : `allow` si la sortie est faite, `deny` sinon. */
  effect?: "allow" | "ask" | "deny";
  /** `decision` : la règle qui l'a donnée, absente quand aucune ne s'applique. */
  rule?: string;
  /** Le numéro de l'événement pour ce run : 1, 2, 3... Un numéro qui manque chez TaskForce dit un lot perdu. */
  n?: number;
  /** `decision` : les faits que les règles ont jugés, pour qu'un tiers rejuge l'action avec le paquet exporté. */
  facts?: Facts[];
  /** `decision` : l'empreinte de l'entrée de l'outil, l'action exacte. */
  input?: string;
  /** `decision` sur une écriture : ce que le fichier contiendra. */
  written?: WrittenFile;
  /** `read` : ce que le dossier garde d'une lecture du web, à son résultat (ADR-032). */
  read?: ReadRecord;
  /** La place de l'événement dans l'arbre du travail ; absente pour un serveur qui ne le garde pas. */
  work?: WorkPlace;
  /** `brief` : le texte entier remis à l'agent. */
  body?: string;
  /** `agent` : ce que l'agent dit de lui-même au démarrage. */
  /**
   * `agent` : l'agent réellement lancé. `model` : le modèle servi quand les réponses l'ont dit, sinon celui de la
   * configuration (`configured`) ; `served` : chaque modèle que les réponses ont nommé ; `provider` : lu dans
   * l'environnement de l'agent (R159, L5).
   */
  agent?: {
    version?: string; model?: string; configured?: string; served?: string[]; session?: string; provider?: string;
    /** D'où vient `provider` : `launch-configuration`, l'environnement et les réglages que Claude Code lit au lancement (L-c). */
    providerFrom?: string;
    /** Ce que le runner ne lit pas pour `provider` : le registre ou le profil géré du système, les réglages du serveur (c-a). */
    providerUnread?: string[];
    /** La version de la règle par laquelle le runner compte ce que les outils de l'agent rapportent du dehors (`OUTSIDE_RULE`). */
    outsideRule?: number;
    /** La version de la règle de l'arbre du travail : sans elle, une action sans sous-agent ne dit pas qui l'a faite. */
    treeRule?: number;
  };
  /** `test` : ce que le runner a lancé, ce qu'il en a lu, et l'empreinte de la sortie entière gardée sur ce poste. */
  test?: {
    command: string; ran: boolean; passed: boolean; passedCount?: number; total?: number; output?: string; outputBytes?: number;
    /** Faux : le projet n'a pas de commande de test, rien n'a tourné. */
    configured?: boolean;
    /**
     * Les fichiers de la branche qui disent comment les tests tournent (scripts, configuration), ou que la commande
     * nomme : le résultat ne dit alors que ce que donne la version des tests de l'agent (R159, M5).
     */
    definitionChanged?: string[];
    /**
     * Ceux que le runner a trouvés dans le dépôt, changés ou non : la liste qu'il a regardée, qui ne prouve pas que les
     * tests sont les mêmes (R159, second tour, L-b).
     */
    definitions?: string[];
    /** Demandés dans cette mission et acceptés : le oui s'est gardé sur ce poste, pour cette commande et ce dépôt, ou non. */
    kept?: boolean;
    /**
     * Lancés sous un oui gardé plus tôt sur ce poste : la clé de la tâche, la mission et la date de ce oui, vide quand le
     * poste ne les garde pas. Jamais un titre ni un résumé.
     */
    allowedEarlier?: { run?: number; issue?: string; at?: string };
  };
}

/** Qui pose une demande : l'agent, ou le runner lui-même (sortie, tests du projet, départ d'une mission). */
export type AskedBy = "agent" | "runner";

/** Demande de validation d'une action de l'agent, décidée dans TaskForce par la personne qui a délégué. */
export interface Approval {
  approvalId: number;
  status: "PENDING" | "ALLOWED" | "DENIED" | "EXPIRED";
  expiresAt: string;
  /** Portée d'un accord : `ONCE`, ou `MISSION` pour le reste de la mission (R46) ; absente tant qu'on n'a pas répondu. */
  scope?: "ONCE" | "MISSION" | null;
  /**
   * Ce que la demande a gardé du texte de l'action, en unités UTF-16 (R159 de #567, M3) ; absent d'un serveur plus ancien.
   */
  summaryLength?: number | null;
  /** Le runner l'a refusée lui-même : TaskForce n'a gardé qu'une partie de l'action, la personne ne l'aurait pas lue entière. */
  cut?: boolean;
  /**
   * Ce que la personne a choisi pour une poussée qui couvre la pull request (B2) : la poussée et la pull request, ou la
   * poussée seule. Absent d'un serveur plus ancien, qui ne connaît pas l'accord unique : la pull request se demande à part.
   */
  choice?: "PUSH_AND_OPEN" | "PUSH_ONLY" | null;
}

/**
 * La pull request qu'une poussée couvre (B2), telle qu'elle partira : la personne l'accorde avec la poussée. Le titre et
 * le corps sont inertes (pr-text.ts) ; le commit, la base et le dépôt sont ce que le runner déclare ; ses commits, chacun
 * avec son message entier, inerte aussi, que la pull request montre.
 */
export interface Delivery {
  title: string;
  body: string;
  /** Le commit poussé, que la pull request doit avoir pour tête. */
  head: string;
  base: string;
  repo: string;
  /** Les commits de la pull request, du plus ancien au plus récent. */
  commits: DeliveryCommit[];
  /** Combien de fichiers la branche change : la carte le dit en tête, avec les commits, la base et le dépôt. */
  files?: number;
  /** Le runner n'a pas pu les compter : la carte le dit, plutôt que de se taire. */
  filesUnknown?: true;
}

/** Un commit de la pull request : son SHA et son message entier. */
export interface DeliveryCommit {
  sha: string;
  message: string;
}

/** Ce que les règles ont jugé d'une action demandée, pour que TaskForce la dise en mots (R78, séance n°13). */
export interface Ruling {
  /** L'action jugée : `web.search`, `shell`, `git.push`... */
  action?: string;
  /** La règle qui demande, et sa raison telle qu'elle s'écrit pour la personne. */
  rule?: string;
  reason?: string;
  /**
   * Les faits jugés, un jeu par morceau de l'appel : TaskForce rejuge l'action avec les mêmes règles, pour savoir qui
   * peut accorder ce qu'une règle de l'entreprise demande (R98), et refuser ce que le socle refuse.
   */
  facts?: Facts[];
  /** L'empreinte de l'entrée de l'outil : l'action exacte que la personne accorde (TF-J2-7). */
  input?: string;
  /** Pour une écriture de fichier : ce que le fichier contiendra si la personne accorde. */
  written?: WrittenFile;
  /** Ce que la poussée couvre aussi, quand la personne choisit « Push and open the pull request » : `["pr.open"]` (B2). */
  covers?: string[];
  /** La pull request que l'accord couvre, ou que la demande ouvre sous un accord. */
  delivery?: Delivery;
  /** L'accord de la poussée qui couvre cette pull request : le serveur le vérifie et répond sans carte (B2). */
  coveredBy?: number;
  /**
   * Une poussée qu'une pull request suivra, dont les commits ne tiennent pas sur une carte : combien partent. La poussée se
   * demande seule, et la carte dit pourquoi ; un serveur d'avant l'ignore.
   */
  unshownCommits?: number;
  /** La place de l'action dans l'arbre du travail : son appel, son sous-agent ; absente pour une demande du runner. */
  work?: WorkPlace;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Marge avant expiration en dessous de laquelle on redemande un jeton. */
const TOKEN_MARGIN_MS = 60_000;

/**
 * Client des endpoints machine de TaskForce. Le jeton vient du backend (`/auth/runner/token`), qui relaie
 * l'échange `client_credentials` vers Keycloak : le runner ne parle jamais à Keycloak directement, et ne
 * connaît qu'une URL.
 */
export class TaskforceApi {
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(private readonly config: Pick<RunnerConfig, "apiUrl" | "clientId" | "clientSecret">) {}

  /** Jeton machine valide ; `fresh` force un jeton neuf (durée de vie entière, pour la session de l'agent). */
  async token(fresh = false): Promise<{ token: string; expiresAt: number }> {
    if (!fresh && this.cached && this.cached.expiresAt - Date.now() > TOKEN_MARGIN_MS) return this.cached;
    const body = await this.send<{ accessToken: string; expiresIn: number }>("POST", "/auth/runner/token", {
      clientId: this.config.clientId,
      clientSecret: this.config.clientSecret,
    }, false);
    if (!body?.accessToken) throw new Error("The token response has no token");
    this.cached = { token: body.accessToken, expiresAt: Date.now() + body.expiresIn * 1000 };
    return this.cached;
  }

  /**
   * Réclame une tâche, en disant si l'agent peut partir sur ce poste. Avec un problème connu, TaskForce ne remet rien et
   * ne propose plus l'agent, avec la cause (R37) ; un serveur plus ancien ignore ce corps.
   */
  claim(agentProblem: string | null = null): Promise<Claim | null> {
    return this.send<Claim | null>("POST", "/delivery/runner/claim",
      { agentReady: agentProblem === null, agentProblem: agentProblem ?? undefined });
  }

  async heartbeat(runId: number): Promise<void> {
    await this.send("POST", `/delivery/runner/runs/${runId}/heartbeat`);
  }

  async result(runId: number, result: RunResult): Promise<void> {
    const path = `/delivery/runner/runs/${runId}/result`;
    try {
      await this.send("POST", path, result);
    } catch (e) {
      // Une consommation que TaskForce refuse ne fait pas perdre le résultat : il repart sans elle, et le dit.
      if (!result.usage || !(e instanceof ApiError) || e.status !== 400) throw e;
      await this.send("POST", path, { ...result, usage: { unread: true } });
    }
  }

  /**
   * Ajoute des événements à la chronologie du run (suivi en direct dans l'app). La réponse dit quand le dossier a atteint
   * son plafond : TaskForce arrête alors la mission, et le runner avec elle (R159 de #551, troisième tour, c-c).
   */
  async events(runId: number, events: RunnerEvent[]): Promise<{ stop: boolean }> {
    const saved = await this.send<{ stop?: unknown } | null>("POST", `/delivery/runner/runs/${runId}/events`,
      { events: events.map((event) => (event.facts ? { ...event, facts: reportedFacts(event.facts) } : event)) });
    return { stop: saved?.stop === true };
  }

  /**
   * Ouvre une demande de validation : la personne qui a délégué autorise ou refuse dans l'app. `askedBy` dit qui
   * demande, l'agent ou le runner lui-même (décision J4).
   */
  requestApproval(runId: number, tool: string, summary: string, askedBy: AskedBy = "agent", ruling: Ruling = {}): Promise<Approval> {
    return this.send<Approval>("POST", `/delivery/runner/runs/${runId}/approvals`,
      { tool, summary, askedBy, ...ruling, ...(ruling.facts ? { facts: reportedFacts(ruling.facts) } : {}) });
  }

  approvalStatus(runId: number, approvalId: number): Promise<Approval> {
    return this.send<Approval>("GET", `/delivery/runner/runs/${runId}/approvals/${approvalId}`);
  }

  /** Ce que la mission a changé jusqu'ici (R139). */
  async changes(runId: number, changes: RunnerChanges): Promise<void> {
    await this.send("POST", `/delivery/runner/runs/${runId}/changes`, changes);
  }

  /** Les ordres en attente pour ce poste (remettre un fichier, une correction). */
  async commands(): Promise<RunnerCommand[]> {
    return (await this.send<RunnerCommand[] | null>("POST", "/delivery/runner/commands")) ?? [];
  }

  async commandResult(commandId: number, result: CommandResult): Promise<void> {
    await this.send("POST", `/delivery/runner/commands/${commandId}/result`, result);
  }

  private async send<T>(method: "GET" | "POST", path: string, body?: unknown, authenticated = true): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (authenticated) headers.Authorization = `Bearer ${(await this.token()).token}`;

    const res = await fetch(`${this.config.apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let json: { data?: T; message?: string } | null = null;
    try {
      json = text ? (JSON.parse(text) as { data?: T; message?: string }) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      if (res.status === 401) this.cached = null; // jeton expiré ou révoqué : le prochain appel en redemande un
      throw new ApiError(res.status, json?.message ?? `HTTP ${res.status}`);
    }
    return (json?.data ?? null) as T;
  }
}
