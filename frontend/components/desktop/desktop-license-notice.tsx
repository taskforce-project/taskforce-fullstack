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
 * compte : il pousse le contenu au lieu de le masquer. La fin prévue de l'offre et l'offre finie sont une information,
 * sur un fond neutre ; la grâce, l'offre perdue hors ligne et l'horloge, un avertissement. Fermé, il ne relance pas : la
 * fermeture est retenue par état et par date, et le bandeau d'une échéance ne revient qu'une fois, à trois jours.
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
  if (!text || !status || (key ? dismissed.includes(key) : sessionDismissed)) return null
  const warning = noticeTone(status) === "warning"
  const Icon = warning ? AlertTriangle : Info
  return (
    <div
      data-tone={warning ? "warning" : "info"}
      className={cn("shrink-0 border-b", warning ? "border-shape-yellow/40 bg-shape-yellow/5" : "border-border bg-muted/40")}
    >
      <div role="status" className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm md:px-6">
        <div className="flex items-start gap-2.5">
          <Icon className={cn("mt-0.5 size-4 shrink-0", warning ? "text-ink-yellow" : "text-muted-foreground")} aria-hidden />
          <div className="flex flex-col gap-0.5">
            <p className="text-foreground">{text}</p>
            {keeps && <p className="text-muted-foreground">{keeps}</p>}
          </div>
        </div>
        <Button size="sm" variant="link" className="h-7 shrink-0 px-1" onClick={() => openSettings("account")}>
          {t.seePlan}
        </Button>
        <Button size="icon" variant="ghost" className="size-7 shrink-0" aria-label={t.dismiss} onClick={() => dismiss(key)}>
          <X className="size-4" aria-hidden />
        </Button>
      </div>
    </div>
  )
}
