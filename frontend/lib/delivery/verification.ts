import type { MissionEvidence, MissionEvidenceEvent } from "@/lib/api/delivery-service"
import {
  EMAIL as SHARED_EMAIL, endMissing, endUnder, FORMAT_2, leadsTo, legacyForm, legacyPerson, originCheck, pullRequestOf, sealedPart, witnessHead,
  witnessHeadless, witnessHeads, type HeadAt, type OutsideRead,
} from "@/lib/evidence/verifier/dossier"
import { providedBy, type ProvidedSource } from "@/lib/evidence/verifier/sources"
import { parseServerDate } from "@/lib/utils/server-date"

import type { RecordCheck } from "./verification-check"

/**
 * La page de vérification d'une mission (R212, séance n°30), assemblée par du code depuis son dossier exporté
 * (`taskforce-evidence/1` ou `/2`), et depuis lui seul : jamais par l'agent, jamais à la main. Huit rubriques : la demande,
 * ce que l'agent a lu sur le web (ADR-032), ce qui a changé, la classe, les vérifications, ce qui n'a pas été vérifié, les
 * décisions, le modèle ; puis ce que vaut le
 * dossier lui-même, tel que la page l'a vérifié (`RecordCheck`). Une rubrique que le dossier ne sait pas remplir le dit.
 * Le seul texte de l'agent montré comme tel est son résumé ; ses autres mots (des noms de fichiers, une commande, une
 * erreur) se citent, marqués. Rien ici ne dit qu'un changement est conforme à quoi que ce soit (R187).
 */

/**
 * Une personne telle que le dossier la nomme : par son nom ou son courriel, gardés à côté de la chaîne ; effacés avec son
 * compte, et le dossier dit quand (`on`, la note de la purge, R210) ; changés depuis, son nom ou son courriel ne tenant
 * plus leur empreinte ; ou pas du tout. Une personne effacée ou changée a son numéro dans le dossier (`n`, à partir de 1,
 * dans l'ordre où le dossier la présente) : deux personnes restent deux (R161 N6, R159 x-a du troisième tour de #552).
 */
export type Who =
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "erased"; readonly n: number; readonly on?: string }
  | { readonly kind: "changed"; readonly n: number }
  | { readonly kind: "unnamed" }
  /**
   * Le repère `workspace-owner` du paquet par défaut, que le serveur garde quand l'espace n'a pas de propriétaire : un rôle,
   * pas un nom (R159 x-b du troisième tour de #552).
   */
  | { readonly kind: "workspaceOwner" }
  /** Une chaîne d'avant la 1.18 la nomme par son courriel, que la page ne montre pas (R159, second tour, N4). */
  | { readonly kind: "hidden" }

/** Qui a effacé un texte, quand, et lequel (le titre de la demande, le brief...). */
export interface Erasure {
  readonly who: Who
  readonly at: string
  readonly what: string | null
}

/**
 * Un texte du dossier, gardé à côté de la chaîne : là, changé depuis (il ne tient plus son empreinte), effacé (son
 * empreinte reste), absent de ce fichier, ou inexistant.
 */
export type DossierText =
  | { readonly state: "text"; readonly text: string }
  | { readonly state: "changed" }
  | { readonly state: "erased"; readonly erasure: Erasure | null }
  | { readonly state: "missing" }
  | { readonly state: "none" }

/** La classe d'une action, telle qu'une règle la donne (contracts/rules), de la plus légère à la plus lourde. */
export type ChangeClass = "read" | "sandbox-write" | "reversible-exit" | "irreversible"
const CLASSES: readonly ChangeClass[] = ["read", "sandbox-write", "reversible-exit", "irreversible"]

/** 1. La demande : qui a demandé quoi, quand, d'où, et la personne qui répond de la mission. */
export interface PageRequest {
  readonly known: boolean
  readonly issue: string | null
  readonly title: DossierText
  readonly description: DossierText
  /** Qui a écrit la demande (l'issue), et quand. */
  readonly writtenBy: Who | null
  readonly writtenAt: string | null
  /** Qui l'a confiée à l'agent, quand, et d'où. */
  readonly delegatedBy: Who | null
  readonly delegatedAt: string | null
  readonly origin: string | null
  readonly originRun: number | null
  readonly importedFrom: string | null
  /** Un agent a écrit le texte de la tâche par TaskForce (ADR-032). */
  readonly writtenByAgent: boolean
  /** Un agent a écrit un commentaire de la tâche par TaskForce : la mission lit le fil avec elle (ADR-032). */
  readonly commentByAgent: boolean
  /** La personne qui répond de la mission : elle seule tranche son résultat. */
  readonly accountable: Who | null
  /** Le brief tel qu'il est parti à l'agent. */
  readonly brief: { readonly text: DossierText; readonly chars: number | null; readonly sha256: string | null } | null
}

/** Un fichier de la mission, tel qu'il reste, nommé par l'agent, et la décision des règles qui a permis son contenu. */
export interface PageFile {
  readonly path: string
  readonly status: string
  readonly added: number | null
  readonly removed: number | null
  readonly sha256: string | null
  /** Le numéro, dans le dossier, de la décision des règles dont l'écriture a laissé ce contenu, quand on la retrouve. */
  readonly writtenAt: number | null
}

/** 2. Ce qui a changé : le résumé de l'agent (son seul texte), les fichiers, la taille. */
export interface PageChanges {
  readonly status: string | null
  readonly error: string | null
  readonly summary: DossierText
  readonly known: boolean
  readonly files: readonly PageFile[]
  readonly more: number
  readonly added: number
  readonly removed: number
  readonly branch: string | null
  readonly commits: number | null
  readonly head: string | null
  /** La pull request que nomme la fin que couvre la tête du témoin : celle de la consigne (R159 de #552, sixième tour). */
  readonly pullRequest: string | null
  /**
   * Une autre pull request, que nomme une fin écrite après la tête du témoin : ce que dit le dossier, que seul le sceau
   * couvre, dit à part, sans lien ni alerte (le serveur n'écrit qu'une fin, mais rien ne l'empêche d'en écrire deux). Nulle
   * sans une telle fin, ou quand elle nomme la même.
   */
  readonly laterPullRequest: string | null
  /**
   * Les autres pull requests que nomment des fins d'avant celle que couvre la tête du témoin, chacune avec sa fin : dites à
   * part, comme celle d'après, sans lien ni alerte (R159 de #552, relecture du septième tour, d-b).
   */
  readonly earlierPullRequests: ReadonlyArray<{ readonly pr: string; readonly seq: number }>
}

/** Une règle du paquet de la mission, et qui l'a écrite. */
export interface PageRule {
  readonly id: string
  readonly class: ChangeClass | null
  readonly reason: string | null
  /** La couche de l'entreprise d'où elle vient ; nulle pour la table de TaskForce. */
  readonly layer: string | null
  /** Qui a écrit sa version : l'auteur de la couche ; pour la table de TaskForce, TaskForce. */
  readonly author: Who | "taskforce" | null
  /**
   * La personne nommée qui répond de la règle : la copie du paquet au dossier la nomme par son identifiant opaque, son
   * nom à côté de la chaîne (R159, second tour, N3).
   */
  readonly owner: Who | null
  readonly version: number | null
}

/** Une action qu'une règle a jugée, avec ce qu'elle était. */
export interface PageRuleUse {
  readonly rule: PageRule
  /** L'outil ou la commande (`git push`, `gh pr create`, `WebSearch`). */
  readonly tool: string | null
  /** Ce que l'agent a demandé, tel qu'il l'a écrit ; nul pour une action de TaskForce, que son outil dit. */
  readonly what: string | null
  readonly seq: number
  /** Qui la faisait : l'agent, ou TaskForce lui-même, par son runner (le départ de la mission, la poussée, la pull request). */
  readonly by: "agent" | "taskforce"
}

/** Une sortie de la copie qu'une règle du socle de TaskForce a demandée, et qu'une personne a accordée. */
export interface PageFloorExit {
  readonly tool: string | null
  readonly ruleId: string
  readonly seq: number
}

/** Une sortie de la copie partie sans règle que le dossier porte : aucune ne la couvrait, ou le dossier n'a pas les règles. */
export interface PageUnruledExit {
  readonly tool: string | null
  readonly seq: number
}

/**
 * 3. Une action refusée : ce que l'agent voulait faire, dans ses mots (`what`, nul pour une action de TaskForce lui-même,
 * que son outil dit), et ce qui l'a refusée : une règle, un plafond de TaskForce, une personne, ou TaskForce lui-même pour une
 * raison qui n'est pas une règle (`why`, ses mots, tels que le runner les écrit : la branche a bougé, un réglage de git).
 */
export interface PageRefusal {
  readonly seq: number
  readonly what: string | null
  readonly tool: string | null
  readonly by: "rule" | "tooLong" | "gitSettings" | "person" | "taskforce"
  readonly rule: PageRule | null
  readonly ruleId: string | null
  readonly who: Who | null
  readonly why: string | null
}

/**
 * 3. La classe : TaskForce ne calcule pas encore de classe sur le changement lui-même (R210) ; la page nomme les règles qui
 * ont jugé sa sortie de la copie (la branche poussée, la pull request ouverte), et l'action la plus lourde de la mission,
 * sous ce nom-là.
 */
export interface PageClass {
  readonly exits: readonly PageRuleUse[]
  /** Les sorties sous une règle du socle, qui n'a pas de classe : une personne les a accordées. */
  readonly floorExits: readonly PageFloorExit[]
  /** Les sorties parties sans règle que le dossier porte. Une sortie accordée puis arrêtée avant de partir n'est dans aucune liste. */
  readonly unruledExits: readonly PageUnruledExit[]
  readonly heaviest: (PageRuleUse & { readonly class: ChangeClass }) | null
  readonly rulesKnown: boolean
  readonly version: number | null
  readonly digest: string | null
  readonly judged: number
  readonly asked: number
  /** Refusées par les règles, ou par un plafond de TaskForce, avant de tourner. */
  readonly refused: number
  /** Parmi celles qui ont attendu une personne, celles qu'elle a refusées : comptées à part, jamais avec les règles. */
  readonly refusedByPerson: number
  /** Les refus, nommés ; une lecture de fichier ou du web refusée se nomme déjà en rubrique 2. */
  readonly refusals: readonly PageRefusal[]
}

/** Une vérification : ce qui a été vérifié, son résultat, qui ou quoi l'a vérifié, l'empreinte de sa preuve. */
export interface PageCheck {
  readonly what: "tests" | "rules"
  readonly label: string
  readonly result: "passed" | "failed" | "judged"
  readonly by: "runner" | "rules"
  readonly proof: string | null
  readonly passedCount: number | null
  readonly total: number | null
  /**
   * Ce que le runner a regardé de la définition des tests, sans y trouver de changement : une liste, pas la preuve que les
   * tests sont les mêmes (R159, second tour de #551, L-b).
   */
  readonly definitions: readonly string[]
}

/** 5. Ce qui n'a pas été vérifié, dit en clair. */
export type NotChecked =
  | { readonly kind: "noTests" }
  | { readonly kind: "testsNotRun"; readonly why: string | null }
  | { readonly kind: "testsFailed" }
  | { readonly kind: "testsOwnDefinition"; readonly paths: readonly string[] }
  | { readonly kind: "noCode" }
  | { readonly kind: "noTestRecord" }
  | { readonly kind: "noTestYet" }
  | { readonly kind: "testsStale" }
  | { readonly kind: "declaredByAgent"; readonly items: readonly string[] }
  | { readonly kind: "doneUnattributed"; readonly items: readonly string[] }
  | { readonly kind: "openItems"; readonly items: readonly string[] }
  | { readonly kind: "summary" }
  | { readonly kind: "noReviewer" }
  | { readonly kind: "ciNotRead" }
  | { readonly kind: "webContent" }
  | { readonly kind: "nothingChecked" }

/** D'où vient une page lue : donnée dans la tâche, dans les sources de l'espace (et par qui), ou trouvée par l'agent. */
export type PageSource =
  | { readonly kind: "task" }
  | { readonly kind: "workspace"; readonly by: Who | null }
  | { readonly kind: "found" }

/** Ce qui a jugé une lecture : permise sans demander, demandée (et la réponse), ou refusée (et pourquoi). */
export type PageReadDecision =
  | { readonly kind: "allowed" }
  | { readonly kind: "asked"; readonly answer: "ALLOWED" | "DENIED" | "EXPIRED" | null; readonly who: Who | null }
  | { readonly kind: "refused"; readonly why: "secret" | "tooLong" | "rule"; readonly rule: PageRule | null; readonly ruleId: string | null }

/** 2. Une lecture du web, à son résultat (ADR-032). */
export interface PageRead {
  readonly seq: number
  /** Quand le résultat est arrivé, à l'horloge du poste, sinon l'heure de l'événement. */
  readonly at: string
  readonly action: "web.search" | "web.fetch"
  /** Ce qui est parti : l'adresse, ou la requête, telles que le dossier les garde. Jamais un lien. */
  readonly what: string
  /** Elle portait un secret : le dossier ne la garde pas. */
  readonly withheld: boolean
  readonly ok: boolean
  readonly status: number | null
  readonly statusText: string | null
  readonly bytes: number | null
  /** Une recherche : combien d'adresses elle a trouvées. */
  readonly results: number | null
  /** Une page : d'où elle vient, recalculé depuis les sources de la mission ; nul quand la mission n'en avait pas. */
  readonly source: PageSource | null
  /** L'empreinte de ce que l'agent a reçu de son outil, et sa longueur. */
  readonly received: { readonly sha256: string; readonly chars: number | null } | null
  readonly decision: PageReadDecision | null
}

/**
 * 2. Une commande sortie de la copie, à son résultat que le dossier garde (`output`) : celles que le verdict compte. Son texte
 * est celui de la décision qui l'a jugée, retrouvée par l'empreinte de son entrée ; nul quand le dossier ne l'a pas.
 */
export interface PageCommand {
  readonly seq: number
  readonly text: string | null
}

/**
 * 2. Un fichier de la copie que l'agent a demandé à lire avec son outil de lecture, à la décision qui l'a jugé : le dossier
 * ne garde pas de résultat pour une telle lecture. `path` : le nom tel que l'agent l'a écrit.
 */
export interface PageFileRead {
  readonly seq: number
  readonly path: string
  readonly decision: PageReadDecision
  /** Le runner n'a pas pu situer ce fichier dans la copie : il l'a jugé aussi comme une lecture hors d'elle. */
  readonly outside: boolean
}

/** 2. Ce que l'agent a lu : sur le web (ADR-032), et par le serveur MCP de TaskForce (V142). */
export interface PageReading {
  /** Le dossier garde ce que l'agent lit : un dossier du second format, celui d'une mission jugée par le socle 2. */
  readonly kept: boolean
  /** Des décisions sur des lectures du web dont le dossier ne garde pas la lecture : son runner ne la gardait pas. */
  readonly decidedOnly: number
  readonly reads: readonly PageRead[]
  /** Les commandes sorties de la copie : ce qu'elles ont rapporté compte comme un contenu du dehors. */
  readonly commands: readonly PageCommand[]
  /**
   * Ce que la mission a eu du dehors par le serveur MCP de TaskForce, outil par outil : chaque texte lu en entier, ou vu par
   * son titre, son nom seul. La note du serveur à la fin le dit, et elle seule ; null sans elle.
   */
  readonly taskforce: readonly OutsideRead[] | null
  /** Le serveur qui a écrit le début ne disait pas d'où viennent les textes qu'il donne. */
  readonly unsaid: boolean
  /** Les fichiers de la copie, lus avec l'outil de lecture de l'agent ou refusés, dans l'ordre du dossier. */
  readonly files: readonly PageFileRead[]
}

/**
 * Sous quel oui les tests du projet ont tourné, tel que le runner le rapporte depuis l'ordinateur de l'agent : celui de cette
 * mission, gardé sur ce poste ou non (`kept`), ou un oui gardé plus tôt (`earlier`), avec la clé de la tâche, la mission et
 * la date quand ce poste les garde. Nul quand le dossier ne le dit pas.
 */
export interface PageTestsYes {
  /** L'accord de cette mission dont `kept` parle : le numéro de sa décision ; nul sans lui. */
  readonly decisionSeq: number | null
  readonly kept: boolean | null
  readonly earlier: { readonly run: number | null; readonly issue: string | null; readonly at: string | null } | null
  /**
   * Le dossier contredit ce oui plus ancien : cette mission a aussi demandé ce oui (`asked`, l'événement de la demande), ou ce
   * oui viendrait de cette mission même (`sameMission`). Nul sinon.
   */
  readonly disagrees: { readonly asked: number | null; readonly sameMission: boolean } | null
}

/** 4. Des tests qui ne comptent pas comme une vérification : ce qui a tourné, et leur résultat, que la rubrique dit quand même. */
export interface PageUncountedTests {
  readonly label: string
  readonly result: "passed" | "failed"
}

/** Une décision d'une personne, ou de ce qui en tient lieu (une demande échue, la fusion sur GitHub). */
export interface PageDecision {
  readonly seq: number
  readonly at: string
  /** `tooLong` : le runner a refusé une action trop longue pour être accordée, sans rien demander (troisième tour de #551, C1). */
  readonly kind: "approval" | "signature" | "expired" | "gesture" | "erased" | "tooLong" | "gitSettings"
  readonly decision: string
  readonly who: Who | null
  /**
   * D'où vient la décision, selon ce qui l'écrit : TaskForce ; GitHub pour la seule fusion (MissionMerges) ; le runner pour
   * une action refusée sans que personne ne soit sollicité. Le `where` du dossier n'y entre pas : un geste réécrit avec
   * `where: "github"` se disait rapporté par GitHub (R159 de #552, relecture du sixième tour, c-c).
   */
  readonly where: "taskforce" | "github" | "runner"
  readonly reason: string | null
  /** Qui demandait : l'agent, ou TaskForce lui-même (`runner` : les tests, la poussée) ; nul quand le dossier ne le dit pas. */
  readonly askedBy: string | null
  /** Pour un accord : l'outil, ce que l'agent a demandé, la règle, et l'action exacte (l'empreinte de l'entrée, du contenu). */
  readonly tool: string | null
  readonly action: string | null
  readonly rule: PageRule | null
  readonly ruleId: string | null
  readonly input: string | null
  readonly written: string | null
  readonly scope: string | null
  /** Pour une poussée qui couvre sa pull request : ce que la personne a choisi (`PUSH_AND_OPEN`, `PUSH_ONLY`). */
  readonly choice: string | null
  /** Pour un effacement : ce qui a été effacé. */
  readonly erased: string | null
}

/** 7. Le modèle : lequel a réellement tourné, sa version, et qui le sert, tels que le dossier le dit. */
export interface PageModel {
  readonly known: boolean
  readonly agent: string | null
  readonly agentVersion: string | null
  readonly chosen: string | null
  readonly configured: string | null
  readonly model: string | null
  readonly served: readonly string[]
  readonly provider: string | null
  /** Où le runner a lu le fournisseur : la configuration avec laquelle l'agent a été lancé (second tour de #551, L-c). */
  readonly providerFrom: string | null
  readonly fingerprint: string | null
  readonly session: { readonly sha256: string; readonly bytes: number | null } | null
}

/** Un trou : les numéros du runner qui ne sont jamais arrivés (`to` nul : le runner s'est tu), et où le dossier le note. */
export interface PageGap {
  readonly from: number
  readonly to: number | null
  readonly noted: number
}

/** Ce que vaut le dossier lui-même : sa tête, son sceau, la garde de la clé, son témoin, ses trous. */
export interface PageRecord {
  readonly events: number
  readonly root: string
  readonly headerFromChain: boolean
  readonly seal: {
    readonly seq: number
    readonly sealedAt: string | null
    readonly keyId: string | null
    readonly custody: "same-machine" | "separate-machine"
    readonly kept: boolean
    readonly coversAll: boolean
    /** Posé tard, sur un dossier fini avant que TaskForce ne scelle : il ne prouve rien de ce qui précède (second tour, N5). */
    readonly late: boolean
  } | null
  /** Les événements d'après le dernier sceau, que la page n'utilise pas (huitième tour, U2) ; null quand le sceau couvre tout. */
  readonly unused: { readonly from: number; readonly to: number } | null
  /**
   * Les empreintes que peut montrer le commentaire de TaskForce, dans l'ordre de la chaîne : chaque tête que nomment les notes
   * du témoin, reprises comprises, avec l'empreinte que la chaîne lui donne (R159 de #552, relecture du neuvième tour, C). La
   * consigne les donne quand une note écrite, ou une reprise dans sa fenêtre, nomme un commentaire ; sans elle, rien ne se
   * compare (relecture du dixième tour, le bloquant). Vide sans note qui porte une tête.
   */
  readonly expected: readonly HeadAt[]
  /** Le témoin, et la clé qui a scellé sa tête, que son commentaire porte aussi (R159, second tour de #551, N6). */
  readonly witness: {
    // Pas l'adresse du commentaire que donne la note : elle peut viser n'importe quel commentaire de la pull request, un sosie
    // qu'y poste n'importe quel compte ; la page ne désigne jamais un commentaire (R159 de #552, relecture du sixième tour, A1).
    readonly written: boolean; readonly root: string | null; readonly seq: number | null
    readonly reason: string | null; readonly key: string | null
    /**
     * La tête qu'il nomme est-elle celle de cette chaîne à cet événement ? Nul tant que la page n'a pas vérifié, ou quand la
     * chaîne ne tient pas (R159 de #552, second tour, V1).
     */
    readonly holds: boolean | null
    /** L'empreinte que la chaîne donne à l'événement qu'il nomme : c'est elle qu'on compare au commentaire, jamais la note. */
    readonly chainRoot: string | null
    /** Un premier échec, que TaskForce reprend jusqu'à `until`, sept jours après la fin (troisième tour de #551, c-d). */
    readonly retrying: boolean
    readonly until: string | null
    /** TaskForce a cessé d'essayer, le jour de sa note (`notedAt`). */
    readonly abandoned: boolean
    readonly notedAt: string
    /**
     * Le commentaire lie cette page (par un identifiant opaque du dossier), ou pourquoi il ne la lie pas : l'app de bureau,
     * une adresse locale, un lien coupé par l'exploitant, un dépôt qui n'est pas privé (R159 B2 et M1 de #551, R161 B4).
     */
    readonly pageLinked: boolean | null; readonly pageLeftOut: string | null
    /**
     * Son lien mène-t-il à la pull request de la mission ({@link PageRecord.anchor}), elle-même ou l'un de ses commentaires ?
     * Le lien vient de la note, après la tête : qui réécrit le dossier le dirige où il veut (R159 de #552, cinquième tour, Z1).
     */
    readonly linkOk: boolean
    /**
     * La mission avait-elle fini à la tête qu'il nomme ? TaskForce écrit son témoin une fois la mission finie : une note qui
     * nomme un événement d'avant la fin lève l'alerte pour cette cause, pas pour un lien ailleurs (huitième tour, G3).
     */
    readonly endedAtHead: boolean
    /** Une note sur une pull request sans sa tête dans cette chaîne : le serveur l'écrit toujours (neuvième tour, B1-bis). */
    readonly headless: boolean
  } | null
  /**
   * La pull request que nomme la fin de la mission sous la tête que le témoin ancre ; sans témoin, celle de la dernière fin.
   * Le seul chemin vers l'ancre : le lecteur y cherche le commentaire de TaskForce, après avoir confirmé que c'est bien la
   * pull request qu'il connaît (R159 de #552, cinquième tour, Z1). Une note de témoin absente, d'abandon ou de reprise y
   * renvoie aussi : le commentaire trouvé là trahit une note ôtée ou remplacée (Z2).
   */
  readonly anchor: string | null
  readonly gaps: readonly PageGap[]
  /** Le runner a pris la mission : ce qu'il rapporte vient du poste de l'agent (R159 M5 de #551). */
  readonly runnerFacts: boolean
  /**
   * La purge d'un compte nommé par une chaîne d'avant la 1.18 : sa date, et les événements qui gardent son courriel, qui ne
   * changent pas sans casser la chaîne (R159, second tour, N4).
   */
  readonly legacyErasures: ReadonlyArray<{ readonly at: string; readonly events: readonly number[] }>
  /**
   * Le dossier a atteint son plafond : à quel événement, lequel, et si TaskForce a arrêté la mission pour que rien ne
   * continue sans être écrit (R159, second tour de #551, N2). Nul sinon.
   */
  readonly cap: { readonly seq: number; readonly max: number; readonly stopped: boolean } | null
}

export interface VerificationPage {
  readonly mission: { readonly id: number | null; readonly workspace: string | null; readonly issue: string | null }
  /** La mission tourne encore : son dossier n'a pas de `mission.ended`. */
  readonly running: boolean
  /** Le dossier est d'avant la 1.18 : la chaîne ne couvre pas son en-tête, et bien des faits n'y sont pas. */
  readonly older: boolean
  /**
   * La chaîne nomme les personnes par leur adresse, comme avant la 1.18 : son `mission.started` n'a pas de `accountable`,
   * le signe que le serveur lit aussi. La page masque alors chaque courriel, comme l'export Markdown (R159, second tour, N4).
   */
  readonly legacy: boolean
  /**
   * Les adresses par lesquelles une chaîne d'avant la 1.18 nomme ses personnes (qui a délégué, l'acteur d'un geste), masquées
   * partout comme un courriel, même sans point dans leur domaine (`admin@localhost`), que le motif des courriels ne remplit pas
   * (R159 de #552, relecture du neuvième tour, A). Vide pour tout autre dossier.
   */
  readonly addresses: readonly string[]
  readonly request: PageRequest
  readonly reading: PageReading
  readonly changes: PageChanges
  readonly classOf: PageClass
  readonly checks: readonly PageCheck[]
  readonly notChecked: readonly NotChecked[]
  readonly decisions: readonly PageDecision[]
  /** Sous quel oui les tests ont tourné, selon le runner ; nul quand le dossier ne le dit pas. */
  readonly testsYes: PageTestsYes | null
  /** Des tests qui ont tourné sans compter comme une vérification ; nul sinon. */
  readonly uncountedTests: PageUncountedTests | null
  /**
   * Les tests ont tourné sur le travail de l'agent, puis la branche a bougé pendant qu'ils tournaient : l'événement où TaskForce
   * n'a rien poussé. Ce que la copie porte ensuite n'a pas été testé. Nul sinon.
   */
  readonly testedBeforeMove: number | null
  /** La décision de fin : la dernière sur le résultat ; nulle tant que personne n'a tranché. */
  readonly end: PageDecision | null
  readonly model: PageModel
  readonly record: PageRecord
  /** Ce que la page a vérifié du dossier ; nul tant qu'elle vérifie. */
  readonly check: RecordCheck | null
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
const data = (e: MissionEvidenceEvent): Obj => (isObj(e.data) ? e.data : {})

/** L'identifiant opaque d'une personne dans le dossier : `who:` depuis le second tour de R159, `person:` au premier. */
const OPAQUE_PERSON = /^(who|person):[0-9a-f]{32}$/

/** Une valeur que le runner a retenue parce qu'elle portait un secret (taskforce-runner, facts.ts). */
const WITHHELD = "[TaskForce withheld this text: it carries a secret]"

/** La règle du socle qui refuse un appel qui porte un secret (RulesFloor.NO_SECRET). */
const NO_SECRET = "floor-no-secret"

/** La clé d'une tâche, telle que le runner la garde avec un oui (`WEB-12`) : autre chose ne se montre pas. */
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9]{0,19}-\d{1,9}$/

/** La date d'un oui gardé, telle que le runner l'écrit : un instant UTC. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

/** Le préfixe des règles du socle de TaskForce (`RulesFloor`), que le paquet de règles du dossier ne copie pas. */
const FLOOR = "floor-"

/** Le repère du paquet par défaut pour qui répond d'une règle (`HarnessRulesService.OWNER_PLACEHOLDER`, contracts/README.md). */
const WORKSPACE_OWNER = "workspace-owner"

/**
 * Un courriel, où qu'il soit dans un texte : le motif du serveur (`MissionEvidenceService.EMAIL`), celui du vérificateur
 * partagé (R159 de #552, second tour, v-j). Il ne sert qu'à masquer : une chaîne d'avant la 1.18 se reconnaît autrement, et ses
 * adresses sans point dans leur domaine se masquent aussi (`VerificationPage.addresses`, dixième tour, A).
 */
export const EMAIL = SHARED_EMAIL

/**
 * Les refus du runner d'une action trop longue pour être accordée (`approvals.ts`) : un de ses faits dépasse ce que le
 * dossier garde (troisième tour de #551, C1), ou l'action entière ce qu'une demande montre.
 */
const TOO_LONG_TO_ASK = "cap:fact-length"
export const TOO_LONG_TO_SHOW = "cap:approval-length"
const TOO_LONG = new Set([TOO_LONG_TO_ASK, TOO_LONG_TO_SHOW])
/** Le refus du runner d'une commande qui change les réglages de git (`approvals.ts`) : un agent ne les change pas. */
const GIT_SETTINGS = "cap:git-settings"

/**
 * Les outils par lesquels le runner nomme ce que TaskForce fait lui-même : le départ de la mission, la poussée, la pull
 * request. Jamais le nom d'un outil de l'agent (`Bash`, `Read`, `mcp__...`).
 */
export const TASKFORCE_TOOLS: ReadonlySet<string> = new Set(["mission.start", "git push", "gh pr create"])

/** Les sorties de la copie, par l'action de leur demande dans TaskForce : la poussée, la pull request. */
const EXIT_ACTIONS: ReadonlyMap<string, string> = new Map([["git.push", "git push"], ["pr.open", "gh pr create"]])

/** La sortie qu'une demande de TaskForce porte (`askedBy` runner), par son outil : nulle pour toute autre demande. */
function exitAsked(e: MissionEvidenceEvent): string | null {
  const d = data(e)
  if (e.type !== "action.decided" || d.askedBy !== "runner" || typeof d.approval !== "number") return null
  const tool = EXIT_ACTIONS.get(String(d.action)) ?? String(d.tool)
  return tool === "git push" || tool === "gh pr create" ? tool : null
}

/**
 * Pour chaque résultat d'une sortie, par son numéro d'événement, la demande faite à une personne qui l'a précédée : la dernière
 * depuis le résultat précédent de la même sortie. Sans elle, la règle du résultat a jugé seule ; avec elle, la sortie a attendu
 * une personne, et un refus vient de celle qui a répondu, ou de TaskForce (une demande expirée, ou que TaskForce a refusée).
 */
function exitAsks(events: readonly MissionEvidenceEvent[]): Map<number, number> {
  const pending = new Map<string, number>()
  const asks = new Map<number, number>()
  for (const e of events) {
    const exit = exitAsked(e)
    const approval = data(e).approval
    if (exit !== null && typeof approval === "number") pending.set(exit, approval)
    if (e.type !== "exit.result") continue
    const tool = String(data(e).tool)
    const ask = pending.get(tool)
    if (ask !== undefined) asks.set(e.seq, ask)
    pending.delete(tool)
  }
  return asks
}

/**
 * Ce que le runner écrit, à la lettre, quand la branche a bougé pendant les tests (`taskforce-runner/src/index.ts`) : rien
 * n'est poussé. La page le reconnaît pour dire sur quoi les tests ont tourné ; un autre texte reste un refus de TaskForce.
 */
export const BRANCH_MOVED = "the branch changed while the tests ran, so TaskForce pushed nothing"
/** De même, quand la branche a bougé après que TaskForce l'a lue, sans que les tests aient tourné entre-temps. */
export const BRANCH_DRIFTED = "the branch changed after TaskForce read it, so TaskForce pushed nothing"

/** Ce que demande le runner avant de lancer les tests du projet (`approvals.ts` du runner) : l'outil de sa demande. */
export const PROJECT_TESTS = "Run the project's tests"

/** Les gestes de la personne sur le résultat : la décision de fin est le dernier d'entre eux. */
const END_GESTURES = new Set(["APPLY", "DISCARD", "RETRY", "MARK_DONE", "MERGE", "STOP"])
const GESTURES = new Set([...END_GESTURES, "ASK_FOR_CHANGES", "REVERT_FILE", "CORRECTION"])

/** Le dossier exporté tel que la page le lit : les champs de `taskforce-evidence/1`. */
export type DossierFile = MissionEvidence

/** Ce que l'export garde d'un texte : `{ salt, text }` depuis la relecture R159 (M6), une chaîne avant. */
function keptText(entry: unknown): string | null {
  if (typeof entry === "string") return entry
  return isObj(entry) && typeof entry.text === "string" ? entry.text : null
}

/** Le paquet de règles du dossier, par identifiant. */
function rulesById(rules: Obj | undefined): Map<string, Obj> {
  const out = new Map<string, Obj>()
  const list = rules && Array.isArray(rules.rules) ? rules.rules : []
  for (const rule of list) if (isObj(rule) && typeof rule.id === "string") out.set(rule.id, rule)
  return out
}

function classOf(value: unknown): ChangeClass | null {
  return typeof value === "string" && (CLASSES as readonly string[]).includes(value) ? (value as ChangeClass) : null
}

/** Le contenu de l'énoncé du sceau (une enveloppe DSSE) ; sa signature, la page la vérifie à part (`RecordCheck`). */
function sealStatement(seal: Obj | undefined): Obj | null {
  if (!seal || typeof seal.payload !== "string") return null
  try {
    const decoded = typeof atob === "function" ? atob(seal.payload) : Buffer.from(seal.payload, "base64").toString("binary")
    const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0))
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return isObj(parsed) && isObj(parsed.predicate) ? parsed.predicate : null
  } catch {
    return null
  }
}

/** Assemble la page depuis le dossier exporté, et lui seul, avec ce que la page en a vérifié quand elle l'a fait. */
export function verificationPage(file: DossierFile, check: RecordCheck | null = null): VerificationPage {
  const all = file.events ?? []
  // Ce que la page dit d'un dossier scellé vient de la part que couvre son dernier sceau : la décision finale, la fusion, la
  // phrase, les rubriques, le témoin. Les événements d'après, que tout détenteur du fichier peut ajouter sans clé, ne sont
  // nommés que par la réserve qui le dit (R159 de #552, huitième tour, U2). Sans sceau, le dossier entier, non signé.
  const predicate = sealStatement(file.seal)
  const events = sealedPart(all, predicate ? num(predicate.seq) : null)
  const texts: Record<string, unknown> = isObj(file.texts) ? file.texts : {}
  const changedTexts = new Set(check?.details?.texts.changed ?? [])
  const started = events.find((e) => e.type === "mission.started")
  const s = started ? data(started) : {}
  const notes = (kind: string) => events.filter((e) => e.type === "note" && data(e).kind === kind)
  const ended = [...events].reverse().find((e) => e.type === "mission.ended")
  // La fin que la page lit : celle que couvre la tête du témoin, la dernière à cette tête ou avant ; sans témoin, la
  // dernière, comme la consigne la lit (R159 de #552, sixième tour). Une fin écrite après la tête, que seul le sceau couvre,
  // n'est que ce que dit le dossier : sa pull request, si elle en nomme une autre, se dit à part.
  const witnessAtHead = witnessHead(events)
  const shownEnd = endUnder(events, witnessAtHead) ?? ended
  const end = shownEnd ? data(shownEnd) : {}
  const laterEnd = witnessAtHead !== null ? [...events].reverse().find((e) => e.type === "mission.ended" && e.seq > witnessAtHead) : undefined
  const header = isObj(file.mission) ? file.mission : {}
  // Une chaîne d'avant la 1.18 nomme les personnes par leur adresse : son `mission.started` ne porte pas `accountable` et
  // nomme par son adresse qui a délégué ; sans début, un geste nomme ainsi sa personne (R159, second tour, N4). Un dossier qui
  // ne nomme personne par son adresse n'en est pas un, même sans début (R159 de #552, relecture du septième tour, d-c).
  // L'adresse se reconnaît à ce qu'elle n'est pas un identifiant opaque, même sans point dans son domaine (neuvième, A).
  const legacy = legacyForm(events)
  // Ces adresses, telles que la chaîne les écrit : la page les masque partout, même là où le motif des courriels ne les voit pas.
  const addresses = legacy
    ? [...new Set([s.requestedBy, header.requestedBy, ...events.map((e) => (e.actor.kind === "person" ? e.actor.id : null))].filter(legacyPerson))]
    : []

  // Les personnes : l'identifiant opaque de la chaîne, un par personne et par espace (`who:`, R159, second tour, L-a et L-e ;
  // `person:` au premier tour), et ce que leur note dit d'elles ; un dossier d'avant la 1.18 les nomme par leur courriel.
  const persons = new Map<string, { name: unknown; email: unknown }>()
  for (const e of notes("person")) {
    const d = data(e)
    if (typeof d.person === "string") persons.set(d.person, { name: d.name, email: d.email })
  }
  // La purge d'un compte : la note du serveur dit quelle personne, et quand (R210 : une règle reste celle d'une personne
  // nommée tant que son nom n'est pas effacé ; ensuite, le dossier dit quand il l'a été).
  const purged = new Map<string, string>()
  for (const e of notes("erased")) {
    const d = data(e)
    if (typeof d.person === "string" && !purged.has(d.person)) purged.set(d.person, e.at)
  }
  const changedRef = (ref: unknown): boolean => isObj(ref) && typeof ref.sha256 === "string" && changedTexts.has(ref.sha256)
  const refText = (ref: unknown): string | null => (isObj(ref) && typeof ref.sha256 === "string" && !changedRef(ref)
    ? keptText(texts[ref.sha256]) : null)
  // Chaque personne que le dossier présente, une fois. Les personnes effacées ou changées prennent un numéro dans l'ordre de
  // leur note, celui où elles apparaissent : la page ne montre pas leur identifiant, mais deux personnes restent deux, et la
  // séparation des rôles se lit encore (R161 N6).
  const people = new Map<string, Who>()
  let numbered = 0
  for (const [id, person] of persons) {
    if (!OPAQUE_PERSON.test(id)) continue
    // Un nom ou un courriel changé à côté de la chaîne : la personne ne se dit ni par l'autre texte, ni effacée, mais
    // changée (R159 x-a du troisième tour de #552).
    if (changedRef(person.name) || changedRef(person.email)) {
      numbered += 1
      people.set(id, { kind: "changed", n: numbered })
      continue
    }
    const name = refText(person.name) ?? refText(person.email)
    if (name) {
      people.set(id, { kind: "named", name })
      continue
    }
    numbered += 1
    const on = purged.get(id)
    people.set(id, on ? { kind: "erased", n: numbered, on } : { kind: "erased", n: numbered })
  }
  const who = (id: unknown): Who | null => {
    if (typeof id !== "string" || id.length === 0) return null
    if (legacy && legacyPerson(id)) return { kind: "hidden" }
    // `who:unknown` : une personne que TaskForce ne trouve plus, que le paquet de règles nomme ainsi (troisième tour de #551).
    if (id === WORKSPACE_OWNER) return { kind: "workspaceOwner" }
    if (!OPAQUE_PERSON.test(id)) return id === "unknown" || id === "who:unknown" ? { kind: "unnamed" } : { kind: "named", name: id }
    return people.get(id) ?? { kind: "unnamed" }
  }
  const actor = (e: MissionEvidenceEvent): Who | null => (e.actor.kind === "person" ? who(e.actor.id) : null)

  // Les effacements : qui, quand, et quel texte.
  const erasures = new Map<string, Erasure>()
  for (const e of events) {
    const d = data(e)
    if (e.type === "human.decision" && d.kind === "erased" && typeof d.text === "string") {
      erasures.set(d.text, { who: actor(e) ?? { kind: "unnamed" }, at: e.at, what: str(d.what) })
    }
  }
  const textOf = (ref: unknown): DossierText => {
    if (!isObj(ref) || typeof ref.sha256 !== "string") return { state: "none" }
    if (changedTexts.has(ref.sha256)) return { state: "changed" }
    const text = keptText(texts[ref.sha256])
    if (text !== null) return { state: "text", text }
    const erasure = erasures.get(ref.sha256)
    return erasure ? { state: "erased", erasure } : { state: "missing" }
  }

  // 1. La demande.
  const request = isObj(s.request) ? s.request : null
  const origin = isObj(s.origin) ? s.origin : {}
  const briefNote = notes("brief").at(-1)
  const brief = briefNote ? data(briefNote).brief : null
  const pageRequest: PageRequest = {
    known: request !== null,
    issue: str(s.issue) ?? str(header.issue),
    title: request ? textOf(request.title) : { state: "none" },
    description: request ? textOf(request.description) : { state: "none" },
    writtenBy: request ? who(request.reporter) : null,
    writtenAt: request ? str(request.createdAt) : null,
    delegatedBy: who(s.requestedBy) ?? who(header.requestedBy),
    delegatedAt: str(s.delegatedAt) ?? started?.at ?? null,
    origin: str(origin.channel),
    originRun: num(origin.run),
    importedFrom: request ? str(request.importedFrom) : null,
    writtenByAgent: request ? request.writtenByAgent === true : false,
    commentByAgent: request ? request.commentByAgent === true : false,
    accountable: who(s.accountable),
    brief: isObj(brief) ? { text: textOf(brief), chars: num(brief.chars), sha256: str(brief.sha256) } : null,
  }

  // 2. Ce qui a changé, et la décision des règles qui a permis chaque contenu.
  const writes = new Map<string, number>()
  for (const e of events) {
    const d = data(e)
    const written = isObj(d.written) ? d.written : null
    if (e.type === "action.decided" && d.kind === "decision" && d.effect === "allow" && written && typeof written.sha256 === "string") {
      writes.set(written.sha256, e.seq)
    }
  }
  const snapshot = notes("changes").at(-1)
  const snap = snapshot ? data(snapshot) : {}
  const runnerNote = notes("runner").at(-1)
  const runner = runnerNote ? data(runnerNote) : {}
  const files: PageFile[] = Array.isArray(snap.files) ? snap.files.filter(isObj).map((f) => ({
    path: String(f.path ?? ""),
    status: String(f.status ?? "modified"),
    added: num(f.added),
    removed: num(f.removed),
    sha256: str(f.sha256),
    writtenAt: typeof f.sha256 === "string" ? (writes.get(f.sha256) ?? null) : null,
  })) : []
  const pullRequest = pullRequestOf(end.resultUrl)
  const laterPullRequest = laterEnd ? pullRequestOf(data(laterEnd).resultUrl) : null
  // Les fins d'avant celle que couvre la tête du témoin, qui nomment une autre pull request : la seule que couvre le témoin
  // est celle de sa tête, mais le lecteur doit pouvoir voir les autres (d-b). Une par pull request, à sa première fin.
  const earlierPullRequests: Array<{ pr: string; seq: number }> = []
  if (witnessAtHead !== null && shownEnd) {
    for (const e of events) {
      if (e.type !== "mission.ended" || e.seq >= shownEnd.seq) continue
      const other = pullRequestOf(data(e).resultUrl)
      if (other !== null && other !== pullRequest && !earlierPullRequests.some((o) => o.pr === other)) earlierPullRequests.push({ pr: other, seq: e.seq })
    }
  }
  const changes: PageChanges = {
    status: str(end.status),
    error: str(end.error),
    summary: textOf(end.summary),
    known: snapshot !== undefined,
    files,
    more: num(snap.more) ?? 0,
    added: num(snap.added) ?? 0,
    removed: num(snap.removed) ?? 0,
    branch: str(end.branch),
    commits: num(end.commits),
    head: str(runner.head),
    pullRequest,
    laterPullRequest: laterPullRequest !== null && laterPullRequest !== pullRequest ? laterPullRequest : null,
    earlierPullRequests,
  }

  // 3. Les règles : celles qui ont jugé la sortie du changement, et l'action la plus lourde de la mission.
  const bundle = rulesById(file.rules)
  const rulesStarted = isObj(s.rules) ? s.rules : {}
  const layers = Array.isArray(rulesStarted.layers) ? rulesStarted.layers.filter(isObj) : []
  const ruleOf = (id: string | null): PageRule | null => {
    if (!id) return null
    const rule = bundle.get(id)
    if (!rule) return null
    const layer = str(rule.layer)
    const ofLayer = layer ? layers.find((l) => l.scope === layer) : undefined
    return {
      id,
      class: classOf(rule.class),
      reason: str(rule.text) ?? str(rule.reason),
      layer,
      author: layer ? (ofLayer ? who(ofLayer.author) : null) : "taskforce",
      owner: who(rule.owner),
      version: layer ? (ofLayer ? num(ofLayer.version) : null) : num(rulesStarted.version),
    }
  }
  const approved = new Set<string>()
  for (const e of events) {
    const d = data(e)
    if (e.type === "human.decision" && d.decision === "ALLOWED" && typeof d.rule === "string") approved.add(d.rule)
  }
  // Une boîte : TypeScript ne suit pas une affectation faite dans une fonction.
  const top: { value: (PageRuleUse & { class: ChangeClass }) | null } = { value: null }
  const exits: PageRuleUse[] = []
  const floorExits: PageFloorExit[] = []
  const unruledExits: PageUnruledExit[] = []
  // La demande à une personne qui a précédé chaque résultat d'une sortie : un refus qui la suit n'est pas celui d'une règle.
  const asksOfExits = exitAsks(events)
  let judged = 0
  let asked = 0
  let refused = 0
  // Les demandes faites à une personne, par leur numéro : celles qu'elle a refusées se comptent à part (rubrique 4).
  const askedApprovals = new Set<number>()
  const weigh = (ruleId: string | null, use: Omit<PageRuleUse, "rule">): void => {
    const rule = ruleOf(ruleId)
    if (!rule?.class) return
    if (!top.value || CLASSES.indexOf(rule.class) > CLASSES.indexOf(top.value.class)) top.value = { rule, class: rule.class, ...use }
  }
  for (const e of events) {
    const d = data(e)
    // Une sortie que les règles demandent attend une personne, qu'une règle du socle la demande ou une autre, ou qu'aucune ne la
    // couvre : la demande est celle du serveur (`askedBy` runner).
    if (e.type === "action.decided" && e.actor.kind === "server" && d.effect === "ask" && typeof d.approval === "number"
      && exitAsked(e) !== null) {
      asked++
      askedApprovals.add(d.approval)
    }
    if (e.type === "action.decided" && d.kind === "decision") {
      judged++
      if (d.effect === "ask") asked++
      if (d.effect === "ask" && typeof d.approval === "number") askedApprovals.add(d.approval)
      if (d.effect === "deny") refused++
      const facts = Array.isArray(d.facts) && isObj(d.facts[0]) ? d.facts[0] : {}
      const tool = str(d.tool)
      // Le départ de la mission est une décision de TaskForce : son texte dit la règle, pas ce que l'agent a demandé.
      const ours = tool !== null && TASKFORCE_TOOLS.has(tool)
      const use = { tool, what: ours ? null : str(d.text) ?? str(facts.query) ?? str(facts.path) ?? str(facts.command), seq: e.seq,
        by: ours ? "taskforce" as const : "agent" as const }
      if (d.effect === "allow" && e.actor.kind === "rule") weigh(e.actor.id, use)
      if (d.effect === "ask" && e.actor.kind === "rule" && approved.has(e.actor.id)) weigh(e.actor.id, use)
    }
    // Une sortie sans règle ni demande, que TaskForce n'a pas faite (la branche a bougé) : aucune règle ne l'a jugée, elle se
    // nomme à part. Refusée après une demande, c'est la personne qui a répondu, ou TaskForce : jamais une règle.
    const askedFirst = asksOfExits.has(e.seq)
    if (e.type === "exit.result" && (d.effect !== "deny" || str(d.rule) !== null || askedFirst)) {
      judged++
      if (d.effect === "deny" && !askedFirst) refused++
      if (d.effect === "allow") {
        const ruleId = str(d.rule)
        const rule = ruleOf(ruleId)
        // La sortie est celle de TaskForce, que son outil décrit : la poussée, la pull request (le dossier la dit ainsi).
        const use = { tool: str(d.tool), what: null, seq: e.seq, by: "taskforce" as const }
        if (rule) exits.push({ rule, ...use })
        else if (ruleId !== null && ruleId.startsWith(FLOOR)) floorExits.push({ tool: use.tool, ruleId, seq: e.seq })
        else unruledExits.push({ tool: use.tool, seq: e.seq })
        weigh(ruleId, use)
      }
    }
  }
  // Une sortie accordée puis arrêtée par TaskForce avant de partir (l'adresse, la visibilité relues) n'est pas sortie : seul
  // le dernier résultat de chaque sortie dit si elle est partie.
  const lastResult = new Map<string, unknown>()
  for (const e of events) if (e.type === "exit.result") lastResult.set(String(data(e).tool), data(e).effect)
  const left = (exit: { readonly tool: string | null }): boolean => lastResult.get(String(exit.tool)) === "allow"
  const pageClass: Omit<PageClass, "refusals" | "refusedByPerson"> = {
    exits: exits.filter(left),
    floorExits: floorExits.filter(left),
    unruledExits: unruledExits.filter(left),
    heaviest: top.value,
    rulesKnown: bundle.size > 0,
    version: num(rulesStarted.version) ?? (isObj(header.rules) ? num(header.rules.version) : null),
    digest: str(rulesStarted.digest) ?? (isObj(header.rules) ? str(header.rules.digest) : null),
    judged, asked, refused,
  }

  // 2. Ce que l'agent a lu sur le web (ADR-032) : chaque lecture à son résultat ; d'où vient une page, recalculé depuis les
  // sources que la mission a reçues, jamais pris de la lecture ; et la décision qui l'a jugée, par l'empreinte de son entrée :
  // la plus récente avant elle, comme le vérificateur la cherche. La même page lue deux fois, permise puis demandée et
  // refusée, a été lue la première fois (R159 de #570, F2).
  const listed = Array.isArray(s.sources) ? s.sources.filter(isObj) : null
  const sources: ProvidedSource[] | null = listed ? listed.map((g) => ({ url: String(g.url ?? ""), from: g.from === "task" ? "task" as const
    : "workspace" as const, by: typeof g.by === "string" ? g.by : null })) : null
  const ruled = new Map<string, { effect: unknown; ruleId: string }>()
  const askedFor = new Map<string, number>()
  const judgedBefore = new Map<number, { decided: { effect: unknown; ruleId: string } | undefined; approval: number | undefined }>()
  const answers = new Map<number, { answer: "ALLOWED" | "DENIED" | "EXPIRED"; who: Who | null }>()
  let webDecisions = 0
  // Le texte d'une action, par l'empreinte de son entrée : celui de la plus récente décision avant son résultat.
  const said = new Map<string, string | null>()
  const commands: PageCommand[] = []
  for (const e of events) {
    const d = data(e)
    if (e.type === "action.decided" && d.kind === "decision") {
      const part = Array.isArray(d.facts) && isObj(d.facts[0]) ? d.facts[0] : {}
      if (part.action === "web.fetch" || part.action === "web.search") webDecisions++
      if (typeof d.input === "string") ruled.set(d.input, { effect: d.effect, ruleId: e.actor.id })
      if (typeof d.input === "string") said.set(d.input, str(d.text))
    }
    if (file.format === FORMAT_2 && e.type === "action.result" && d.kind === "output") {
      commands.push({ seq: e.seq, text: typeof d.input === "string" ? (said.get(d.input) ?? null) : null })
    }
    if (e.type === "action.decided" && typeof d.approval === "number" && d.effect === "ask" && typeof d.input === "string") {
      askedFor.set(d.input, d.approval)
    }
    if (e.type === "action.decided" && typeof d.approval === "number" && d.effect === "deny" && e.actor.kind === "server") {
      answers.set(d.approval, { answer: "EXPIRED", who: null })
    }
    if (e.type === "human.decision" && typeof d.approval === "number" && (d.decision === "ALLOWED" || d.decision === "DENIED")) {
      answers.set(d.approval, { answer: d.decision, who: actor(e) })
    }
    if (e.type === "action.result" && d.kind === "read" && typeof d.input === "string") {
      judgedBefore.set(e.seq, { decided: ruled.get(d.input), approval: askedFor.get(d.input) })
    }
  }
  const readDecision = (seq: number, d: Obj, withheld: boolean): PageReadDecision | null => {
    const { decided, approval } = judgedBefore.get(seq) ?? { decided: undefined, approval: undefined }
    // Un appel qui portait un secret n'a pas d'empreinte d'entrée, et le socle l'a refusé (R157).
    if (!decided) return withheld && d.ok === false ? { kind: "refused", why: "secret", rule: null, ruleId: null } : null
    if (decided.effect === "deny") {
      const why = decided.ruleId === TOO_LONG_TO_ASK ? "tooLong" as const : decided.ruleId === NO_SECRET ? "secret" as const : "rule" as const
      return { kind: "refused", why, rule: ruleOf(decided.ruleId), ruleId: decided.ruleId }
    }
    if (decided.effect === "ask") {
      // La réponse se cherche par son numéro, où qu'elle soit : chaque demande a le sien.
      const answered = approval !== undefined ? answers.get(approval) : undefined
      return { kind: "asked", answer: answered?.answer ?? null, who: answered?.who ?? null }
    }
    return { kind: "allowed" }
  }
  const reads: PageRead[] = events.filter((e) => e.type === "action.result" && data(e).kind === "read").map((e) => {
    const d = data(e)
    const action = d.action === "web.search" ? "web.search" as const : "web.fetch" as const
    const what = (action === "web.search" ? str(d.query) : str(d.url)) ?? ""
    const withheld = what === WITHHELD
    const given = action === "web.fetch" && sources && !withheld ? providedBy(what, sources) : null
    const source: PageSource | null = action !== "web.fetch" || sources === null || withheld ? null
      : given === null ? { kind: "found" } : given.from === "task" ? { kind: "task" } : { kind: "workspace", by: who(given.by) }
    const got = isObj(d.received) ? d.received : null
    return {
      seq: e.seq, at: str(d.readAt) ?? e.at, action, what, withheld, ok: d.ok !== false, status: num(d.status),
      statusText: str(d.statusText), bytes: num(d.bytes), results: Array.isArray(d.results) ? d.results.length : null, source,
      received: got && typeof got.sha256 === "string" ? { sha256: got.sha256, chars: num(got.chars) } : null,
      decision: readDecision(e.seq, d, withheld),
    }
  })
  // Les fichiers que l'agent a demandé à lire avec son outil de lecture, à la décision qui les a jugés : le dossier ne garde
  // pas d'autre trace de telles lectures. Le nom est celui que l'agent a écrit, ramené à la copie par le runner.
  const fileReads: PageFileRead[] = []
  for (const e of events) {
    const d = data(e)
    if (e.type !== "action.decided" || d.kind !== "decision" || e.actor.kind !== "rule") continue
    const facts = Array.isArray(d.facts) ? d.facts.filter(isObj) : []
    const path = facts[0]?.action === "file.read" ? str(facts[0].path) : null
    if (path === null) continue
    const approval = typeof d.approval === "number" ? answers.get(d.approval) : undefined
    const why = e.actor.id === TOO_LONG_TO_ASK ? "tooLong" as const : e.actor.id === NO_SECRET ? "secret" as const : "rule" as const
    const decision: PageReadDecision = d.effect === "deny" ? { kind: "refused", why, rule: ruleOf(e.actor.id), ruleId: e.actor.id }
      : d.effect === "ask" ? { kind: "asked", answer: approval?.answer ?? null, who: approval?.who ?? null }
      : { kind: "allowed" }
    fileReads.push({ seq: e.seq, path, decision, outside: facts.some((f) => f.action === undefined) })
  }
  // 3. Ce qui a été refusé, nommé : ce que l'agent voulait faire, dans ses mots, et ce qui l'a refusé. Une lecture de fichier ou
  // du web refusée se nomme déjà en rubrique 2 ; une sortie de TaskForce refusée se dit par son outil.
  const refusals: PageRefusal[] = []
  for (const e of events) {
    const d = data(e)
    if (e.type === "exit.result" && d.effect === "deny") {
      // Après une demande, la personne qui l'a refusée ; une demande expirée, ou que TaskForce a refusée, laisse le refus à
      // TaskForce. Sans demande ni règle, c'est TaskForce qui n'a pas fait la sortie, pour la raison qu'il dit.
      const ruleId = str(d.rule)
      const approval = asksOfExits.get(e.seq)
      const answer = approval !== undefined ? answers.get(approval) : undefined
      const by = answer?.answer === "DENIED" ? "person" as const : approval !== undefined || ruleId === null ? "taskforce" as const : "rule" as const
      refusals.push({ seq: e.seq, what: null, tool: str(d.tool), by, rule: by === "rule" ? ruleOf(ruleId) : null, ruleId,
        who: by === "person" ? answer?.who ?? null : null, why: by === "taskforce" ? str(d.text) : null })
      continue
    }
    if (e.type !== "action.decided" || d.kind !== "decision" || e.actor.kind !== "rule") continue
    const facts = Array.isArray(d.facts) ? d.facts.filter(isObj) : []
    const action = str(facts[0]?.action)
    if (action === "file.read" || action === "web.search" || action === "web.fetch") continue
    const tool = str(d.tool)
    const ours = tool !== null && TASKFORCE_TOOLS.has(tool)
    const what = ours ? null : str(d.text) ?? str(facts[0]?.command) ?? str(facts[0]?.path) ?? str(facts[0]?.query)
    const answer = typeof d.approval === "number" ? answers.get(d.approval) : undefined
    if (d.effect === "deny") {
      const by = TOO_LONG.has(e.actor.id) ? "tooLong" as const : e.actor.id === GIT_SETTINGS ? "gitSettings" as const : "rule" as const
      refusals.push({ seq: e.seq, what, tool, by, rule: ruleOf(e.actor.id), ruleId: e.actor.id, who: null, why: null })
    } else if (d.effect === "ask" && answer?.answer === "DENIED") {
      refusals.push({ seq: e.seq, what, tool, by: "person", rule: null, ruleId: e.actor.id, who: answer.who, why: null })
    }
  }
  const fromTaskForce = originCheck(String(file.format), events)
  const reading: PageReading = { kept: file.format === FORMAT_2, decidedOnly: reads.length === 0 ? webDecisions : 0, reads,
    commands, taskforce: fromTaskForce.reads?.tools ?? null, unsaid: fromTaskForce.unsaid, files: fileReads }

  // 4. Les vérifications, et 5. ce qui ne l'a pas été.
  // Une décision sur le résultat sans la fin de la mission : la mission n'est pas en cours, son dossier a perdu sa fin, et le
  // verdict le dit (R159 de #552, relecture du sixième tour, c-d). Un dossier scellé ne l'est qu'à la fin, ou tard : sa
  // mission n'est plus en cours, et une fin qui lui manque se dit aussi (septième tour, c-d-bis).
  const running = started !== undefined && ended === undefined && predicate === null && endMissing(events) === null
  const checks: PageCheck[] = []
  const notChecked: NotChecked[] = []
  let uncountedTests: PageUncountedTests | null = null
  let testedBeforeMove: number | null = null
  const tests = events.filter((e) => e.type === "test.result")
  const lastTest = tests.at(-1)
  const t = lastTest ? data(lastTest) : null
  if (t && t.configured === false) {
    notChecked.push({ kind: "noTests" })
  } else if (t && t.ran === false) {
    notChecked.push({ kind: "testsNotRun", why: str(t.text) })
  } else if (t) {
    const output = isObj(t.output) ? t.output : null
    const ownDefinition = Array.isArray(t.definitionChanged) ? t.definitionChanged.filter((p): p is string => typeof p === "string") : []
    if (ownDefinition.length > 0) {
      // Un repère `taskforce:changes-unread` : le runner n'a pas pu lire ce que la branche change, et ne dit pas que rien n'a
      // changé. Le résultat ne compte pas non plus.
      // La branche a changé ce qui dit comment ses tests tournent : leur résultat ne compte pas comme une vérification.
      notChecked.push({ kind: "testsOwnDefinition", paths: ownDefinition })
      uncountedTests = { label: str(t.command) ?? str(t.tool) ?? "tests", result: t.passed === true ? "passed" : "failed" }
    } else {
      checks.push({ what: "tests", label: str(t.command) ?? str(t.tool) ?? "tests", result: t.passed === true ? "passed" : "failed",
        by: "runner", proof: output ? str(output.sha256) : null, passedCount: num(t.passedCount), total: num(t.total),
        definitions: Array.isArray(t.definitions) ? t.definitions.filter((p): p is string => typeof p === "string") : [] })
    }
    if (t.passed !== true) notChecked.push({ kind: "testsFailed" })
    const reverted = lastTest ? events.some((e) => e.seq > lastTest.seq && e.type === "action.result" && data(e).kind === "revert"
      && data(e).ok === true) : false
    if (reverted) notChecked.push({ kind: "testsStale" })
    testedBeforeMove = lastTest ? events.find((e) => e.seq > lastTest.seq && e.type === "exit.result" && data(e).effect === "deny"
      && str(data(e).rule) === null && str(data(e).text) === BRANCH_MOVED)?.seq ?? null : null
  } else if (running) {
    notChecked.push({ kind: "noTestYet" })
  } else if (changes.commits === null || changes.commits === 0) {
    if (changes.status === "DONE") notChecked.push({ kind: "noCode" })
    else notChecked.push({ kind: "noTestRecord" })
  } else {
    notChecked.push({ kind: "noTestRecord" })
  }
  if (judged > 0) {
    checks.push({ what: "rules", label: "rules", result: "judged", by: "rules", proof: pageClass.digest, passedCount: null, total: judged,
      definitions: [] })
  }
  // La liste de l'issue : ce que l'agent de cette mission a coché est sa déclaration ; ce qui était coché sans que le dossier
  // dise par qui (avant la mission, par un essai précédent, à la main) ne compte pas pour elle (R211, R159 P3).
  const declared = new Map<number, boolean>()
  for (const e of notes("checklist.checked")) {
    const d = data(e)
    if (typeof d.item === "number") declared.set(d.item, d.done === true)
  }
  const listNote = notes("checklist").at(-1)
  const items = listNote && Array.isArray(data(listNote).items) ? (data(listNote).items as unknown[]).filter(isObj) : []
  const byAgent: string[] = []
  const unattributed: string[] = []
  const open: string[] = []
  for (const item of items) {
    const text = textOf(item.text)
    const label = text.state === "text" ? text.text : `#${String(item.id)}`
    if (item.done !== true) open.push(label)
    else if (typeof item.id === "number" && declared.get(item.id) === true) byAgent.push(label)
    else unattributed.push(label)
  }
  if (byAgent.length > 0) notChecked.push({ kind: "declaredByAgent", items: byAgent })
  if (unattributed.length > 0) notChecked.push({ kind: "doneUnattributed", items: unattributed })
  if (open.length > 0) notChecked.push({ kind: "openItems", items: open })
  if (changes.summary.state !== "none") notChecked.push({ kind: "summary" })
  if (changes.commits !== null && changes.commits > 0) notChecked.push({ kind: "noReviewer" })
  if (pullRequest) notChecked.push({ kind: "ciNotRead" })
  // Ce que l'agent a lu sur le web : d'où et son empreinte, jamais si c'est vrai (ADR-032).
  if (reads.some((r) => r.ok)) notChecked.push({ kind: "webContent" })
  if (checks.length === 0 && !notChecked.some((n) => n.kind === "noTestRecord" || n.kind === "noTestYet")) {
    notChecked.push({ kind: "nothingChecked" })
  }

  // 6. Les décisions : chaque accord sur l'action exacte, chaque geste, la décision de fin.
  const asks = new Map<number, Obj>()
  for (const e of events) {
    const d = data(e)
    if (e.type === "action.decided" && typeof d.approval === "number" && d.effect === "ask") asks.set(d.approval, d)
  }
  const decisions: PageDecision[] = []
  for (const e of events) {
    const d = data(e)
    const ask = typeof d.approval === "number" ? asks.get(d.approval) : undefined
    const writtenRef = ask && isObj(ask.written) ? str(ask.written.sha256) : null
    const ruleId = str(d.rule) ?? str(ask?.rule)
    const base = {
      seq: e.seq, at: e.at, who: actor(e), reason: str(d.reason), askedBy: str(d.askedBy) ?? str(ask?.askedBy), tool: str(d.tool) ?? str(ask?.tool),
      action: str(d.summary) ?? str(ask?.summary), rule: ruleOf(ruleId), ruleId, input: str(ask?.input),
      written: writtenRef, scope: str(d.scope), choice: str(d.choice), where: "taskforce" as const, erased: null,
    }
    if (e.type === "human.decision" && typeof d.approval === "number") {
      decisions.push({ ...base, kind: d.decision === "SIGNED" ? "signature" : "approval", decision: String(d.decision ?? "") })
    } else if (e.type === "action.decided" && typeof d.approval === "number" && d.effect === "deny" && e.actor.kind === "server") {
      decisions.push({ ...base, kind: "expired", decision: "EXPIRED", who: null, where: "taskforce" })
    } else if (e.type === "action.decided" && d.kind === "decision" && e.actor.kind === "rule" && TOO_LONG.has(e.actor.id)
      && d.effect === "deny") {
      // Une demande d'accord ne part jamais sur un fait coupé (troisième tour de #551, C1), ni sur une action qu'elle ne
      // montrerait pas entière : le runner refuse l'action. `ruleId` dit lequel, pour la phrase. La page lit l'effet, pas le
      // nom : sous un autre effet, ce n'est pas un refus du runner (R159 de #567, M4).
      const facts = Array.isArray(d.facts) && isObj(d.facts[0]) ? d.facts[0] : {}
      decisions.push({ ...base, kind: "tooLong", decision: "DENIED", who: null, where: "runner",
        action: str(d.text) ?? str(facts.command) ?? str(facts.path), rule: null, ruleId: e.actor.id })
    } else if (e.type === "action.decided" && d.kind === "decision" && e.actor.kind === "rule" && e.actor.id === GIT_SETTINGS
      && d.effect === "deny") {
      // Un agent ne change pas les réglages de git : le runner refuse la commande, sans rien demander. Sous un autre effet, ce
      // n'est pas un refus du runner.
      const facts = Array.isArray(d.facts) && isObj(d.facts[0]) ? d.facts[0] : {}
      decisions.push({ ...base, kind: "gitSettings", decision: "DENIED", who: null, where: "runner",
        action: str(d.text) ?? str(facts.command), rule: null, ruleId: e.actor.id })
    } else if (e.type === "human.decision" && typeof d.decision === "string" && GESTURES.has(d.decision)) {
      const merger = d.decision === "MERGE" ? (refText(d.by) ?? str(d.by)) : null
      decisions.push({ ...base, kind: "gesture", decision: d.decision, action: str(d.pullRequest) ?? str(d.path),
        who: merger ? { kind: "named", name: merger } : base.who, rule: null, ruleId: null, input: null, written: null, scope: null,
        where: d.decision === "MERGE" ? "github" : "taskforce" })
    } else if (e.type === "human.decision" && d.kind === "erased") {
      decisions.push({ ...base, kind: "erased", decision: "ERASED", erased: str(d.what), action: null, rule: null, ruleId: null,
        input: null, written: null, scope: null, where: "taskforce" })
    }
  }
  const final = [...decisions].reverse().find((d) => d.kind === "gesture" && END_GESTURES.has(d.decision)) ?? null
  // Sous quel oui les derniers tests ont tourné, tel que le runner le rapporte : un oui gardé plus tôt, d'où il vient (la clé
  // de la tâche, la mission, la date, rien d'autre) ; sinon celui de cette mission, gardé sur le poste ou non.
  const earlier = t && isObj(t.allowedEarlier) ? t.allowedEarlier : null
  const testsAsk = lastTest ? [...decisions].reverse().find((d) => d.kind === "approval" && d.decision === "ALLOWED" && d.askedBy === "runner"
    && d.tool === PROJECT_TESTS && d.seq < lastTest.seq) : undefined
  // Un oui plus ancien que le dossier contredit : cette mission a aussi demandé ce oui (la demande, comme le vérificateur), ou il
  // viendrait d'elle.
  const askedToo = events.find((e) => e.type === "action.decided" && e.actor.kind === "server" && data(e).askedBy === "runner"
    && data(e).tool === PROJECT_TESTS)
  const sameMission = earlier !== null && num(earlier.run) !== null && num(earlier.run) === num(s.mission)
  const testsYes: PageTestsYes | null = earlier ? {
    decisionSeq: null,
    kept: null,
    earlier: { run: num(earlier.run), issue: str(earlier.issue) !== null && ISSUE_KEY.test(String(earlier.issue)) ? String(earlier.issue) : null,
      at: str(earlier.at) !== null && INSTANT.test(String(earlier.at)) ? String(earlier.at) : null },
    disagrees: askedToo || sameMission ? { asked: askedToo?.seq ?? null, sameMission } : null,
  } : t && typeof t.kept === "boolean" && testsAsk ? { decisionSeq: testsAsk.seq, kept: t.kept, earlier: null, disagrees: null } : null

  // 7. Le modèle.
  const agentNote = notes("agent").at(-1)
  const a = agentNote ? data(agentNote) : {}
  const sAgent = isObj(s.agent) ? s.agent : {}
  const session = isObj(runner.session) && typeof runner.session.sha256 === "string"
    ? { sha256: runner.session.sha256, bytes: num(runner.session.bytes) } : null
  const model: PageModel = {
    known: agentNote !== undefined,
    agent: str(sAgent.kind) ?? (isObj(header.agent) ? str(header.agent.kind) : null),
    agentVersion: str(a.version),
    chosen: str(sAgent.model),
    configured: str(a.configured),
    model: str(a.model),
    served: Array.isArray(a.served) ? a.served.filter((m): m is string => typeof m === "string" && m.length > 0) : [],
    provider: str(a.provider),
    providerFrom: str(a.providerFrom),
    fingerprint: str(a.fingerprint),
    session,
  }

  // Ce que vaut le dossier lui-même.
  const key = predicate && isObj(predicate.key) ? predicate.key : {}
  const witnessNote = notes("witness").at(-1)
  const w = witnessNote ? data(witnessNote) : null
  // Ce que la page a vérifié du témoin : sa tête est-elle celle de la chaîne (R159 de #552, second tour, V1) ?
  const witnessCheck = witnessNote ? check?.details?.witnesses.find((c) => c.seq === witnessNote.seq) : undefined
  const witnessAt = w ? num(w.seq) : null
  // Chaque tête que nomment les notes du témoin, reprises comprises : le commentaire de la mission montre l'une d'elles, que le
  // serveur retrouve par toute tête scellée du dossier (R159 de #552, relecture du neuvième tour, C).
  const heads = witnessHeads(events)
  // La pull request que nomme la fin de la mission sous la tête que le témoin ancre ; sans témoin, celle de la dernière fin
  // (R159 de #552, cinquième tour, Z1). Une fin écrite après cette tête ne compte pas : seul le sceau la couvre. La lecture
  // et la comparaison sont celles du vérificateur partagé, que la consigne fait lancer (sixième tour).
  const endedUnderHead = endUnder(events, witnessAt)
  const anchor = endedUnderHead ? pullRequestOf(data(endedUnderHead).resultUrl) : null
  const witnessLink = w ? (str(w.comment) ?? str(w.pullRequest)) : null
  // Le lien de la note ne vaut que s'il mène à cette pull request, elle-même ou l'un de ses commentaires : lu comme le serveur
  // lit une pull request, du même numéro (septième tour, c-b). La page ne le lie ni ne l'écrit jamais (A1).
  const linkOk = leadsTo(witnessLink, anchor)
  // Sept jours après la fin, TaskForce cesse de reprendre un témoin que GitHub a empêché (troisième tour de #551, c-d).
  const endedAt = shownEnd ? parseServerDate(shownEnd.at) : null
  const until = endedAt && !Number.isNaN(endedAt.getTime()) ? new Date(endedAt.getTime() + 7 * 24 * 3600 * 1000).toISOString() : null
  // Le plafond du dossier, que seul le serveur constate ; le runner a ses propres limites (tours, durée), dites autrement.
  const capped = events.find((e) => e.type === "limit.reached" && e.actor.kind === "server" && typeof data(e).max === "number")
  const seq = predicate ? num(predicate.seq) : null
  const headerFromChain = typeof s.mission === "number" && typeof s.workspace === "string"
  const record: PageRecord = {
    events: all.length,
    root: file.root,
    headerFromChain,
    seal: predicate && seq !== null ? {
      seq,
      sealedAt: str(predicate.sealedAt),
      keyId: str(key.id),
      custody: key.custody === "separate-machine" ? "separate-machine" : "same-machine",
      kept: key.kept !== false,
      coversAll: seq === all.length,
      late: predicate.late === true,
    } : null,
    unused: events.length < all.length ? { from: events.length + 1, to: all.length } : null,
    expected: heads,
    witness: w && witnessNote ? { written: w.written === true, root: str(w.root), seq: witnessAt,
      reason: str(w.reason), key: str(w.key), pageLinked: typeof w.pageLinked === "boolean" ? w.pageLinked : null,
      pageLeftOut: str(w.pageLeftOut), linkOk, endedAtHead: endedUnderHead !== undefined, headless: witnessHeadless(w, events),
      holds: witnessCheck ? witnessCheck.holds : null,
      chainRoot: witnessAt !== null ? (all[witnessAt - 1]?.hash ?? null) : null,
      retrying: w.written !== true && w.retrying === true, until,
      abandoned: w.written !== true && w.abandoned === true, notedAt: witnessNote.at } : null,
    anchor,
    gaps: notes("gap").map((e) => ({ from: num(data(e).from) ?? 0, to: num(data(e).to), noted: e.seq })),
    runnerFacts: s.runnerFacts === "agent-machine",
    legacyErasures: notes("erased").filter((e) => data(e).legacy === true).map((e) => {
      const seqs = data(e).events
      return { at: e.at, events: Array.isArray(seqs) ? seqs.filter((n): n is number => typeof n === "number") : [] }
    }),
    cap: capped ? { seq: capped.seq, max: num(data(capped).max) ?? 0, stopped: data(capped).stopped === true } : null,
  }

  return {
    mission: { id: num(s.mission) ?? num(header.id), workspace: str(s.workspace) ?? str(header.workspace), issue: pageRequest.issue },
    running,
    // Le début d'une chaîne d'avant la 1.18 ne couvre pas l'en-tête ; celui d'un dossier plus récent le couvre toujours (d-c).
    older: started !== undefined && !headerFromChain && legacy,
    legacy,
    addresses,
    request: pageRequest,
    reading,
    changes,
    classOf: { ...pageClass, refusals, refusedByPerson: [...askedApprovals].filter((id) => answers.get(id)?.answer === "DENIED").length },
    checks,
    notChecked,
    decisions,
    testsYes,
    uncountedTests,
    testedBeforeMove,
    end: final,
    model,
    record,
    check,
  }
}
