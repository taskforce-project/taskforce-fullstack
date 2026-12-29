import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { lockFromBeforeBoot, postmasterReady, setAsideUnfinished, unfinishedCluster } from "../src/postgres";

/** postmaster.pid tel que PostgreSQL l'écrit : numéro, dossier, début, port, socket, adresse, mémoire, état. */
const pidFile = (pid: number, status: string) =>
  [String(pid), "C:/data/postgres", "1761390000", "55329", "", "127.0.0.1", "  1234   5678", `${status.padEnd(8)}`, ""].join("\r\n");

describe("postmasterReady", () => {
  it("is ready once the server it started writes the ready status", () => {
    assert.equal(postmasterReady(pidFile(4242, "ready"), 4242), true);
  });

  it("waits while the server is still starting", () => {
    assert.equal(postmasterReady(pidFile(4242, "starting"), 4242), false);
  });

  it("ignores a lock file left by another server", () => {
    assert.equal(postmasterReady(pidFile(1111, "ready"), 4242), false);
  });

  it("waits for a lock file that is not complete yet", () => {
    assert.equal(postmasterReady("4242\r\nC:/data/postgres\r\n", 4242), false);
    assert.equal(postmasterReady("", 4242), false);
  });

  it("is never ready without a process", () => {
    assert.equal(postmasterReady(pidFile(4242, "ready"), undefined), false);
  });
});

describe("lockFromBeforeBoot", () => {
  // Le poste a démarré il y a une heure.
  const now = 1_800_000_000_000;
  const uptime = 3600;
  const boot = now / 1000 - uptime;
  const lock = (started: string) =>
    ["4242", "C:/data/postgres", started, "55329", "", "127.0.0.1", "  1234   5678", "ready   ", ""].join("\r\n");

  it("never uses a lock file from before the computer started to stop a server", () => {
    assert.equal(lockFromBeforeBoot(lock(String(boot - 86_400)), now, uptime), true);
  });

  it("keeps a lock file written since the computer started", () => {
    assert.equal(lockFromBeforeBoot(lock(String(boot + 600)), now, uptime), false);
  });

  it("allows a clock set back by less than a minute", () => {
    assert.equal(lockFromBeforeBoot(lock(String(boot - 30)), now, uptime), false);
  });

  it("decides nothing from a start time it cannot read", () => {
    assert.equal(lockFromBeforeBoot(lock("not a time"), now, uptime), false);
    assert.equal(lockFromBeforeBoot(lock(""), now, uptime), false);
    assert.equal(lockFromBeforeBoot("4242\r\nC:/data/postgres", now, uptime), false);
  });
});

const root = mkdtempSync(join(tmpdir(), "tf-cluster-"));
after(() => rmSync(root, { recursive: true, force: true }));
let clusters = 0;

/** Un cluster sur le disque : PG_VERSION, puis ce que contient `base/` (null : pas de `base/`). */
function cluster(base: string[] | null, options: { version?: boolean } = {}): string {
  const dir = join(root, `account-${++clusters}`, "postgres");
  mkdirSync(join(dir, "global"), { recursive: true });
  if (options.version !== false) writeFileSync(join(dir, "PG_VERSION"), "18\n");
  if (base) {
    mkdirSync(join(dir, "base"));
    for (const entry of base) mkdirSync(join(dir, "base", entry));
  }
  return dir;
}

describe("unfinishedCluster", () => {
  it("finds a creation stopped before the system databases were made", () => {
    assert.equal(unfinishedCluster(cluster(["1"])), true);
  });

  it("finds a creation stopped once the system databases exist", () => {
    assert.equal(unfinishedCluster(cluster(["1", "4", "5"])), true);
    assert.equal(unfinishedCluster(cluster(["1", "4", "5", "pgsql_tmp"])), true);
  });

  it("never takes a cluster that holds the database of the app", () => {
    assert.equal(unfinishedCluster(cluster(["1", "4", "5", "16384"])), false);
    assert.equal(unfinishedCluster(cluster(["1", "16384"])), false);
  });

  it("never takes a cluster whose databases cannot be read", () => {
    assert.equal(unfinishedCluster(cluster(null)), false);
    const unreadable = cluster(null);
    writeFileSync(join(unreadable, "base"), "");
    assert.equal(unfinishedCluster(unreadable), false);
  });

  it("leaves a folder that was never a cluster to the first start", () => {
    assert.equal(unfinishedCluster(cluster(["1"], { version: false })), false);
    assert.equal(unfinishedCluster(join(root, "missing", "postgres")), false);
  });
});

describe("setAsideUnfinished", () => {
  it("keeps the whole cluster under another name, next to it", async () => {
    const dir = cluster(["1", "4", "5"]);
    const aside = await setAsideUnfinished(dir, new Date("2026-12-29T18:07:48.123Z"));
    assert.ok(aside);
    assert.equal(aside, `${dir}.unfinished-2026-12-29T18-07-48`);
    assert.equal(existsSync(dir), false);
    assert.equal(readFileSync(join(aside, "PG_VERSION"), "utf8"), "18\n");
    assert.equal(existsSync(join(aside, "base", "5")), true);
  });

  it("leaves the cluster where it is when it cannot be renamed", async () => {
    const dir = cluster(["1"]);
    const refused = async () => {
      throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    };
    assert.equal(await setAsideUnfinished(dir, new Date(), refused), null);
    assert.equal(readFileSync(join(dir, "PG_VERSION"), "utf8"), "18\n");
    assert.equal(existsSync(join(dir, "base", "1")), true);
  });
});
