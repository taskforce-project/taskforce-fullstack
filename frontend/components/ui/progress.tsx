"use client"

import * as React from "react"
import * as ProgressPrimitive from "@radix-ui/react-progress"

import { cn } from "@/lib/utils"

/** Une barre de progression : sa valeur va aussi à Radix, qui la donne aux lecteurs d'écran ; un nom est à lui donner. */
function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn(
        "bg-block relative h-2 w-full overflow-hidden rounded-full",
        className
      )}
      {...props}
    >
      {/* Un aplat plein, comme la jauge de consommation IA (cortex-usage / réglages). */}
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className="h-full w-full flex-1 rounded-full transition-all bg-primary"
        style={{ transform: `translateX(-${100 - (value || 0)}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
