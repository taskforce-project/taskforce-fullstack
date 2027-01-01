import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

// Les sections et leurs panneaux viennent de la page des réglages, énorme : deux sections suffisent ici.
vi.mock("@/app/(protected)/[workspace]/settings/page", () => ({
  SECTIONS: [
    { key: "profile", label: "Profile", intro: "Visible to all.", help: ["A longer line."] },
    { key: "account", label: "Account" },
  ],
  SettingsNav: () => null,
  SettingsPanels: () => null,
}))

import { SettingsModal } from "./settings-modal"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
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

describe("SettingsModal, opened", () => {
  it("says what it is for, after its title", () => {
    useSettingsStore.setState({ open: true, section: "profile" })

    render(<SettingsModal />)

    expect(screen.getByRole("dialog", { name: "Settings" })).toHaveAccessibleDescription("Choose a section to see its settings.")
  })
})

describe("SettingsModal, a section", () => {
  it("opens on its name, one sentence, and the longer help folded", () => {
    useSettingsStore.setState({ open: true, section: "profile" })

    render(<SettingsModal />)

    expect(screen.getByRole("heading", { level: 2, name: "Profile" })).toHaveClass("text-title")
    expect(screen.getByText("Visible to all.")).toBeInTheDocument()
    expect(screen.getByText("A longer line.").closest("details")).not.toHaveAttribute("open")
  })
})

describe("SettingsModal, closed", () => {
  beforeEach(() => {
    useSettingsStore.setState({ open: false, section: "account", focus: null, opener: null })
  })

  it("gives the focus back to the button that opened it, closed by Escape or by its cross", async () => {
    const user = userEvent.setup()
    render(
      <>
        <button type="button" onClick={() => useSettingsStore.getState().openSettings("account")}>Open settings</button>
        <SettingsModal />
      </>,
    )
    const open = screen.getByRole("button", { name: "Open settings" })

    await user.click(open)
    await screen.findByRole("dialog")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(open).toHaveFocus()

    await user.click(open)
    await user.click(await screen.findByRole("button", { name: "Close" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(open).toHaveFocus()
  })

  it("gives it back to the menu's button when an item of the menu opened it", async () => {
    const user = userEvent.setup()
    render(
      <>
        <DropdownMenu>
          <DropdownMenuTrigger>Account menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onClick={() => useSettingsStore.getState().openSettings("account")}>Settings</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <SettingsModal />
      </>,
    )
    const trigger = screen.getByRole("button", { name: "Account menu" })

    await user.click(trigger)
    await user.click(await screen.findByRole("menuitem", { name: "Settings" }))
    await screen.findByRole("dialog")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(trigger).toHaveFocus()
  })

  /** Comme la palette de recherche : son champ ouvre les réglages, puis elle se ferme et le champ quitte la page. */
  function Palette() {
    const [open, setOpen] = useState(true)
    if (!open) return null
    return (
      <input
        aria-label="Search"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return
          useSettingsStore.getState().openSettings("account")
          setOpen(false)
        }}
      />
    )
  }

  it("gives it to the composer when what opened it has left the page, as the search palette does", async () => {
    const user = userEvent.setup()
    render(
      <>
        <textarea id="command-bar-input" aria-label="Message" />
        <Palette />
        <SettingsModal />
      </>,
    )

    await user.click(screen.getByRole("textbox", { name: "Search" }))
    await user.keyboard("{Enter}")
    await screen.findByRole("dialog")
    expect(screen.queryByRole("textbox", { name: "Search" })).toBeNull()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus()
  })

  it("gives it to the composer when nothing had the focus to give back", async () => {
    const user = userEvent.setup()
    render(
      <>
        <textarea id="command-bar-input" aria-label="Message" />
        <SettingsModal />
      </>,
    )

    useSettingsStore.getState().openSettings("account")
    expect(useSettingsStore.getState().opener).toBeNull()
    await screen.findByRole("dialog")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus()
  })
})
