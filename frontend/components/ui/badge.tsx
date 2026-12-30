import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// Une pastille teintée, sans bord : la couleur du fond et l'encre disent l'état, les mots le nomment.
const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-full px-2.5 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 transition-[color,background-color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        default:
          "bg-tint-blue text-ink-blue [a&]:hover:bg-accent",
        secondary:
          "bg-secondary text-secondary-foreground [a&]:hover:bg-block-hover",
        destructive:
          "bg-tint-red text-ink-red focus-visible:ring-destructive",
        outline:
          "bg-soft text-foreground [a&]:hover:bg-soft-hover",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "span"

  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
