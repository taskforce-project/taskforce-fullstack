import { useEffect, useId, useRef } from "react";
import { useReducedMotion } from "motion/react";

import { cn } from "@/lib/utils";

/**
 * La roue des cinq étapes d'une mission, telle que l'app la dessine : une couronne de cinq secteurs arrondis dans un
 * cercle de graduations, un moyeu blanc avec un nombre et deux mots. L'étape en cours s'élargit, passe au noir et porte
 * le halo ; les autres restent en gris lavande.
 *
 * La géométrie est une fonction pure : le serveur dessine la roue finie, et le navigateur ne fait qu'animer la largeur
 * des secteurs, en écrivant les tracés sans repasser par React. Mouvement réduit : la roue saute à sa position.
 */

export const STEP_ICONS = {
  understand: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
  plan: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  do: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  check: "M5 12l5 5L20 7",
  handover: "M4 12h15M13 6l6 6-6 6",
} as const;

export type StepKey = keyof typeof STEP_ICONS;
export const STEPS: { key: StepKey; name: string }[] = [
  { key: "understand", name: "Understand" },
  { key: "plan", name: "Plan" },
  { key: "do", name: "Do" },
  { key: "check", name: "Check" },
  { key: "handover", name: "Hand over" },
];

const R1 = 70;
const R2 = 122;
const RC = 9;
const GAP = 0.035;
const WIDE = 1.75;

const weightsFor = (active: number | null): number[] => STEPS.map((_, i) => (i === active ? WIDE : 1));

/** Le tracé et le centre de l'icône de chaque secteur, le premier centré en haut. */
function sectors(weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  let a = -Math.PI / 2 - (weights[0] / sum) * Math.PI;
  return weights.map((w) => {
    const span = (w / sum) * Math.PI * 2;
    const out = (w - 1) * 7;
    const r1 = R1 + RC;
    const r2 = R2 - RC + out;
    const p1 = (RC + 2) / r1 + GAP / 2;
    const p2 = (RC + 2) / r2 + GAP / 2;
    const pt = (r: number, t: number) => `${(Math.cos(t) * r).toFixed(2)} ${(Math.sin(t) * r).toFixed(2)}`;
    const [A, B, C, D] = [a + p1, a + span - p1, a + span - p2, a + p2];
    const d = `M${pt(r1, A)}A${r1} ${r1} 0 ${B - A > Math.PI ? 1 : 0} 1 ${pt(r1, B)}L${pt(r2, C)}A${r2.toFixed(2)} ${r2.toFixed(2)} 0 ${C - D > Math.PI ? 1 : 0} 0 ${pt(r2, D)}Z`;
    const mid = a + span / 2;
    const r = (R1 + R2 + out) / 2;
    a += span;
    return { d, icon: `translate(${(Math.cos(mid) * r - 9).toFixed(2)} ${(Math.sin(mid) * r - 9).toFixed(2)}) scale(.75)` };
  });
}

const TICKS = Array.from({ length: 60 }, (_, i) => {
  const a = (i / 60) * Math.PI * 2;
  const end = i % 5 === 0 ? 145 : 141;
  return [Math.cos(a) * 136, Math.sin(a) * 136, Math.cos(a) * end, Math.sin(a) * end].map((n) => n.toFixed(2));
});

export function Dial({
  active,
  big,
  note,
  halo = true,
  className,
}: Readonly<{ active: number | null; big: string; note: string; halo?: boolean; className?: string }>) {
  const reduce = useReducedMotion() ?? false;
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const svg = useRef<SVGSVGElement>(null);
  // La première image vient du rendu ; ensuite, seul l'effet écrit les tracés.
  const first = useRef(sectors(weightsFor(active)));
  const weights = useRef(weightsFor(active));

  useEffect(() => {
    const root = svg.current;
    if (!root) return;
    const target = weightsFor(active);
    const draw = () => {
      sectors(weights.current).forEach((s, i) => {
        root.querySelectorAll(`[data-sector="${i}"]`).forEach((p) => p.setAttribute("d", s.d));
        root.querySelector(`[data-icon="${i}"]`)?.setAttribute("transform", s.icon);
      });
    };
    if (reduce) {
      weights.current = target;
      draw();
      return;
    }
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      // Même allure à 60 et à 144 images par seconde : la part restante se compte en temps, pas en images.
      const k = 1 - Math.exp(-(now - last) / 62);
      last = now;
      let more = false;
      weights.current = weights.current.map((v, i) => {
        const n = v + (target[i] - v) * k;
        if (Math.abs(target[i] - n) > 0.004) more = true;
        return n;
      });
      if (!more) weights.current = target;
      draw();
      if (more) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [active, reduce]);

  return (
    <svg ref={svg} viewBox="-150 -150 300 300" className={cn("block overflow-visible", className)} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--glow-a)" />
          <stop offset=".35" stopColor="var(--glow-d)" />
          <stop offset=".62" stopColor="var(--glow-b)" />
          <stop offset="1" stopColor="var(--glow-c)" />
        </linearGradient>
        <filter id={`${id}f`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
      </defs>
      {TICKS.map(([x1, y1, x2, y2]) => (
        <line key={`${x1} ${y1}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--tick)" strokeWidth="1.2" strokeLinecap="round" />
      ))}
      {first.current.map((s, i) => (
        <path
          key={STEPS[i].key}
          data-sector={i}
          d={s.d}
          fill={`url(#${id}g)`}
          stroke={`url(#${id}g)`}
          strokeWidth={RC * 2 + 7}
          strokeLinejoin="round"
          filter={`url(#${id}f)`}
          className="transition-opacity duration-300"
          style={{ opacity: halo && i === active ? 1 : 0 }}
        />
      ))}
      {first.current.map((s, i) => (
        <path
          key={STEPS[i].key}
          data-sector={i}
          d={s.d}
          strokeWidth={RC * 2}
          strokeLinejoin="round"
          className={cn("transition-[fill,stroke] duration-200", i === active ? "fill-solid stroke-solid" : "fill-block stroke-block")}
        />
      ))}
      {first.current.map((s, i) => (
        <path
          key={STEPS[i].key}
          data-icon={i}
          d={STEP_ICONS[STEPS[i].key]}
          transform={s.icon}
          fill="none"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={cn("transition-[stroke] duration-200", i === active ? "stroke-solid-foreground" : "stroke-muted-foreground")}
        />
      ))}
      <circle r="60" fill="var(--background)" style={{ filter: "drop-shadow(0 6px 14px rgb(26 31 51 / 0.14))" }} />
      <g key={`${big} ${note}`} className="dial-text" textAnchor="middle">
        <text y={note ? 4 : 11} fontSize={big.length > 5 ? 18 : big.length > 3 ? 26 : 32} fontWeight="600" letterSpacing="-.03em" fill="var(--foreground)">
          {big}
        </text>
        <text y="22" fontSize="11" fill="var(--muted-foreground)">
          {note}
        </text>
      </g>
    </svg>
  );
}
