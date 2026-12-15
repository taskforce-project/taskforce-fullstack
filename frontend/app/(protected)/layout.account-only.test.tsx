import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

const auth = vi.hoisted(() => ({ isAuthenticated: true, isLoading: false }))
const route = vi.hoisted(() => ({ pathname: "/account" }))
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname, useRouter: () => nav }))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => auth }))
vi.mock("@/lib/api/session-token", () => ({ getSessionToken: () => "jwt" }))
vi.mock("@/components/layout/app-shell", () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <div data-testid="app-shell">{children}</div> }))
vi.mock("@/components/layout/account-shell", () => ({ AccountShell: ({ children }: { children: React.ReactNode }) => <div data-testid="account-shell">{children}</div> }))
vi.mock("@/components/layout/login-intro", () => ({ LoginIntro: () => null }))
vi.mock("@/components/security/two-factor-nudge", () => ({ TwoFactorNudge: () => <div data-testid="two-factor-nudge" /> }))

// Le build du service en ligne : le drapeau est figé au chargement, la page est chargée avec lui.
vi.stubEnv("NEXT_PUBLIC_ACCOUNT_ONLY", "true")
const { default: ProtectedLayout } = await import("./layout")

/** Le service en ligne ne sert que la page du compte : toute autre page protégée y ramène, sans rien charger d'autre. */
describe("ProtectedLayout in the account-only build", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    route.pathname = "/account"
  })

  it("frames the account page with the account shell, never the app's", () => {
    render(<ProtectedLayout><p>the account page</p></ProtectedLayout>)

    expect(screen.getByTestId("account-shell")).toHaveTextContent("the account page")
    expect(screen.queryByTestId("app-shell")).not.toBeInTheDocument()
    expect(nav.replace).not.toHaveBeenCalled()
    // La page porte elle-même la double authentification, et les réglages que la suggestion ouvrirait n'y sont pas.
    expect(screen.queryByTestId("two-factor-nudge")).not.toBeInTheDocument()
  })

  it("sends any other page to the account page, without rendering it", async () => {
    route.pathname = "/acme/dashboard"
    render(<ProtectedLayout><p>a workspace page</p></ProtectedLayout>)

    await vi.waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/account"))
    expect(screen.queryByText("a workspace page")).not.toBeInTheDocument()
  })
})
