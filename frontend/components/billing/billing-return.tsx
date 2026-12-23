"use client"

import { CircleCheck, CircleX } from "lucide-react"

import { usePreferencesStore } from "@/lib/store/preferences-store"

/** Les pages où Stripe renvoie le navigateur (cf. `TeamBilling`) : après le paiement, après l'avoir annulé, au retour du portail. */
export const BILLING_OUTCOMES = ["done", "cancelled", "back"] as const
export type BillingOutcome = (typeof BILLING_OUTCOMES)[number]

export function isBillingOutcome(value: string): value is BillingOutcome {
  return (BILLING_OUTCOMES as readonly string[]).includes(value)
}

/**
 * Le retour de Stripe dans le navigateur : un passage, comme la fin de la connexion de l'app desktop. Le paiement ne se
 * lit pas ici : le service le reçoit de Stripe, et l'app desktop le montre. La page dit seulement d'y retourner.
 */
export function BillingReturn({ outcome }: Readonly<{ outcome: BillingOutcome }>) {
  const t = usePreferencesStore((s) => s.t.billingReturn)
  const [title, text] = outcome === "done"
    ? [t.doneTitle, t.done]
    : outcome === "cancelled" ? [t.cancelledTitle, t.cancelled] : [t.backTitle, t.back]
  const Icon = outcome === "cancelled" ? CircleX : CircleCheck
  return (
    <div className="auth-panel" role="status">
      <Icon className="size-8 text-primary" aria-hidden="true" />
      <h1 className="auth-title">{title}</h1>
      <p className="auth-subtitle">{text}</p>
    </div>
  )
}
