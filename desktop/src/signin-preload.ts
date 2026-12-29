import { contextBridge, ipcRenderer } from "electron";

/**
 * Pont de l'accueil : commencer sans compte, avec un nom (profiles.ts), ou lancer la connexion (ou la création du compte)
 * dans le navigateur. Comptes éteints, le travail d'une version d'avant : ce que l'app en a lu, puis l'ouvrir, une fois
 * confirmé (main.ts, `signin:earlier`).
 */
contextBridge.exposeInMainWorld("taskforceSignIn", {
  start: (name: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:local", name),
  signIn: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:start", false),
  signUp: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:start", true),
  earlier: (): Promise<{ offers: { folder: string; email: string }[]; unreadable: boolean }> =>
    ipcRenderer.invoke("signin:earlier"),
  openEarlier: (folder: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:open-earlier", folder),
});
