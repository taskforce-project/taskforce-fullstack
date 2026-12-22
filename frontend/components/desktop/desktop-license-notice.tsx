"use client"

import { useEffect } from "react"
import { AlertTriangle, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { keepsLine, noticeText } from "@/lib/desktop-license"
import { useLicenseStore } from "@/lib/store/license-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useSettingsStore } from "@/lib/store/settings-store"

/**
 * Le bandeau de la licence, en haut de la fenêtre de l'app desktop : l'offre qui finit dans moins de deux semaines, la
 * grâce qui attend le réseau, l'offre finie, l'horloge qui recule. Dans le flux, comme le bandeau de restauration du
 * compte : il pousse le contenu au lieu de le masquer. Fermé, il ne revient qu'au prochain lancement.
 */
export function DesktopLicenseNotice() {
  const t = usePreferencesStore((s) => s.t.desktopLicense)
  const status = useLicenseStore((s) => s.status)
  const dismissed = useLicenseStore((s) => s.noticeDismissed)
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
  if (!text || dismissed) return null
  return (
    <div className="shrink-0 border-b border-shape-yellow/40 bg-shape-yellow/5">
      <div role="status" className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm md:px-6">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-ink-yellow" aria-hidden />
          <div className="flex flex-col gap-0.5">
            <p className="text-foreground">{text}</p>
            {keeps && <p className="text-muted-foreground">{keeps}</p>}
          </div>
        </div>
        <Button size="sm" variant="link" className="h-7 shrink-0 px-1" onClick={() => openSettings("account")}>
          {t.seePlan}
        </Button>
        <Button size="icon" variant="ghost" className="size-7 shrink-0" aria-label={t.dismiss} onClick={dismiss}>
          <X className="size-4" aria-hidden />
        </Button>
      </div>
    </div>
  )
}
