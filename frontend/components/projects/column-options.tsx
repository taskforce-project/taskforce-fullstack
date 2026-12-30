"use client"

import { useId, useRef, useState } from "react"
import { MoreHorizontal } from "lucide-react"

import { ColorPicker } from "@/components/ui/color-picker"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import type { IssueStatus } from "@/lib/api/issue-service"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { fillText } from "@/lib/delivery/result-card"
import { cn } from "@/lib/utils"

const ROW = "flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-soft"

/**
 * Les options d'une colonne du tableau : la renommer, changer sa couleur, la supprimer. Un petit panneau et non un menu :
 * un menu n'admet que des gestes simples, et Tab n'y atteint ni les couleurs ni leur champ.
 */
export function ColumnOptions({ status, onRename, onChangeColor, onDelete }: Readonly<{
  status: IssueStatus
  onRename: () => void
  onChangeColor: (color: string) => void
  onDelete: () => void
}>) {
  const t = CONSTANTS_EN.columnOptions
  const [open, setOpen] = useState(false)
  const colorId = useId()
  // Renommer donne la main au champ du nom : le panneau qui se ferme ne la reprend pas pour son bouton.
  const renaming = useRef(false)
  const label = fillText(CONSTANTS_EN.accessibility.columnOptionsOf, { name: status.name })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={CONSTANTS_EN.accessibility.columnOptions}
          className="ml-auto flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-soft hover:text-foreground focus-visible:opacity-100 group-hover/col:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={label}
        className="w-52 p-1"
        onCloseAutoFocus={(e) => {
          if (renaming.current) e.preventDefault()
          renaming.current = false
        }}
      >
        <button type="button" className={ROW} onClick={() => { renaming.current = true; setOpen(false); onRename() }}>
          {t.rename}
        </button>
        <Separator className="my-1" />
        <div role="group" aria-labelledby={colorId} className="flex flex-col gap-2 px-2.5 py-1.5">
          <p id={colorId} className="text-2xs text-muted-foreground">{t.color}</p>
          <ColorPicker value={status.color} onChange={onChangeColor} />
        </div>
        {!status.isDefault && (
          <>
            <Separator className="my-1" />
            <button type="button" className={cn(ROW, "text-destructive")} onClick={() => { setOpen(false); onDelete() }}>
              {t.delete}
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
