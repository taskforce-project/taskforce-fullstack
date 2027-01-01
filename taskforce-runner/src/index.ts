#!/usr/bin/env node
/**
 * Runner local de délégation TaskForce (ADR-013).
 *
 *   TaskForce (« Assign to Claude Code »)  ->  run QUEUED
 *   runner : claim  ->  worktree git  ->  Claude Code sans interface + serveur MCP de l'instance (session déléguée)
 *          ->  chronologie en direct et validations dans l'app  ->  commits  ->  push + pull request
 *          ->  résultat posté  ->  issue en « In review by AI »
 *
 * Modèle « pull » : le backend ne peut pas joindre un poste local, c'est le runner qui vient chercher le
 * travail. Il ne fusionne jamais rien : la décision reste humaine.
 *
 * Options : `--check` (vérifie l'installation, ne réclame rien), `--once` (traite au plus un run puis sort),
 * `--accept-settings` (accepte un changement des réglages de Claude Code qu'une alerte de la porte a vu).
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { runAgent, type AgentOutcome } from "./agent.js";
import { ApiError, TaskforceApi, type Claim, type Delivery, type Ruling, type RunResult } from "./api.js";
import { askInTaskForce, requestDecision } from "./approvals.js";
import {
  ChangeTracker, committedTestDefinitions, countedFiles, liveIndexPath, pullRequestPaths, removeLiveIndex, repoChanges, scratchChanges,
} from "./changes.js";
import { LiveMissions, pollCommands } from "./commands.js";
import { acceptSettings, holdFile, MissionGate } from "./checkpoints.js";
import { gateHome, loadConfig, type RepoConfig, type RunnerConfig } from "./config.js";
import { EventRelay } from "./events.js";
import {
  allowedWhy, canCover, exitFacts, judgeAtVisibility, judgeExit, judgeOpening, judgePush, OPENED_AS_SHOWN, pushedLine, visibilityAgain,
  type ExitVerdict, type PushVerdict,
} from "./exits.js";
import { failureMessage } from "./failure.js";
import {
  commitsOf, finalizeCommits, gitIdentity, headSha, inertCommitsAt, missionCommits, openPullRequest, originAddress, originReadsWhereItPushes, originRefusal,
  addressHeld, gitSettings, pushChecked, treeOf,
  originRepo, prepareWorktree, pullRequestHead, pullRequestText, remoteBase, remoteHead,
  removeWorktree, reopenWorktree, repoVisibility, resolveRepo, runSetup, type Worktree,
} from "./git.js";
import { ConfigGuard, homeRelative, POLICY_KEY, policyGateKeys, readPolicy } from "./guard.js";
import { decide, type Facts } from "./harness/engine/rules-engine.js";
import { Exposure } from "./harness/exposure.js";
import { verifiedBundle } from "./harness/verify.js";
import { startHeartbeat } from "./heartbeat.js";
import { log } from "./log.js";
import { resolveCommand, run } from "./proc.js";
import { agentProblem, PROBLEM_TEXT, Readiness, signedIn, type AgentProblem } from "./readiness.js";
import { CHANGES_UNREAD } from "./test-definitions.js";
import { ApprovedTests, runProjectTests } from "./tests.js";
import { cut, cutEnd } from "./text.js";
import { followsSettings, MIN_CLAUDE_CODE, supportsApprovals } from "./version.js";

// Lancé par l'app desktop avec le Node d'Electron (ELECTRON_RUN_AS_NODE) : ni git, ni gh, ni Claude Code ne doivent
// en hériter.
delete process.env.ELECTRON_RUN_AS_NODE;

/** Assez court pour qu'un « Stop » dans TaskForce arrête l'agent en quelques secondes (R138). */
const HEARTBEAT_MS = 5_000;

/**
 * Une règle refuse la mission au départ (par exemple sur un dépôt public) : ce n'est pas une panne. Le résultat le dit
 * (`refused`), et TaskForce affiche « Not started » avec la raison, pas « Agent failed » (R38).
 */
class MissionNotStarted extends Error {}
/** Marge gardée sur la durée de vie du jeton de session : l'agent doit finir avant son expiration. */
const TOKEN_SAFETY_MS = 3 * 60_000;

/** Dossier de travail jetable d'une tâche sans dépôt : `<home>/scratch/run-<id>`, vidé s'il existait déjà. */
function prepareScratch(home: string, runId: number): string {
  const dir = join(home, "scratch", `run-${runId}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Jeton NEUF pour la session de l'agent (durée de vie entière), et durée d'agent ramenée sous cette durée
 * de vie : l'agent doit finir avant l'expiration du jeton.
 */
async function startAgentSession(config: RunnerConfig, api: TaskforceApi): Promise<{ agentConfig: RunnerConfig; token: string }> {
  const session = await api.token(true);
  const budgetMs = session.expiresAt - Date.now() - TOKEN_SAFETY_MS;
  const timeoutMinutes = Math.max(1, Math.min(config.agent.timeoutMinutes, Math.floor(budgetMs / 60_000)));
  if (timeoutMinutes < config.agent.timeoutMinutes) {
    log.warn(`Agent time limit lowered to ${timeoutMinutes} min: that is the lifetime of the session token.`);
  }
  return { agentConfig: { ...config, agent: { ...config.agent, timeoutMinutes } }, token: session.token };
}

/**
 * Avant chaque mission, pas seulement par `--check` : la version de Claude Code qui tient la garde fermée (hooks avec
 * `onFailure`, 2.1.295), et sa connexion. Plus ancienne, un hook injoignable laisserait passer l'action ; déconnectée,
 * la mission échouait au démarrage (recette du 29/10/2026). Et un git qui suit les réglages du runner (version.ts). Sinon,
 * la mission ne part pas.
 */
async function ensureAgentReady(config: RunnerConfig): Promise<void> {
  const problem = await agentProblem(config);
  if (problem) throw new Error(PROBLEM_TEXT[problem]);
}

/** Durée maximale des tests du projet (S1) : au-delà, ils sont arrêtés et le résultat le dit. */
const TEST_TIMEOUT_MS = 15 * 60_000;

/**
 * Une décision du runner pour la chronologie et le dossier de preuve : une sortie (`exit`), faite ou non, ou le
 * démarrage de la mission (`decision`, au seul dossier), numérotée à la suite de celles de l'agent. Elle part avant la
 * suite (l'ordre du dossier est celui du run) ; un échec d'envoi n'arrête rien, le lot repart, ou le dossier marque le trou.
 */
async function traceExit(relay: EventRelay, tool: string, verdict: ExitVerdict, kind: "exit" | "decision" = "exit", facts?: Facts): Promise<void> {
  relay.push([{ kind, tool, text: verdict.why, effect: verdict.go ? "allow" : "deny", ...(verdict.rule ? { rule: verdict.rule } : {}),
    ...(facts ? { facts: [facts] } : {}) }]);
  await relay.flush();
}

/** Ce que le runner garde d'une mission sur ce poste, à part : la session brute de l'agent, la sortie des tests. */
function evidenceDir(home: string, runId: number): string {
  return join(home, "evidence", `run-${runId}`);
}

/**
 * Ce que dit la mission quand la branche a bougé pendant les tests, ou après que TaskForce l'a lue : le commit qui partirait
 * n'est pas celui que TaskForce a testé, que les règles jugent et que la carte montre. Rien ne part.
 */
const BRANCH_MOVED = "the branch changed while the tests ran, so TaskForce pushed nothing";
const BRANCH_DRIFTED = "the branch changed after TaskForce read it, so TaskForce pushed nothing";
/**
 * La cause probable d'une branche qui bouge pendant les tests, et quoi faire : sans elle, chaque relance finirait de même. Le
 * réglage porte son nom dans l'app (les réglages du projet, carte du dépôt).
 */
const TESTS_COMMIT = "If the project's test command makes commits, change it in the project's settings, under “Tests after an agent's work”, then run the task again.";

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Le dernier commit de la branche de l'agent ; absent s'il ne se lit pas. */
async function headOf(dir: string): Promise<string | undefined> {
  const probe = await run("git", ["-C", dir, "rev-parse", "HEAD"]).catch(() => null);
  const sha = probe?.code === 0 ? probe.stdout.trim() : "";
  return /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}

function logOutcome(outcome: AgentOutcome): void {
  const meta = [outcome.turns !== null ? `${outcome.turns} turn${outcome.turns === 1 ? "" : "s"}` : "", outcome.costUsd !== null ? `${outcome.costUsd.toFixed(2)} USD` : ""]
    .filter(Boolean).join(", ");
  log.info(`Claude Code finished (${outcome.ok ? "success" : "failure"}${meta ? `, ${meta}` : ""})`);
}

/** Traite un run réclamé, jusqu'au résultat posté. Ne lève jamais : tout échec devient un résultat FAILED. */
async function processRun(config: RunnerConfig, api: TaskforceApi, claim: Claim, live: LiveMissions, shutdown?: AbortSignal): Promise<void> {
  log.info(`Run #${claim.runId} claimed: ${claim.issueKey} - ${claim.title}`);
  const heartbeat = startHeartbeat(api, claim.runId, HEARTBEAT_MS);
  // TaskForce arrête la mission par la réponse à ses événements : le dossier a atteint son plafond, ou la mission n'est
  // plus à ce runner (R159 de #551, troisième tour, c-c). Sans attendre le prochain signe de vie.
  const stopped = new AbortController();
  // L'agent s'arrête si le runner s'arrête, ou si la personne a arrêté la mission dans TaskForce (R138), ou si TaskForce
  // l'arrête au plafond du dossier.
  const signal = AbortSignal.any([...(shutdown ? [shutdown] : []), heartbeat.closed, stopped.signal]);

  let result: RunResult;
  let worktree: Worktree | null = null;
  let repo: RepoConfig | null = null;
  let scratch: string | null = null;
  // Rien n'est parti parce qu'un réglage de git l'aurait envoyé ailleurs : le dossier de travail reste, la personne part de là.
  let held = false;
  const liveIndex = liveIndexPath(config.home, claim.runId);
  // La chronologie de la mission, numérotée d'un bout à l'autre du run : un lot perdu laisse un trou que le dossier marque.
  const relay = new EventRelay(api, claim.runId, {
    onStop: (why) => {
      if (stopped.signal.aborted) return;
      log.info(why === "cap"
        ? `Run #${claim.runId}: its record reached its cap in TaskForce, which stops the mission: the agent stops.`
        : `Run #${claim.runId} ended in TaskForce: the agent stops.`);
      stopped.abort();
    },
  });
  const kept = evidenceDir(config.home, claim.runId);
  let session: RunResult["session"];
  let usage: RunResult["usage"];
  let head: string | undefined;
  const onConversation = (tell: ((text: string) => boolean) | null): void => {
    if (tell) live.attach(claim.runId, tell);
    else live.detach(claim.runId);
  };
  try {
    // Pas de mission sans règles : paquet absent ou empreinte qui ne tient pas, le run finit en échec ici.
    const rules = verifiedBundle(claim.rules);
    log.info(`Rules v${rules.version} (${rules.rules.length} rules, ${rules.digest?.slice(0, 15)}...)`);
    await ensureAgentReady(config);
    // Ce qui tient la porte du côté de Claude Code, relevé avant que le dépôt ne fasse quoi que ce soit (guard.ts), et ses
    // points de contrôle (checkpoints.ts), qui encadrent la mission de bout en bout. L'alerte est celle du compte de
    // l'ordinateur, la même pour chaque runner du compte.
    const guard = await ConfigGuard.begin();
    const gate = MissionGate.forRunner(config, guard, relay, claim.runId, claim.issueKey);
    // Ce que TaskForce demande lui-même porte ce que les règles ont jugé : le serveur le rejuge, et sait qui peut l'accorder.
    const waitMs = config.agent.approvalTimeoutMinutes * 60_000;
    const ask = (tool: string, summary: string, ruling?: Ruling): Promise<boolean> =>
      askInTaskForce(api, claim.runId, tool, summary, waitMs, undefined, "runner", ruling);
    const askApproval = (tool: string, summary: string, ruling: Ruling) =>
      requestDecision(api, claim.runId, tool, summary, waitMs, undefined, "runner", ruling);
    const visibility = claim.repoFullName ? await repoVisibility(claim.repoFullName) : null;
    // Ce que la mission a en main pour le socle (R158) : les données de l'entreprise, le contenu d'une issue importée, le
    // contenu du dehors de ce qu'une reprise continue (B3), puis ce qu'elle prend du web.
    const exposure = Exposure.forMission(claim.repoFullName, visibility, claim.importedFrom, claim.followUp,
      claim.writtenByAgent === true || claim.commentByAgent === true,
      claim.textFromTitles === true || claim.projectNameMarked === true);
    // Un serveur plus ancien ne dit pas d'où viennent les textes qu'il rend : rien n'y est marqué, et le dossier le dit.
    if (claim.projectNameMarked === undefined) log.info("This server did not say where the texts it gives come from.");
    // Le démarrage lui-même passe par les règles (R33 : pas de mission sur un dépôt public avant S1) : la première étape de
    // la préparation, une fois levée l'alerte d'une mission d'avant.
    const judgeStart = async (): Promise<void> => {
      const facts: Facts = { action: "mission.start", ...(visibility ? { repoVisibility: visibility } : {}), ...exposure.facts() };
      const start = await judgeExit(rules, facts,
        "Start the mission", `Start ${claim.issueKey} on ${claim.repoFullName ?? "a scratch folder"} (${visibility ?? "no repository"})`, ask);
      // Avec ses faits, le dossier rejuge le démarrage ; pas quand une personne l'a tranché : sa demande les porte déjà.
      await traceExit(relay, "mission.start", start, "decision", decide(rules, facts).effect === "ask" ? undefined : facts);
      if (!start.go) throw new MissionNotStarted(start.reason ? `${start.reason}.` : `This mission does not start: ${start.why}.`);
    };
    if (claim.repoFullName) {
      const repoName = claim.repoFullName;
      const followUp = claim.followUp ?? null;
      // La porte encadre la mission (checkpoints.ts) : une alerte d'une mission d'avant qui tient encore l'arrête avant la
      // préparation ; la porte est relevée avant l'agent (la préparation du dépôt a tourné), après lui, avant tout commit,
      // et après les tests, avant que rien ne sorte du poste.
      const mission = await gate.around({
        prepare: async () => {
          await judgeStart();
          const repo = await resolveRepo(config.repos, config.autoClone, config.home, repoName);
          const open = followUp
            ? await reopenWorktree(repo, followUp.worktreeRun, followUp.branch, followUp.base, config.home)
            : await prepareWorktree(repo, claim, config.home);
          log.info(`Worktree ready: ${open.path} (branch ${open.branch}, base ${open.base})`);
          await runSetup(open, repo.setup);
          // L'identité git de la personne, relue avant que l'agent travaille : les commits partent sous elle, quoi qu'il
          // règle ou écrive. Sans identité, elle se relit à la fin, et git dit ce qui manque.
          const identity = await gitIdentity(open.path).catch(() => undefined);
          // Les réglages de git, relevés après la préparation et avant l'agent : rien ne part s'ils changent ensuite.
          const settings = await gitSettings(open.path);
          // Les changements sous les yeux (R139) : ce que porte le dossier de travail contre le commit d'où part la mission.
          const changes = new ChangeTracker(api, claim.runId, () => repoChanges(open.path, open.baseSha, liveIndex));
          // Un premier relevé tout de suite : ce que la branche porte déjà sur une reprise, et TaskForce sait qu'il peut suivre.
          await changes.publish();
          return { repo, open, changes, identity, settings };
        },
        agent: async ({ open, changes }) => {
          const { agentConfig, token } = await startAgentSession(config, api);
          log.info("Claude Code at work (follow it live in TaskForce)...");
          const run = await runAgent(agentConfig, claim, open.path, token, {
            mode: "repo", branch: open.branch, signal, rules, exposure, onWrite: () => changes.touch(), onConversation,
            relay, sessionFile: join(kept, "session.jsonl"), guard,
          }, api);
          session = run.session;
          usage = run.usage;
          logOutcome(run);
          return run;
        },
        // Même en échec, ce que l'agent a écrit se voit : le dossier de travail est gardé.
        stopped: ({ changes }) => changes.finish(),
        then: async (outcome, { repo, open, changes, identity, settings }) => {
          // Les commits de la mission se comptent depuis son départ, sans ce que le dépôt a déjà sur sa branche de base.
          const commits = await finalizeCommits(open, claim, config.agent.attribution, identity, await remoteBase(open, repo));
          if (commits > 0) head = await headOf(open.path);
          // L'état final, relu dans les commits : ce que les tests écriront ensuite ne compte pas.
          await changes.finish(() => repoChanges(open.path, open.baseSha));
          // S1 (R32) : les tests du projet, lancés par le runner sur le travail de l'agent, jamais par l'agent. Après les
          // commits : ce que les tests écrivent (couverture, rapports) ne part pas avec la branche.
          let report = outcome.text;
          // Les tests tels que le runner les a lancés : une ligne des faits de la pull request, jamais une phrase de l'agent.
          let testsFact = "No test command is set for this project: no test ran.";
          let testOutput: string | undefined;
          let testFacts: RunResult["tests"];
          let moved = false;
          if (commits > 0 && claim.testCommand) {
            // Ce qui définit les tests, lu dans les commits avant qu'ils tournent : ce qu'ils écrivent sur le disque n'y change
            // rien. La branche a changé ce qui dit comment les tests tournent : le résultat ne vaut que pour sa version (R159, M5).
            // Le dossier dit aussi ce que le runner a regardé : une liste, pas la preuve que les tests sont les mêmes (L-b).
            const { definitions, definitionChanged } = await committedTestDefinitions(open.path, open.baseSha, head ?? "HEAD", claim.testCommand);
            if (definitionChanged.includes(CHANGES_UNREAD)) {
              log.warn("What defines how the tests run could not be read in the branch's commits: the evidence will say so.");
            } else if (definitionChanged.length > 0) {
              log.warn(`The branch changes how the tests run (${definitionChanged.join(", ")}): the evidence will say so.`);
            }
            const tests = await runProjectTests(claim.testCommand, repoName, open.path, TEST_TIMEOUT_MS,
              { ask, approved: ApprovedTests.in(config.home), outputFile: join(kept, "tests.log"),
                origin: { run: claim.runId, issue: claim.issueKey } }, signal);
            log.info(tests.summary);
            // Le commit testé est celui qui part : des tests qui commitent, ou déplacent la branche, ne laissent rien partir.
            moved = (await headOf(open.path)) !== head;
            if (moved) log.warn(`${upperFirst(BRANCH_MOVED)}. The work stays committed in ${open.path}. ${TESTS_COMMIT}`);
            // Les tests au dossier : ce que le runner a lancé, ce qu'il en a lu, et l'empreinte de la sortie entière, la preuve,
            // que ce poste garde (R212, rubrique 4). Une coupe se dit, entre deux caractères (R159, L4).
            relay.push([{
              kind: "test", tool: cut(tests.command, 120), text: `${tests.summary}${tests.tail ? `\n${cutEnd(tests.tail, 1500)}` : ""}`,
              test: {
                command: cut(tests.command, 500), ran: tests.ran, passed: tests.passed,
                ...(tests.counts ? { passedCount: tests.counts.passed, total: tests.counts.total } : {}),
                ...(tests.output ? { output: tests.output.sha256, outputBytes: tests.output.bytes } : {}),
                ...(definitions.length > 0 ? { definitions } : {}),
                ...(definitionChanged.length > 0 ? { definitionChanged } : {}),
                ...(tests.kept !== undefined ? { kept: tests.kept } : {}),
                ...(tests.earlier ? { allowedEarlier: tests.earlier } : {}),
              },
            }]);
            await relay.flush();
            report = `${outcome.text}\n\n${tests.summary}`;
            testsFact = tests.summary;
            testOutput = tests.tail || undefined;
            testFacts = {
              command: tests.command, ran: tests.ran, passed: tests.passed,
              ...(tests.counts ? { passedCount: tests.counts.passed, total: tests.counts.total } : {}),
            };
          } else if (commits > 0) {
            // Rien n'est testé : le dossier le dit, pour que la page le dise (R212, rubrique 5 : « aucun test n'est configuré »).
            relay.push([{ kind: "test", tool: "tests", text: testsFact, test: { command: "none", ran: false, passed: false, configured: false } }]);
            await relay.flush();
          }
          // Arrêtée pendant ses tests : rien ne sort du poste.
          signal.throwIfAborted();
          return { repo, open, outcome, commits, report, testsFact, testOutput, testFacts, identity, settings, moved };
        },
      });
      repo = mission.repo;
      worktree = mission.open;
      const { outcome, report, testsFact, testOutput, testFacts, identity, settings, moved } = mission;
      let commits = mission.commits;
      if (commits === 0) {
        result = { status: "DONE", summary: cut(`No code change was needed.\n\n${outcome.text}`, 7900) };
      } else if (moved) {
        // La branche a bougé pendant les tests : rien ne part, le travail reste commité dans la copie, et la mission se relance.
        await traceExit(relay, "git push", { go: false, why: BRANCH_MOVED });
        held = true;
        result = {
          status: "DONE",
          summary: cut(`${report}\n\n${upperFirst(BRANCH_MOVED)}. ${staysIn(worktree.path)}. ${TESTS_COMMIT} Otherwise, run the task again to test it and push it.`, 7900),
        };
      } else if (!config.push) {
        result = {
          status: "DONE",
          summary: cut(`${report}\n\n${commits} commit(s) on local branch ${worktree.branch} (push disabled on this runner).`, 7900),
        };
      } else {
        // Les sorties suivent les règles de la mission (§8.4) : ce qui est demandé attend la personne qui a délégué.
        const branch = worktree.branch;
        // Une reprise pousse sur la branche de la pull request déjà ouverte : elle se met à jour, il n'y en a pas d'autre.
        let url: string | undefined = followUp?.pullRequestUrl ?? undefined;
        const opens = config.openPullRequest && !url;
        let leaving = head ?? await headSha(worktree.path);
        // La branche ne part que vers le dépôt de la tâche, celui où la pull request s'ouvrira (B2), et le runner relit la base
        // et la branche là où elle part : `origin` lit et pousse sur ce seul dépôt, et le runner lit, pousse et relit à son
        // adresse même, vérifiée ici, jamais par le nom `origin`. Et la branche ne part que si les réglages de git sont ceux du
        // début de la mission, et qu'aucun n'envoie l'adresse vérifiée ailleurs : lu ici, avant la carte, puis de nouveau juste
        // avant de pousser, de relire la branche et d'ouvrir la pull request.
        const repoName = claim.repoFullName ?? "";
        const checked = await originAddress(worktree.path, claim.repoFullName);
        const sent = checked !== null ? await addressHeld(worktree.path, checked, repoName, settings) : null;
        const address = sent === null ? checked : null;
        const elsewhere = address === null;
        const refusal = elsewhere
          ? sent ?? originRefusal(await originRepo(worktree.path), await originReadsWhereItPushes(worktree.path), claim.repoFullName ?? "the task's repository")
            ?? "the worktree's origin changed while TaskForce read it"
          : null;
        // La base telle que le dépôt la donne, lue une fois pour toute la carte : ses commits et ses fichiers se comptent sur elle.
        const remote = address ? await remoteBase(worktree, repo, address) : null;
        // Les commits qui partent, rendus inertes de nouveau sur cette base : ce que la carte montre et ce qui part l'est, quelle
        // que soit la base qu'`origin` donnait à la fin de la mission. Rien ne change d'ordinaire.
        // Et ils se comptent sur elle : la carte, le corps de la pull request et le résultat disent combien partent.
        // Juste avant de réécrire les commits, la branche est encore au commit testé : sinon rien ne part, même au même arbre,
        // l'histoire comptant autant que l'arbre. La réécriture, le compte et la carte partent de ce commit nommé, jamais de HEAD
        // relu, et la branche n'avance sur la réécriture que si elle y est encore.
        let drifted = head !== undefined && (await headOf(worktree.path)) !== head;
        if (address && !drifted) {
          const rewritten = await inertCommitsAt(worktree, leaving, config.agent.attribution, identity, remote);
          if (rewritten === null) drifted = true;
          else leaving = rewritten;
        }
        if (address && !drifted) commits = await missionCommits(worktree, remote, leaving);
        // Ce qui part porte l'arbre du commit que TaskForce a lu, et testé : il n'en réécrit que les messages.
        drifted ||= head !== undefined && (await treeOf(worktree.path, leaving) === null || await treeOf(worktree.path, leaving) !== await treeOf(worktree.path, head));
        const blocked = drifted ? BRANCH_DRIFTED : refusal;
        // Le résultat nomme le commit que la carte, l'accord, la poussée et la pull request nomment.
        if (!drifted) head = leaving;
        // Les commits que la pull request montrera, que la personne lit sur la carte : trop longs pour elle, pas d'accord unique.
        const shownCommits = opens && !elsewhere ? await commitsOf(worktree, leaving, remote) : null;
        // Une pull request suivra, mais ses commits ne tiennent pas sur la carte : la poussée se demande seule, et dit combien.
        const unshown = opens && !elsewhere && shownCommits === null && commits > 0 ? commits : undefined;
        // Combien de fichiers la pull request changera, comptés comme GitHub les compte, que la carte dit en tête ; seulement là
        // où elle montre la pull request. L'accord le couvre avec le reste. Un compte qui ne se lit pas se dit sur la carte.
        const counted = countedFiles(shownCommits ? await pullRequestPaths(worktree.path, remote ?? worktree.baseSha, leaving) : null);
        // La visibilité se lit juste avant la carte, puis de nouveau juste avant de pousser : un dépôt devenu public pendant la
        // mission ne s'y dit pas privé, et un dépôt qui change entre l'accord et la poussée ne reçoit rien ; la carte se
        // redemande à la visibilité du moment.
        const baseBranch = repo.baseBranch;
        const { push, delivery, shown } = await judgeAtVisibility(
          async () => (claim.repoFullName ? repoVisibility(claim.repoFullName) : null),
          async (seen, before) => {
            const where = `${claim.repoFullName} (${seen ?? "visibility unknown"})`;
            const again = visibilityAgain(before, seen);
            const pushFacts = { ...exitFacts("git.push", branch, seen), ...exposure.facts() };
            // Quand la poussée se demande et qu'une pull request la suivra, la personne accorde les deux en une fois, la pull
            // request telle qu'elle partira : son titre et son corps sont composés avant de demander (B2). Seulement là où
            // l'accord la couvrira, le calcul du serveur : une visibilité connue, une pull request que les règles ne refusent pas.
            const shownDelivery: Delivery | undefined = opens && !elsewhere && shownCommits && canCover(rules, pushFacts) && claim.repoFullName
              ? {
                ...pullRequestText(claim, {
                  facts: [pushedLine(branch, commits, allowedWhy(rules, pushFacts)), OPENED_AS_SHOWN, testsFact],
                  summary: outcome.text, testOutput,
                }),
                head: leaving, base: baseBranch, repo: claim.repoFullName, commits: shownCommits, ...counted,
              }
              : undefined;
            const verdict: PushVerdict = blocked !== null
              ? { go: false, why: blocked }
              : await judgePush(rules, pushFacts, "git push", shownDelivery
                ? `Push the branch ${branch} to ${where} and open a pull request${again}`
                : `Push the branch ${branch} to ${where}${again}`, askApproval, shownDelivery, unshown);
            log.info(`Push: ${verdict.why}`);
            await traceExit(relay, "git push", verdict);
            return { push: verdict, delivery: shownDelivery };
          },
          async (_judged, was, now) => {
            const why = `the repository was ${was ?? "of unknown visibility"} when it was allowed, it is ${now ?? "of unknown visibility"} now: nothing was pushed`;
            log.warn(`Push judged again: ${why}.`);
            await traceExit(relay, "git push", { go: false, why });
          },
        );
        // Le commit que la carte a montré, pas la branche telle qu'elle serait au moment de pousser ; et seulement si aucun réglage
        // de git n'envoie l'adresse vérifiée ailleurs, relu juste avant.
        const stop = !push.go ? null : address === null ? "the worktree's origin changed while TaskForce read it"
          : await pushChecked(worktree, repo, leaving, address, repoName, settings);
        if (stop !== null) {
          log.warn(`Push refused: ${stop}.`);
          await traceExit(relay, "git push", { go: false, why: stop });
        }
        if (!push.go || stop !== null) {
          held = blocked !== null || stop !== null;
          const what = drifted ? ` ${staysIn(worktree.path)}: run the task again to test it and push it.`
            : held ? ` ${settingsHint(worktree.path, "push the branch")}` : "";
          result = {
            status: "DONE",
            summary: cut(`${report}\n\n${commits} commit(s) on local branch ${branch}, not pushed: ${stop ?? push.why}.${what}`, 7900),
          };
        } else {
          const pushed = pushedLine(branch, commits, push.why);
          let note = "";
          if (opens && !("pushOnly" in push && push.pushOnly)) {
            // Relus après la poussée : la visibilité du dépôt, et le commit que le dépôt a pour la branche (B2).
            const now = claim.repoFullName ? await repoVisibility(claim.repoFullName) : null;
            const stopped = address === null ? null : await addressHeld(worktree.path, address, repoName, settings);
            const landed = stopped === null ? await remoteHead(worktree, repo, address ?? undefined) : null;
            if (stopped !== null) {
              held = true;
              await traceExit(relay, "gh pr create", { go: false, why: stopped });
              note = `\n\nBranch ${branch} pushed, no pull request: ${stopped}. ${settingsHint(worktree.path, "open the pull request")}`;
            } else if (landed !== leaving) {
              const why = `the repository has ${landed ?? "no commit"} for ${branch}, not the pushed commit ${leaving}`;
              await traceExit(relay, "gh pr create", { go: false, why });
              note = `\n\nBranch ${branch} pushed, no pull request: ${why}.`;
            } else {
              // La pull request se juge à la visibilité relue après la poussée, puis de nouveau après son accord, juste avant de
              // l'ouvrir (judgeOpening). Une pull request qui se demande seule (l'accord de la poussée ne la couvre pas, ou ses
              // commits ne tenaient pas sur la carte) montre son titre et son corps tels qu'ils partiront ; ses commits, quand la
              // carte les tenait, sinon combien partent.
              const { pr, covered, alone } = await judgeOpening(rules, {
                branch, repo: repoName, push, delivery, shown, now, session: exposure.facts(), unshown, ask,
                visibility: async () => (claim.repoFullName ? repoVisibility(claim.repoFullName) : null),
                alone: () => ({
                  ...pullRequestText(claim, { facts: [pushed, OPENED_AS_SHOWN, testsFact], summary: outcome.text, testOutput }),
                  head: leaving, base: baseBranch, repo: repoName, commits: delivery?.commits ?? [],
                  ...(delivery?.files !== undefined ? { files: delivery.files } : {}),
                  ...(delivery?.filesUnknown ? { filesUnknown: true as const } : {}),
                }),
                trace: async (verdict) => {
                  log.info(`Pull request: ${verdict.why}`);
                  await traceExit(relay, "gh pr create", verdict);
                },
                warn: (line) => log.warn(line),
              });
              // Juste avant de l'ouvrir, après un accord qui a pu attendre : aucun réglage de git n'envoie l'adresse ailleurs.
              const late = pr.go && address !== null ? await addressHeld(worktree.path, address, repoName, settings) : null;
              if (late !== null) {
                held = true;
                log.warn(`Pull request refused: ${late}.`);
                await traceExit(relay, "gh pr create", { go: false, why: late });
                note = `\n\nBranch ${branch} pushed, no pull request: ${late}. ${settingsHint(worktree.path, "open the pull request")}`;
              } else if (pr.go) {
                // La pull request telle que la carte l'a montrée ; sans carte, une règle l'a permise, et le corps le dit.
                const text = covered && delivery ? delivery : alone ?? pullRequestText(claim, {
                  facts: [pushed, `Opened this pull request: ${pr.why}.`, testsFact], summary: outcome.text, testOutput,
                });
                url = await openPullRequest(worktree, repo, claim, text, config.home);
                // La tête de la pull request, relue : jamais fermée, mais dite tout de suite si ce n'est pas le commit poussé.
                const prHead = await pullRequestHead(url);
                if (prHead !== leaving) {
                  const why = `the pull request ${url} has the head ${prHead ?? "that GitHub did not give"}, not the pushed commit ${leaving}: `
                    + "check it before you merge";
                  log.warn(`Pull request: ${why}`);
                  relay.push([{ kind: "exit", tool: "gh pr view", text: `Not the approved commit: ${why}.` }]);
                  await relay.flush();
                  note = `\n\nNot the approved commit: ${why}.`;
                }
              }
              else note = `\n\nBranch ${branch} pushed, no pull request: ${pr.why}.`;
            }
          }
          result = { status: "DONE", summary: cut(`${report}${note}`, 7900), resultUrl: url };
          log.info(url ? `Pull request opened: ${url}` : `Branch pushed: ${branch}`);
        }
      }
      // La carte de résultat (R78) lit les faits, pas le résumé : la branche, les commits, les tests du runner.
      if (commits > 0) result = { ...result, branch: worktree.branch, commits, ...(testFacts ? { tests: testFacts } : {}) };
      if (outcome.sessionId) result = { ...result, agentSession: outcome.sessionId };
    } else {
      // Projet sans dépôt (tâche non-code) : l'agent travaille dans un dossier jetable et rend son travail
      // dans TaskForce (commentaire), jamais de pull request, jamais un fichier hors de ce dossier. La porte encadre la
      // mission de même (checkpoints.ts).
      const mission = await gate.around({
        prepare: async () => {
          await judgeStart();
          if (!config.acceptRepoless) {
            throw new Error("This project has no linked repository, and this runner only takes code tasks (acceptRepoless is off). Link a repository to the project, or enable repo-less tasks on the runner.");
          }
          const folder = prepareScratch(config.home, claim.runId);
          log.info(`Repo-less workspace: ${folder}`);
          // Un dossier jetable n'a pas d'avant : les fichiers s'y montrent écrits, avec leur contenu (R139).
          const changes = new ChangeTracker(api, claim.runId, () => scratchChanges(folder));
          await changes.publish();
          return { folder, changes };
        },
        agent: async ({ folder, changes }) => {
          const { agentConfig, token } = await startAgentSession(config, api);
          log.info("Claude Code at work on a repo-less task (follow it live in TaskForce)...");
          const run = await runAgent(agentConfig, claim, folder, token, {
            mode: "repoless", signal, rules, exposure, onWrite: () => changes.touch(), onConversation,
            relay, sessionFile: join(kept, "session.jsonl"), guard,
          }, api);
          session = run.session;
          usage = run.usage;
          logOutcome(run);
          return run;
        },
        stopped: ({ changes }) => changes.finish(),
        then: async (run, { folder, changes }) => {
          await changes.finish();
          return { folder, outcome: run };
        },
      });
      scratch = mission.folder;
      result = { status: "DONE", summary: cut(mission.outcome.text, 7900) };
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof MissionNotStarted) {
      log.warn(`Run #${claim.runId} not started: ${message}`);
      result = { status: "FAILED", error: failureMessage(message), refused: true };
    } else {
      log.error(`Run #${claim.runId} failed: ${message}`);
      result = { status: "FAILED", error: failureMessage(message) };
    }
  } finally {
    heartbeat.stop();
    live.detach(claim.runId);
    removeLiveIndex(liveIndex);
  }

  // Close dans TaskForce, ou arrêtée par lui au plafond du dossier : le serveur a déjà sa fin, et son dossier est scellé.
  if (heartbeat.closed.aborted || stopped.signal.aborted) {
    await relay.close();
    log.info(`Run #${claim.runId}: stopped in TaskForce, nothing more is sent.`);
    return;
  }

  // La chronologie part en entier avant le résultat, qui dit combien d'événements elle compte : le dossier marque ceux
  // qui ne sont pas arrivés. La session brute de l'agent reste sur ce poste ; le dossier la référence par son empreinte.
  await relay.close();
  result = { ...result, events: relay.count, ...(session ? { session } : {}), ...(usage ? { usage } : {}), ...(head ? { head } : {}) };
  if (session) log.info(`Agent session kept in ${join(kept, "session.jsonl")} (${session.sha256.slice(0, 19)}...)`);

  try {
    await api.result(claim.runId, result);
    log.info(`Run #${claim.runId}: ${result.status} result posted`);
  } catch (e) {
    log.error(`Result of run #${claim.runId} not posted: ${(e as Error).message}`);
  }

  // Un dossier de travail en échec est gardé : c'est la seule trace locale de ce que l'agent a fait.
  if (result.status === "DONE" && !config.keepWorktree && !held) {
    if (worktree && repo) await removeWorktree(repo, worktree);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Où le travail reste, dans une phrase qui entre au dossier de la mission : à partir de `~`, car le dossier se montre à d'autres
 * et ne porte pas le nom du compte de l'ordinateur. Le journal du runner, lui, reste sur la machine et garde le chemin entier.
 */
function staysIn(dir: string): string {
  return `The work stays committed in ${homeRelative(dir)}`;
}

/** Ce que fait la personne quand un réglage de git a retenu la branche : le travail reste commité dans le dossier de la mission. */
function settingsHint(dir: string, then: string): string {
  return `${staysIn(dir)}: check git's settings there (git config --list --show-origin), then ${then} yourself.`;
}

/** `--check` : vérifie chaque maillon sans rien réclamer. Rend false si un maillon bloquant manque. */
async function check(config: RunnerConfig, api: TaskforceApi): Promise<boolean> {
  let ok = true;
  const line = (good: boolean, label: string, detail = ""): void => {
    console.log(`  ${good ? "[ok]" : "[KO]"} ${label}${detail ? `: ${detail}` : ""}`);
    if (!good) ok = false;
  };

  console.log(`Runner ${config.clientId} -> ${config.apiUrl}`);
  try {
    const { expiresAt } = await api.token(true);
    line(true, "Machine token (Keycloak, relayed by TaskForce)", `valid for ${Math.round((expiresAt - Date.now()) / 60_000)} min`);
  } catch (e) {
    const status = e instanceof ApiError ? ` (HTTP ${e.status})` : "";
    line(false, "Machine token", `${(e as Error).message}${status}. Is TaskForce reachable at this URL, with the local runner enabled (DELIVERY_LOCAL_RUNNER_ENABLED=true)? Are the credentials in .env the latest ones?`);
  }

  for (const tool of ["git", "gh", config.agent.command]) {
    const probe = await run(tool, ["--version"], { timeoutMs: 20_000 }).catch(() => null);
    const found = probe !== null && probe.code === 0;
    const where = resolveCommand(tool).file;
    const needed = tool !== "gh" || (config.push && config.openPullRequest);
    const why = probe === null ? `not found (${where})` : `"${where} --version" exited with code ${probe.code}`;
    const version = found ? (probe.stdout.trim().split(/\r?\n/)[0] ?? "") : "";
    if (found && tool === config.agent.command && !supportsApprovals(version)) {
      line(false, tool, `${version}: Claude Code ${MIN_CLAUDE_CODE} or later is needed for the rules and approvals in TaskForce (npm install -g @anthropic-ai/claude-code)`);
    } else if (found && tool === "git" && !followsSettings(version)) line(false, tool, `${version}. ${PROBLEM_TEXT["git-outdated"]}`);
    else if (found) line(true, tool, version);
    else if (needed) line(false, tool, why);
    else console.log(`  [--] ${tool}: ${why}, not needed here`);
  }

  const repos = Object.entries(config.repos);
  if (config.autoClone) {
    console.log(`  [ok] Repositories: cloned on demand into ${join(config.home, "repos")} (nothing to configure)`);
  } else if (repos.length === 0) {
    line(false, "Repositories", "none in runner.config.json, and autoClone is off");
  }
  for (const [name, repo] of repos) {
    const probe = await run("git", ["-C", repo.path, "rev-parse", "--is-inside-work-tree"]).catch(() => null);
    line(probe !== null && probe.code === 0, `Repository ${name}`, `${repo.path} (base ${repo.baseBranch})`);
  }
  if (process.platform === "win32") {
    const keys = policyGateKeys(await readPolicy());
    if (keys.length > 0) line(false, "Claude Code policy (registry)", `${POLICY_KEY} sets ${keys.join(", ")} above the runner's settings: remove it so the rules can hold`);
    else line(true, "Claude Code policy (registry)", "nothing above the runner's settings");
  }
  if (config.agent.auth === "subscription") {
    const state = await signedIn(config);
    if (state === false) line(false, "Claude Code sign-in", "not signed in. Run: claude auth login");
    else if (state === null) console.log("  [--] Claude Code sign-in: could not be read (claude auth status)");
    else line(true, "Claude Code sign-in", "signed in with the person's own Claude account");
  } else {
    console.log("  Claude Code sign-in: API key");
  }
  console.log(`  Leaving the machine: ${config.push ? (config.openPullRequest ? "push + pull request" : "push only") : "nothing (local branch)"}`);
  console.log(`  Repo-less tasks (non-code): ${config.acceptRepoless ? "accepted, result posted as a comment" : "refused (code only)"}`);
  console.log(`  Rules: each action is judged by the rules TaskForce sends with the task; those they ask for wait up to ${config.agent.approvalTimeoutMinutes} min for your answer in TaskForce, then are denied`);
  console.log(`  Changes to TaskForce: ${config.agent.maxTaskForceChanges} per mission without asking, then each one waits for your answer`);
  return ok;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));

  // La personne a fait elle-même le changement qu'une alerte de la porte a vu : l'alerte tombe (N1, revue de #571), pour
  // tout le compte de l'ordinateur, quel que soit le profil d'où elle l'accepte (F1). Seul le dossier de l'alerte compte :
  // l'app de bureau lance la commande sans les identifiants du runner.
  if (args.has("--accept-settings")) {
    const lifted = acceptSettings(holdFile(gateHome()));
    log.info(lifted
      ? `The alert from run #${lifted.run} is lifted: missions start again with Claude Code's settings as they are now.`
      : "No alert holds: missions start with Claude Code's settings as they are.");
    process.exit(0);
  }

  const config = loadConfig();
  const api = new TaskforceApi(config);

  if (args.has("--check")) {
    process.exit((await check(config, api)) ? 0 : 1);
  }

  let stopping = false;
  process.on("SIGINT", () => {
    if (stopping) process.exit(130);
    stopping = true;
    log.info("Stop requested: the runner exits after the current run (Ctrl+C again to force).");
  });

  // Lancé par l'app desktop (canal IPC) : à sa fermeture, elle envoie « stop » ; si elle disparaît, le canal se
  // coupe. Le run en cours s'arrête tout de suite et finit en échec, dit à TaskForce, au lieu de tourner sans elle.
  const shutdown = new AbortController();
  const stopNow = () => {
    if (shutdown.signal.aborted) return;
    stopping = true;
    log.info("Stop requested by TaskForce: the current run stops now.");
    shutdown.abort();
  };
  if (process.send) {
    process.on("message", (message) => {
      if (message === "stop") stopNow();
    });
    process.on("disconnect", stopNow);
  }

  log.info(`Runner ${config.clientId} listening to ${config.apiUrl} (every ${config.pollSeconds} s)`);
  // Les ordres de TaskForce (remettre un fichier, une correction) ont leur boucle : une mission en cours ne les retarde pas.
  const live = new LiveMissions();
  const orders = args.has("--once") ? Promise.resolve() : pollCommands(config, api, live, shutdown.signal);
  let lastError = "";
  // Un problème connu (Claude Code déconnecté…) : le runner ne prend rien et le dit à TaskForce à chaque passage.
  const readiness = new Readiness(() => agentProblem(config));
  let reported: AgentProblem | null = null;
  while (!stopping) {
    try {
      const problem = await readiness.current();
      if (problem !== reported) {
        if (problem) log.warn(`${PROBLEM_TEXT[problem]}. The runner takes no task until then.`);
        else log.info("Nothing is missing any more: the runner takes tasks again.");
        reported = problem;
      }
      const claim = await api.claim(problem);
      lastError = "";
      if (claim) {
        await processRun(config, api, claim, live, shutdown.signal);
        readiness.invalidate();
        if (args.has("--once")) break;
        continue;
      }
      if (args.has("--once")) {
        log.info("No run is waiting.");
        break;
      }
    } catch (e) {
      // Backend redémarré, réseau coupé : on réessaie, sans noyer le journal du même message.
      const message = e instanceof Error ? e.message : String(e);
      if (message !== lastError) log.warn(`TaskForce unreachable or refused: ${message}`);
      lastError = message;
      if (args.has("--once")) process.exit(1);
    }
    await sleep(config.pollSeconds * 1000, undefined, { signal: shutdown.signal }).catch(() => undefined);
  }
  shutdown.abort();
  await orders;
  // Le canal IPC garderait le processus en vie.
  if (process.connected) process.disconnect();
}

main().catch((e: unknown) => {
  log.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
