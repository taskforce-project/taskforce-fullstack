import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// L'anneau du focus, plein et détaché du bouton par un filet du fond : 3:1 au moins sur la page et sur une carte, et
// distinct d'un bouton de sa couleur (le principal, le destructif). Le bord d'un bouton qui en a un (outline) reste le
// sien : bleu, il ferait un second cadre en dedans de l'anneau.
const buttonVariants = cva(
  "cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        // Bouton principal de la direction artistique : bleu plein, liseré bas (effet de touche).
        default: "bg-primary text-primary-foreground shadow-key hover:bg-primary-hover",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive",
        // QA2-R1 : actions destructives non-pleines - texte + icône rouges, hover qui fonce le rouge
        dangerGhost:
          "text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:ring-destructive dark:hover:bg-destructive/15 [&_svg]:text-destructive",
        outline:
          "border border-border bg-paper-soft text-foreground hover:bg-muted",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        // L'encre bleue des liens : 4,5:1 au moins sur la page et sur une carte, ce que le bleu du bouton plein n'a pas en sombre.
        link: "text-ink-blue underline-offset-4 hover:underline",
      },
      size: {
        // Densité (20/09) : hauteurs tokenisées (globals.css `--control-height*`) : 28 / 32 / 36 au lieu
        // de 32 / 36 / 40. Padding vertical ramené pour que le texte (20px) tienne dans 32px.
        default: "h-control px-3.5 py-1.5 has-[>svg]:px-2.5",
        sm: "h-control-sm rounded-md gap-1.5 px-2.5 has-[>svg]:px-2",
        lg: "h-control-lg rounded-md px-5 has-[>svg]:px-3.5",
        icon: "size-control",
        "icon-sm": "size-control-sm",
        "icon-lg": "size-control-lg",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
