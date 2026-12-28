import { strict as assert } from "node:assert";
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
});
