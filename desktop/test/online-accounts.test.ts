import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { accountsOn, PRODUCTION_ACCOUNTS } from "../src/online-accounts";

describe("online accounts", () => {
  it("are off in the published app, whatever its environment says", () => {
    assert.equal(PRODUCTION_ACCOUNTS, false);
    assert.equal(accountsOn({}, true), false);
    assert.equal(accountsOn({ TF_DESKTOP_ACCOUNTS: "1" }, true), false);
  });

  it("turn on in a development build only with TF_DESKTOP_ACCOUNTS=1", () => {
    assert.equal(accountsOn({}, false), false);
    assert.equal(accountsOn({ TF_DESKTOP_ACCOUNTS: "true" }, false), false);
    assert.equal(accountsOn({ TF_DESKTOP_ACCOUNTS: "0" }, false), false);
    assert.equal(accountsOn({ TF_DESKTOP_ACCOUNTS: "1" }, false), true);
  });

  it("are the same in the shell and in the interface the release builds", () => {
    const workflow = readFileSync(join(__dirname, "..", "..", ".github", "workflows", "desktop-release.yml"), "utf8");
    const step = /- name: Interface \(desktop build\)[\s\S]*?\n\s+run:/.exec(workflow)?.[0] ?? "";
    const values = [...step.matchAll(/^\s+NEXT_PUBLIC_ACCOUNTS:\s*'(true|false)'\s*$/gm)].map((match) => match[1]);
    assert.deepEqual(values, [String(PRODUCTION_ACCOUNTS)]);
    // Nowhere else in the workflow does the interface get another value.
    assert.equal([...workflow.matchAll(/NEXT_PUBLIC_ACCOUNTS:/g)].length, 1);
  });
});
