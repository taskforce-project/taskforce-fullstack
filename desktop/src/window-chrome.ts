import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from "electron";

/**
 * Fenêtres sans barre de titre ni menu du système, comme Claude Desktop : l'interface dessine le haut de la fenêtre, les
 * boutons du système (réduire, agrandir, fermer) s'y superposent à droite sur un fond transparent, et Windows 11
 * arrondit les coins. macOS garde son cadre tant qu'il n'y a pas de build mac.
 */

/** Haut de la fenêtre principale : la marge de 8 px au-dessus du contenu, puis sa ligne de titre de 44 px (R119). */
export const MAIN_TITLE_BAR_HEIGHT = 52;
/** Haut de l'écran de connexion, où se posent les boutons du système. */
export const SIGNIN_TITLE_BAR_HEIGHT = 44;

export function integratedTitleBar(platform: NodeJS.Platform): boolean {
  return platform === "win32" || platform === "linux";
}

/** Boutons du système sur fond transparent, de la couleur du texte du thème de l'interface. */
export function titleBarOverlay(dark: boolean, height: number): TitleBarOverlayOptions {
  return { color: "#00000000", symbolColor: dark ? "#f2f3f7" : "#14161c", height };
}

/**
 * Ce que la fenêtre montre avant que la page ne soit peinte, et au bord quand on l'agrandit : le fond de l'interface
 * (`--canvas` de frontend/app/globals.css) pour la fenêtre principale, le panneau pour les écrans de la coque
 * (`--bg` de static/shell.css).
 */
export function windowBackground(dark: boolean): string {
  return dark ? "#0a0c11" : "#eceef4";
}
export function screenBackground(dark: boolean): string {
  return dark ? "#13161d" : "#ffffff";
}

/** Hauteur demandée par la page, bornée ; à défaut celle de la fenêtre principale. */
export function titleBarHeight(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 32 && value <= 96
    ? Math.round(value)
    : MAIN_TITLE_BAR_HEIGHT;
}

export function titleBarOptions(platform: NodeJS.Platform, dark: boolean, height: number): Partial<BrowserWindowConstructorOptions> {
  if (!integratedTitleBar(platform)) return {};
  return { titleBarStyle: "hidden", titleBarOverlay: titleBarOverlay(dark, height) };
}
