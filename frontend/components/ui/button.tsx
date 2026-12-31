import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// Une pastille pour un bouton à texte, un carré arrondi pour un bouton d'icône. L'action principale est en noir plein (en
// blanc plein en sombre), et le halo ne l'entoure que sous la souris ou au focus. Les autres boutons sont une surface
// douce, sans bord : un voile, qui se voit autant sur le panneau que sur un bloc.
//
// L'anneau du focus, plein et détaché du bouton par un filet du fond : 3:1 au moins sur la page et sur une carte, et
// distinct d'un bouton de sa couleur (le principal, le destructif).
const buttonVariants = cva(
  "cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-medium transition-all ease-soft active:scale-[0.97] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary-hover hover:shadow-glow focus-visible:shadow-glow",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive",
        // QA2-R1 : actions destructives non-pleines - texte + icône rouges, hover qui fonce le rouge
        dangerGhost:
          "text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:ring-destructive dark:hover:bg-destructive/15 [&_svg]:text-destructive",
        outline:
          "bg-soft text-foreground hover:bg-soft-hover",
        secondary:
          "bg-soft text-secondary-foreground hover:bg-soft-hover",
        ghost:
          "hover:bg-soft hover:text-accent-foreground",
        // Un lien se reconnaît à son trait, dans l'encre du texte : le bleu reste au focus, à la sélection et au logo.
        link: "text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground",
      },
      size: {
        // Densité (20/09) : hauteurs tokenisées (globals.css `--control-height*`) : 28 / 32 / 36 au lieu
        // de 32 / 36 / 40. Padding vertical ramené pour que le texte (20px) tienne dans 32px.
        default: "h-control px-4 py-1.5 has-[>svg]:px-3",
        sm: "h-control-sm gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-control-lg px-5 has-[>svg]:px-4",
        icon: "size-control rounded-md",
        "icon-sm": "size-control-sm rounded-md",
        "icon-lg": "size-control-lg rounded-md",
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
