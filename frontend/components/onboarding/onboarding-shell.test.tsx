import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { OnboardingShell } from "./onboarding-shell"

const ACCOUNT = { name: "Ada Lovelace", email: "ada@example.test", avatarUrl: "" }

describe("OnboardingShell", () => {
  it("gives the focus back to the steps menu button once the menu closes", async () => {
    const user = userEvent.setup()
    render(
      <OnboardingShell steps={["Workspace", "Team"]} current={1} maxReached={1} onSelectStep={vi.fn()} account={ACCOUNT}
        footer={null}>
        <p>Name your workspace</p>
      </OnboardingShell>,
    )
    const menu = screen.getByRole("button", { name: "Open steps menu" })

    await user.click(menu)
    await screen.findByRole("dialog", { name: "TaskForce" })
    await user.keyboard("{Escape}")

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(menu).toHaveFocus())
  })

  it("shows the address of an account under the name, and never the technical address of work without one", async () => {
    const user = userEvent.setup()
    const { unmount } = render(
      <OnboardingShell steps={["Workspace"]} current={1} maxReached={1} onSelectStep={vi.fn()} account={ACCOUNT} footer={null}>
        <p>Name your workspace</p>
      </OnboardingShell>,
    )
    expect(screen.getAllByText("ada@example.test").length).toBeGreaterThan(0)
    unmount()

    render(
      <OnboardingShell steps={["Workspace"]} current={1} maxReached={1} onSelectStep={vi.fn()}
        account={{ name: "Ada", email: "local-67b66357-4c1d-4f6e-9a3b-2f0c1d2e3f40@local.invalid", avatarUrl: "" }} footer={null}>
        <p>Name your workspace</p>
      </OnboardingShell>,
    )
    await user.click(screen.getByRole("button", { name: "Open steps menu" }))
    await screen.findByRole("dialog", { name: "TaskForce" })
    expect(screen.getAllByText("Ada").length).toBeGreaterThan(0)
    expect(screen.queryByText(/local\.invalid|^local-/)).toBeNull()
  })
})
