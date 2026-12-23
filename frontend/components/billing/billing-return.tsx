"use client"

import { useEffect } from "react"

import { CircleCheck, CircleX } from "lucide-react"

import { Button } from "@/components/ui/button"
import { appReturnUrl, type AppReturn } from "@/lib/app-return"
import type { BillingOutcome } from "@/lib/billing-outcome"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le retour de Stripe dans le navigateur : un passage, comme la fin de la connexion de l'app desktop. Le paiement ne se
 * lit pas ici : le service le reçoit de Stripe, et l'app desktop le montre. La page dit seulement d'y retourner, sans
 * affirmer que le paiement est passé : elle s'ouvre avant que Stripe le confirme, et n'importe qui peut la taper.
 *
 * Avec le chemin vers l'app (`back`), « Return to TaskForce » mène à la coque, sur 127.0.0.1 : la fenêtre revient et
 * relit l'offre. Un lien que la personne suit, pas un appel de la page, que le navigateur ferait autoriser ; sans
 * référent. La clé quitte la barre d'adresse dès la lecture : ni l'historique, ni une adresse copiée ne la gardent. L'app
 * fermée entre-temps, le navigateur dira qu'il ne peut pas se connecter : le texte de la page suffit sans le bouton.
 */
export function BillingReturn({ outcome, back = null }: Readonly<{ outcome: BillingOutcome; back?: AppReturn | null }>) {
  const t = usePreferencesStore((s) => s.t.billingReturn)
  const [title, text] = outcome === "done"
    ? [t.doneTitle, t.done]
    : outcome === "cancelled" ? [t.cancelledTitle, t.cancelled] : [t.backTitle, t.back]
  const Icon = outcome === "cancelled" ? CircleX : CircleCheck

  useEffect(() => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has("key") && !url.searchParams.has("port")) return
    url.searchParams.delete("key")
    url.searchParams.delete("port")
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash)
  }, [])

  return (
    <div className="auth-panel flex flex-col gap-4">
      <div role="status">
        <Icon className="size-8 text-primary" aria-hidden="true" />
        <h1 className="auth-title">{title}</h1>
        <p className="auth-subtitle">{text}</p>
      </div>
      {back && (
        // L'anneau du focus en pleine couleur, séparé du bouton par un espace du fond : 3:1 au moins contre le fond.
        <Button asChild className="self-start ring-offset-background focus-visible:ring-ring focus-visible:ring-offset-2">
          <a href={appReturnUrl(back)} rel="noreferrer">{t.returnToApp}</a>
        </Button>
      )}
    </div>
  )
}
