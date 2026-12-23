"use client"

import { useEffect } from "react"
import { AlertTriangle, Info, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { keepsLine, noticeKey, noticeText, noticeTone } from "@/lib/desktop-license"
import { cn } from "@/lib/utils"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useSettingsStore } from "@/lib/store/settings-store"

/**
 * Le bandeau de la licence, en haut de la fenêtre de l'app desktop : l'offre qui finit dans moins de deux semaines, la
 * grâce qui attend le réseau, l'offre finie, l'horloge qui recule. Dans le flux, comme le bandeau de restauration du
 * compte : il pousse le contenu au lieu de le masquer. La fin prévue de l'offre, l'offre finie et la grâce qui finit avec
 * l'offre sont une information, sur un fond neutre ; la grâce, l'offre perdue hors ligne et l'horloge, un avertissement.
 * Fermé, il ne relance pas : la fermeture est retenue par état et par date, et le bandeau d'une échéance ne revient
 * qu'une fois, à trois jours.
 *
 * La zone annoncée (`role="status"`) est toujours là, vide tant qu'il n'y a rien à dire : un lecteur d'écran annonce
 * ce qui s'y écrit ensuite. Les boutons sont à côté, hors de la zone. Fermé, le bandeau rend le focus au contenu.
 * « See your plan » ouvre Réglages > Account sur la carte de l'offre, qui défile dans la vue et prend le focus.
 */
export function DesktopLicenseNotice() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const sessionDismissed = useLicenseStore((s) => s.noticeDismissed)
  const dismissed = useLicenseStore((s) => s.dismissed)
  const load = useLicenseStore((s) => s.load)
  const watch = useLicenseStore((s) => s.watch)
  const dismiss = useLicenseStore((s) => s.dismissNotice)
  const openSettings = useSettingsStore((s) => s.openSettings)

  // Lue au lancement, puis relue quand la coque l'a renouvelée ou que la fenêtre revient : le bandeau suit l'offre.
  useEffect(() => {
    void load()
    return watch()
  }, [load, watch])

  const text = noticeText(t, status)
  const keeps = keepsLine(t, status)
  const key = status ? noticeKey(status, new Date()) : null
  const shown = Boolean(text && status && !(key ? dismissed.includes(key) : sessionDismissed))
  const tone = status && noticeTone(status) === "warning" ? "warning" : "info"
  const Icon = tone === "warning" ? AlertTriangle : Info

  const close = () => {
    dismiss(key)
    focusMain()
  }

  return (
    <div
      data-tone={shown ? tone : undefined}
      className={cn("shrink-0", shown && [
        "flex items-start justify-between gap-3 border-b px-4 py-2.5 text-sm md:px-6",
        tone === "warning" ? "border-shape-yellow/40 bg-shape-yellow/5" : "border-border bg-muted/40",
      ])}
    >
      <div role="status" className={cn(shown && "flex items-start gap-2.5")}>
        {shown && (
          <>
            <Icon className={cn("mt-0.5 size-4 shrink-0", tone === "warning" ? "text-ink-yellow" : "text-muted-foreground")} aria-hidden />
            <div className="flex flex-col gap-0.5">
              <p className="text-foreground">{text}</p>
              {keeps && <p className="text-muted-foreground">{keeps}</p>}
            </div>
          </>
        )}
      </div>
      {shown && (
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="link" className="h-7 px-1 text-ink-blue" onClick={() => openSettings("account", "plan")}>
            {t.seePlan}
          </Button>
          <Button size="icon" variant="ghost" className="size-7" title={t.dismiss} aria-label={t.dismiss} onClick={close}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * Rend le focus au contenu principal, le `<main>` de la fenêtre, quand le bouton qui l'avait disparaît : sans cela, il
 * retombe sur la page entière. Le `<main>` n'est focalisable que le temps d'y être.
 */
function focusMain() {
  const main = document.querySelector("main")
  if (!main) return
  if (!main.hasAttribute("tabindex")) {
    main.setAttribute("tabindex", "-1")
    main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true })
  }
  main.focus({ preventScroll: true })
}
