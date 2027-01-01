import type { ChainedEvent } from "../engine/rules-engine.js";
import type { Line } from "./dossier.js";

/**
 * L'arbre du travail et les notes des personnes (contracts/README.md, « The work tree » et « Notes and pins ») : ce que le
 * dossier en dit, et ce qui s'y contredit. Une contradiction n'accuse personne d'avoir changé le dossier : elle dit que deux
 * événements ne vont pas ensemble. Ce qui a pu se perdre se dit, sans échec ; deux sommes différentes ne sont jamais une faute.
 */
export type TreeFaultKind =
  /** Un numéro qui n'est pas un entier à partir de 1. */
  | "notANumber"
  /** Un événement, ou la fin d'un sous-agent, d'un sous-agent que le dossier ne lance pas. */
  | "neverLaunched"
  /** Un sous-agent lancé par un autre, que le dossier ne lance pas. */
  | "parentNeverLaunched"
  | "launchedTwice"
  | "endedTwice"
  | "endedBeforeLaunch"
  /** Un même appel de deux agents, ou de deux outils. */
  | "callOfTwoAgents"
  | "callOfTwoTools"
  /** Un résultat dont l'appel n'est ni demandé ni jugé avant lui. */
  | "resultWithoutCall"
  | "callLaunchedTwo"
  /** Une note, une épingle ou un retrait qu'une personne n'a pas écrit. */
  | "noteByNoPerson"
  /** Une note sur un événement ou un sous-agent qui n'est pas dans le dossier avant elle. */
  | "noteOnNothing"
  | "withdrewNothing"
  | "withdrawnTwice";

export interface TreeFault {
  readonly seq: number;
  readonly why: TreeFaultKind;
  /** Le sous-agent, l'appel ou l'événement en cause. */
  readonly agent?: number;
  readonly call?: number;
  readonly other?: number;
}

export interface TreeCheck {
  /** Le dossier dit de quel sous-agent vient chaque action (`treeRule`) : sans numéro, elle est de l'agent principal. */
  readonly ruled: boolean;
  /** Les sous-agents lancés. */
  readonly agents: number;
  readonly faults: readonly TreeFault[];
  /** Ce qui manque à un dossier dont des événements ne sont jamais arrivés, ou dont la mission n'a pas de fin : dit, sans échec. */
  readonly missing: readonly TreeFault[];
  /** Les sous-agents dont le dossier ne dit pas la fin, dans une mission finie. */
  readonly open: readonly number[];
  /** Les sous-agents dont le runner n'a pas vu qui les a lancés. */
  readonly unseen: readonly number[];
  /** Les sous-agents pour qui Claude Code compte plus d'actions que le dossier n'en montre. */
  readonly hidden: ReadonlyArray<{ readonly agent: number; readonly actions: number; readonly shown: number }>;
  /** Les événements dont la place n'a pas pu se lire (`unplaced`) : inconnue, jamais celle de l'agent principal. */
  readonly unplaced: readonly number[];
  /** Les notes et épingles des personnes, et combien sont retirées. */
  readonly notes: { readonly count: number; readonly withdrawn: number };
}

type Obj = Record<string, unknown>;

/** Les fautes qu'un événement perdu explique : ce que le dossier ne montre pas a pu se perdre. */
const COULD_BE_LOST = new Set<TreeFaultKind>(["neverLaunched", "parentNeverLaunched", "resultWithoutCall"]);
const ACTIONS = new Set(["action.requested", "action.decided", "action.result"]);
const NOTES = new Set(["remark", "pin", "withdrawn"]);

const dataOf = (event: ChainedEvent): Obj =>
  (event.data !== null && typeof event.data === "object" && !Array.isArray(event.data) ? (event.data as Obj) : {});
const numbered = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

export function treeCheck(kept: readonly ChainedEvent[]): TreeCheck {
  const faults: TreeFault[] = [];
  /** Le lancement de chaque sous-agent, où qu'il soit : le premier geste d'un sous-agent peut arriver avant lui. */
  const launches = new Map<number, number>();
  for (const event of kept) {
    const { agent } = dataOf(event);
    if (event.type === "agent.started" && numbered(agent) && !launches.has(agent)) launches.set(agent, event.seq);
  }

  const ends = new Map<number, number>();
  const calls = new Map<number, { agent: unknown; tool: string | null; launched: boolean }>();
  const shown = new Map<number, Set<number>>();
  const counted = new Map<number, number>();
  const unseen: number[] = [];
  const unplaced: number[] = [];
  const notes = new Set<number>();
  const withdrawn = new Set<number>();

  for (const event of kept) {
    const { seq, type } = event;
    const data = dataOf(event);
    const { agent, call } = data;
    const spoken = type === "note" && data.kind === "text";
    if (ACTIONS.has(type) || type === "agent.started" || type === "agent.ended" || spoken) {
      if (data.unplaced === true) {
        unplaced.push(seq);
        continue;
      }
      // Un numéro qui ne se lit pas ne désigne rien : ni ce sous-agent, ni cet appel ne se vérifient plus loin.
      const odd = [agent, call, type === "agent.started" ? data.parent : undefined].some((n) => n !== undefined && !numbered(n));
      const nameless = (type === "agent.started" || type === "agent.ended") && agent === undefined;
      if (odd || nameless) {
        faults.push({ seq, why: "notANumber" });
        continue;
      }
      if (numbered(agent) && !launches.has(agent)) faults.push({ seq, why: "neverLaunched", agent });
    }
    if (ACTIONS.has(type) && numbered(call)) {
      const known = calls.get(call);
      const tool = typeof data.tool === "string" ? data.tool : null;
      if (!known) {
        // L'appel sans demande ni jugement : dit une fois, à son premier résultat.
        if (type === "action.result") faults.push({ seq, why: "resultWithoutCall", call });
        calls.set(call, { agent, tool, launched: false });
      } else {
        if (known.agent !== agent) faults.push({ seq, why: "callOfTwoAgents", call });
        if (known.tool !== null && tool !== null && known.tool !== tool) faults.push({ seq, why: "callOfTwoTools", call });
        known.tool ??= tool;
      }
      if (numbered(agent)) shown.set(agent, (shown.get(agent) ?? new Set()).add(call));
    } else if (type === "agent.started" && numbered(agent)) {
      if (launches.get(agent) !== seq) faults.push({ seq, why: "launchedTwice", agent });
      if (numbered(data.parent) && !launches.has(data.parent)) faults.push({ seq, why: "parentNeverLaunched", agent, other: data.parent });
      if (data.unseen === true) unseen.push(agent);
      if (numbered(call)) {
        const by = calls.get(call);
        if (by?.launched) faults.push({ seq, why: "callLaunchedTwo", call });
        if (by) by.launched = true;
      }
    } else if (type === "agent.ended" && numbered(agent)) {
      if (ends.has(agent)) faults.push({ seq, why: "endedTwice", agent });
      else if ((launches.get(agent) ?? 0) > seq) faults.push({ seq, why: "endedBeforeLaunch", agent });
      ends.set(agent, seq);
      if (numbered(data.actions)) counted.set(agent, data.actions);
    } else if (type === "note" && typeof data.kind === "string" && NOTES.has(data.kind)) {
      if (event.actor?.kind !== "person") faults.push({ seq, why: "noteByNoPerson" });
      else if (data.kind === "withdrawn") {
        const of = data.of;
        if (!numbered(of) || !notes.has(of)) faults.push({ seq, why: "withdrewNothing", ...(numbered(of) ? { other: of } : {}) });
        else if (withdrawn.has(of)) faults.push({ seq, why: "withdrawnTwice", other: of });
        else withdrawn.add(of);
      } else {
        const on = data.on !== null && typeof data.on === "object" ? (data.on as Obj) : {};
        const there = numbered(on.agent) ? on.event === undefined && (launches.get(on.agent) ?? seq) < seq : numbered(on.event) && on.event < seq;
        if (!there) faults.push({ seq, why: "noteOnNothing" });
        notes.add(seq);
      }
    }
  }

  // Un trou, le plafond du dossier, une mission sans fin : ce que le dossier ne montre pas a pu se perdre, ou n'est pas encore là.
  const ended = kept.some((e) => e.type === "mission.ended");
  const lost = !ended || kept.some((e) => e.type === "limit.reached" || (e.type === "note" && dataOf(e).kind === "gap"));
  return {
    ruled: kept.some((e) => e.type === "note" && dataOf(e).kind === "agent" && dataOf(e).treeRule !== undefined),
    agents: launches.size,
    faults: faults.filter((f) => !lost || !COULD_BE_LOST.has(f.why)),
    missing: faults.filter((f) => lost && COULD_BE_LOST.has(f.why)),
    open: ended ? [...launches.keys()].filter((agent) => !ends.has(agent)) : [],
    unseen,
    unplaced,
    hidden: [...counted].map(([agent, actions]) => ({ agent, actions, shown: shown.get(agent)?.size ?? 0 })).filter((h) => h.actions > h.shown),
    notes: { count: notes.size, withdrawn: withdrawn.size },
  };
}

/** Ce qui se contredit, en une phrase sans son événement. */
function faultWords(fault: TreeFault): string {
  const { why, agent, call, other } = fault;
  switch (why) {
    case "notANumber": return "its sub-agent or its tool call has a number that is not one";
    case "neverLaunched": return `it names sub-agent ${agent}, which this record never launches`;
    case "parentNeverLaunched": return `sub-agent ${agent} is launched by sub-agent ${other}, which this record never launches`;
    case "launchedTwice": return `sub-agent ${agent} is launched a second time`;
    case "endedTwice": return `sub-agent ${agent} ends a second time`;
    case "endedBeforeLaunch": return `sub-agent ${agent} ends before it is launched`;
    case "callOfTwoAgents": return `the tool call ${call} was made by another agent before`;
    case "callOfTwoTools": return `the tool call ${call} was made with another tool before`;
    case "resultWithoutCall": return `it is the result of the tool call ${call}, which was neither asked for nor decided before`;
    case "callLaunchedTwo": return `the tool call ${call} had already launched a sub-agent`;
    case "noteByNoPerson": return "a note, a pin or its withdrawal that no person wrote";
    case "noteOnNothing": return "it notes something that is not in this record before it";
    case "withdrewNothing": return "it withdraws something that is not a note or a pin of this record";
    case "withdrawnTwice": return `it withdraws event ${other}, which was already withdrawn`;
  }
}

const list = (numbers: readonly number[]): string => numbers.join(", ");

export function treeLines(tree: TreeCheck): Line[] {
  const lines: Line[] = [];
  for (const f of tree.faults) lines.push({ level: "fail", text: `Event ${f.seq}: ${faultWords(f)}. The record contradicts itself.` });
  for (const f of tree.missing) {
    lines.push({ level: "warn", text: `Event ${f.seq}: ${faultWords(f)}. Events are missing from this record, or the mission has not ended: it may be among them.` });
  }
  if (tree.agents > 0 && tree.faults.length === 0 && tree.missing.length === 0) {
    lines.push({ level: "ok", text: tree.agents === 1 ? "The work tree agrees with itself: 1 sub-agent, launched once."
      : `The work tree agrees with itself: ${tree.agents} sub-agents, each launched once.` });
  }
  if (tree.unseen.length > 0) lines.push({ level: "info", text: `TaskForce did not see who launched sub-agent ${list(tree.unseen)}.` });
  if (tree.unplaced.length > 0) {
    lines.push({ level: "warn", text: `${tree.unplaced.length === 1 ? "Event" : "Events"} ${list(tree.unplaced)}: `
      + "TaskForce could not read which agent this comes from. That is unknown: it does not mean the main agent." });
  }
  if (tree.open.length > 0) lines.push({ level: "info", text: `This record does not say how sub-agent ${list(tree.open)} ended.` });
  for (const h of tree.hidden) {
    lines.push({ level: "info", text: `This record does not show everything sub-agent ${h.agent} did: Claude Code counts ${h.actions} actions, the record has ${h.shown}.` });
  }
  if (tree.notes.count > 0) {
    lines.push({ level: "info", text: `People added ${tree.notes.count === 1 ? "1 note or pin" : `${tree.notes.count} notes and pins`} to this record`
      + `${tree.notes.withdrawn > 0 ? `, ${tree.notes.withdrawn} withdrawn since: what it said stays in the record.` : "."}` });
  }
  return lines;
}
