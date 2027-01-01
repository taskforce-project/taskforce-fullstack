"use client"

import { useState } from "react"
import { Loader2, Trash2 } from "lucide-react"

import { RuleFormat } from "@/components/rules/rule-format"
import { Fold } from "@/components/ui/fold"
import { Button } from "@/components/ui/button"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import type { RuleStatement } from "@/lib/api/rules-service"
import { dayOf, fill, ruleSentence, type RulesTexts } from "@/lib/rules/rule-words"
import { useFocusReturn } from "@/lib/hooks/use-focus-return"
import { RuleCaseList } from "./rule-case-list"

/**
 * Une règle de l'entreprise (R157) : la phrase de la personne qui l'a écrite, qui et quand ; ce que TaskForce en a compris
 * et ses cas à un clic ; le format de la règle à deux clics (R133). La retirer se confirme.
 */
export function RuleRow({ statement, t, canEdit, onRemove }: Readonly<{
  statement: RuleStatement
  t: RulesTexts
  canEdit: boolean
  onRemove: () => Promise<boolean>
}>) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const focusReturn = useFocusReturn(confirm)
  const date = dayOf(statement.addedAt)
  const meta = statement.addedBy
    ? fill(t.addedBy, { who: statement.addedBy, date })
    : date ? fill(t.addedOn, { date }) : null

  async function remove() {
    setBusy(true)
    const ok = await onRemove()
    setBusy(false)
    if (ok) setConfirm(false)
  }

  return (
    <li className="flex items-start gap-3 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="break-words text-sm font-medium text-foreground">{statement.text}</p>
        {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
        <Fold title={t.details} contentClassName="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-semibold text-foreground">{t.understood}</p>
            {statement.parts.map((part) => (
              <p key={part.id} className="text-sm text-foreground">
                {ruleSentence(part, t, { approvers: statement.approvers, signatures: statement.signatures,
                  separate: statement.separate })}
              </p>
            ))}
          </div>
          {statement.cases.length > 0 && (
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold text-foreground">{t.casesTitle}</p>
              <RuleCaseList cases={statement.cases} t={t} />
            </div>
          )}
          <RuleFormat value={statement.parts.map((p) => p.raw)} t={t} />
        </Fold>
      </div>
      {canEdit && (
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" title={t.remove} aria-label={t.remove}
          onClick={() => setConfirm(true)}>
          <Trash2 />
        </Button>
      )}
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent size="sm" onCloseAutoFocus={focusReturn.onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>{t.removeTitle}</DialogTitle>
            <DialogDescription>{t.removeBody}</DialogDescription>
          </DialogHeader>
          <p className="break-words text-sm text-foreground">{statement.text}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)} disabled={busy}>{t.cancel}</Button>
            <Button variant="destructive" onClick={remove} disabled={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : t.removeConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  )
}
