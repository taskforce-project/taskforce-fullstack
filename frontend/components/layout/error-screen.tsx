import type { ReactNode } from "react"

import { BrandMark } from "@/components/ui/brand-mark"
// Ce module pose les réglages d'affichage de la personne (taille du texte, contraste) : une page d'erreur les garde aussi.
import "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"

/**
 * Une page qu'on ne peut pas montrer (adresse inconnue, erreur) : la marque, le code en grand, ce qui s'est passé et quoi
 * faire, dans un panneau posé sur le fond de la fenêtre. Le code n'est en rouge que pour un échec de l'app.
 */
export function ErrorScreen({ code, failed = false, title, text, reference, children }: Readonly<{
  code: string; failed?: boolean; title: string; text: string; reference?: string; children: ReactNode
}>) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center p-4 text-foreground sm:p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-6 rounded-2xl bg-background px-6 py-10 text-center shadow-card sm:px-10">
        <div className="flex items-center gap-2">
          <BrandMark />
          <span className="text-base font-semibold tracking-tight">TaskForce</span>
        </div>
        <p className={cn("text-7xl font-semibold leading-none tracking-tighter tabular-nums", failed && "text-ink-red")}>{code}</p>
        <div className="flex flex-col gap-2">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
          {reference && <p className="font-mono text-xs text-subtle">ref: {reference}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">{children}</div>
      </div>
    </main>
  )
}
