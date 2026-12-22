import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

const auth = vi.hoisted(() => ({ logout: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => auth }))

import { AccountShell } from "./account-shell"

/** Le cadre des pages du service en ligne : le compte seul, le travail vit dans l'app desktop. */
describe("AccountShell", () => {
  beforeEach(() => vi.clearAllMocks())

  it("frames the account page without a workspace, and says where the work lives", () => {
    render(<AccountShell><p>the account page</p></AccountShell>)

    expect(screen.getByText("the account page")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Get the desktop app" })).toHaveAttribute("href", expect.stringMatching(/\/download$/))
    expect(screen.queryByRole("navigation", { name: /workspace/i })).not.toBeInTheDocument()
  })

  it("leads to the privacy policy and the legal notices, like the sign-in pages", () => {
    render(<AccountShell><p>the account page</p></AccountShell>)

    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy-policy")
    expect(screen.getByRole("link", { name: "Legal notices" })).toHaveAttribute("href", "/legal-notices")
  })

  it("leaves the desktop app to the computers: on a phone, the header keeps the account and the way out", () => {
    render(<AccountShell><p>the account page</p></AccountShell>)

    expect(screen.getByRole("link", { name: "Get the desktop app" })).toHaveClass("hidden", "sm:inline-flex")
    expect(screen.getByRole("link", { name: "TaskForce account" })).toHaveClass("whitespace-nowrap")
  })

  it("signs out", async () => {
    const user = userEvent.setup()
    render(<AccountShell><p>the account page</p></AccountShell>)

    await user.click(screen.getByRole("button", { name: "Sign out" }))

    expect(auth.logout).toHaveBeenCalled()
  })
})
