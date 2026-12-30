import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { prefersReducedMotion, useReducedMotion } from "./use-reduced-motion"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/** Le réglage du système, qu'un essai change en cours de route. */
function system(asks: boolean) {
  const listeners = new Set<() => void>()
  const query = { matches: asks, addEventListener: (_: string, listen: () => void) => listeners.add(listen), removeEventListener: (_: string, listen: () => void) => listeners.delete(listen) }
  vi.spyOn(window, "matchMedia").mockImplementation((media) => {
    expect(media).toBe("(prefers-reduced-motion: reduce)")
    return query as unknown as MediaQueryList
  })
  return { change: (next: boolean) => act(() => { query.matches = next; listeners.forEach((listen) => listen()) }), listeners }
}

const setting = (on: boolean) => act(() => usePreferencesStore.getState().setReducedMotion(on))

/** Le mouvement réduit, côté JavaScript : la même règle que `globals.css`. */
describe("reduced motion", () => {
  beforeEach(() => setting(false))
  afterEach(() => {
    setting(false)
    vi.restoreAllMocks()
  })

  it.each([
    [false, false, false],
    // Éteint dans l'app, le système décide encore : l'app ne remet pas de mouvement.
    [false, true, true],
    [true, false, true],
    [true, true, true],
  ])("app %s, system %s: reduced is %s", (app, asks, reduced) => {
    system(asks)
    setting(app)
    expect(prefersReducedMotion()).toBe(reduced)
    expect(renderHook(() => useReducedMotion()).result.current).toBe(reduced)
  })

  it("follows the app's setting and the system's while a component is on screen", () => {
    const { change, listeners } = system(false)
    const { result, unmount } = renderHook(() => useReducedMotion())
    expect(result.current).toBe(false)

    setting(true)
    expect(result.current).toBe(true)
    change(true)
    setting(false)
    expect(result.current).toBe(true)
    change(false)
    expect(result.current).toBe(false)

    unmount()
    expect(listeners.size).toBe(0)
  })
})
