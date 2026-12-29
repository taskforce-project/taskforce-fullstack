import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  Loader2,
  Lock,
  MessageSquare,
  PencilLine,
  ShieldCheck,
} from "lucide-react";

import { AppButton, Chip, CommandRequest, MiniSteps } from "../app";
import { BrandMark } from "../brand";
import { Cursor, EASE, MiniWindow, Person, Status, rise, useSequence } from "./parts";
import type { VProps } from "./plan";
import { cn } from "@/lib/utils";

/** Vignettes des sections « Delegate » et « Review » (560 × 400). Données d'exemple, libellés de l'app. */

const TITLE = "Add dark mode to the settings page";

/* ═════════════════════════════ Delegate ═════════════════════════════ */

/* ───────── Choisir un agent dans le menu d'assignation ───────── */

const ASSIGN_STEPS = [600, 700, 650, 700, 2400] as const;

export function AssignArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(ASSIGN_STEPS, playing, reduce);
  const menu = step >= 1 && step <= 3;
  const hot = step >= 2;
  const assigned = step >= 4;
  const cursor = step === 0 ? { x: 470, y: 340 } : step === 1 ? { x: 400, y: 140 } : { x: 380, y: 215 };
  return (
    <>
      <MiniWindow title="Website, WEB-42" className="inset-x-8 top-6 bottom-6" bodyClassName="p-5">
        <div className="flex items-center justify-between">
          <p className="text-[15px] font-semibold tracking-[-0.015em]">{TITLE}</p>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={assigned ? "p" : "t"} className="inline-flex" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <Status tone={assigned ? "progress" : "todo"}>{assigned ? "In progress" : "To do"}</Status>
            </motion.span>
          </AnimatePresence>
        </div>
        <div className="relative mt-4 flex h-12 items-center justify-between rounded-lg bg-muted pr-2 pl-3.5 text-[12.5px]">
          <span className="text-muted-foreground">Assignee</span>
          <span className="inline-flex h-8 min-w-[156px] items-center justify-between gap-1.5 rounded-lg bg-white px-2.5 shadow-sm">
            <AnimatePresence mode="popLayout" initial={false}>
              {assigned ? (
                <motion.span key="a" className="inline-flex items-center gap-1.5" initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }}>
                  <BrandMark brand="claude-code" className="size-4" /> Claude Code
                </motion.span>
              ) : (
                <motion.span key="u" className="text-muted-foreground" exit={{ opacity: 0 }}>
                  Unassigned
                </motion.span>
              )}
            </AnimatePresence>
            <ChevronDown className="size-3.5 text-subtle" />
          </span>
          <AnimatePresence>
            {menu && (
              <motion.div
                className="absolute top-[46px] right-0 z-10 w-[256px] rounded-xl bg-white p-1.5 shadow-xl"
                initial={{ opacity: 0, y: -6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.15 } }}
                transition={{ duration: 0.2, ease: EASE }}
                style={{ transformOrigin: "top right" }}
              >
                {[
                  { t: "You", brand: null },
                  { t: "Claude Code", brand: "claude-code" as const },
                  { t: "GitHub Copilot", brand: "github-copilot" as const },
                ].map((o) => (
                  <span key={o.t} className={cn("flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] transition-colors duration-150", o.brand === "claude-code" && hot && "bg-block")}>
                    {o.brand ? <BrandMark brand={o.brand} className="size-4" /> : <Person className="-mx-0.5" />}
                    {o.t}
                    {o.brand && (
                      <Chip tone="green" className="ml-auto h-5 px-2 text-[10.5px]">
                        Ready
                      </Chip>
                    )}
                  </span>
                ))}
                <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-subtle">Only agents ready for this project</p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <p className="mt-4 text-[12.5px] leading-relaxed text-muted-foreground">Follow the system theme by default, with a toggle in Settings.</p>
        <AnimatePresence>
          {assigned && (
            <motion.p {...rise} className="mt-4 flex h-10 items-center gap-2 rounded-lg bg-tint-green px-3.5 text-[12px] text-ink-green">
              <Check className="size-3.5" strokeWidth={2.6} /> Claude Code picked it up, with the issue and its comments
            </motion.p>
          )}
        </AnimatePresence>
      </MiniWindow>
      <Cursor x={cursor.x} y={cursor.y} press={step === 1 || step === 3} show={!reduce && step < 4} />
    </>
  );
}

/* ───────── Sa propre branche, dans une copie du dépôt ───────── */

const BRANCH_STEPS = [500, 700, 700, 700, 2400] as const;

export function BranchArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(BRANCH_STEPS, playing, reduce);
  const commits = [
    { x: 300, t: "theme.css" },
    { x: 395, t: "appearance.tsx" },
    { x: 490, t: "tests, by TaskForce" },
  ];
  return (
    <>
      <div className="absolute top-[40px] left-[30px] flex items-center gap-2 rounded-lg bg-white px-3.5 py-2.5 text-[12px] shadow-float">
        <Lock className="size-3.5 text-subtle" />
        <span>
          Your checkout, <span className="font-mono text-[11px]">main</span>, is not touched
        </span>
      </div>
      <svg className="absolute inset-0" viewBox="0 0 560 400" aria-hidden="true">
        {/* main */}
        <line x1="40" y1="150" x2="520" y2="150" stroke="var(--tick)" strokeWidth="3" strokeLinecap="round" />
        {[80, 150, 220].map((x) => (
          <circle key={x} cx={x} cy="150" r="7" fill="#ffffff" stroke="var(--tick)" strokeWidth="3" />
        ))}
        {/* la branche de l'agent */}
        <motion.path
          d="M 220 150 C 250 150, 250 250, 290 250 L 520 250"
          fill="none"
          stroke="var(--solid)"
          strokeWidth="3"
          strokeLinecap="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: step >= 1 ? 1 : 0, opacity: step >= 1 ? 1 : 0 }}
          transition={{ duration: 1, ease: EASE, opacity: { duration: 0.1 } }}
        />
        {commits.map((c, i) => (
          <motion.circle
            key={c.x}
            cx={c.x}
            cy="250"
            r="7"
            fill="#ffffff"
            stroke="var(--solid)"
            strokeWidth="3"
            initial={{ scale: 0 }}
            animate={{ scale: step >= i + 2 ? 1 : 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 18 }}
            style={{ transformOrigin: `${c.x}px 250px` }}
          />
        ))}
      </svg>
      <motion.span
        className="absolute top-[200px] left-[300px] flex h-7 items-center gap-1.5 rounded-full bg-solid px-3 font-mono text-[11px] text-solid-foreground"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: step >= 1 ? 1 : 0, y: step >= 1 ? 0 : 6 }}
        transition={{ duration: 0.35, delay: 0.5 }}
      >
        <GitBranch className="size-3" /> tf/web-42
      </motion.span>
      {commits.map((c, i) => (
        <motion.span
          key={c.t}
          className="absolute top-[270px] -translate-x-1/2 text-[11px] whitespace-nowrap text-muted-foreground"
          style={{ left: c.x }}
          initial={{ opacity: 0 }}
          animate={{ opacity: step >= i + 2 ? 1 : 0 }}
        >
          {c.t}
        </motion.span>
      ))}
      <span className="absolute top-[120px] left-[40px] font-mono text-[11px] text-muted-foreground">main</span>
      <AnimatePresence>
        {step >= 4 && (
          <motion.div {...rise} className="absolute top-[318px] left-[30px] flex items-center gap-2 rounded-lg bg-white px-3.5 py-2.5 text-[12px] shadow-float">
            <GitPullRequest className="size-3.5 text-ink-green" /> Pushed by TaskForce, pull request #42 opened
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/* ───────── La mission en direct ───────── */

const LIVE_STEPS = [700, 700, 700, 700, 700, 2200] as const;

export function LiveArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(LIVE_STEPS, playing, reduce);
  // `at` : l'étape de la mission que chaque geste fait avancer (0 comprendre, 1 prévoir, 2 faire).
  const rows = [
    { icon: FileText, v: "Read", now: "Reading", d: "the issue and its comments", mono: false, at: 0 },
    { icon: FileText, v: "Searched", now: "Searching", d: "your notes for “design tokens”", mono: false, at: 0 },
    { icon: FileText, v: "Read", now: "Reading", d: "app/settings/page.tsx", mono: true, at: 1 },
    { icon: PencilLine, v: "Edited", now: "Editing", d: "styles/theme.css", mono: true, at: 2 },
    { icon: PencilLine, v: "Edited", now: "Editing", d: "app/settings/appearance.tsx", mono: true, at: 2 },
  ];
  const shown = rows.slice(0, Math.min(step + 1, rows.length));
  const finished = step >= rows.length;
  return (
    <MiniWindow title="Website, WEB-42" className="inset-x-8 top-6 bottom-6" bodyClassName="p-5">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-2 text-[13px] font-semibold">
          <BrandMark brand="claude-code" className="size-4" /> Claude Code
        </p>
        <Status tone="progress">In progress</Status>
      </div>
      <MiniSteps active={finished ? 2 : shown[shown.length - 1].at} className="mt-3.5" />
      <ul className="mt-3.5 flex flex-col gap-1.5">
        <AnimatePresence initial={false}>
          {shown.map((r, i) => {
            const live = i === shown.length - 1 && !finished;
            return (
              <motion.li
                key={r.d}
                layout
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, ease: EASE }}
                className={cn("flex h-[34px] items-center gap-2.5 rounded-lg px-3 text-[12px] transition-colors duration-200", live ? "bg-solid text-solid-foreground" : "bg-muted text-muted-foreground")}
              >
                {live ? <Loader2 className="size-3.5 animate-spin" /> : <r.icon className="size-3.5" />}
                <span className={cn("font-medium", !live && "text-foreground")}>{live ? r.now : r.v}</span>
                <span className={cn("truncate", r.mono && "font-mono text-[11px]")}>{r.d}</span>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
    </MiniWindow>
  );
}

/* ───────── Deux agents ───────── */

const AGENTS_STEPS = [800, 1400, 2600] as const;

export function AgentsArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(AGENTS_STEPS, playing, reduce);
  const cards = [
    { brand: "claude-code" as const, name: "Claude Code", where: "On your computer", detail: "Your install, your account", status: step >= 1 ? "Working" : "Ready", issue: "WEB-42" },
    { brand: "github-copilot" as const, name: "GitHub Copilot", where: "In GitHub's cloud", detail: "Under your GitHub account", status: step >= 2 ? "Working" : step >= 1 ? "Queued" : "Ready", issue: "MOB-12" },
  ];
  return (
    <div className="absolute inset-x-8 top-[52px] grid grid-cols-2 gap-4">
      {cards.map((c, i) => (
        <motion.div key={c.name} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: EASE, delay: i * 0.12 }} className="rounded-xl bg-white p-5 shadow-float">
          <BrandMark brand={c.brand} className="size-9" />
          <p className="mt-4 text-[15px] font-semibold tracking-[-0.015em]">{c.name}</p>
          <p className="mt-1 text-[12px] text-muted-foreground">{c.where}</p>
          <p className="mt-0.5 text-[12px] text-muted-foreground">{c.detail}</p>
          <MiniSteps active={c.status === "Working" ? (i === 0 ? step + 1 : 0) : -1} className="mt-5" />
          <div className="mt-3 flex items-center justify-between">
            <span className="font-mono text-[11px] text-subtle">{c.issue}</span>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={c.status} className="inline-flex" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
                <Status tone={c.status === "Working" ? "progress" : c.status === "Queued" ? "todo" : "done"}>{c.status}</Status>
              </motion.span>
            </AnimatePresence>
          </div>
        </motion.div>
      ))}
      <p className="col-span-2 mt-2 text-center text-[12px] text-muted-foreground">Same issue, same timeline, whichever agent you pick.</p>
    </div>
  );
}

/* ═════════════════════════════ Review ═════════════════════════════ */

/* ───────── Autoriser ou refuser ───────── */

const APPROVE_STEPS = [500, 800, 700, 250, 2600] as const;

function DoneRow({ v, d, note }: Readonly<{ v: string; d: string; note?: string }>) {
  return (
    <span className="flex h-[34px] items-center gap-2.5 rounded-lg bg-muted px-3 text-[12px] text-muted-foreground">
      {note ? <ShieldCheck className="size-3.5 text-ink-green" /> : <Check className="size-3.5 text-ink-green" strokeWidth={2.4} />}
      <span className="font-medium text-foreground">{v}</span>
      <span className="truncate font-mono text-[11px]">{d}</span>
      {note && <span className="ml-auto whitespace-nowrap">{note}</span>}
    </span>
  );
}

export function ApproveArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(APPROVE_STEPS, playing, reduce);
  const card = step >= 1 && step <= 3;
  const allowed = step >= 4;
  const cursor = step <= 1 ? { x: 470, y: 372 } : { x: 442, y: 282 };
  return (
    <>
      <MiniWindow title="Website, WEB-42" className="inset-x-8 top-6 bottom-6" bodyClassName="p-5">
        <div className="flex items-center justify-between">
          <p className="text-[15px] font-semibold tracking-[-0.015em]">{TITLE}</p>
          <Status tone={card ? "waiting" : "progress"}>{card ? "Waiting for you" : "In progress"}</Status>
        </div>
        <ul className="mt-4 flex flex-col gap-1.5">
          <li>
            <DoneRow v="Edited" d="styles/theme.css" />
          </li>
          <AnimatePresence mode="popLayout" initial={false}>
            {card && (
              <motion.li
                key="card"
                layout
                initial={{ opacity: 0, y: 12, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.18 } }}
                transition={{ type: "spring", stiffness: 380, damping: 30 }}
                className="mt-2"
              >
                <CommandRequest command="npm install next-themes" pressing={step === 3} lit={step === 2} />
              </motion.li>
            )}
          </AnimatePresence>
          {allowed && (
            <>
              <motion.li {...rise}>
                <DoneRow v="Ran" d="npm install next-themes" note="Allowed by you, once" />
              </motion.li>
              <motion.li {...rise} transition={{ ...rise.transition, delay: 0.5 }}>
                <DoneRow v="Edited" d="app/settings/appearance.tsx" />
              </motion.li>
            </>
          )}
        </ul>
      </MiniWindow>
      <Cursor x={cursor.x} y={cursor.y} press={step === 3} show={!reduce && step >= 1 && step <= 3} />
    </>
  );
}

/* ───────── La pull request ───────── */

const PR_STEPS = [400, 700, 600, 600, 2600] as const;

function OnGitHub() {
  return (
    <span className="ml-auto flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
      <BrandMark brand="github" className="size-3.5" /> On GitHub
    </span>
  );
}

/** La pull request d'une mission : ouverte par TaskForce après Claude Code, ou par Copilot lui-même sur GitHub. */
function PrScene({ playing, reduce, copilot }: Readonly<VProps & { copilot: boolean }>) {
  const step = useSequence(PR_STEPS, playing, reduce);
  const checks = ["Tests", "Lint", "Build"];
  return (
    <motion.div
      className="absolute inset-x-10 top-[34px] rounded-xl bg-white p-5 shadow-float"
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: step >= 1 ? 1 : 0, y: step >= 1 ? 0 : 18 }}
      transition={{ type: "spring", stiffness: 280, damping: 28 }}
    >
      <div className="flex items-center gap-2">
        <GitPullRequest className="size-4 text-ink-green" />
        <span className="text-[14px] font-semibold tracking-[-0.01em]">#42 {TITLE}</span>
        <OnGitHub />
      </div>
      <div className="mt-3 flex items-center gap-1.5">
        <Chip mono>{copilot ? "copilot/web-42" : "tf/web-42"}</Chip>
        <ArrowRight className="size-3.5" />
        <Chip mono>main</Chip>
        <Chip>3 files</Chip>
        <Chip>
          <span className="text-ink-green">+84</span> <span className="text-ink-red">−12</span>
        </Chip>
      </div>
      <ul className="mt-4 flex flex-col gap-1.5">
        {checks.map((c, i) => {
          const ok = step >= i + 2;
          return (
            <li key={c} className="flex h-[34px] items-center gap-2.5 rounded-lg bg-muted px-3 text-[12px]">
              <AnimatePresence mode="popLayout" initial={false}>
                {ok ? (
                  <motion.span key="ok" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 20 }}>
                    <Check className="size-3.5 text-ink-green" strokeWidth={2.6} />
                  </motion.span>
                ) : (
                  <motion.span key="run" exit={{ opacity: 0 }}>
                    <Loader2 className="size-3.5 animate-spin text-subtle" />
                  </motion.span>
                )}
              </AnimatePresence>
              <span className="font-medium">{c}</span>
              <span className={cn("ml-auto", ok ? "text-ink-green" : "text-muted-foreground")}>{ok ? "Passed" : "Running"}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex items-center gap-3">
        <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <BrandMark brand={copilot ? "github-copilot" : "claude-code"} className="size-4" />
          {copilot ? "Opened by GitHub Copilot" : "Run by Claude Code, opened by TaskForce"}
        </span>
        <span className="ml-auto inline-flex">
          <AppButton solid lit={step >= 4}>
            Review
          </AppButton>
        </span>
      </div>
    </motion.div>
  );
}

export function PrArt(props: Readonly<VProps>) {
  return <PrScene {...props} copilot={false} />;
}

export function PrCopilotArt(props: Readonly<VProps>) {
  return <PrScene {...props} copilot />;
}

/* ───────── Un commentaire quand il n'y a pas de code ───────── */

const COMMENT_STEPS = [600, 1400, 2800] as const;

export function CommentArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(COMMENT_STEPS, playing, reduce);
  return (
    <MiniWindow title="Marketing, MKT-8" className="inset-x-8 top-6 bottom-6" bodyClassName="p-5">
      <p className="text-[15px] font-semibold tracking-[-0.015em]">Compare three onboarding emails</p>
      <p className="mt-1 text-[12px] text-muted-foreground">No repository on this project: the answer comes as a comment.</p>
      <div className="mt-4 rounded-xl bg-muted p-4">
        <p className="flex items-center gap-2 text-[12.5px]">
          <BrandMark brand="claude-code" className="size-5" />
          <span className="font-medium">Claude Code</span>
          <span className="text-muted-foreground">commented</span>
        </p>
        <AnimatePresence mode="popLayout">
          {step < 1 ? (
            <motion.div key="typing" className="mt-3 flex gap-1" exit={{ opacity: 0 }}>
              {[0, 1, 2].map((i) => (
                <motion.span key={i} className="size-1.5 rounded-full bg-subtle" animate={{ y: [0, -3, 0] }} transition={{ duration: 0.6, repeat: Infinity, delay: i * 0.12 }} />
              ))}
            </motion.div>
          ) : (
            <motion.div key="text" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-3">
              <p className="text-[12.5px] font-medium">Summary</p>
              <ul className="mt-2.5 flex flex-col gap-2.5">
                {[230, 280, 190].map((w, i) => (
                  <li key={w} className="flex items-center gap-2">
                    <span className="size-1.5 shrink-0 rounded-full bg-solid" />
                    <motion.span className="block h-[6px] origin-left rounded-full bg-block-hover" style={{ width: w }} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.45, delay: 0.15 + i * 0.25, ease: EASE }} />
                  </li>
                ))}
              </ul>
              <motion.p className="mt-4 inline-flex" initial={{ opacity: 0 }} animate={{ opacity: step >= 2 ? 1 : 0 }}>
                <Chip tone="solid" className="h-7 px-3 text-[12px]">
                  <MessageSquare className="size-3.5" /> Recommendation: the second email
                </Chip>
              </motion.p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MiniWindow>
  );
}

/* ───────── C'est vous qui fusionnez ───────── */

const MERGE_STEPS = [700, 900, 300, 2800] as const;

export function MergeArt({ playing, reduce }: Readonly<VProps>) {
  const step = useSequence(MERGE_STEPS, playing, reduce);
  const merged = step >= 3;
  const cursor = step === 0 ? { x: 470, y: 372 } : { x: 430, y: 224 };
  return (
    <>
      <div className="absolute inset-x-10 top-[58px] rounded-xl bg-white p-5 shadow-float">
        <div className="flex items-center gap-2">
          {merged ? <GitMerge className="size-4 text-ink-green" /> : <GitPullRequest className="size-4 text-ink-green" />}
          <span className="text-[14px] font-semibold tracking-[-0.01em]">#42 {TITLE}</span>
          <OnGitHub />
        </div>
        <ul className="mt-4 flex flex-col gap-1.5">
          {["All checks passed", "Reviewed by you"].map((t) => (
            <li key={t} className="flex h-[34px] items-center gap-2.5 rounded-lg bg-muted px-3 text-[12px] font-medium">
              <Check className="size-3.5 text-ink-green" strokeWidth={2.6} /> {t}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <Person /> Your call, always
          </span>
          {merged ? (
            <motion.span className="inline-flex" initial={{ scale: 0.95, opacity: 0.6 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.2, ease: EASE }}>
              <Chip tone="green" className="h-8 px-3.5 text-[12px]">
                <GitMerge className="size-3.5" /> Merged
              </Chip>
            </motion.span>
          ) : (
            <motion.span className="inline-flex" animate={{ scale: step === 2 ? 0.95 : 1 }} transition={{ duration: 0.12 }}>
              <AppButton solid lit={step >= 1}>
                <GitMerge className="size-3.5" /> Merge pull request
              </AppButton>
            </motion.span>
          )}
        </div>
      </div>
      <AnimatePresence>
        {merged && (
          <motion.div {...rise} className="absolute top-[316px] left-[40px] flex items-center gap-2 rounded-lg bg-white px-3.5 py-2.5 text-[12px] shadow-float">
            <GitCommitHorizontal className="size-3.5 text-subtle" /> Merged by you. Nothing merges on its own.
          </motion.div>
        )}
      </AnimatePresence>
      <Cursor x={cursor.x} y={cursor.y} press={step === 2} show={!reduce && !merged} />
    </>
  );
}
