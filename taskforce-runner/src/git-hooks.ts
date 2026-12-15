import { appendFileSync, rmSync } from "node:fs";

import { log } from "./log.js";
import { declaredHooks } from "./proc.js";

/**
 * Les hooks que les réglages de git déclarent (git 2.54), coupés pour l'agent (README, « Git hooks »). L'environnement de
 * Claude Code ne change plus une fois qu'il est lancé, et un hook peut se déclarer pendant la mission : ils se coupent donc
 * dans un fichier, que son git relit à chaque commande (`agentGitEnv`, child-env.ts).
 */
export class DeclaredHooksOff {
  private readonly off = new Set<string>();
  private chain: Promise<void> = Promise.resolve();

  /** `file` n'existe qu'une fois un hook trouvé : git passe un fichier absent. `dir` : le dossier de la mission. */
  constructor(private readonly file: string, private readonly dir: string) {}

  /** Coupe ceux que les réglages déclarent à cet instant ; rend le fichier. */
  async update(): Promise<string> {
    this.chain = this.chain.then(async () => {
      for (const hook of await declaredHooks({ cwd: this.dir })) {
        if (this.off.has(hook)) continue;
        appendFileSync(this.file, `[hook "${hook.slice("hook.".length).replace(/["\\]/g, "\\$&")}"]\n\tenabled = false\n`);
        this.off.add(hook);
      }
    }).catch((e: unknown) => log.warn(`Git hooks: ${(e as Error).message}`));
    await this.chain;
    return this.file;
  }

  /** L'agent est parti : une lecture en cours se termine, et le fichier s'efface. */
  async close(): Promise<void> {
    await this.chain;
    rmSync(this.file, { force: true });
  }
}
