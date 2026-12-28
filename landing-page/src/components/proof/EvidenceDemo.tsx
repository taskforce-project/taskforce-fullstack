/**
 * La démonstration de la page Proof : le dossier d'exemple du contrat (contracts/evidence/example-mission-2.json, copié
 * par `npm run share:app`), trois changements qu'on y fait d'un clic ou le fichier entier à éditer, et le vérificateur du
 * runner, copié de même, qui le relit dans le navigateur. Rien ne part : ni le dossier, ni ce qu'on y change. Le
 * vérificateur et son moteur (420 Ko) ne se chargent qu'au premier contrôle.
 */
import { useState } from "react";
import { Check, CircleAlert, Info, RotateCcw, TriangleAlert, X } from "lucide-react";
import exampleText from "@/lib/evidence/example-mission-2.json?raw";
import type { Line } from "@/lib/evidence/verifier/dossier";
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

function changed(change: Exclude<Change, "hand">): Dossier {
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

/** La phrase au-dessus des lignes du vérificateur : ce qui a été changé, et pourquoi cela se voit. */
const WHY = "Each event carries a hash, computed from its content and from the hash of the event before it. The check computes every hash again from what the file says now";
const SAYS: Record<Change, string> = {
  file: `You changed which file the agent edited, in event ${FILE_EVENT}. ${WHY}: event ${FILE_EVENT} no longer gives its own, so the chain breaks there.`,
  answer: `You turned the person's answer into a refusal, in event ${ANSWER_EVENT}. ${WHY}: event ${ANSWER_EVENT} no longer gives its own, so the chain breaks there.`,
  date: `You moved the date of event ${ANSWER_EVENT} back one day. The date is part of what its hash covers. ${WHY}: event ${ANSWER_EVENT} no longer gives its own, so the chain breaks there.`,
  hand: "You edited the file yourself. Here is what the check says about it.",
};
const ORIGINAL_SAYS =
  "This is the record as the service wrote it, and every hash holds. The warnings are part of the result: they say what this record cannot prove.";
/** Quand le dossier tient, le vérificateur parle de --key : ce que cela veut dire pour cet exemple, avant ses mots. */
const KEY_SAYS =
  "For this example, the --key check the verifier asks for cannot be made: it needs the key shown in TaskForce's comment on the pull request, and that pull request is made up, so here the seal proves nothing about who wrote the file.";

const MARKS: Record<Line["level"], { icon: typeof Check; className: string; label: string }> = {
  ok: { icon: Check, className: "text-ink-green", label: "Holds" },
  info: { icon: Info, className: "text-muted-foreground", label: "Note" },
  warn: { icon: TriangleAlert, className: "text-ink-yellow", label: "Warning" },
  fail: { icon: X, className: "text-ink-red", label: "Fails" },
};

type Result = { change: Change | null; verdict: Verdict } | null;

export default function EvidenceDemo() {
  const [text, setText] = useState(() => pretty(ORIGINAL));
  const [change, setChange] = useState<Change | null>(null);
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);

  let record: Dossier | null = null;
  try {
    record = JSON.parse(text) as Dossier;
    eventOf(record, FILE_EVENT);
    eventOf(record, ANSWER_EVENT);
  } catch {
    record = null;
  }

  const check = async (next: string, by: Change | null) => {
    setBusy(true);
    try {
      const { verifyEvidence } = await import("@/lib/evidence/verifier/verify");
      setResult({ change: by, verdict: await verifyEvidence(next) });
    } finally {
      setBusy(false);
    }
  };

  const apply = (by: Exclude<Change, "hand">) => {
    const next = pretty(changed(by));
    setText(next);
    setChange(by);
    void check(next, by);
  };

  const reset = () => {
    const next = pretty(ORIGINAL);
    setText(next);
    setChange(null);
    void check(next, null);
  };

  const rows = [
    {
      what: "The agent edited",
      value: record ? <code>{fileOf(record)}</code> : "?",
      action: `Say it edited ${OTHER_FILE}`,
      by: "file" as const,
    },
    {
      what: "A person answered the agent's request to read a web page",
      value: record ? (answerOf(record) === "ALLOWED" ? "Allowed, once" : answerOf(record) === "DENIED" ? "Refused" : answerOf(record)) : "?",
      action: "Say the person refused",
      by: "answer" as const,
    },
    {
      what: "That answer was given on",
      value: record ? readable(dateOf(record)) : "?",
      action: "Move it back one day",
      by: "date" as const,
    },
  ];

  const verdict = result?.verdict;
  const head = verdict?.message.split("\n")[0];

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div>
        <p className="t-label text-muted-foreground">The record</p>
        <ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-card">
          {rows.map((row) => (
            <li key={row.by} className="flex flex-col items-start gap-3 p-5">
              <div>
                <p className="t-small text-muted-foreground">{row.what}</p>
                <p className="t-body mt-1 font-medium">{row.value}</p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm max-w-full" disabled={busy} onClick={() => apply(row.by)}>
                {row.action}
              </button>
            </li>
          ))}
        </ul>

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

      <div aria-live="polite" className="rounded-xl border border-border bg-card p-6">
        <p className="t-label text-muted-foreground">The check, in your browser</p>
        {!verdict ? (
          <p className="t-body mt-4 text-muted-foreground">
            Nothing checked yet. Check the record as it is, or change something first. Nothing is sent: the file and the
            check stay on this page.
          </p>
        ) : (
          <>
            <p className={`t-h4 mt-4 flex items-center gap-2 ${verdict.ok ? "text-ink-green" : "text-ink-red"}`}>
              {verdict.ok ? <Check className="size-5" aria-hidden="true" /> : <CircleAlert className="size-5" aria-hidden="true" />}
              {verdict.ok ? "The record holds" : "The check fails"}
            </p>
            {verdict.ok ? (
              <>
                <p className="t-body mt-3">{result?.change ? SAYS[result.change] : ORIGINAL_SAYS}</p>
                <p className="t-body mt-3">{KEY_SAYS}</p>
                <p className="t-small mt-4 text-muted-foreground">What the verifier says:</p>
                <p className="t-small mt-1 font-medium [overflow-wrap:anywhere]">{head}</p>
              </>
            ) : (
              <>
                <p className="t-body mt-3 font-medium [overflow-wrap:anywhere]">{head}</p>
                <p className="t-body mt-3">{result?.change ? SAYS[result.change] : ORIGINAL_SAYS}</p>
              </>
            )}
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
          </>
        )}
      </div>
    </div>
  );
}
