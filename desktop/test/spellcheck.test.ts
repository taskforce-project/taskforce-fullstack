import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { keepSpellcheckLocal, NO_DICTIONARIES, type SpellcheckSession } from "../src/spellcheck";

/** Une session qui note ce qu'on lui règle, comme le fait Electron. */
function recorded(): SpellcheckSession & { url?: string; enabled: boolean; languages?: string[] } {
  const state: { url?: string; enabled: boolean; languages?: string[] } = { enabled: true };
  return Object.assign(state, {
    setSpellCheckerDictionaryDownloadURL: (url: string) => void (state.url = url),
    setSpellCheckerEnabled: (enabled: boolean) => void (state.enabled = enabled),
    setSpellCheckerLanguages: (languages: string[]) => void (state.languages = languages),
  });
}

describe("keepSpellcheckLocal", () => {
  it("never lets a dictionary come from the network, on any system", () => {
    for (const platform of ["win32", "darwin", "linux", "freebsd"] as const) {
      const session = recorded();
      keepSpellcheckLocal(session, platform);
      assert.equal(session.url, NO_DICTIONARIES, platform);
    }
  });

  it("points dictionaries at a port of this computer that Chromium refuses to open", () => {
    const address = new URL(NO_DICTIONARIES);
    assert.equal(address.hostname, "127.0.0.1");
    // Port 9 (discard) is on Chromium's list of restricted ports: no connection is even attempted.
    assert.equal(address.port, "9");
    assert.ok(NO_DICTIONARIES.endsWith("/"), "Electron appends the file name to this address");
  });

  it("turns the spellchecker off where only downloaded dictionaries could serve it", () => {
    for (const platform of ["linux", "freebsd"] as const) {
      const session = recorded();
      keepSpellcheckLocal(session, platform);
      assert.equal(session.enabled, false, platform);
      assert.deepEqual(session.languages, [], platform);
    }
  });

  it("keeps the system's spellchecker on Windows and macOS", () => {
    for (const platform of ["win32", "darwin"] as const) {
      const session = recorded();
      keepSpellcheckLocal(session, platform);
      assert.equal(session.enabled, true, platform);
      assert.equal(session.languages, undefined, platform);
    }
  });
});
