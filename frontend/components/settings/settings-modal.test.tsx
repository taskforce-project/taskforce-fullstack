import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

// Les sections et leurs panneaux viennent de la page des réglages, énorme : deux sections suffisent ici.
vi.mock("@/app/(protected)/[workspace]/settings/page", () => ({
  SECTIONS: [
    { key: "profile", label: "Profile" },
    { key: "account", label: "Account" },
  ],
  SettingsNav: () => null,
  SettingsPanels: () => null,
}))

import { SettingsModal } from "./settings-modal"
import { useSettingsStore } from "@/lib/store/settings-store"

describe("SettingsModal on a phone", () => {
  it("keeps the section selector clear of the close button (R159, L3)", () => {
    useSettingsStore.setState({ open: true, section: "account" })

    render(<SettingsModal />)

    expect(screen.getByRole("combobox", { name: "Account" })).toBeInTheDocument()
    expect(screen.getByTestId("settings-section-bar")).toHaveClass("pr-12")
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument()
  })
})
