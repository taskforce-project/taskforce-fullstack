import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { ACCEPT_COMMAND, ACCEPT_SENTENCE, isSettingsAlert, withoutAcceptSentence } from "./settings-alert"

/** Un arrêt sur les réglages de Claude Code, tel que le runner l'écrit (taskforce-runner/src/guard.ts). */
const STOPPED = "Claude Code's settings on this computer changed during the mission (enabledPlugins in ~/.claude/settings.json), "
  + `so the runner stopped the mission. Check this file before delegating again. ${ACCEPT_SENTENCE}`

describe("l'alerte des réglages, là où une mission s'arrête (N1, revue de #571)", () => {
  it("se reconnaît à la phrase du runner, et seulement à elle", () => {
    expect(isSettingsAlert(STOPPED)).toBe(true)
    expect(isSettingsAlert("Tests failed")).toBe(false)
    expect(isSettingsAlert(null)).toBe(false)
  })

  it("la phrase de la commande sort du message : l'app dit comment accepter à côté", () => {
    expect(withoutAcceptSentence(STOPPED)).toBe("Claude Code's settings on this computer changed during the mission "
      + "(enabledPlugins in ~/.claude/settings.json), so the runner stopped the mission. Check this file before delegating again.")
  })

  it("la phrase et la commande sont celles du runner, mot pour mot", () => {
    const guard = readFileSync(join(__dirname, "..", "..", "..", "taskforce-runner", "src", "guard.ts"), "utf8")
    expect(guard).toContain(`"${ACCEPT_SENTENCE}"`)
    const runner = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "taskforce-runner", "package.json"), "utf8")) as {
      scripts: Record<string, string>
    }
    expect(runner.scripts[ACCEPT_COMMAND.replace("npm run ", "")]).toBe("tsx src/index.ts --accept-settings")
  })
})
