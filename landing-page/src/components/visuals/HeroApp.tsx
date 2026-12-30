import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { ArrowRight, Check, ChevronDown, CircleCheck, Clock, Columns2, FileText, Folder, GitPullRequest, MousePointer2, Plus, Search, ShieldCheck } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

import { AppButton, Chip, CommandRequest, MiniSteps, StepRows, type ChipTone } from "./app";
import { BrandMark } from "./brand";
import { Dial } from "./Dial";
import { LogoMark } from "@/components/nav/LogoMark";
import { useReduced } from "@/lib/use-reduced";
import { cn } from "@/lib/utils";

/**
 * Le héros : l'app desktop qui travaille toute seule, en boucle (environ 19 s). Le board, un curseur qui ouvre WEB-42
 * (la caméra plonge dans la tâche), la confie à Claude Code ; la roue des cinq étapes avance, l'agent demande avant une
 * commande qu'il ne connaît pas, on l'autorise, TaskForce lance les tests (l'agent ne lance pas les scripts npm
 * du dépôt : règle no-agent-scripts), la pull request arrive avec le relevé de la mission, puis la caméra recule sur le
 * board où la carte passe en revue. Libellés de l'app (étapes d'une mission, délai de 10 minutes). Données d'exemple.
 * Hors écran ou onglet caché : pause. Mouvement réduit : l'état final, immobile.
 *
 * La page servie porte déjà la scène, dans ses deux formats : le CSS montre le bon et le met à l'échelle (`.hero-fit`,
 * global.css), donc l'app se voit dès la première image, sans attendre le JavaScript. Une fois la largeur mesurée, il n'en
 * reste qu'un, et l'histoire commence.
 */

const EASE = [0.22, 1, 0.36, 1] as const;

// Les temps forts (ms depuis le début de la boucle).
const B = {
  BOARD: 0,
  TO_CARD: 1,
  PRESS_CARD: 2,
  ISSUE: 3,
  TO_HAND: 4,
  MENU: 5,
  HOVER_CLAUDE: 6,
  ASSIGNED: 7,
  READ: 8,
  READ_MORE: 9,
  PLAN: 10,
  EDIT: 11,
  EDIT_MORE: 12,
  APPROVAL: 13,
  TO_ALLOW: 14,
  PRESS_ALLOW: 15,
  ALLOWED: 16,
  COMMIT: 17,
  TESTS: 18,
  PR: 19,
  REVIEW: 20,
  BACK: 21,
  MOVE: 22,
  END: 23,
} as const;
const AT = [0, 700, 1550, 1800, 2700, 3400, 3900, 4600, 5200, 5800, 6500, 7300, 7900, 8600, 9600, 10350, 10550, 11300, 12000, 13000, 13600, 15900, 16600, 19400];
const FINAL = B.REVIEW; // état montré quand l'utilisateur réduit les animations

// Les deux formats : l'app entière, ou, au téléphone, la tâche seule. Taille intérieure fixe de chaque scène (mise à
// l'échelle par CSS), et place de la fenêtre dans la plus grande.
type Format = "phone" | "wide";
const SIZE: Record<Format, { w: number; h: number }> = { phone: { w: 460, h: 704 }, wide: { w: 1320, h: 706 } };
const WIN = { x: 100, y: 40, w: 1120, h: 610 };
/** Sous cette largeur, le format du téléphone. Avant la mesure, le CSS le dit d'après l'écran : 776 px, marges comprises. */
const PHONE_BELOW = 720;

const TITLE = "Add dark mode to the settings page";
const SHORT_TITLE = "Dark mode in settings"; // sur une ligne, au téléphone
const BRANCH = "tf/web-42";
const COMMAND = "npm install next-themes";

/** Où en est la mission à un temps donné : l'étape de la roue, le nombre au moyeu et sa légende. */
function mission(beat: number): { step: number; big: string; note: string } {
  if (beat >= B.PR) return { step: 4, big: "1", note: "pull request" };
  if (beat >= B.TESTS) return { step: 3, big: "12/12", note: "tests passed" };
  if (beat >= B.COMMIT) return { step: 2, big: "3", note: "files changed" };
  if (beat >= B.ALLOWED) return { step: 2, big: "2", note: "files changed" };
  if (beat >= B.APPROVAL) return { step: 2, big: "1", note: "request for you" };
  if (beat >= B.EDIT_MORE) return { step: 2, big: "2", note: "files changed" };
  if (beat >= B.EDIT) return { step: 2, big: "1", note: "file changed" };
  if (beat >= B.PLAN) return { step: 1, big: "4", note: "things to do" };
  if (beat >= B.READ_MORE) return { step: 0, big: "6", note: "files read" };
  if (beat >= B.READ) return { step: 0, big: "2", note: "files read" };
  return { step: 0, big: "0", note: "files read" };
}

/* ───────────────────────────── horloge ───────────────────────────── */

function useBeat(playing: boolean, reduce: boolean) {
  const [beat, setBeat] = useState<number>(reduce ? FINAL : B.BOARD);
  const [cycle, setCycle] = useState(0);
  useEffect(() => {
    if (reduce) {
      setBeat(FINAL);
      return;
    }
    if (!playing) return;
    const next = beat >= B.END ? B.BOARD : beat + 1;
    const delay = next === B.BOARD ? 500 : AT[next] - AT[beat];
    const id = window.setTimeout(() => {
      if (next === B.BOARD) setCycle((c) => c + 1);
      setBeat(next);
    }, delay);
    return () => window.clearTimeout(id);
  }, [beat, playing, reduce]);
  return { beat, cycle };
}

/** Joue seulement quand la scène est à l'écran et l'onglet visible. */
function usePlaying(ref: RefObject<HTMLElement | null>) {
  const [inView, setInView] = useState(false);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.25 });
    io.observe(el);
    const onVis = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ref]);
  return inView && visible;
}

/** La largeur donnée à la scène, `null` tant qu'elle n'est pas mesurée. */
function useWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/* ───────────────────────────── barre latérale ───────────────────────────── */

function Sidebar({ inMission, waiting }: Readonly<{ inMission: boolean; waiting: boolean }>) {
  const nav = [
    { icon: Columns2, t: "Board", n: "8", on: !inMission },
    { icon: Clock, t: "Missions", n: inMission ? "2" : "1", on: inMission },
    { icon: ShieldCheck, t: "Approvals", n: waiting ? "1" : undefined, on: false },
    { icon: FileText, t: "Notes", n: undefined, on: false },
  ];
  return (
    <aside className="flex w-[208px] shrink-0 flex-col px-2.5 py-3.5 text-[13px]">
      <LogoMark className="px-2 pt-0.5 pb-3.5 [&_span]:text-[14px]!" />
      <div className="mb-2.5 flex h-[34px] items-center gap-2 rounded-lg bg-white pr-1.5 pl-2.5 text-subtle shadow-sm">
        <Search className="size-4" strokeWidth={1.7} /> Where to?
        <span className="kbd ml-auto">Ctrl K</span>
      </div>
      <nav className="flex flex-col gap-0.5">
        {nav.map((n) => (
          <span
            key={n.t}
            className={cn(
              "flex h-[34px] items-center gap-2.5 rounded-lg px-2.5 transition-colors duration-200",
              n.on ? "bg-solid font-medium text-solid-foreground" : "text-muted-foreground",
            )}
          >
            <n.icon className="size-4" strokeWidth={1.7} /> {n.t}
            {n.n && <span className="ml-auto text-[12px] tabular-nums">{n.n}</span>}
          </span>
        ))}
      </nav>
      <p className="px-2.5 pt-4 pb-1.5 text-[12px] text-subtle">Projects</p>
      {["Website", "Mobile app", "Billing API"].map((p) => (
        <span key={p} className="flex h-[34px] items-center gap-2.5 px-2.5 text-muted-foreground">
          <Folder className="size-4" strokeWidth={1.7} /> {p}
        </span>
      ))}
    </aside>
  );
}

function Person() {
  return <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-tint-pink text-[9px] font-semibold text-ink-pink">Y</span>;
}

/* ───────────────────────────── le board ───────────────────────────── */

type Card = {
  key: string;
  title: string;
  who?: "me" | "claude-code" | "github-copilot";
  chip?: { tone: ChipTone; t: string };
  /** L'étape de la mission en cours sur cette tâche. */
  step?: number;
};

function BoardCard({ card, lifted = false, innerRef }: Readonly<{ card: Card; lifted?: boolean; innerRef?: RefObject<HTMLDivElement | null> }>) {
  const live = card.step !== undefined;
  return (
    <motion.div
      ref={innerRef}
      layout
      layoutId={card.key === "WEB-42" ? "web42" : undefined}
      transition={{ layout: { type: "spring", stiffness: 260, damping: 30 } }}
      animate={{ y: lifted ? -3 : 0, boxShadow: lifted ? "var(--shadow-lg)" : "var(--shadow-sm)" }}
      className={cn("flex flex-col gap-2 rounded-lg bg-white p-3", live && "outline-2 -outline-offset-1 outline-solid")}
    >
      <span className="font-mono text-[10.5px] text-subtle">{card.key}</span>
      <span className="text-[12.5px] leading-[1.35] font-medium">{card.title}</span>
      {live && <MiniSteps active={card.step ?? 0} />}
      {(card.chip || card.who) && (
        <span className="flex min-h-5 items-center justify-between gap-1">
          {card.chip ? <Chip tone={card.chip.tone} className="h-[22px] px-2 text-[11px]">{card.chip.t}</Chip> : <span />}
          {card.who === "me" && <Person />}
          {card.who && card.who !== "me" && <BrandMark brand={card.who} className="size-[18px]" />}
        </span>
      )}
    </motion.div>
  );
}

function Board({ beat, cardRef }: Readonly<{ beat: number; cardRef: RefObject<HTMLDivElement | null> }>) {
  const where = beat >= B.MOVE ? "review" : beat >= B.BACK ? "progress" : "todo";
  const web42: Card = {
    key: "WEB-42",
    title: TITLE,
    who: where === "todo" ? undefined : "claude-code",
    step: where === "progress" ? 4 : undefined,
    chip: where === "review" ? { tone: "green", t: "Tests passed" } : where === "todo" ? { tone: "plain", t: "Design" } : undefined,
  };
  const cols: { id: string; name: string; cards: Card[] }[] = [
    {
      id: "todo",
      name: "To do",
      cards: [
        ...(where === "todo" ? [web42] : []),
        { key: "WEB-44", title: "Empty state for search", chip: { tone: "plain", t: "Design" } },
        { key: "API-17", title: "Rate limit the export", chip: { tone: "sky", t: "Data" }, who: "me" },
      ],
    },
    {
      id: "progress",
      name: "In progress",
      cards: [
        ...(where === "progress" ? [web42] : []),
        { key: "MOB-12", title: "Offline mode for notes", who: "github-copilot", step: 2 },
        { key: "WEB-39", title: "Keyboard shortcuts page", chip: { tone: "plain", t: "Docs" }, who: "me" },
      ],
    },
    {
      id: "review",
      name: "In review",
      cards: [
        ...(where === "review" ? [web42] : []),
        { key: "WEB-37", title: "Contrast fixes in the sidebar", chip: { tone: "green", t: "Tests passed" }, who: "claude-code" },
      ],
    },
    {
      id: "done",
      name: "Done",
      cards: [
        { key: "WEB-31", title: "Export the board as CSV", chip: { tone: "plain", t: "Merged" }, who: "claude-code" },
        { key: "API-12", title: "Refuse an empty import", chip: { tone: "plain", t: "Merged" }, who: "me" },
      ],
    },
  ];
  const lifted = beat === B.TO_CARD || beat === B.PRESS_CARD;
  return (
    <div className="flex h-full flex-col px-6 pt-5 pb-5">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-[20px] leading-tight font-semibold tracking-[-0.022em]">Website</p>
          <p className="mt-1 text-[13px] text-muted-foreground">8 tasks, 1 mission running</p>
        </div>
        <AppButton solid>
          <Plus className="size-3.5" /> New task
        </AppButton>
      </div>
      <LayoutGroup>
        <div className="mt-5 grid flex-1 grid-cols-4 gap-3">
          {cols.map((c) => (
            <div key={c.id} className="flex min-w-0 flex-col gap-2 rounded-xl bg-muted p-2.5">
              <p className="mx-1 mt-0.5 mb-1 flex justify-between text-[12.5px] font-medium text-muted-foreground">
                {c.name}
                <span className="tabular-nums">{c.cards.length}</span>
              </p>
              {c.cards.map((card) => (
                <BoardCard key={card.key} card={card} lifted={card.key === "WEB-42" && lifted} innerRef={card.key === "WEB-42" ? cardRef : undefined} />
              ))}
            </div>
          ))}
        </div>
      </LayoutGroup>
    </div>
  );
}

/* ───────────────────────────── la tâche, puis sa mission ───────────────────────────── */

type TaskRefs = { hand: RefObject<HTMLSpanElement | null>; claude: RefObject<HTMLSpanElement | null>; allow: RefObject<HTMLSpanElement | null> };

/** La tâche avant qu'un agent la prenne : ce qu'elle demande, et à quoi on saura qu'elle est faite. */
function TaskBody() {
  return (
    <div className="flex flex-col gap-3">
      <p className="rounded-xl bg-muted px-5 py-4 text-[13.5px] leading-relaxed text-muted-foreground">
        Follow the system theme by default, with a toggle in Settings. Colors come from the design tokens.
      </p>
      <p className="mt-3 text-[12.5px] font-medium text-muted-foreground">Done when</p>
      <div className="flex flex-col gap-1.5">
        {["The page follows the system theme", "A toggle in Settings overrides it", "Every color is a design token"].map((t) => (
          <span key={t} className="flex h-[38px] items-center gap-2.5 rounded-lg bg-muted px-3 text-[12.5px]">
            <span className="size-4 rounded-full shadow-[inset_0_0_0_1.5px_var(--input)]" /> {t}
          </span>
        ))}
      </div>
    </div>
  );
}

function PullRequestCard({ compact }: Readonly<{ compact: boolean }>) {
  return (
    <motion.div
      key="pr"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 300, damping: 28 }}
      className={cn("rounded-xl bg-white shadow-md", compact ? "p-3.5" : "px-5 py-4")}
    >
      <p className="flex items-center gap-2 text-[14.5px] font-semibold tracking-[-0.01em]">
        <GitPullRequest className="size-4 text-ink-green" /> Pull request #42 is open
      </p>
      <p className="mt-2.5 flex items-center gap-1.5">
        <Chip mono>{BRANCH}</Chip>
        <ArrowRight className="size-3.5" />
        <Chip mono>main</Chip>
        <Chip>3 files</Chip>
        {!compact && <Chip>2 commits</Chip>}
      </p>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-[12.5px] text-muted-foreground">Nothing is merged: that is your call.</span>
        <AppButton solid>
          <BrandMark brand="github" className="size-3.5 invert" /> {compact ? "Review" : "Review on GitHub"}
        </AppButton>
      </div>
    </motion.div>
  );
}

/** Le relevé de la mission, qui se remplit pendant qu'elle travaille. */
function RecordBlock({ beat }: Readonly<{ beat: number }>) {
  const allowed = beat >= B.ALLOWED;
  return (
    <div className="mt-6 rounded-xl bg-muted p-3.5 text-[12.5px]">
      <p className="font-medium">The record</p>
      <p className="mt-1 leading-snug text-muted-foreground">
        {allowed ? "What it did, and the command you allowed." : "Every step, written down as it happens."}
      </p>
      <motion.p className="mt-2.5" initial={false} animate={{ opacity: beat >= B.PR ? 1 : 0, y: beat >= B.PR ? 0 : 4 }} transition={{ duration: 0.3, ease: EASE }}>
        <span className="inline-flex h-8 items-center rounded-full bg-block px-3.5 text-[12px] font-medium">Download the record</span>
      </motion.p>
    </div>
  );
}

function MissionBody({ beat, compact, allowRef }: Readonly<{ beat: number; compact: boolean; allowRef: RefObject<HTMLSpanElement | null> }>) {
  const { step, big, note } = mission(beat);
  const waiting = beat >= B.APPROVAL && beat < B.ALLOWED;
  const lines = [
    beat >= B.READ ? "Read the issue and 6 files" : "Getting started",
    "Made a to-do list",
    waiting ? "Wants to run a command" : beat >= B.COMMIT ? "Changed 3 files" : beat >= B.EDIT_MORE ? "Edited appearance.tsx" : "Edited theme.css",
    "Tests passed: 12 of 12",
    "Opened a pull request",
  ];
  const card = (
    <AnimatePresence mode="popLayout" initial={false}>
      {waiting && (
        <motion.div
          key="request"
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.18 } }}
          transition={{ type: "spring", stiffness: 380, damping: 30 }}
        >
          <CommandRequest command={COMMAND} pressing={beat === B.PRESS_ALLOW} lit={beat === B.TO_ALLOW} short={compact} allowRef={allowRef} className={compact ? "p-3.5" : undefined} />
        </motion.div>
      )}
      {beat >= B.PR && <PullRequestCard key="pr" compact={compact} />}
    </AnimatePresence>
  );
  // un seul halo à l'écran : la roue rend le sien pendant qu'on va autoriser la commande
  const halo = beat !== B.TO_ALLOW && beat !== B.PRESS_ALLOW;
  if (compact) {
    return (
      <div className="flex flex-col gap-3">
        <Dial active={step} big={big} note={note} halo={halo} className="mx-auto w-[204px]" />
        <StepRows active={step} lines={lines} rowClassName="h-[34px]" />
        {card}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[272px_minmax(0,1fr)] items-start gap-8">
      <div>
        <Dial active={step} big={big} note={note} halo={halo} className="w-[272px]" />
        <RecordBlock beat={beat} />
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <StepRows active={step} lines={lines} />
        {card}
      </div>
    </div>
  );
}

function TaskView({ beat, compact, refs }: Readonly<{ beat: number; compact: boolean; refs: TaskRefs }>) {
  const assigned = beat >= B.ASSIGNED;
  const menu = beat >= B.MENU && beat < B.ASSIGNED;
  const state: { t: string; tone: ChipTone } = !assigned
    ? { t: "To do", tone: "plain" }
    : beat >= B.PR
      ? { t: "Ready for your review", tone: "green" }
      : beat >= B.APPROVAL && beat < B.ALLOWED
        ? { t: "Waiting for you", tone: "yellow" }
        : { t: "In progress", tone: "sky" };

  return (
    <div className={cn("h-full", compact ? "p-5" : "px-7 pt-6")}>
      <div className={cn("flex justify-between", compact ? "flex-col gap-2.5" : "items-start gap-6")}>
        <div className="min-w-0">
          <p className="text-[20px] leading-tight font-semibold tracking-[-0.022em]">
            <span className="text-subtle">WEB-42</span> {compact ? SHORT_TITLE : TITLE}
          </p>
          {!compact && <p className="mt-1.5 text-[13px] text-muted-foreground">{assigned ? "Claude Code, on its own branch" : "Website, written by you"}</p>}
        </div>
        <div className="relative flex shrink-0 items-center gap-2">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={state.t} className="inline-flex" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22, ease: EASE }}>
              <Chip tone={state.tone} className="h-[26px] text-[12px]">{state.t}</Chip>
            </motion.span>
          </AnimatePresence>
          {assigned ? (
            <AppButton>{beat >= B.PR ? "Ask for changes" : "Stop"}</AppButton>
          ) : (
            <span ref={refs.hand} className="inline-flex">
              <AppButton solid lit={beat === B.TO_HAND}>
                Hand to an agent <ChevronDown className="size-3.5" />
              </AppButton>
            </span>
          )}
          <AnimatePresence>
            {menu && (
              <motion.div
                className={cn("absolute top-[40px] z-20 w-[244px] rounded-xl bg-white p-1.5 shadow-xl", compact ? "left-0" : "right-0")}
                initial={{ opacity: 0, y: -6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98, transition: { duration: 0.15 } }}
                transition={{ duration: 0.2, ease: EASE }}
                style={{ transformOrigin: compact ? "top left" : "top right" }}
              >
                {[
                  { t: "Claude Code", brand: "claude-code" as const, ref: refs.claude },
                  { t: "GitHub Copilot", brand: "github-copilot" as const, ref: undefined },
                ].map((o) => {
                  const hot = o.brand === "claude-code" && beat >= B.HOVER_CLAUDE;
                  return (
                    <span key={o.t} ref={o.ref} className={cn("flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors duration-150", hot && "bg-block")}>
                      <BrandMark brand={o.brand} className="size-4" /> {o.t}
                      <Chip tone="green" className="ml-auto h-5 px-2 text-[10.5px]">Ready</Chip>
                    </span>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      <div className={cn("relative", compact ? "mt-4" : "mt-6")}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={assigned ? "mission" : "task"}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
            transition={{ duration: 0.35, ease: EASE }}
          >
            {assigned ? <MissionBody beat={beat} compact={compact} allowRef={refs.allow} /> : <TaskBody />}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

/* ───────────────────────────── badges flottants (hors fenêtre) ───────────────────────────── */

function Badge({ show, className, delay = "0s", children }: Readonly<{ show: boolean; className: string; delay?: string; children: ReactNode }>) {
  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className={cn("absolute z-30", className)}
          initial={{ opacity: 0, y: 12, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.97, transition: { duration: 0.25 } }}
          transition={{ type: "spring", stiffness: 300, damping: 24 }}
        >
          <div
            className="anim-float flex items-center gap-2.5 rounded-full bg-white px-4 py-2.5 text-[14px] whitespace-nowrap shadow-lg"
            style={{ animationDelay: delay }}
          >
            {children}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ───────────────────────────── la scène ───────────────────────────── */

type SceneProps = { format: Format; width: number | null; beat: number; cycle: number; reduce: boolean };

/** La scène dans un format. Sans largeur mesurée, son échelle vient du CSS, et l'écran dit si elle se montre. */
function Scene({ format, width, beat, cycle, reduce }: Readonly<SceneProps>) {
  const stage = useRef<HTMLDivElement>(null);
  const compact = format === "phone";
  const size = SIZE[format];
  const k = width === null ? null : Math.min(1, width / size.w);

  const cardRef = useRef<HTMLDivElement>(null);
  const handRef = useRef<HTMLSpanElement>(null);
  const claudeRef = useRef<HTMLSpanElement>(null);
  const allowRef = useRef<HTMLSpanElement>(null);

  // le curseur : vers la cible du temps fort, mesurée dans la scène (coordonnées intérieures)
  const rest = compact ? { x: size.w - 70, y: size.h - 60 } : { x: WIN.x + WIN.w - 90, y: WIN.y + WIN.h - 70 };
  const [cursor, setCursor] = useState(rest);
  useLayoutEffect(() => {
    const target: RefObject<HTMLElement | null> | null =
      beat === B.TO_CARD || beat === B.PRESS_CARD
        ? cardRef
        : beat === B.TO_HAND || beat === B.MENU
          ? handRef
          : beat === B.HOVER_CLAUDE || beat === B.ASSIGNED
            ? claudeRef
            : beat === B.TO_ALLOW || beat === B.PRESS_ALLOW
              ? allowRef
              : null;
    const el = target?.current;
    const box = stage.current?.getBoundingClientRect();
    if (!el || !box || !k) {
      setCursor(rest);
      return;
    }
    const r = el.getBoundingClientRect();
    setCursor({ x: (r.left - box.left + r.width * 0.5) / k, y: (r.top - box.top + r.height * 0.55) / k });
    // « rest » est recalculé à chaque rendu : seules la page, l'échelle et le format relancent la mesure.
  }, [beat, k, compact]);

  const pressing = beat === B.PRESS_CARD || beat === B.MENU || beat === B.ASSIGNED || beat === B.PRESS_ALLOW;
  const cursorShown = !reduce && beat >= B.TO_CARD && beat < B.BACK && !(compact && beat < B.ISSUE);
  const scene = compact ? "task" : beat >= B.ISSUE && beat < B.BACK ? "task" : "board";
  const waiting = beat >= B.APPROVAL && beat < B.ALLOWED;
  const running = beat >= B.READ && beat < B.PR && !waiting;

  const window_ = (
    <div
      className="absolute flex overflow-hidden rounded-2xl bg-app p-2 shadow-window"
      style={compact ? { inset: 0 } : { left: WIN.x, top: WIN.y, width: WIN.w, height: WIN.h, paddingLeft: 0 }}
    >
      {!compact && <Sidebar inMission={scene === "task" && beat >= B.ASSIGNED} waiting={waiting} />}
      <div className="relative min-w-0 flex-1 overflow-hidden rounded-xl bg-white shadow-md">
        <AnimatePresence initial={false}>
            {scene === "board" ? (
              <motion.div
                key={`board-${cycle}-${beat >= B.BACK ? "back" : "start"}`}
                className="absolute inset-0"
                style={{ transformOrigin: "22% 26%" }}
                initial={beat >= B.BACK ? { opacity: 0, scale: 1.06 } : { opacity: 0 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 1.4, transition: { duration: 0.55, ease: [0.5, 0, 0.75, 0] } }}
                transition={{ duration: 0.6, ease: EASE }}
              >
                <Board beat={beat} cardRef={cardRef} />
              </motion.div>
            ) : (
              <motion.div
                key={`task-${cycle}`}
                className="absolute inset-0 bg-white"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.45, ease: [0.5, 0, 0.75, 0] } }}
                transition={{ duration: 0.55, ease: EASE, delay: compact ? 0 : 0.2 }}
              >
                <TaskView beat={beat} compact={compact} refs={{ hand: handRef, claude: claudeRef, allow: allowRef }} />
              </motion.div>
            )}
          </AnimatePresence>

          {/* le message après « Allow », en bas à droite de la fenêtre */}
          <AnimatePresence>
            {beat >= B.ALLOWED && beat < B.TESTS && (
              <motion.div
                className="absolute right-5 bottom-5 z-20 flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-[13px] font-medium shadow-lg"
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                transition={{ type: "spring", stiffness: 340, damping: 28 }}
              >
                <Check className="size-4 text-ink-green" strokeWidth={2.4} /> Allowed for this mission
              </motion.div>
            )}
          </AnimatePresence>
      </div>
    </div>
  );

  // Le format du téléphone se centre : en tablette, la page est plus large que lui.
  return (
    <div
      className={cn("hero-fit relative mx-auto", k === null && (compact ? "min-[776px]:hidden" : "max-[776px]:hidden"))}
      style={{ aspectRatio: `${size.w} / ${size.h}`, maxWidth: compact ? size.w : undefined }}
      aria-hidden="true"
    >
      <div
        ref={stage}
        className="hero-stage absolute top-0 left-0 origin-top-left"
        data-unmeasured={k === null ? "" : undefined}
        style={{ width: size.w, height: size.h, "--hero-size": `${size.w}px`, transform: k === null ? undefined : `scale(${k})` } as CSSProperties}
      >
        {window_}

        {!compact && (
          <>
            <Badge show={running} className="top-[500px] left-0" delay="-1.2s">
              <BrandMark brand="claude-code" className="size-5" />
              <span className="font-medium">Claude Code</span>
              <Chip tone="sky">Working</Chip>
            </Badge>
            <Badge show={waiting} className="top-[392px] right-0" delay="-3s">
              <span className="relative flex size-2.5">
                <span className="anim-pulse-ring absolute inline-flex size-full rounded-full bg-shape-yellow" />
                <span className="relative inline-flex size-2.5 rounded-full bg-shape-yellow" />
              </span>
              <span className="font-medium">It asks you first</span>
            </Badge>
            <Badge show={beat >= B.REVIEW && beat < B.BACK} className="top-[560px] right-[10px]" delay="-2.2s">
              <CircleCheck className="size-[18px] text-ink-green" />
              <span className="font-medium">Tests passed</span>
              <span className="text-muted-foreground">run by TaskForce</span>
            </Badge>
          </>
        )}

        {/* le curseur */}
        <motion.div
          className="pointer-events-none absolute top-0 left-0 z-40"
          initial={false}
          animate={{ x: cursor.x, y: cursor.y, opacity: cursorShown ? 1 : 0, scale: pressing ? 0.86 : 1 }}
          transition={{
            x: { duration: 0.75, ease: EASE },
            y: { duration: 0.75, ease: EASE },
            opacity: { duration: 0.3 },
            scale: { duration: 0.12 },
          }}
        >
          <MousePointer2 className="size-6 -translate-x-1 -translate-y-1 fill-foreground text-white drop-shadow-md" strokeWidth={1.4} />
        </motion.div>
      </div>
    </div>
  );
}

/* ───────────────────────────── le héros ───────────────────────────── */

export default function HeroApp({ className }: Readonly<{ className?: string }>) {
  const reduce = useReduced();
  const host = useRef<HTMLDivElement>(null);
  const playing = usePlaying(host);
  const width = useWidth(host);
  const { beat, cycle } = useBeat(playing, reduce);
  const formats: Format[] = width === null ? ["phone", "wide"] : [width < PHONE_BELOW ? "phone" : "wide"];

  return (
    <div
      ref={host}
      className={cn("w-full", className)}
      role="img"
      aria-label="The TaskForce desktop app at work: you hand a task to Claude Code, a wheel of five steps follows it, it asks before running a command, you allow it, TaskForce runs the tests, and a pull request comes back for your review with the record of the mission."
    >
      {formats.map((format) => (
        <Scene key={format} format={format} width={width} beat={beat} cycle={cycle} reduce={reduce} />
      ))}
    </div>
  );
}
