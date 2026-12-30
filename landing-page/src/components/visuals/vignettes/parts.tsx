import { motion } from "motion/react";
import { MousePointer2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Chip } from "../app";
import { LogoMark } from "@/components/nav/LogoMark";
import { cn } from "@/lib/utils";

/**
 * Pièces communes des vignettes animées (sections produit) : mise à l'échelle d'une scène de taille fixe, petite
 * fenêtre d'app, traits de texte, curseur, et une horloge de séquence qui boucle.
 */

export const EASE = [0.22, 1, 0.36, 1] as const;

/** Les vignettes sont dessinées à cette taille, puis réduites pour tenir dans leur panneau. */
export const VW = 560;
export const VH = 400;

/** Réduit une scène de taille fixe à la largeur de son conteneur (jamais agrandie). */
export function Fit({ w = VW, h = VH, children, className }: Readonly<{ w?: number; h?: number; children: ReactNode; className?: string }>) {
  const host = useRef<HTMLDivElement>(null);
  const [k, setK] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setK(Math.min(1, e.contentRect.width / w)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [w]);
  return (
    <div ref={host} className={cn("relative w-full", className)} style={{ aspectRatio: `${w} / ${h}`, maxWidth: w }}>
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ width: w, height: h, transform: `scale(${k ?? 1})`, opacity: k === null ? 0 : 1 }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Séquence d'étapes : renvoie l'index courant, qui avance selon `durations` (ms par étape) et reboucle.
 * `playing=false` fige la séquence (vignette hors écran). Mouvement réduit : dernière étape, immobile.
 */
export function useSequence(durations: readonly number[], playing = true, reduce = false) {
  const [step, setStep] = useState(reduce ? durations.length - 1 : 0);
  useEffect(() => {
    if (reduce) {
      setStep(durations.length - 1);
      return;
    }
    if (!playing) return;
    const id = window.setTimeout(() => setStep((s) => (s + 1) % durations.length), durations[step]);
    return () => window.clearTimeout(id);
  }, [step, playing, reduce, durations]);
  return step;
}

/** Petite fenêtre d'app : un cadre teinté qui porte le titre, et le panneau blanc posé dedans. */
export function MiniWindow({
  title = "TaskForce",
  className,
  style,
  bodyClassName,
  children,
}: Readonly<{ title?: string; className?: string; style?: CSSProperties; bodyClassName?: string; children: ReactNode }>) {
  return (
    <div className={cn("absolute flex flex-col rounded-2xl bg-app p-1.5 pt-0 shadow-window", className)} style={style}>
      <p className="flex h-9 shrink-0 items-center gap-1.5 px-2 text-[12px] font-medium">
        <LogoMark wordmark={false} className="origin-left scale-[0.8]" /> {title}
      </p>
      <div className={cn("relative min-h-0 flex-1 rounded-xl bg-white shadow-md", bodyClassName)}>{children}</div>
    </div>
  );
}

/** Un trait de texte (paragraphe esquissé). */
export function Line({ w, className }: Readonly<{ w: number | string; className?: string }>) {
  return <span className={cn("block h-[6px] rounded-full bg-block-hover", className)} style={{ width: w }} />;
}

/** Curseur animé, positionné dans les coordonnées de la scène. */
export function Cursor({ x, y, press = false, show = true }: Readonly<{ x: number; y: number; press?: boolean; show?: boolean }>) {
  return (
    <motion.div
      className="pointer-events-none absolute top-0 left-0 z-40"
      initial={false}
      animate={{ x, y, opacity: show ? 1 : 0, scale: press ? 0.86 : 1 }}
      transition={{ x: { duration: 0.7, ease: EASE }, y: { duration: 0.7, ease: EASE }, opacity: { duration: 0.25 }, scale: { duration: 0.12 } }}
    >
      <MousePointer2 className="size-5 fill-foreground text-white drop-shadow-md" strokeWidth={1.4} />
    </motion.div>
  );
}

/** Pastille d'état aux couleurs de l'app. */
export function Status({ tone, children }: Readonly<{ tone: "todo" | "progress" | "waiting" | "done" | "blocked"; children: ReactNode }>) {
  const tint = { todo: "plain", progress: "sky", waiting: "yellow", done: "green", blocked: "red" } as const;
  return (
    <Chip tone={tint[tone]} className="h-[22px] px-2 text-[11px]">
      {children}
    </Chip>
  );
}

/** Pastille ronde à initiales (une personne). */
export function Person({ initials = "Y", className }: Readonly<{ initials?: string; className?: string }>) {
  return (
    <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full bg-tint-pink text-[9px] font-semibold text-ink-pink", className)}>
      {initials}
    </span>
  );
}

/** Apparition standard d'un élément de liste. */
export const rise = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
  transition: { duration: 0.4, ease: EASE },
} as const;
