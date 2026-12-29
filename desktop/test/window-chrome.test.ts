import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  integratedTitleBar, MAIN_TITLE_BAR_HEIGHT, screenBackground, titleBarHeight, titleBarOptions, titleBarOverlay, windowBackground,
} from "../src/window-chrome";

const desktop = join(__dirname, "..");
/** Les deux valeurs d'un jeton dans une feuille de styles : la claire, puis la sombre. */
const token = (file: string, name: string): string[] =>
  [...readFileSync(join(desktop, file), "utf8").matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, "g"))].slice(0, 2).map((match) => match[1] ?? "");

describe("window chrome", () => {
  it("draws its own title bar on Windows and Linux, keeps the macOS frame", () => {
    assert.equal(integratedTitleBar("win32"), true);
    assert.equal(integratedTitleBar("linux"), true);
    assert.equal(integratedTitleBar("darwin"), false);
    assert.deepEqual(titleBarOptions("darwin", false, MAIN_TITLE_BAR_HEIGHT), {});
  });

  it("hides the system title bar and lays the system buttons over the interface", () => {
    assert.deepEqual(titleBarOptions("win32", false, MAIN_TITLE_BAR_HEIGHT), {
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#00000000", symbolColor: "#14161c", height: 52 },
    });
  });

  it("takes the height the page asks for, within bounds", () => {
    assert.equal(titleBarHeight(56), 56);
    assert.equal(titleBarHeight(55.6), 56);
    for (const wrong of [undefined, "56", 10, 400, Number.NaN]) assert.equal(titleBarHeight(wrong), MAIN_TITLE_BAR_HEIGHT);
  });

  it("follows the interface theme", () => {
    assert.equal(titleBarOverlay(true, 44).symbolColor, "#f2f3f7");
    assert.equal(titleBarOverlay(false, 44).symbolColor, "#14161c");
    assert.equal(titleBarOverlay(true, 44).height, 44);
  });

  it("shows the colors of the page before the page is painted", () => {
    const [ink, inkDark] = token("../frontend/app/globals.css", "foreground");
    assert.deepEqual([titleBarOverlay(false, 44).symbolColor, titleBarOverlay(true, 44).symbolColor], [ink, inkDark]);
    const [canvas, canvasDark] = token("../frontend/app/globals.css", "canvas");
    assert.deepEqual([windowBackground(false), windowBackground(true)], [canvas, canvasDark]);
    assert.deepEqual([screenBackground(false), screenBackground(true)], token("static/shell.css", "bg"));
  });
});
