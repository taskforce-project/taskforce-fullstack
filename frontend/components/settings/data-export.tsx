"use client"

import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { exportMyData } from "@/lib/api/gdpr-service"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Prendre ses données (RGPD, art. 20) : un fichier JSON, tout de suite. Sur la page du compte et dans les réglages,
 * « Privacy & Data » ; `description` dit ce que le fichier contient à cet endroit.
 */
export function DataExport({ description }: Readonly<{ description: string }>) {
  const t = usePreferencesStore((s) => s.t.dataExport)
  const [exporting, setExporting] = useState(false)

  async function save() {
    setExporting(true)
    try {
      const data = await exportMyData()
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }))
      const link = document.createElement("a")
      link.href = url
      link.download = "taskforce-my-data.json"
      link.click()
      URL.revokeObjectURL(url)
      toast.success(t.done)
    } catch {
      toast.error(t.failed)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-medium text-foreground">{t.title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      <Button variant="outline" size="sm" className="h-8 shrink-0 text-xs" disabled={exporting} onClick={() => void save()}>
        {exporting ? t.exporting : t.title}
      </Button>
    </div>
  )
}
