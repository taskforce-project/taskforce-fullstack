import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({ useParams: () => ({ workspace: "acme" }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/acme/settings" }))

import { SettingsPanels } from "./page"
import { usePreferencesStore } from "@/lib/store/preferences-store"

describe("Settings, Appearance: reduced motion", () => {
  beforeEach(() => usePreferencesStore.getState().setReducedMotion(false))

  it("turns the app's own setting on and off, and says what off means", () => {
    render(<SettingsPanels active="appearance" />)
    const toggle = screen.getByRole("switch", { name: "Reduce motion" })
    expect(toggle).not.toBeChecked()
    expect(toggle).toHaveAccessibleDescription("Stops animations and moving transitions. When it is off, TaskForce follows this computer's setting.")

    fireEvent.click(toggle)
    expect(toggle).toBeChecked()
    expect(usePreferencesStore.getState().reducedMotion).toBe(true)
    expect(document.documentElement).toHaveClass("reduce-motion")

    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(document.documentElement).not.toHaveClass("reduce-motion")
  })
})
