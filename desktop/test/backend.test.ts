import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { ADDRESS_TAKEN_EXIT, AddressTakenError, startFailure } from "../src/backend";

describe("a backend that stops while it starts", () => {
  it("says the account's address belongs to another person of this work (R159, M4)", () => {
    assert.equal(ADDRESS_TAKEN_EXIT, 78);
    assert.ok(startFailure(ADDRESS_TAKEN_EXIT, new Error("stopped")) instanceof AddressTakenError);
  });

  it("keeps any other failure as it is", () => {
    const error = new Error("The backend stopped");
    assert.equal(startFailure(1, error), error);
    assert.equal(startFailure(null, error), error);
  });
});
