import { AnimatePresence, motion } from "motion/react";
import { Check, CircleAlert, PencilLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Chip, type ChipTone } from "./app";
import { useSequence } from "./vignettes/parts";
import { useReduced } from "@/lib/use-reduced";
import { cn } from "@/lib/utils";

/**
 * Un dossier de mission et son contrôle, pour l'accueil : quatre lignes chaînées, une réponse qu'on change, et la chaîne
 * qui casse à cet endroit. Les numéros et les empreintes sont ceux de l'exemple de la page Proof, lus au build ; la page,
 * elle, fait le vrai contrôle. Les mots du verdict sont les siens.
 */

export type RecordLine = { seq: number; what: string; value: string; tone: ChipTone; hash: string };

/** Tient, la réponse change, le contrôle échoue. Sans animation : l'état final, qui montre ce que le contrôle attrape. */
const STEPS = [2600, 1100, 4200] as const;
const EASE = [0.22, 1, 0.36, 1] as const;

export default function RecordArt({ lines, changedSeq }: Readonly<{ lines: RecordLine[]; changedSeq: number }>) {
  const reduce = useReduced();
  const host = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const step = useSequence(STEPS, inView, reduce);
  const changed = step >= 1;
  const broken = step >= 2;

  return (
    <div ref={host} className="rounded-2xl bg-white p-2 text-foreground shadow-float" aria-hidden="true">
      <div className={cn("flex items-center gap-3 rounded-xl px-4 py-3.5 transition-colors duration-200", broken ? "bg-tint-red text-ink-red" : "bg-tint-green text-ink-green")}>
        {broken ? <CircleAlert className="size-5 shrink-0" /> : <Check className="size-5 shrink-0" strokeWidth={2.4} />}
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.p
            key={broken ? "broken" : "holds"}
            className="min-w-0 text-[14px] leading-snug"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE }}
          >
            <span className="font-semibold">{broken ? "The check fails" : "The record holds"}</span>
            <span className="block text-[13px]">{broken ? `The chain breaks at event ${changedSeq}` : "Every hash matches"}</span>
          </motion.p>
        </AnimatePresence>
      </div>

      <ol className="px-3 pt-3 pb-2 sm:px-4">
        {lines.map((line, i) => {
          const here = line.seq === changedSeq;
          const after = line.seq > changedSeq;
          const cut = broken && here;
          return (
            <li key={line.seq} className="relative flex gap-3.5 pb-4 last:pb-2">
              {i < lines.length - 1 && (
                <span
                  className={cn(
                    "absolute top-8 bottom-0 left-[15px] w-0 border-l-2 transition-colors duration-200",
                    broken && (here || after) ? "border-dashed border-ink-red/40" : "border-block",
                  )}
                />
              )}
              <span
                className={cn(
                  "relative flex size-8 shrink-0 items-center justify-center rounded-full font-mono text-[12px] transition-colors duration-200",
                  cut ? "bg-tint-red text-ink-red" : "bg-block text-foreground",
                )}
              >
                {line.seq}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block text-[14px] leading-8 font-medium tracking-[-0.01em] break-words transition-colors duration-200", broken && after && "text-muted-foreground")}>{line.what}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={here && changed ? "changed" : "as-written"}
                      className="inline-flex"
                      initial={{ opacity: 0, scale: 0.94 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.94 }}
                      transition={{ duration: 0.18, ease: EASE }}
                    >
                      {here && changed ? (
                        <Chip tone="solid">
                          <PencilLine className="size-3" /> Changed to “Refused”
                        </Chip>
                      ) : (
                        <Chip tone={broken && after ? "plain" : line.tone} className={cn("transition-colors duration-200", broken && after && "text-muted-foreground")}>
                          {line.value}
                        </Chip>
                      )}
                    </motion.span>
                  </AnimatePresence>
                  <span className={cn("font-mono text-[11.5px]", cut ? "text-ink-red line-through" : "text-muted-foreground")}>{line.hash}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
