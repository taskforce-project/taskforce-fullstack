/**
 * La déconnexion de l'app (« Sign out », dans les réglages ou le menu du compte), cf. `desktop:sign-out` dans main.ts.
 * Elle attend la révocation de la session en ligne puis la relecture en cours de la licence : jusqu'à 40 secondes sur un
 * réseau lent. L'écran de la coque dit donc « Signing out » tout de suite, à la place de la fenêtre, avant ces attentes.
 * Un second clic pendant ce temps rejoint la déconnexion en cours : il n'en lance pas une autre. Une étape qui échoue
 * ensuite trouve la fenêtre déjà fermée : l'écran dit l'échec, avec de quoi reprendre ou quitter.
 */

/** Ce que la déconnexion fait, dans cet ordre ; main.ts les donne. */
export interface SignOutSteps {
  /** L'écran de la coque à la place de la fenêtre, qui dit la déconnexion. */
  show(): Promise<unknown>;
  /** Arrête le renouvellement de la licence ; la promesse finit avec la relecture en cours. */
  stopRenewal(): Promise<void>;
  /** Révoque en ligne la session de ce poste, s'il y en a une. */
  revoke(): Promise<void>;
  /** Efface la licence et détache le compte du profil. */
  forget(): void;
  /** Redémarre l'app : par la mise à jour prête, sinon par une relance. */
  restart(): Promise<void>;
  /** Une étape après l'écran a échoué : l'écran le dit, avec ses actions, à la place de la fenêtre déjà fermée. */
  failed(error: Error): void;
}

/** La déconnexion, une à la fois : un appel pendant qu'une autre court rend la même promesse. */
export function signOutOnce(steps: SignOutSteps): () => Promise<void> {
  let running: Promise<void> | null = null;
  return () => {
    running ??= signOut(steps).finally(() => {
      running = null;
    });
    return running;
  };
}

async function signOut(steps: SignOutSteps): Promise<void> {
  const renewing = steps.stopRenewal();
  await steps.show();
  try {
    await steps.revoke();
    await renewing;
    steps.forget();
    await steps.restart();
  } catch (error) {
    steps.failed(error as Error);
    throw error;
  }
}
