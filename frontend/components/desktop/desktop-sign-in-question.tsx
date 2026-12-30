"use client"

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { buttonVariants } from "@/components/ui/button"
import type { CONSTANTS_EN } from "@/lib/constants_en"
import { fillText } from "@/lib/delivery/result-card"
import type { DesktopSignInQuestion } from "@/lib/desktop"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { parseServerDate } from "@/lib/utils/server-date"

type Texts = typeof CONSTANTS_EN.desktopAccount

/** Une date de la coque (ISO 8601), dite pour la personne ; vide si elle n'en est pas une. */
export function dayOf(iso: string): string {
  if (!iso) return ""
  const date = parseServerDate(iso)
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })
}

/** Le titre et le texte de la question, remplis avec le travail trouvé et le compte qui vient de se connecter. */
export function questionWords(t: Texts, question: DesktopSignInQuestion): { title: string; body: string } {
  const fill = (text: string) => fillText(text, {
    email: question.email,
    name: question.workName || t.unnamed,
    workEmail: question.workEmail,
    date: dayOf(question.lastOpened),
  })
  switch (question.kind) {
    case "unlinked":
      return { title: fill(t.unlinkedTitle), body: fill(t.unlinked) }
    case "same-email":
      return { title: fill(t.sameEmailTitle), body: fill(dayOf(question.lastOpened) ? t.sameEmailOpened : t.sameEmail) }
    case "other-account":
      return { title: fill(t.otherAccountTitle), body: fill(t.otherAccount) }
  }
}

/**
 * La question d'une connexion depuis l'app, avant d'ouvrir le travail trouvé sur le poste (R159, B1, M1 et M3 de la
 * PR 1) : le relier au compte, le garder à part (le compte ouvre un espace à part), ou renoncer. Le travail d'un autre
 * compte ne se relie jamais : seul l'espace à part est proposé.
 */
export function DesktopSignInQuestionDialog() {
  const t = usePreferencesStore((s) => s.t.desktopAccount)
  const question = useDesktopAccountStore((s) => s.question)
  const answer = useDesktopAccountStore((s) => s.answer)

  if (!question) return null
  const { title, body } = questionWords(t, question)
  const otherAccount = question.kind === "other-account"

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        // Échap ou « Cancel » : la question attend encore, on y renonce. Après un autre bouton, elle est déjà partie.
        if (!open && useDesktopAccountStore.getState().question) void answer("cancel")
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
          {!otherAccount && (
            <AlertDialogAction className={buttonVariants({ variant: "outline" })} onClick={() => void answer("separate")}>
              {t.keepApart}
            </AlertDialogAction>
          )}
          <AlertDialogAction onClick={() => void answer(otherAccount ? "separate" : "link")}>
            {otherAccount ? t.separateSpace : t.linkIt}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
