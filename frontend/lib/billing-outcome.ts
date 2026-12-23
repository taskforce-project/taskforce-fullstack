/**
 * Les pages où Stripe renvoie le navigateur (cf. `TeamBilling`) : après le paiement, après l'avoir annulé, au retour du
 * portail. Hors de tout module client : la page vérifie son adresse sur le serveur, qui ne peut pas appeler une
 * fonction d'un module `"use client"` (il n'en a qu'une référence, et la page échouerait).
 */
export const BILLING_OUTCOMES = ["done", "cancelled", "back"] as const
export type BillingOutcome = (typeof BILLING_OUTCOMES)[number]

export function isBillingOutcome(value: string): value is BillingOutcome {
  return (BILLING_OUTCOMES as readonly string[]).includes(value)
}
