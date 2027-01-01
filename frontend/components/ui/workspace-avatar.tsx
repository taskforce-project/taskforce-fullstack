"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { shapeFill } from "@/lib/palette"

/**
 * Avatar de workspace : tuile pleine aux couleurs de la palette, initiales à l'encre lisible, ou logo
 * si fourni. Déterministe (QA2-7) : même graine (uuid/slug/nom), même couleur partout. Les initiales font 12 px au moins :
 * sous 24 px, la tuile n'en montre qu'une.
 */

function hashString(input: string): number {
  let h = 0
  for (let i = 0; i < input.length; i++) {
    h = (h << 5) - h + input.charCodeAt(i)
    h |= 0
  }
  return Math.abs(h)
}

function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "?"
  )
}

export interface WorkspaceAvatarProps {
  readonly name: string
  /** Seed déterministe (uuid/slug/nom). À défaut, le nom sert de seed. */
  readonly seed?: string | number | null
  /** Logo persisté en DB : remplace la tuile de couleur. */
  readonly logoUrl?: string | null
  readonly className?: string
  readonly textClassName?: string
}

export function WorkspaceAvatar({
  name,
  seed,
  logoUrl,
  className,
  textClassName,
}: WorkspaceAvatarProps) {
  const fill = shapeFill(hashString(String(seed ?? name ?? "")))

  return (
    <div
      className={cn(
        "@container relative isolate flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-sm",
        !logoUrl && fill.bg,
        !logoUrl && fill.fg,
        className
      )}
    >
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt={name} className="size-full object-cover" />
      ) : (
        <span className={cn("relative text-2xs font-semibold leading-none @min-[1.8rem]:text-xs @min-[1.8rem]:leading-none", textClassName)}>
          {initialsOf(name).slice(0, 1)}
          <span className="@max-[1.45rem]:hidden">{initialsOf(name).slice(1)}</span>
        </span>
      )}
    </div>
  )
}
