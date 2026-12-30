import { motion } from "motion/react";
import type { ReactNode, Ref } from "react";

import { BrandMark } from "./brand";
import { STEP_ICONS, STEPS } from "./Dial";
import { cn } from "@/lib/utils";

/**
 * Pièces de l'app reprises par les dessins du site (héros, vignettes, déroulé d'une mission) : boutons en pilule,
 * pastilles d'état, lignes d'étapes. Une seule définition, pour que tous les dessins montrent le même visage.
 * Ce sont des images : rien ici n'est cliquable.
 */

const TONES = {
  plain: "bg-block text-foreground",
  yellow: "bg-tint-yellow text-ink-yellow",
  green: "bg-tint-green text-ink-green",
  sky: "bg-tint-sky text-ink-sky",
  red: "bg-tint-red text-ink-red",
  solid: "bg-solid text-solid-foreground",
} as const;

export type ChipTone = keyof typeof TONES;

/** Pastille : un état, une branche, un nombre de fichiers. */
export function Chip({ tone = "plain", mono = false, className, children }: Readonly<{ tone?: ChipTone; mono?: boolean; className?: string; children: ReactNode }>) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium whitespace-nowrap",
        TONES[tone],
        mono && "font-mono text-[11px] font-normal",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Un bouton de l'app : la pilule noire pour l'action, la surface douce pour le reste. `lit` montre son halo. */
export function AppButton({ solid = false, lit = false, className, children }: Readonly<{ solid?: boolean; lit?: boolean; className?: string; children: ReactNode }>) {
  return (
    <span className="relative inline-flex">
      {solid && (
        <span
          aria-hidden="true"
          className="absolute -inset-[3px] rounded-full blur-[7px] transition-opacity duration-200"
          style={{ background: "var(--halo)", opacity: lit ? 0.95 : 0 }}
        />
      )}
      <span
        className={cn(
          "relative inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium whitespace-nowrap",
          solid ? "bg-solid text-solid-foreground" : "bg-block text-foreground",
          className,
        )}
      >
        {children}
      </span>
    </span>
  );
}

export function StepIcon({ d, className }: Readonly<{ d: string; className?: string }>) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4 shrink-0 fill-none stroke-current", className)} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/**
 * Les cinq étapes en phrases, à côté de la roue : faites (une coche), en cours (la ligne noire), pas commencées.
 * `active` à 5 : tout est fait.
 */
export function StepRows({ active, lines, className, rowClassName }: Readonly<{ active: number; lines: readonly string[]; className?: string; rowClassName?: string }>) {
  return (
    <span className={cn("flex flex-col gap-1.5", className)}>
      {STEPS.map((s, i) => {
        const on = i === active;
        const done = i < active;
        return (
          <span
            key={s.key}
            className={cn(
              "flex h-[38px] items-center gap-2.5 rounded-lg px-3 text-[12.5px] transition-colors duration-200",
              on ? "bg-solid text-solid-foreground" : "bg-muted text-muted-foreground",
              rowClassName,
            )}
          >
            <StepIcon
              d={done ? STEP_ICONS.check : STEP_ICONS[s.key]}
              className={cn(done && "text-ink-green", !done && !on && "opacity-60")}
            />
            <span className={cn("w-[78px] shrink-0 font-medium", done && "text-foreground")}>{s.name}</span>
            <span className="min-w-0 truncate">{done || on ? lines[i] : ""}</span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * Un agent demande avant d'agir : la commande en clair, ce qui se passe sans réponse, refuser ou autoriser. Une commande que
 * les règles ne couvrent pas s'autorise pour la mission, comme dans l'app (components/sheets/pending-approval.tsx).
 */
export function CommandRequest({
  command,
  pressing = false,
  lit = false,
  short = false,
  allowRef,
  className,
}: Readonly<{ command: string; pressing?: boolean; lit?: boolean; short?: boolean; allowRef?: Ref<HTMLSpanElement>; className?: string }>) {
  return (
    <span className={cn("block rounded-xl bg-white px-5 py-4 shadow-md", className)}>
      <span className="flex items-center gap-2 text-[14.5px] font-semibold tracking-[-0.01em]">
        <BrandMark brand="claude-code" className="size-4" /> Let Claude Code run a command?
      </span>
      <span className="mt-2.5 block rounded-lg bg-muted px-3 py-2 font-mono text-[11.5px]">{command}</span>
      <span className="mt-3 flex items-center justify-between gap-3">
        <AppButton>Refuse</AppButton>
        <span className="text-[12px] text-muted-foreground">{short ? "9 min left" : "9 minutes left, then it is refused"}</span>
        <motion.span ref={allowRef} className="inline-flex" animate={{ scale: pressing ? 0.95 : 1 }} transition={{ duration: 0.12 }}>
          <AppButton solid lit={lit || pressing}>
            Allow for this mission
          </AppButton>
        </motion.span>
      </span>
    </span>
  );
}

/** L'avancée d'une mission sur une carte du board : cinq traits, celui de l'étape en cours en couleur (pas de halo : il y en a un seul à l'écran). */
export function MiniSteps({ active, className }: Readonly<{ active: number; className?: string }>) {
  return (
    <span className={cn("flex gap-[3px]", className)} aria-hidden="true">
      {STEPS.map((s, i) => (
        <span
          key={s.key}
          className={cn("h-[5px] flex-1 rounded-full", i < active ? "bg-solid" : i === active ? "bg-glow-b" : "bg-block")}
        />
      ))}
    </span>
  );
}
