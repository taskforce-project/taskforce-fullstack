/**
 * L'environnement des processus que le runner lance pour une mission : l'agent, la préparation du dépôt, les tests du
 * projet, git, `gh`. C'est celui de la personne, sans les variables du runner.
 */

/** L'environnement `env` sans les variables du runner (`TASKFORCE_`) : ses identifiants, ses dossiers, son adresse. */
export function withoutTaskforce(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^TASKFORCE_/i.test(name)));
}

/**
 * Git sans les hooks du dépôt : `core.hooksPath` vers un chemin vide, par les variables que git lit comme des `-c`
 * (`GIT_CONFIG_COUNT`), à la suite de celles que la personne pose déjà. Elles passent avant les fichiers de
 * configuration de git, du dépôt comme de la personne.
 */
export function withoutGitHooks(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const count = /^\d+$/.test(env.GIT_CONFIG_COUNT ?? "") ? Number(env.GIT_CONFIG_COUNT) : 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "core.hooksPath",
    [`GIT_CONFIG_VALUE_${count}`]: "/dev/null",
  };
}
