import { useMotionValueEvent, useScroll } from "motion/react";
import { FileText, GitBranch, GitPullRequest, ListChecks, ShieldCheck } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { AppButton, Chip, StepIcon } from "./app";
import { Dial, STEP_ICONS, STEPS } from "./Dial";
import { useReduced } from "@/lib/use-reduced";
import { cn } from "@/lib/utils";

/**
 * Le déroulé d'une mission, avec la roue de l'app : elle reste à l'écran pendant que la page défile, et tourne à
 * l'étape qu'on lit. Survoler une étape la montre tout de suite. Sur téléphone, la roue suit en petit, en haut.
 * Mouvement réduit : la roue change d'étape sans glisser.
 */

type Stage = { title: string; text: string; big: string; note: string; chip: ReactNode };

const STAGES: Stage[] = [
  {
    title: "It gets the context",
    text: "The agent reads the issue and its comments, and searches your workspace's knowledge for the decisions that relate to it.",
    big: "6",
    note: "files read",
    chip: (
      <Chip tone="green">
        <FileText className="size-3.5" /> Design tokens
      </Chip>
    ),
  },
  {
    title: "It says what it will do",
    text: "When it makes a to-do list or announces its next steps, you read them on the issue, live.",
    big: "4",
    note: "things to do",
    chip: (
      <Chip>
        <ListChecks className="size-3.5" /> 4 things to do
      </Chip>
    ),
  },
  {
    title: "It works on its own branch",
    text: "Claude Code works in a separate copy of your repository, so your checkout is never touched. What your rules don't cover waits for your answer, and no answer in 10 minutes means no.",
    big: "3",
    note: "files changed",
    chip: (
      <span className="flex flex-wrap items-center gap-2">
        <Chip mono>
          <GitBranch className="size-3.5" /> tf/web-42
        </Chip>
        <AppButton className="h-7 px-3 text-[11.5px]">Refuse</AppButton>
        <AppButton solid className="h-7 px-3 text-[11.5px]">
          Allow for this mission
        </AppButton>
      </span>
    ),
  },
  {
    title: "TaskForce runs the tests",
    text: "The app runs your project's tests itself. By default, the agent can't run npm test or npm run, nor their yarn and pnpm forms.",
    big: "12/12",
    note: "tests passed",
    chip: (
      <Chip tone="green">
        <ShieldCheck className="size-3.5" /> Tests passed
      </Chip>
    ),
  },
  {
    title: "It hands the work back",
    text: "A pull request that lists what it checked, or a comment when there is no code. The issue moves to “In review by AI”, and merging stays your call.",
    big: "1",
    note: "pull request",
    chip: (
      <Chip tone="green">
        <GitPullRequest className="size-3.5" /> PR #42
      </Chip>
    ),
  },
];

export default function RunPipeline() {
  const reduce = useReduced();
  const list = useRef<HTMLOListElement>(null);
  const [read, setRead] = useState(0); // l'étape atteinte par le défilement
  const [hover, setHover] = useState<number | null>(null);
  // l'étape qu'on lit est celle qui passe aux deux tiers de l'écran
  const { scrollYProgress } = useScroll({ target: list, offset: ["start 0.66", "end 0.66"] });
  useMotionValueEvent(scrollYProgress, "change", (p) => {
    const n = Math.min(STAGES.length - 1, Math.max(0, Math.floor(p * STAGES.length)));
    setRead((r) => (r === n ? r : n));
  });
  const active = hover ?? read;

  return (
    <div className="rounded-2xl bg-white p-2.5 shadow-md">
      <div className="grid gap-2.5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div className="sticky top-16 z-10 self-start bg-white px-4 pt-5 pb-4 sm:py-7 lg:top-[calc(50vh-190px)] lg:px-8 lg:py-8" aria-hidden="true">
          <Dial active={active} big={STAGES[active].big} note={STAGES[active].note} className="mx-auto w-[168px] sm:w-[240px] lg:w-full lg:max-w-[340px]" />
        </div>
        <ol ref={list} className="flex flex-col gap-1.5" onPointerLeave={() => setHover(null)}>
          {STAGES.map((s, i) => {
            const on = i === active;
            return (
              <li
                key={s.title}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setHover(i);
                }}
                className={cn(
                  "rounded-[14px] px-5 py-5 transition-colors sm:px-7 sm:py-6",
                  reduce ? "duration-0" : "duration-200",
                  on ? "bg-solid text-solid-foreground" : "bg-muted",
                )}
              >
                <p className={cn("flex items-center gap-2 text-[13.5px] font-medium", on ? "text-solid-foreground/80" : "text-muted-foreground")}>
                  <StepIcon d={STEP_ICONS[STEPS[i].key]} /> {STEPS[i].name}
                </p>
                <h3 className="mt-2 text-[19px] font-medium tracking-[-0.018em]">{s.title}</h3>
                <p className={cn("mt-1.5 max-w-[34rem] text-[15px] leading-relaxed", on ? "text-solid-foreground/80" : "text-muted-foreground")}>{s.text}</p>
                <div className="mt-4 text-foreground" aria-hidden="true">
                  {s.chip}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
