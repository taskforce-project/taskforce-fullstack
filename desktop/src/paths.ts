import { app } from "electron";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { folderName } from "./earlier-work";

/**
 * Dossier des ressources embarquées : Java (`jre`), base (`postgres`), backend (`backend/tf-api.jar`) et interface
 * (`frontend`, serveur Next autonome). Dans l'app installée, celui d'electron-builder ; en développement,
 * `desktop/resources` (assemblé par `npm run resources`) ou `TF_DESKTOP_RESOURCES`.
 */
export function resourcesDir(): string {
  const override = process.env.TF_DESKTOP_RESOURCES;
  if (override) return override;
  return app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources");
}

/** Nom d'un exécutable sur cette plateforme (`java` → `java.exe` sous Windows). */
export function exe(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}

export const javaPath = (): string => join(resourcesDir(), "jre", "bin", exe("java"));
export const backendJar = (): string => join(resourcesDir(), "backend", "tf-api.jar");
export const postgresDir = (): string => join(resourcesDir(), "postgres");
export const postgresTool = (tool: string): string => join(postgresDir(), "bin", exe(tool));
/** Cluster PostgreSQL vide, préparé à la construction pour la version du Store (postgres.ts), et ses dossiers. */
export const emptyCluster = (): string => join(postgresDir(), "empty-cluster");
export const emptyClusterDirs = (): string => join(postgresDir(), "empty-cluster.json");
/** Remplaçant de cmd.exe pour PostgreSQL dans la version du Store (scripts/pgcmd.cs). */
export const pgcmd = (): string => join(postgresDir(), "bin", "pgcmd.exe");
export const frontendServer = (): string => join(resourcesDir(), "frontend", "server.js");

/**
 * Version du Microsoft Store (paquet MSIX) : le Store installe les mises à jour (updater.ts), les données vont dans le
 * dossier du paquet (storeDataDir) et la base démarre sans passer par cmd.exe (postgres.ts).
 */
export const fromStore = (): boolean => process.windowsStore === true;

/**
 * Dossier de données d'un profil (profiles.ts) : base, fichiers, journaux. Chaque profil a le sien, un profil ne voit
 * jamais les données d'un autre sur la même machine. Le nom est dérivé de l'identifiant du profil, sans le révéler ; un
 * profil d'avant le compte facultatif porte l'identifiant de son compte : son dossier reste le même.
 */
export function profileDataDir(profileId: string): string {
  return join(accountsDir(), folderName(profileId));
}

/** Le dossier des dossiers de données des profils. */
export const accountsDir = (): string => join(app.getPath("userData"), "accounts");

/**
 * Des dossiers de données sont déjà sur le poste alors que l'accueil s'ouvre, sans profil : l'app y a servi avec un
 * compte, avant le compte facultatif. Comptes allumés, l'accueil invite à se connecter pour retrouver ce travail ;
 * éteints, l'app le lit (earlier-work.ts).
 */
export function earlierAccountWork(root: string = accountsDir()): boolean {
  try {
    return readdirSync(root, { withFileTypes: true }).some((entry) => entry.isDirectory());
  } catch {
    return false;
  }
}

/** Journaux de l'app elle-même (coque), hors de tout compte. */
export const appLogDir = (): string => join(app.getPath("userData"), "logs");

/**
 * Dossier des données de la version du Microsoft Store, `null` hors d'un paquet du Store. Windows donne à une app
 * empaquetée son dossier, %LOCALAPPDATA%\Packages\<famille du paquet>, effacé à la désinstallation ; l'app écrit dans
 * son LocalState. Dans %APPDATA%, Windows redirigerait les écritures en coulisses vers ce même dossier : l'Explorateur
 * ne verrait ni les journaux ni les sauvegardes, et une base créée par la version du site, si elle est aussi installée,
 * serait à moitié modifiée sur place, à moitié dans la copie privée. La famille du paquet se lit dans le chemin de
 * l'app installée : WindowsApps\<nom>_<version>_<architecture>_<ressource>_<éditeur>.
 */
export function storeDataDir(execPath: string, localAppData: string | undefined): string | null {
  const match = /[\\/]WindowsApps[\\/]([^\\/_]+)_[^\\/_]+_[^\\/_]+_[^\\/_]*_([^\\/_]+)[\\/]/i.exec(execPath);
  if (!match || !localAppData) return null;
  return join(localAppData, "Packages", `${match[1]}_${match[2]}`, "LocalState");
}
