/**
 * Le renouvellement de la licence tant que l'app tourne (conception §2.4 : la licence se renouvelle chaque jour en
 * ligne). Un jour après un renouvellement réussi. Après un échec, dès que le réseau revient, ou toutes les 15 minutes
 * tant que le réseau est là sans que le service réponde. Au réveil du poste, tout de suite : un jour a pu passer pendant
 * son sommeil. Une session fermée en ligne arrête tout, comme le compte qui se détache du poste. Pur, sans Electron : le
 * temps et le réseau sont donnés.
 */

/**
 * Ce qu'un renouvellement a donné : fait, impossible pour l'instant (hors ligne, service injoignable), refusé pour trop
 * de demandes (comme hors ligne), ou la session fermée.
 */
export type RenewalOutcome = "renewed" | "offline" | "limited" | "ended";

/** Programme `run` dans `ms` millisecondes, et rend de quoi l'annuler. */
export type Schedule = (run: () => void, ms: number) => () => void;

export const RENEW_EVERY_MS = 24 * 60 * 60 * 1000;
export const RETRY_MS = 15 * 60 * 1000;
export const NETWORK_CHECK_MS = 30 * 1000;

const timers: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

export class LicenseRenewal {
  private cancel: (() => void) | null = null;
  private running: Promise<RenewalOutcome> | null = null;
  private stopped = false;

  constructor(
    private readonly renew: () => Promise<RenewalOutcome>,
    private readonly online: () => boolean,
    private readonly schedule: Schedule = timers,
  ) {}

  /**
   * Commence par la relecture du lancement, tout de suite, et rend sa fin : `stop` l'attend comme les suivantes. Avec
   * `outcome`, elle est déjà faite et l'a donné.
   */
  start(outcome?: RenewalOutcome): Promise<void> {
    if (outcome === undefined) return this.now().then(() => undefined);
    this.after(outcome);
    return Promise.resolve();
  }

  /**
   * Le réveil du poste, ou l'interface qui relit l'offre : renouvelle tout de suite, une fois même si deux demandes se
   * suivent, et rend ce que la relecture a donné. Arrêté, rien ne se relit : `ended`.
   */
  wake(): Promise<RenewalOutcome> {
    return this.now();
  }

  /**
   * Arrête le renouvellement, et rend la relecture en cours une fois finie, celle du lancement comprise : le compte qui
   * se détache n'efface sa licence qu'après elle, qui ne peut donc plus la réécrire (cf. la déconnexion, main.ts).
   */
  stop(): Promise<void> {
    this.halt();
    return this.running?.then(() => undefined) ?? Promise.resolve();
  }

  private halt(): void {
    this.stopped = true;
    this.clear();
  }

  private now(): Promise<RenewalOutcome> {
    if (this.stopped) return Promise.resolve("ended");
    if (this.running) return this.running;
    this.clear();
    this.running = this.renew()
      .catch((): RenewalOutcome => "offline")
      .then((outcome) => {
        this.running = null;
        this.after(outcome);
        return outcome;
      });
    return this.running;
  }

  private after(outcome: RenewalOutcome): void {
    if (this.stopped) return;
    if (outcome === "ended") {
      this.halt();
    } else if (outcome === "renewed") {
      this.later(RENEW_EVERY_MS, () => void this.now());
    } else {
      this.waitForService();
    }
  }

  /** Après un échec : le réseau revient, ou il est là depuis 15 minutes sans que le service ait répondu. */
  private waitForService(): void {
    let waited = 0;
    let wasOnline = this.online();
    const check = () => {
      waited += NETWORK_CHECK_MS;
      const online = this.online();
      const back = online && !wasOnline;
      wasOnline = online;
      if (back || (online && waited >= RETRY_MS)) void this.now();
      else this.later(NETWORK_CHECK_MS, check);
    };
    this.later(NETWORK_CHECK_MS, check);
  }

  private later(ms: number, run: () => void): void {
    this.clear();
    this.cancel = this.schedule(() => {
      this.cancel = null;
      run();
    }, ms);
  }

  private clear(): void {
    this.cancel?.();
    this.cancel = null;
  }
}
