import { notFound } from "next/navigation"

import { BillingReturn, isBillingOutcome } from "@/components/billing/billing-return"

export const metadata = {
  title: "TaskForce",
  robots: { index: false, follow: false },
}

/** Le retour de Stripe dans le navigateur : `/billing/done`, `/billing/cancelled` ou `/billing/back` (cf. `TeamBilling`). */
export default async function BillingReturnPage({ params }: Readonly<{ params: Promise<{ outcome: string }> }>) {
  const { outcome } = await params
  if (!isBillingOutcome(outcome)) notFound()
  return <BillingReturn outcome={outcome} />
}
