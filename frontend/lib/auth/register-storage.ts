/**
 * Utilitaires pour gérer les données d'inscription temporaires
 * Les données sont stockées dans sessionStorage pendant le processus d'inscription
 *
 * Elles portent le mot de passe choisi : elles s'effacent une heure après leur dernière écriture, que l'onglet soit
 * resté ouvert ou qu'il se rouvre, et à toute connexion réussie (`lib/api/auth-service.ts`).
 */

export type RegisterData = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  /**
   * Jeton de vérification humaine. Émis et validé par la case cochée à l'étape 1, mais consommé à
   * l'étape 2, seul moment où l'inscription est réellement envoyée au serveur : il doit donc
   * traverser jusqu'à la vérification.
   */
  challengeToken?: string;
  /** Jeton Cloudflare Turnstile - même trajet que le défi signé : émis étape 1, consommé étape 2. */
  turnstileToken?: string;
  /** Adresse à laquelle un code est parti : l'inscription attend qu'il soit tapé. */
  codeSentTo?: string;
  /** Quand ce code est parti (`Date.now()`) : la page qui le demande ne le remplace pas tant qu'il vaut. */
  codeSentAt?: number;
};

const REGISTER_DATA_KEY = "registerData";

/** Une heure : le temps de recevoir un code et de le taper, ou d'en demander un autre. */
export const REGISTER_DATA_LIFETIME_MS = 60 * 60 * 1000;

/** Ce que garde l'onglet : les données, et quand elles ont été écrites la dernière fois. */
type Stored = Partial<RegisterData> & { savedAt?: number };

let expiry: ReturnType<typeof setTimeout> | undefined;

/** Efface les données à la fin de leur heure, même si personne ne les relit d'ici là. */
function forgetAfterLifetime(savedAt: number): void {
  clearTimeout(expiry);
  expiry = setTimeout(clearRegisterData, Math.max(0, savedAt + REGISTER_DATA_LIFETIME_MS - Date.now()));
}

/**
 * Récupère les données d'inscription depuis sessionStorage. Passé leur heure, ou écrites sans date (par une version
 * plus ancienne), elles sont effacées.
 */
export function getRegisterData(): RegisterData | null {
  if (globalThis.window === undefined) return null;

  const raw = sessionStorage.getItem(REGISTER_DATA_KEY);
  if (!raw) return null;

  let stored: Stored | null;
  try {
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  if (stored === null || typeof stored !== "object") return null;

  const { savedAt, ...data } = stored;
  if (typeof savedAt !== "number" || Date.now() - savedAt >= REGISTER_DATA_LIFETIME_MS) {
    clearRegisterData();
    return null;
  }
  forgetAfterLifetime(savedAt);
  return data as RegisterData;
}

/**
 * Sauvegarde les données d'inscription dans sessionStorage, pour une heure à compter de maintenant
 */
export function setRegisterData(data: Partial<RegisterData>): void {
  if (globalThis.window === undefined) return;

  const savedAt = Date.now();
  const updated: Stored = { ...getRegisterData(), ...data, savedAt };
  sessionStorage.setItem(REGISTER_DATA_KEY, JSON.stringify(updated));
  forgetAfterLifetime(savedAt);
}

/**
 * Supprime les données d'inscription de sessionStorage
 */
export function clearRegisterData(): void {
  if (globalThis.window === undefined) return;
  clearTimeout(expiry);
  expiry = undefined;
  sessionStorage.removeItem(REGISTER_DATA_KEY);
}

/**
 * Vérifie si les données d'inscription existent
 */
export function hasRegisterData(): boolean {
  return getRegisterData() !== null;
}
