import { mkdtempSync } from "node:fs";
import Module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Un faux module `electron`, pour essayer dans Node ce qui range les réglages et les secrets (settings.ts, paths.ts) :
 * le dossier de données de l'app est un dossier temporaire neuf, jamais celui d'une app installée, et le chiffrement du
 * système devient un marquage réversible. À importer avant le module essayé : il remplace `electron` pour tout le
 * fichier d'essai, que le lanceur d'essais fait tourner dans son propre processus.
 */
export const USER_DATA = mkdtempSync(join(tmpdir(), "tf-desktop-test-"));

const MARK = "test:";

const fake = {
  app: {
    getPath(name: string): string {
      if (name === "userData") return USER_DATA;
      throw new Error(`unexpected app.getPath(${name})`);
    },
    getAppPath: (): string => process.cwd(),
    isPackaged: false,
  },
  safeStorage: {
    isEncryptionAvailable: (): boolean => true,
    encryptString: (text: string): Buffer => Buffer.from(`${MARK}${text}`, "utf8"),
    decryptString(buffer: Buffer): string {
      const text = buffer.toString("utf8");
      if (!text.startsWith(MARK)) throw new Error("not encrypted by this test");
      return text.slice(MARK.length);
    },
  },
};

type Load = (this: unknown, request: string, parent: unknown, isMain: boolean) => unknown;
const loader = Module as unknown as { _load: Load };
const load = loader._load;
loader._load = function (request, parent, isMain) {
  return request === "electron" ? fake : load.call(this, request, parent, isMain);
};
