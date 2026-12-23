import { join } from "node:path";

import { API_URL } from "./account";
import { log } from "./log";
import { freePort, waitForOk } from "./net";
import { backendJar, javaPath } from "./paths";
import { serviceEnv, startService, type Service } from "./proc";
import { DATABASE_USER, type EmbeddedPostgres } from "./postgres";
import type { BackendIdentity } from "./profiles";

/**
 * Code de sortie du backend quand l'adresse du compte relié est déjà celle d'une autre personne active de ce travail
 * (`DesktopAddressTakenException`, côté Java) : il ne démarre pas en son nom.
 */
export const ADDRESS_TAKEN_EXIT = 78;

/** Le backend s'est arrêté au démarrage : l'adresse du compte est celle d'une autre personne de ce travail. */
export class AddressTakenError extends Error {}

/** L'échec d'un démarrage, dit d'après le code de sortie du backend. */
export function startFailure(exitCode: number | null, error: Error): Error {
  return exitCode === ADDRESS_TAKEN_EXIT
    ? new AddressTakenError("The account's address belongs to another person of this work")
    : error;
}

export interface BackendOptions {
  /** La personne du profil ouvert, avec ou sans compte (cf. profiles.ts, `backendIdentity`). */
  identity: BackendIdentity;
  dataDir: string;
  database: EmbeddedPostgres;
  databasePassword: string;
  encryptionKey: string;
  launchToken: string;
  /** Origine de la fenêtre (relais local), seule origine admise par l'API. */
  uiOrigin: string;
  /** Fournisseur d'IA de la personne, en variables d'un serveur, clé comprise (cf. ai.ts, `aiEnvironment`). */
  ai: Record<string, string>;
  /** Secret de la coque seule, pour changer de fournisseur d'IA sans redémarrer le backend (cf. ai.ts, `BackendAi`). */
  shellSecret: string;
  /** Relais du jeton GitHub de la personne (cf. github-relay.ts). */
  github: { url: string; token: string };
  /** Secret du runner de Claude Code que l'app lance (cf. runner.ts). */
  runnerSecret: string;
  /** Adresse de retour des connexions aux outils, sur la boucle locale (cf. mcp-callback.ts). */
  mcpRedirectUri: string;
  /** La licence du poste : son fichier, l'empreinte de la session et les clés que l'app croit (cf. license.ts). */
  license: { file: string; sessionHash: string; keys: string };
}

/**
 * Les clients enregistrés d'avance chez un éditeur, que la personne a mis dans son environnement (chemin B) : ceux des
 * serveurs MCP, et ceux de Google et de Microsoft pour les fichiers de l'entreprise (TF-J2-14).
 */
const PRE_REGISTERED =
  /^(TF_MCP_[A-Z0-9_]+_CLIENT_(ID|SECRET)|TF_GOOGLE_(CLIENT_ID|CLIENT_SECRET|API_KEY|APP_ID)|TF_MICROSOFT_(CLIENT_ID|TENANT))$/;

/**
 * Ce que le backend local sait des connexions aux outils (séance n°22, R154) : l'adresse de retour fixe de la coque, et
 * l'API hébergée qui publie le document de métadonnées client de l'app desktop. Les clients enregistrés
 * d'avance (`TF_MCP_<CLÉ>_CLIENT_ID`, `..._CLIENT_SECRET`) passent de l'environnement de la personne à celui du
 * backend : ils restent sur sa machine.
 */
export function connectorEnvironment(mcpRedirectUri: string, hostedApi: string = API_URL,
                                     shell: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {
    TF_DESKTOP_MCP_REDIRECT_URI: mcpRedirectUri,
    TF_DESKTOP_HOSTED_API_URL: hostedApi,
  };
  for (const [name, value] of Object.entries(shell)) {
    if (value && PRE_REGISTERED.test(name)) env[name] = value;
  }
  return env;
}

/**
 * Backend Spring Boot de l'app, en profil `desktop` (cf. application-desktop.yml), avec le Java embarqué. Il n'écoute
 * que sur 127.0.0.1 et n'accepte que le jeton de lancement tiré par la coque.
 */
export class Backend {
  port = 0;
  private service: Service | null = null;

  async start(options: BackendOptions): Promise<void> {
    this.port = await freePort();
    const env = serviceEnv({
      SPRING_PROFILES_ACTIVE: "desktop",
      SPRING_DATASOURCE_URL: options.database.jdbcUrl(),
      SPRING_DATASOURCE_USERNAME: DATABASE_USER,
      SPRING_DATASOURCE_PASSWORD: options.databasePassword,
      TF_DESKTOP_API_PORT: String(this.port),
      TF_DESKTOP_LAUNCH_TOKEN: options.launchToken,
      TF_DESKTOP_DATA_DIR: options.dataDir,
      TF_DESKTOP_UI_URL: options.uiOrigin,
      TF_DESKTOP_ACCOUNT_SUBJECT: options.identity.subject,
      TF_DESKTOP_ACCOUNT_EMAIL: options.identity.email,
      TF_DESKTOP_ACCOUNT_GIVEN_NAME: options.identity.givenName,
      TF_DESKTOP_ACCOUNT_FAMILY_NAME: options.identity.familyName,
      TF_DESKTOP_ACCOUNT_PROFILE: options.identity.profile ? JSON.stringify(options.identity.profile) : "",
      TF_ENCRYPTION_KEY: options.encryptionKey,
      CORS_ALLOWED_ORIGINS: options.uiOrigin,
      // La passerelle de modèles du backend lit les mêmes variables que sur un serveur.
      ...options.ai,
      TF_DESKTOP_SHELL_SECRET: options.shellSecret,
      TF_DESKTOP_GITHUB_URL: options.github.url,
      TF_DESKTOP_GITHUB_TOKEN: options.github.token,
      TF_DESKTOP_RUNNER_SECRET: options.runnerSecret,
      TF_DESKTOP_LICENSE_FILE: options.license.file,
      TF_DESKTOP_SESSION_HASH: options.license.sessionHash,
      TF_DESKTOP_LICENSE_KEYS: options.license.keys,
      ...connectorEnvironment(options.mcpRedirectUri),
    });
    const args = [
      // Une personne, un poste : peu de mémoire, démarrage rapide plutôt que débit maximal. Le tas part petit et rend
      // au système ce qu'il n'utilise plus après une collecte complète (DesktopMemoryTrim en fait une au démarrage).
      "-Xms32m",
      "-Xmx768m",
      "-XX:+UseSerialGC",
      "-XX:MinHeapFreeRatio=15",
      "-XX:MaxHeapFreeRatio=40",
      "-XX:TieredStopAtLevel=1",
      "-Xss512k",
      // Comme sur le serveur : l'API rend des dates UTC sans fuseau, que l'interface lit comme telles.
      "-Duser.timezone=UTC",
      "-Dfile.encoding=UTF-8",
      "-Djava.awt.headless=true",
      "-jar",
      backendJar(),
    ];
    const started = Date.now();
    this.service = startService(javaPath(), args, { env, logFile: join(options.dataDir, "logs", "backend.log") });
    const service = this.service;
    try {
      await waitForOk(this.port, "/readyz", 180_000, () => service.running());
    } catch (error) {
      throw startFailure(service.process.exitCode, error as Error);
    }
    log.info(`Backend ready on 127.0.0.1:${this.port} in ${Math.round((Date.now() - started) / 100) / 10} s`);
  }

  async stop(): Promise<void> {
    await this.service?.stop();
    this.service = null;
  }
}
