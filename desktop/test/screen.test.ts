import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  centeredIn,
  failedStartScreen,
  firstScreen,
  isScreenAction,
  parseScreenRect,
  PLACE_ARG,
  placeFromArgs,
  relaunchArgs,
  SCREENS,
  screenHash,
  withNote,
  type ScreenState,
} from "../src/screen";

const page = (name: string) => readFileSync(join(__dirname, "..", "static", name), "utf8");

describe("one shell for every screen outside the main window", () => {
  for (const name of ["signin.html", "splash.html"]) {
    it(`${name} takes the shared stylesheet and the shared left panel, with no style of its own`, () => {
      const html = page(name);
      assert.match(html, /<link rel="stylesheet" href="shell\.css">/);
      assert.match(html, /<body>\s*<script src="panel\.js"><\/script>/);
      assert.doesNotMatch(html, /<style|style="/);
      assert.doesNotMatch(html, /class="paint"|painting\.webp/);
    });
  }

  it("builds the left panel in one place only", () => {
    assert.match(page("panel.js"), /<aside class="paint"/);
  });
});

describe("the welcome", () => {
  it("invites a computer with work from an earlier version to sign in to find it, while online accounts are on", () => {
    const welcome = page("signin.html");
    assert.match(welcome, /<p class="note" id="earlier" hidden>Already used TaskForce with an account\? Sign in to find your work\.<\/p>/);
    assert.match(welcome, /getElementById\("earlier"\)\.hidden = !earlier \|\| !accounts;/);
  });

  it("offers no sign-in while online accounts are off", () => {
    const welcome = page("signin.html");
    // What touches accounts starts hidden, and shows only when the shell says accounts are on.
    for (const part of [/<p class="or" aria-hidden="true" data-accounts[^>]*>/, /<div class="actions" data-accounts hidden>\s*<button id="signin"/, /<p class="note" data-accounts hidden>An account/]) {
      assert.match(welcome, part);
      assert.match(welcome.match(part)?.[0] ?? "", /data-accounts hidden/);
    }
    assert.match(welcome, /const accounts = params\.get\("accounts"\) === "1";/);
    assert.match(welcome, /querySelectorAll\("\[data-accounts\]"\)\.forEach\(\(element\) => \(element\.hidden = !accounts\)\)/);
  });

  it("puts the work of an earlier version before the name while accounts are off, and opens it once confirmed", () => {
    const welcome = page("signin.html");
    // The shell says what it read; the page asks only while accounts are off.
    assert.match(welcome, /if \(!accounts\) void showEarlier\(\);/);
    const offer = welcome.indexOf('id="earlier-work"');
    const fallback = welcome.indexOf('id="earlier-off"');
    const form = welcome.indexOf('<form class="start"');
    assert.ok(offer > 0 && fallback > offer && form > fallback, "the offer and the fallback come before the name");
    assert.match(welcome, /button\.textContent = `Open the work linked to \$\{offer\.email\}`;/);
    // The confirmation names the account, says what happens, and gives the focus back to its button when it closes.
    assert.match(welcome, /textContent = `Open the work linked to \$\{offer\.email\}\?`;/);
    assert.match(welcome, /<p id="confirm-text">It opens without signing in, since this version doesn't connect to accounts\. The work stays on this computer with its link to the account, and none of your work is deleted\.<\/p>/);
    assert.match(welcome, /<button id="confirm-cancel" type="button" autofocus>Cancel<\/button>\s*<button class="primary" id="confirm-open" type="button">Open it<\/button>/);
    assert.match(welcome, /confirm\.addEventListener\("close", \(\) => \{\s*if \(chosen && !chosen\.button\.disabled\) chosen\.button\.focus\(\);/);
    assert.match(welcome, /window\.taskforceSignIn\.openEarlier\(offer\.folder\)/);
  });

  it("says where to write when the work of an earlier version can't be read, with an address that can be copied", () => {
    const welcome = page("signin.html");
    assert.match(welcome, /<p class="note" id="earlier-off" hidden>Work from an earlier version is on this computer, under an account, and this version can't open it by itself\. Write to us at <span class="selectable">contact@taskforce-project\.fr<\/span> and we'll help you open it\. Nothing has been deleted\.<\/p>/);
    assert.match(welcome, /getElementById\("earlier-off"\)\.hidden = !found\.unreadable \|\| both;/);
    assert.match(welcome, /<link rel="stylesheet" href="welcome\.css">/);
    assert.match(page("welcome.css"), /\.selectable \{ user-select: text; -webkit-app-region: no-drag;/);
  });

  it("calls the work it can't read other work when it also offers earlier work, and says so before the name", () => {
    const welcome = page("signin.html");
    assert.match(welcome, /const both = found\.offers\.length > 0 && found\.unreadable;/);
    assert.match(welcome, /getElementById\("earlier-other"\)\.hidden = !both;/);
    const block = welcome.slice(welcome.indexOf('id="earlier-work"'), welcome.indexOf('id="earlier-off"'));
    const other = block.indexOf('<p class="note" id="earlier-other" hidden>Other work from an earlier version is on this computer, under an account, and this version can\'t open it by itself. Write to us at <span class="selectable">contact@taskforce-project.fr</span>');
    const or = block.indexOf('<p class="or" aria-hidden="true">or</p>');
    assert.ok(other > block.indexOf('id="earlier-offers"') && or > other, "the note on other work comes after the offers and before the or");
  });
});

describe("what a screen says, passed to the page through its address", () => {
  const read = (state: ScreenState) => new URLSearchParams(screenHash(state));

  it("gives the step and the line under it", () => {
    const params = read(SCREENS.installing("1.11.0"));
    assert.equal(params.get("step"), "Installing TaskForce 1.11.0");
    assert.equal(params.get("note"), "It takes a minute or two.\nTaskForce opens again by itself.");
    assert.equal(params.get("actions"), null);
  });

  it("gives a failure its actions, the main one last, and the raw detail one click away", () => {
    const params = read(SCREENS.startFailed("Database did not start: exit code 1 & more"));
    assert.equal(params.get("actions"), "quit,logs,retry");
    assert.equal(params.get("detail"), "Database did not start: exit code 1 & more");
  });

  it("describes the main action of a failure by the step and the line under it, where the focus goes", () => {
    const script = page("splash.html");
    assert.match(script, /primary\?\.setAttribute\("aria-describedby", note \? "step note" : "step"\);\s*primary\?\.focus\(\);/);
    assert.match(script, /<h1 id="step">/);
    assert.match(script, /<p class="note" id="note" hidden>/);
  });

  it("says a sign-out that failed once the window had closed, with Try again to sign out again", () => {
    const params = read(SCREENS.signOutFailed("EPERM: operation not permitted"));
    assert.equal(params.get("step"), "TaskForce could not sign out");
    assert.equal(params.get("actions"), "quit,logs,signout");
    assert.equal(params.get("detail"), "EPERM: operation not permitted");
    assert.match(/const LABELS = \{([^}]+)\}/.exec(page("splash.html"))?.[1] ?? "", /\bsignout: "Try again"/);
  });

  it("lets a person whose account's address is taken continue without the account (R159, M4)", () => {
    const params = read(SCREENS.addressTaken("ada@example.com"));
    assert.equal(params.get("step"), "Your address is already used");
    assert.match(params.get("note") ?? "", /ada@example\.com/);
    assert.equal(params.get("actions"), "quit,detach");
  });

  it("lets the work continue without the account even when it is only remembered, after a sign-out (R159, second round)", () => {
    const taken = new Error("taken");
    assert.deepEqual(failedStartScreen(taken, true, { email: "ada@example.com" }, undefined), SCREENS.addressTaken("ada@example.com"));
    assert.deepEqual(failedStartScreen(taken, true, undefined, { email: "ada@example.com" }), SCREENS.addressTaken("ada@example.com"));
    assert.deepEqual(failedStartScreen(taken, true, undefined, undefined), SCREENS.startFailed("taken"));
    assert.deepEqual(failedStartScreen(new Error("disk full"), false, { email: "ada@example.com" }, undefined), SCREENS.startFailed("disk full"));
  });

  it("keeps the step while the start goes through its stages", () => {
    assert.deepEqual(withNote(SCREENS.updated, "Starting the database"), { step: "Opening TaskForce", note: "Starting the database" });
  });

  it("knows only the actions the page can show", () => {
    const labels = /const LABELS = \{([^}]+)\}/.exec(page("splash.html"))?.[1] ?? "";
    for (const action of ["quit", "logs", "retry", "detach", "signout"]) {
      assert.equal(isScreenAction(action), true);
      assert.match(labels, new RegExp(`\\b${action}:`));
    }
    assert.equal(isScreenAction("delete"), false);
    // Plus d'écran « déconnecté » : une session fermée en ligne détache le compte, le travail continue (profiles.ts).
    assert.equal(isScreenAction("signin"), false);
    assert.equal(isScreenAction(1), false);
  });

  it("keeps every step on one line: the installer draws it at the same place, without wrapping", () => {
    const steps = [
      SCREENS.starting,
      SCREENS.installing("1.12.10"),
      SCREENS.updated,
      SCREENS.notUpdated("1.12.10"),
      SCREENS.signingOut,
      SCREENS.signingIn,
      SCREENS.switching,
      SCREENS.startFailed(""),
      SCREENS.signOutFailed(""),
      SCREENS.addressTaken("ada@example.com"),
    ].map((state) => state.step);
    for (const step of steps) assert.ok(step.length <= 32, `too long for one line: ${step}`);
  });
});

describe("the first screen of a start", () => {
  const cases: [string, Parameters<typeof firstScreen>[0], ScreenState][] = [
    ["a plain start", null, SCREENS.starting],
    ["right after an update: the installer's last words", { outcome: "installed", version: "1.11.0" }, SCREENS.updated],
    ["after an update that did not take", { outcome: "not-installed", version: "1.11.0" }, SCREENS.notUpdated("1.11.0")],
    ["a version changed some other way", { outcome: null, version: "1.11.0" }, SCREENS.starting],
  ];
  for (const [label, update, expected] of cases) {
    it(label, () => assert.deepEqual(firstScreen(update), expected));
  }
});

describe("where a screen opens", () => {
  it("centers the window in the work area of a display", () => {
    assert.deepEqual(centeredIn({ x: 0, y: 0, width: 1536, height: 912 }), { x: 268, y: 136 });
    assert.deepEqual(centeredIn({ x: 1920, y: 0, width: 1920, height: 1032 }), { x: 2380, y: 196 });
  });

  it("keeps its corner on a display smaller than the window", () => {
    assert.deepEqual(centeredIn({ x: -1280, y: 0, width: 960, height: 520 }), { x: -1280, y: 0 });
  });

  it("gives its place to the next instance when the app relaunches, once", () => {
    const args = relaunchArgs([".", `${PLACE_ARG}1,2`, "--inspect"], { x: -1500.4, y: 120.6 });
    assert.deepEqual(args, [".", "--inspect", `${PLACE_ARG}-1500,121`]);
    assert.deepEqual(placeFromArgs(args), { x: -1500, y: 121 });
    assert.deepEqual(relaunchArgs(args, null), [".", "--inspect"]);
  });

  it("finds no place in arguments that do not give one", () => {
    assert.equal(placeFromArgs(["."]), null);
    assert.equal(placeFromArgs([`${PLACE_ARG}left,top`]), null);
  });

  const rects: [string, string, ReturnType<typeof parseScreenRect>][] = [
    ["the installer's window, in pixels", "268 136 1250 800", { x: 268, y: 136, width: 1250, height: 800 }],
    ["on a display left of the main one", "-1730 96 1000 640\r\n", { x: -1730, y: 96, width: 1000, height: 640 }],
    ["an empty file, from an installer that did not say", "", null],
    ["a window without a size", "10 10 0 640", null],
    ["anything else", "TaskForce", null],
  ];
  for (const [label, text, expected] of rects) {
    it(`reads the installer's place: ${label}`, () => assert.deepEqual(parseScreenRect(text), expected));
  }
});
