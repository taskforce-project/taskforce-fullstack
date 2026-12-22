import { contextBridge, ipcRenderer } from "electron";

/**
 * Pont de l'accueil : commencer sans compte, avec un nom (profiles.ts), ou lancer la connexion (ou la création du compte)
 * dans le navigateur.
 */
contextBridge.exposeInMainWorld("taskforceSignIn", {
  start: (name: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:local", name),
  signIn: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:start", false),
  signUp: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("signin:start", true),
});
