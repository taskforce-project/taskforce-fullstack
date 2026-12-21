import { devNull } from "node:os";

/**
 * L'environnement des processus que le runner lance pour une mission : l'agent, la préparation du dépôt, les tests du
 * projet, git, `gh`. C'est celui de la personne, sans les variables du runner.
 */

/** L'environnement `env` sans les variables du runner (`TASKFORCE_`) : ses identifiants, ses dossiers, son adresse. */
export function withoutTaskforce(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^TASKFORCE_/i.test(name)));
}

/** L'environnement `env` sans `CDPATH`, avec lequel `cd src` entre d'abord dans le `src` d'un autre dossier que celui où l'on est. */
export function withoutCdpath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^CDPATH$/i.test(name)));
}

/**
 * Des réglages de git pour un processus et pour chaque git qu'il lance à son tour, jusque dans un dépôt imbriqué : les
 * variables que git lit comme des `-c` (`GIT_CONFIG_COUNT`, depuis git 2.31), à la suite de celles que la personne pose
 * déjà. Elles passent avant les fichiers de configuration, et un `-c` passe avant elles.
 */
function withGitConfig(env: NodeJS.ProcessEnv, settings: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const next = { ...env };
  let count = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
  for (const [key, value] of Object.entries(settings)) {
    next[`GIT_CONFIG_KEY_${count}`] = key;
    next[`GIT_CONFIG_VALUE_${count}`] = value;
    count++;
  }
  return { ...next, GIT_CONFIG_COUNT: String(count) };
}

/**
 * Git sans les hooks du dépôt, ni le programme de `core.fsmonitor`. Le périphérique nul du système, et pas `/dev/null`
 * écrit en dur : sous Windows ce serait un vrai dossier, que Git Bash change en `nul` et où Git LFS écrit ses hooks.
 *
 * `declared` : les hooks que les réglages de git déclarent (`hook.<nom>`, git 2.54), et que `core.hooksPath` ne touche pas.
 * Git n'a pas de réglage qui les coupe tous : chacun se coupe par son nom.
 */
export function withoutGitHooks(env: NodeJS.ProcessEnv, declared: readonly string[] = []): NodeJS.ProcessEnv {
  const off = Object.fromEntries(declared.map((hook) => [`${hook}.enabled`, "false"]));
  return withGitConfig(env, { "core.hooksPath": devNull, "core.fsmonitor": "false", ...off });
}

/**
 * Le git de l'agent : sans les hooks du dépôt, et un dossier qui ressemble à un dépôt nu n'en est un que s'il est nommé
 * (`safe.bareRepository`, git 2.38). Le runner, lui, peut travailler depuis le dépôt nu d'une personne. `hooksOff` : le
 * fichier qui coupe les hooks déclarés, tenu à jour pendant la mission (git-hooks.ts).
 */
export function agentGitEnv(env: NodeJS.ProcessEnv, hooksOff?: string): NodeJS.ProcessEnv {
  return withGitConfig(withoutGitHooks(env), { "safe.bareRepository": "explicit", ...(hooksOff ? { "include.path": hooksOff } : {}) });
}
