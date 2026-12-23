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
})
