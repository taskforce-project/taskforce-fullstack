"use client"

import Link from "next/link"
import type { ComponentProps, MouseEvent, ReactNode } from "react"

/** Un clic simple : ni un autre bouton, ni une touche qui demande un onglet ou une fenêtre. */
export function plainClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
}

/**
 * Un lien qui ouvre un volet de la fenêtre (R120) : son adresse est celle qu'on partage ; un clic simple passe par le
 * geste de la fenêtre (`open`), qui garde la conversation et ouvre l'issue par-dessus l'écran qui la liste. Un clic du
 * milieu, ou avec Ctrl, ouvre l'adresse dans un autre onglet, comme tout lien. Le reste va au lien : une entrée de la
 * barre de gauche y pose son état (`data-active`, `aria-current`).
 */
export function PaneLink({ href, open, children, ...rest }: Readonly<Omit<ComponentProps<typeof Link>, "href" | "onClick"> & {
  href: string
  open: () => void
  children: ReactNode
}>) {
  return (
    <Link
      {...rest}
      href={href}
      onClick={(e) => {
        if (!plainClick(e)) return
        e.preventDefault()
        open()
      }}
    >
      {children}
    </Link>
  )
}
