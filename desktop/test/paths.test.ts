import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { earlierAccountWork, storeDataDir } from "../src/paths";

describe("earlierAccountWork", () => {
  it("finds the data folders left by an earlier version on a computer that opens on the welcome (R159, M2)", () => {
    const root = mkdtempSync(join(tmpdir(), "tf-accounts-"));
    try {
      assert.equal(earlierAccountWork(join(root, "missing")), false);
      writeFileSync(join(root, "stray.txt"), "");
      assert.equal(earlierAccountWork(root), false);
      mkdirSync(join(root, "16f6e45f00112233445566aa"));
      assert.equal(earlierAccountWork(root), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const LOCAL = "C:\\Users\\alex\\AppData\\Local";

describe("storeDataDir", () => {
  it("puts the data of the Store version in the LocalState of its package", () => {
    const exe = "C:\\Program Files\\WindowsApps\\TaskForceProject.TaskForce_1.2.2.0_x64__9bkwj5xgjqyyy\\app\\TaskForce.exe";

    assert.equal(
      storeDataDir(exe, LOCAL),
      join(LOCAL, "Packages", "TaskForceProject.TaskForce_9bkwj5xgjqyyy", "LocalState"),
    );
  });

  it("reads a package with a resource id", () => {
    const exe = "D:\\WindowsApps\\TaskForceProject.TaskForce_1.2.2.0_x64_fr-fr_9bkwj5xgjqyyy\\app\\TaskForce.exe";

    assert.equal(
      storeDataDir(exe, LOCAL),
      join(LOCAL, "Packages", "TaskForceProject.TaskForce_9bkwj5xgjqyyy", "LocalState"),
    );
  });

  it("leaves the app installed from the website where it is", () => {
    assert.equal(storeDataDir("C:\\Users\\alex\\AppData\\Local\\Programs\\TaskForce\\TaskForce.exe", LOCAL), null);
  });

  it("gives up without the local app data folder", () => {
    const exe = "C:\\Program Files\\WindowsApps\\TaskForceProject.TaskForce_1.2.2.0_x64__9bkwj5xgjqyyy\\app\\TaskForce.exe";

    assert.equal(storeDataDir(exe, undefined), null);
  });
});
