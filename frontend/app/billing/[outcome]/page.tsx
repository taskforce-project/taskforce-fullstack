import { notFound } from "next/navigation"

import { BillingReturn } from "@/components/billing/billing-return"
import { readAppReturn } from "@/lib/app-return"
import { isBillingOutcome } from "@/lib/billing-outcome"

export const metadata = {
  title: "TaskForce",
  robots: { index: false, follow: false },
}

/**
 * Le retour de Stripe dans le navigateur : `/billing/done`, `/billing/cancelled` ou `/billing/back` (cf. `TeamBilling`),
 * avec le chemin vers l'app quand elle l'a donné (`?port=…&key=…`, cf. `AppReturn`).
 */
export default async function BillingReturnPage({
  params,
  searchParams,
}: Readonly<{ params: Promise<{ outcome: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  const { outcome } = await params
  if (!isBillingOutcome(outcome)) notFound()
  const search = await searchParams
  return <BillingReturn outcome={outcome} back={readAppReturn(search.port, search.key)} />
}
