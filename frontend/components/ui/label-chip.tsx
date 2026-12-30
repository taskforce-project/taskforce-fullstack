import { cn } from "@/lib/utils"

/**
 * Une étiquette de tâche : sa couleur dans un point, son nom à l'encre du thème. La couleur est choisie par la personne :
 * écrite avec, une étiquette pâle ne se lit pas (3,1:1 pour l'orange de l'app sur blanc).
 */
export function LabelChip({ name, color, className, children }: Readonly<{
  name: string
  color: string
  className?: string
  /** Un geste après le nom (retirer l'étiquette). */
  children?: React.ReactNode
}>) {
  return (
    <span
      data-slot="label-chip"
      className={cn("inline-flex h-5 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-soft px-2 text-2xs font-medium leading-none text-foreground", className)}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      <span className="truncate py-0.5">{name}</span>
      {children}
    </span>
  )
}
