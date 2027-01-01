import type { ComponentProps } from "react"

import { cn } from "@/lib/utils"

/**
 * Une pastille qu'on allume ou qu'on éteint, parmi d'autres : une catégorie, une étiquette, un événement. Allumée, un trait
 * d'encre l'entoure. Pour un choix parmi trois ou quatre qui se valent, `Segmented`.
 */
export function ChoiceChip({ pressed, count, className, children, ...props }: Readonly<Omit<ComponentProps<"button">, "aria-pressed"> & {
  pressed: boolean
  count?: number
}>) {
  return (
    <button
      type="button"
      data-slot="choice-chip"
      aria-pressed={pressed}
      className={cn(
        "flex h-control-sm shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-soft px-3 text-xs font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none disabled:opacity-50",
        pressed ? "text-foreground ring-1 ring-inset ring-primary" : "text-muted-foreground hover:bg-soft-hover hover:text-foreground",
        className,
      )}
      {...props}
    >
      {children}
      {count !== undefined && <span className="font-normal tabular-nums text-muted-foreground">{count}</span>}
    </button>
  )
}
