import Image from "next/image"

import { cn } from "@/lib/utils"

/**
 * Le dessin de la marque, à la taille de sa case : dans son fichier, il n'occupe que le tiers du milieu, et l'image posée
 * telle quelle laissait un vide autour (le logo décalé de son nom et du titre dessous). `onPaint` : sur la peinture de la
 * page de connexion, claire dans les deux thèmes, il reste noir.
 */
export function BrandMark({ className, alt = "", priority = false, onPaint = false }: Readonly<{
  className?: string; alt?: string; priority?: boolean; onPaint?: boolean
}>) {
  return (
    <span className={cn("flex size-[18px] shrink-0 items-center justify-center", className)}>
      <Image src="/assets/logo/logo_taskforce_tp.png" alt={alt} width={612} height={408} priority={priority}
        className={cn("h-[222%] w-auto max-w-none", !onPaint && "dark:invert")} />
    </span>
  )
}
