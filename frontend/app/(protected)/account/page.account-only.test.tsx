import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

const auth = vi.hoisted(() => ({
  user: { email: "ada@example.com", scheduledPurgeAt: null as string | null },
  refreshUser: vi.fn(),
  logout: vi.fn(),
}))
const gdpr = vi.hoisted(() => ({
  exportMyData: vi.fn().mockResolvedValue({}),
  deleteMyAccount: vi.fn(),
  deleteMyAccountImmediately: vi.fn(),
  restoreMyAccount: vi.fn(),
}))
vi.mock("next/navigation", () => ({
  usePathname: () => "/account",
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => auth }))
vi.mock("@/lib/api/gdpr-service", () => gdpr)
vi.mock("@/lib/api/user-service", () => ({ getTwoFactorStatus: () => Promise.resolve(false), disableTwoFactor: vi.fn() }))
vi.mock("@/lib/api/passkey-service", () => ({ listPasskeys: () => Promise.resolve([]) }))
vi.mock("@/lib/api/desktop-session-service", () => ({ listDesktopSessions: () => Promise.resolve([]) }))

// Le build du service en ligne : le drapeau est figé au chargement, la page est chargée avec lui, vrais panneaux compris.
vi.stubEnv("NEXT_PUBLIC_ACCOUNT_ONLY", "true")
const { default: AccountPage } = await import("./page")

/** Ce que le service en ligne n'a pas : aucun espace de travail, aucune webapp, aucun fournisseur à montrer. */
const ELSEWHERE = /workspace|web app|identity provider/i
const said = () => document.body.textContent ?? ""

/** En ligne, le compte seul : la page dit à quoi il sert, et ne parle pas du travail, qui est sur l'ordinateur. */
describe("the account page of the online service", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.user.scheduledPurgeAt = null
  })

  it("says what the account is for, and what cannot be changed", async () => {
    render(<AccountPage />)
    await screen.findByRole("button", { name: "Enable 2FA" })

    expect(screen.getByText("It signs you in to TaskForce Desktop. Your projects stay on your computer.")).toBeInTheDocument()
    expect(screen.getByText("The address you sign in with. It can't be changed.")).toBeInTheDocument()
    expect(said()).not.toMatch(ELSEWHERE)
  })

  it.each([
    ["Schedule deletion", /^Schedule deletion/],
    ["Delete immediately", /^Delete immediately/],
  ])("says what goes and what stays before it deletes the account: %s", async (action, choice) => {
    const user = userEvent.setup()
    render(<AccountPage />)

    await user.click(screen.getByRole("radio", { name: choice }))
    await user.click(screen.getByRole("button", { name: action }))

    expect(screen.getByRole("dialog")).toHaveTextContent("Your projects stay on them")
    expect(said()).not.toMatch(ELSEWHERE)
  })

  it("names the address to type above the field, and shows only a neutral hint in it", async () => {
    const user = userEvent.setup()
    render(<AccountPage />)

    await user.click(screen.getByRole("button", { name: "Schedule deletion" }))

    const field = within(screen.getByRole("dialog")).getByRole("textbox", { name: "To confirm, type your email ada@example.com" })
    expect(field).toHaveAttribute("placeholder", "Type it here")
  })

  it("puts the deletion last, after the export of the data", async () => {
    render(<AccountPage />)
    await screen.findByRole("button", { name: "Enable 2FA" })

    const data = screen.getByRole("region", { name: "Your data" })
    expect(within(data).getByRole("heading", { name: "Delete account" })).toBeInTheDocument()
    expect(screen.getAllByRole("heading").at(-1)).toHaveTextContent("Delete account")
  })

  it("offers to keep an account whose deletion is scheduled", () => {
    auth.user.scheduledPurgeAt = "2027-01-14T10:00:00"
    render(<AccountPage />)

    expect(screen.getByRole("button", { name: "Restore account" })).toBeInTheDocument()
    expect(said()).not.toMatch(ELSEWHERE)
  })

  it("gives the person their data, from the page itself", async () => {
    const user = userEvent.setup()
    render(<AccountPage />)

    expect(screen.getByRole("region", { name: "Your data" })).toHaveTextContent("passkeys, connected computers and sign-in dates")
    await user.click(screen.getByRole("button", { name: "Export my data" }))

    expect(gdpr.exportMyData).toHaveBeenCalled()
  })
})
