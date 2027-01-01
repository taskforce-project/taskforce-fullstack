/**
 * La démonstration de la page Proof : le dossier d'exemple du contrat (contracts/evidence/example-mission-2.json, copié
 * par `npm run share:app`), trois changements qu'on y fait d'un clic ou le fichier entier à éditer, et le vérificateur du
 * runner, copié de même, qui le relit dans le navigateur. Rien ne part : ni le dossier, ni ce qu'on y change. Le
 * vérificateur et son moteur (420 Ko) ne se chargent qu'au premier contrôle.
 *
 * Le verdict d'abord : son titre et une phrase de la page, dans la région annoncée. Quand la personne demande le
 * contrôle, le titre prend le focus et vient à l'écran sur toutes les tailles (R161, B1). Les mots du vérificateur,
 * intacts, restent à un clic, hors de la région annoncée (B2).
 */
import { useEffect, useRef, useState } from "react";
import { Check, CircleAlert, Info, RotateCcw, TriangleAlert, X } from "lucide-react";
import exampleText from "@/lib/evidence/example-mission-2.json?raw";
import type { chainOf as ChainOf, Line } from "@/lib/evidence/verifier/dossier";
import type { Verdict } from "@/lib/evidence/verifier/verify";

type Event = { seq: number; at: string; type: string; data: Record<string, unknown> };
type Dossier = { events: Event[] } & Record<string, unknown>;

const ORIGINAL: Dossier = JSON.parse(exampleText);
const pretty = (record: unknown) => JSON.stringify(record, null, 2);

/** Les trois endroits que la page propose de changer, et ce qu'elle en dit. */
const FILE_EVENT = 9;
const ANSWER_EVENT = 17;
const OTHER_FILE = "src/auth/session.ts";

type Change = "file" | "answer" | "date" | "hand";
type Preset = Exclude<Change, "hand">;

const eventOf = (record: Dossier, seq: number): Event => {
  const found = record.events.find((event) => event.seq === seq);
  if (!found) throw new Error(`The example has no event ${seq}.`);
  return found;
};
const fileOf = (record: Dossier) =>
  String((eventOf(record, FILE_EVENT).data.facts as { path?: string }[] | undefined)?.[0]?.path ?? "");
const answerOf = (record: Dossier) => String(eventOf(record, ANSWER_EVENT).data.decision ?? "");
const dateOf = (record: Dossier) => eventOf(record, ANSWER_EVENT).at;

/** Une date du dossier, lisible et sans fuseau caché : il est en UTC. */
const readable = (at: string) => `${at.slice(0, 10)} at ${at.slice(11, 16)} UTC`;

function changed(change: Preset): Dossier {
  const record: Dossier = structuredClone(ORIGINAL);
  if (change === "file") {
    (eventOf(record, FILE_EVENT).data.facts as { path: string }[])[0].path = OTHER_FILE;
  } else if (change === "answer") {
    eventOf(record, ANSWER_EVENT).data.decision = "DENIED";
  } else {
    const event = eventOf(record, ANSWER_EVENT);
    event.at = new Date(Date.parse(event.at) - 86_400_000).toISOString();
  }
  return record;
}

/** Ce que la page dit d'un des trois changements : ce qui a changé, et pourquoi la chaîne casse là. */
const BROKEN: Record<Preset, string> = {
  file: `You changed which file the agent edited, in event ${FILE_EVENT}: that event no longer matches the hash it carries, so the chain breaks there.`,
  answer: `You turned the person's answer into a refusal, in event ${ANSWER_EVENT}: that event no longer matches the hash it carries, so the chain breaks there.`,
  date: `You moved event ${ANSWER_EVENT} back one day: its hash covers the date, so the event no longer matches the hash it carries, and the chain breaks there.`,
};

/**
 * Où la chaîne s'arrête, lu par le vérificateur lui-même (`chainOf`) : l'événement où elle casse (un événement changé,
 * ajouté, retiré ou déplacé), ou le dernier du fichier quand la fin a été coupée ; `not json` pour un texte qui n'en est
 * pas, `null` pour une chaîne qui tient ou un fichier qui n'est pas un dossier.
 */
type Stop = { at: number; how: "link" | "end" } | "not json" | null;

function stopOf(text: string, chainOf: typeof ChainOf): Stop {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return "not json";
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) return null;
  const chain = chainOf(file as Record<string, unknown>);
  if (chain.ok) return null;
  if (chain.reason === "link" && chain.brokenAt !== undefined) return { at: chain.brokenAt, how: "link" };
  const last = (file as { events?: { seq?: unknown }[] }).events?.at(-1)?.seq;
  return chain.reason === "root" && typeof last === "number" ? { at: last, how: "end" } : null;
}

const checksFail = (count: number) => (count === 1 ? "one other check fails" : `${count} other checks fail`);

/**
 * La phrase de la page sous le titre du verdict : jamais les mots du vérificateur, qui sont à un clic. Elle ne promet rien
 * que « What it does not show » contredit : un dossier qui tient n'est pas prouvé l'original.
 */
function sentence(verdict: Verdict, change: Change | null, stop: Stop): string {
  if (verdict.ok) {
    const holds = change === "hand" ? "Every hash still holds after your edit" : "Every hash holds";
    if (verdict.seal === "self") {
      return `${holds}, but this example's seal is one anyone can make: for a real mission, you check it against a key shown outside the file, such as the one in TaskForce's comment on the pull request.`;
    }
    if (verdict.seal === "none") return `${holds}, but the record is not sealed. What the verifier says, below, tells what that leaves to check.`;
    return `${holds}. What the verifier says, below, tells what its seal is worth.`;
  }
  // Ni un échec, ni un dossier qui tient : il vient d'un TaskForce plus récent que cette page.
  if (verdict.state === "cannot") {
    return verdict.lines.length === 0
      ? "This record is in a newer format than this page can read: check it with a newer verifier."
      : "Every hash holds, but the record's rules come from a newer TaskForce, so this page cannot check its decisions: use a newer verifier.";
  }
  if (change !== null && change !== "hand") return BROKEN[change];
  if (stop === "not json") return "What you wrote is not a JSON file, so there is nothing to check.";
  if (stop?.how === "link") return `The chain breaks at event ${stop.at}: that event, or what comes just before it, is not as it was written.`;
  if (stop?.how === "end") return `Every event holds up to event ${stop.at}, but the root is not its hash: the end of the record, after event ${stop.at}, was cut.`;
  const fails = verdict.lines.filter((line) => line.level === "fail").length;
  if (fails === 0) return "The verifier cannot read this file as a TaskForce record: what it says, below, tells why.";
  if (verdict.seal === "none") return "Every hash holds, but the record is not sealed: what the verifier says, below, tells what fails.";
  if (verdict.seal === "broken") return "Every hash holds, but the seal does not hold: what the verifier says, below, tells why.";
  return `Every hash holds, but ${checksFail(fails)}: what the verifier says, below, tells which.`;
}

const MARKS: Record<Line["level"], { icon: typeof Check; className: string; label: string }> = {
  ok: { icon: Check, className: "text-ink-green", label: "Holds" },
  info: { icon: Info, className: "text-muted-foreground", label: "Note" },
  warn: { icon: TriangleAlert, className: "text-ink-yellow", label: "Warning" },
  fail: { icon: X, className: "text-ink-red", label: "Fails" },
};

/**
 * Le dernier contrôle : ce qui l'a précédé, son verdict, le texte qu'il a lu (pour savoir s'il vaut encore), si la
 * personne l'a demandé elle-même, et son numéro : le titre prend alors le focus et vient à l'écran à chaque contrôle,
 * même quand le verdict ne change pas.
 */
type Result = { change: Change | null; verdict: Verdict; stop: Stop; text: string; at: number; asked: boolean } | null;

/** Le titre du verdict, selon ce que le vérificateur conclut. */
const TITLES: Record<Verdict["state"], { icon: typeof Check; className: string; text: string }> = {
  holds: { icon: Check, className: "text-ink-green", text: "The record holds" },
  fails: { icon: CircleAlert, className: "text-ink-red", text: "The check fails" },
  cannot: { icon: TriangleAlert, className: "text-ink-yellow", text: "It can't be checked here" },
};

/** La hauteur de l'en-tête fixe du site (`scroll-padding-top`, global.css) : au-dessus, le titre serait caché. */
const HEADER = 96;

export default function EvidenceDemo() {
  const [text, setText] = useState(() => pretty(ORIGINAL));
  const [change, setChange] = useState<Change | null>(null);
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLParagraphElement>(null);
  const checks = useRef(0);
  const checked = result?.at;
  const asked = result?.asked ?? false;

  // Quand la personne a demandé le contrôle, le titre du verdict prend le focus, que le bouton a perdu en se désactivant
  // pendant le calcul, et vient à l'écran s'il n'y est pas. Un des trois changements lance le contrôle de lui-même : la
  // page ne bouge pas, le clavier reste sur son bouton, et le verdict se lit par `aria-live`.
  useEffect(() => {
    const element = title.current;
    if (checked === undefined || !asked || !element) return;
    element.focus({ preventScroll: true });
    const box = element.getBoundingClientRect();
    if (box.top < HEADER || box.bottom > window.innerHeight) element.scrollIntoView({ block: "center" });
  }, [checked, asked]);

  let record: Dossier | null = null;
  try {
    record = JSON.parse(text) as Dossier;
    eventOf(record, FILE_EVENT);
    eventOf(record, ANSWER_EVENT);
  } catch {
    record = null;
  }

  const check = async (next: string, by: Change | null, byPerson = true) => {
    setBusy(true);
    try {
      const [{ verifyEvidence }, { chainOf }] = await Promise.all([
        import("@/lib/evidence/verifier/verify"),
        import("@/lib/evidence/verifier/dossier"),
      ]);
      const verdict = await verifyEvidence(next);
      setResult({ change: by, verdict, stop: stopOf(next, chainOf), text: next, at: ++checks.current, asked: byPerson });
    } finally {
      setBusy(false);
    }
  };

  const apply = (by: Preset) => {
    const next = pretty(changed(by));
    setText(next);
    setChange(by);
    void check(next, by, false);
  };

  const reset = () => {
    const next = pretty(ORIGINAL);
    setText(next);
    setChange(null);
    void check(next, null);
  };

  // Le fichier changé à la main : un des trois changements écraserait ce qui a été tapé, sans le dire.
  const byHand = change === "hand";
  const unreadable = "Can't be read in the file as it is";
  const rows = [
    {
      what: "The agent edited",
      value: record ? <code>{fileOf(record)}</code> : unreadable,
      action: `Say it edited ${OTHER_FILE}`,
      by: "file" as const,
    },
    {
      what: "A person answered the agent's request to read a web page",
      value: record ? (answerOf(record) === "ALLOWED" ? "Allowed, once" : answerOf(record) === "DENIED" ? "Refused" : answerOf(record)) : unreadable,
      action: "Say the person refused",
      by: "answer" as const,
    },
    {
      what: "That answer was given on",
      value: record ? readable(dateOf(record)) : unreadable,
      action: "Move it back one day",
      by: "date" as const,
    },
  ];

  const verdict = result?.verdict;
  const heading = verdict ? TITLES[verdict.state] : null;
  // Le texte a changé depuis le contrôle : son verdict ne dit plus rien de ce qui est écrit.
  const stale = result !== null && !busy && result.text !== text;

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div>
        <p className="t-label text-muted-foreground">The record</p>
        <ul className="mt-4 divide-y divide-border rounded-xl bg-white px-1 shadow-md">
          {rows.map((row) => (
            <li key={row.by} className="flex flex-col items-start gap-3 p-5">
              <div>
                <p className="t-small text-muted-foreground">{row.what}</p>
                <p className="t-body mt-1 font-medium">{row.value}</p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm max-w-full" disabled={byHand} aria-disabled={busy} onClick={() => !busy && apply(row.by)}>
                {row.action}
              </button>
            </li>
          ))}
        </ul>
        {byHand && (
          <p className="t-small mt-3 text-muted-foreground">
            You are editing the file yourself, so these three changes are off: put the original back to use them.
          </p>
        )}

        <details className="mt-6">
          <summary className="t-small cursor-pointer text-muted-foreground">Edit the whole file yourself</summary>
          <label htmlFor="evidence-file" className="sr-only">The record, as a JSON file</label>
          <textarea
            id="evidence-file"
            value={text}
            spellCheck={false}
            onChange={(event) => {
              setText(event.target.value);
              setChange("hand");
            }}
            className="mt-3 h-72 w-full rounded-lg border border-border bg-background p-3 font-mono text-[12px] leading-relaxed"
          />
          <button type="button" className="btn btn-secondary btn-sm mt-3" disabled={busy} onClick={() => void check(text, "hand")}>
            Check what I wrote
          </button>
        </details>

        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void check(text, change)}>
            {busy ? "Checking..." : "Check this record"}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || change === null} onClick={reset}>
            <RotateCcw className="size-4" aria-hidden="true" /> Put the original back
          </button>
        </div>
      </div>

      <div className="rounded-xl bg-white p-6 shadow-md lg:sticky lg:top-24 lg:self-start">
        <p className="t-label text-muted-foreground">The check, in your browser</p>
        <div aria-live="polite">
          {!verdict || !result || !heading ? (
            <p className="t-body mt-4 text-muted-foreground">
              Nothing checked yet. Check the record as it is, or change something first. Nothing is sent: the file and the
              check stay on this page.
            </p>
          ) : (
            <div className={stale ? "opacity-50" : undefined}>
              <p
                ref={title}
                tabIndex={-1}
                className={`t-h4 mt-4 flex items-center gap-2 ${heading.className}`}
              >
                <heading.icon className="size-5" aria-hidden="true" />
                {heading.text}
              </p>
              <p className="t-body mt-3">{sentence(verdict, result.change, result.stop)}</p>
            </div>
          )}
          {stale && <p className="t-small mt-3 font-medium">The file has changed since this check: check it again to see what it says now.</p>}
        </div>
        {verdict && (
          <details className={`mt-5 ${stale ? "opacity-50" : ""}`}>
            <summary className="t-small cursor-pointer text-muted-foreground">What the verifier says</summary>
            <p className="t-small mt-3 font-medium [overflow-wrap:anywhere]">{verdict.message.split("\n")[0]}</p>
            {verdict.lines.length > 0 && (
              <ul className="mt-3 space-y-2">
                {verdict.lines.map((line, index) => {
                  const mark = MARKS[line.level];
                  const Icon = mark.icon;
                  return (
                    <li key={index} className="t-small flex gap-2 [overflow-wrap:anywhere]">
                      <Icon className={`mt-0.5 size-4 shrink-0 ${mark.className}`} aria-label={mark.label} />
                      <span>{line.text}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </details>
        )}
      </div>
    </div>
  );
}
