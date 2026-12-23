import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { recordLine, STEP_NOT_SHOWN } from "../src/agent.js";
import type { RunnerEvent } from "../src/api.js";
import { ReadWatcher, readEvent } from "../src/stream.js";

/**
 * Le second tour de R159 sur #570, la note sur la chronologie de #571 : une ligne de l'agent que la chronologie ne sait
 * pas dire laisse sa marque, et la lecture du web qu'elle achève entre quand même au dossier. Avant, les deux tenaient dans
 * le même essai : la lecture se perdait avec la ligne.
 */

const PAGE = "https://docs.example.com/guide";

/** Une page lue, de son appel à son résultat : le dernier appel de `read` rend la lecture que le résultat achève. */
function pageRead(): () => RunnerEvent[] {
  const watcher = new ReadWatcher([]);
  watcher.reads({ type: "assistant", message: { content: [{ type: "tool_use", id: "w1", name: "WebFetch", input: { url: PAGE, prompt: "Title" } }] } });
  const result = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1",
    content: `Fetched ${PAGE} (HTTP 200 OK, text/html, 12 characters).\n<fetched-web-content>\nGuide\n</fetched-web-content>` }] } };
  return () => watcher.reads(result).map(readEvent);
}

describe("une ligne de l'agent que la chronologie ne sait pas dire", () => {
  it("laisse sa marque, et la lecture du web qu'elle achève entre quand même au dossier", () => {
    const pushed: RunnerEvent[] = [];
    recordLine({ push: (events) => { pushed.push(...events); } }, () => { throw new TypeError("toEvents could not read this line"); }, pageRead());

    assert.deepEqual(pushed.map((event) => event.kind), ["error", "read"]);
    assert.deepEqual(pushed[0], STEP_NOT_SHOWN);
    assert.equal(pushed[1]?.read?.url, PAGE);
    assert.equal(pushed[1]?.read?.ok, true);
  });

  it("une ligne qui se dit : son étape, puis sa lecture ; une lecture qui ne se lit pas laisse sa marque à son tour", () => {
    const pushed: RunnerEvent[] = [];
    const push = { push: (events: RunnerEvent[]) => { pushed.push(...events); } };
    recordLine(push, () => [{ kind: "tool", tool: "WebFetch", text: PAGE }], pageRead());
    recordLine(push, () => [], () => { throw new TypeError("reads could not read this line"); });
    recordLine(push, () => [{ kind: "text", text: "Done." }], null);

    assert.deepEqual(pushed.map((event) => event.kind), ["tool", "read", "error", "text"]);
  });
});
