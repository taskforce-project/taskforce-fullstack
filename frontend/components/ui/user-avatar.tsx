"use client"

import * as React from "react"

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { getAvatarUrl, getInitials } from "@/lib/utils/avatar"
import { cn } from "@/lib/utils"

export interface UserAvatarProps {
  /** Identité utilisée comme seed déterministe (DiceBear) - garantit la même PDP partout. */
  email?: string | null
  /** URL d'avatar persistée en DB ; sinon fallback DiceBear sur l'email. */
  avatarUrl?: string | null
  /** Nom affiché (alt + initiales). */
  name?: string | null
  firstName?: string | null
  lastName?: string | null
  /** Classe sur la racine (taille : `size-8` par défaut via Avatar). */
  className?: string
  /** Classe sur les initiales, pour un avatar plus grand que ceux des listes. */
  fallbackClassName?: string
  /** Classe sur l'image (ex: `object-cover` pour une photo uploadée). */
  imageClassName?: string
  /**
   * À côté du nom déjà écrit : l'avatar n'est qu'une image, cachée aux lecteurs d'écran. Dans un menu, une image
   * annoncée serait un enfant que son rôle n'admet pas.
   */
  decorative?: boolean
}

/**
 * Avatar utilisateur unifié de l'app.
 *
 * Source de vérité unique : `getAvatarUrl` (DiceBear identicon seedé sur l'email)
 * + `getInitials` en fallback. Remplace toute initiale colorée / seed ad-hoc afin
 * que la PDP d'un même utilisateur soit identique sur toutes les pages (PROD-3.8). Les initiales font 12 px au moins : sous
 * 24 px, l'avatar n'en montre qu'une.
 */
export function UserAvatar({
  email,
  avatarUrl,
  name,
  firstName,
  lastName,
  className,
  fallbackClassName,
  imageClassName,
  decorative = false,
}: UserAvatarProps) {
  const seedEmail = email ?? ""
  const label = name ?? email ?? "User"
  const initials = getInitials({ email, name, firstName, lastName })

  return (
    <Avatar className={cn("@container", className)} aria-hidden={decorative || undefined}>
      {seedEmail && (
        <AvatarImage
          src={getAvatarUrl({ email: seedEmail, avatarUrl })}
          alt={decorative ? "" : label}
          className={imageClassName}
        />
      )}
      <AvatarFallback className={cn("text-2xs font-medium leading-none @min-[1.8rem]:text-xs @min-[1.8rem]:leading-none", fallbackClassName)}>
        {initials.slice(0, 1)}
        <span className="@max-[1.45rem]:hidden">{initials.slice(1)}</span>
      </AvatarFallback>
    </Avatar>
  )
}
