"use client"

import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * Un bouton qui montre ou cache un détail (R133 : le détail à un clic, le brut à deux). Il se voit comme un contrôle :
 * souligné, avec un chevron qui tourne quand le détail est ouvert (R161), du même dessin que `Fold`. À prendre plutôt que lui
 * quand le détail ne doit pas exister dans la page avant le clic (un texte brut), ou quand le mot change une fois ouvert.
 */
export function DisclosureButton({ open, onToggle, children, className }: Readonly<{
  open: boolean
  onToggle: () => void
  children: React.ReactNode
  className?: string
}>) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "-ml-1 inline-flex w-fit items-center gap-1 rounded-md text-xs font-medium text-foreground underline decoration-foreground/50 underline-offset-4 transition-colors outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      <ChevronRight aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      {children}
    </button>
  )
}
