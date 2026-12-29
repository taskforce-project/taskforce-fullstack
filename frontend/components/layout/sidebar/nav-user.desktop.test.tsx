import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

const state = vi.hoisted(() => ({
  bridge: { signedIn: false } as { signedIn?: boolean; account?: () => Promise<{ signedIn: boolean; email: string }> },
  email: "local-1f0c@local.invalid",
  logout: vi.fn().mockResolvedValue(undefined),
  accounts: true,
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/acme", useParams: () => ({ workspace: "acme" }) }))
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "system", setTheme: vi.fn() }) }))
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({
    user: { id: "1", email: state.email, firstName: "Grace", lastName: "", displayName: "Grace Hopper" },
    logout: state.logout,
  }),
}))
vi.mock("@/lib/analytics/consent", () => ({ analyticsConfigured: () => false, openConsentPreferences: vi.fn() }))
// Build desktop, pont de la coque réduit au compte ; la reconnaissance de l'adresse locale reste la vraie.
vi.mock("@/lib/desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/desktop")>()),
  IS_DESKTOP: true,
  desktopBridge: () => state.bridge,
}))
// Les comptes en ligne, allumés sauf mention (lib/desktop-accounts.ts a ses propres essais).
vi.mock("@/lib/desktop-accounts", () => ({ desktopAccountsOn: () => state.accounts }))

import { NavUser } from "./nav-user"
import { SidebarProvider } from "@/components/ui/sidebar"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { useSettingsStore } from "@/lib/store/settings-store"
import { useWorkspaceStore } from "@/lib/store/workspace-store"

async function openMenu() {
  const user = userEvent.setup()
  render(<SidebarProvider><NavUser /></SidebarProvider>)
  await user.click(screen.getByRole("button", { name: /Grace Hopper/ }))
  return user
}

/** La personne, dans l'app desktop, avec ou sans compte (le compte est facultatif depuis le 06/12/2026). */
describe("NavUser in the desktop app", () => {
  const openSettings = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    state.bridge = { signedIn: false }
    state.email = "local-1f0c@local.invalid"
    state.accounts = true
    useSettingsStore.setState({ openSettings })
    useWorkspaceStore.setState({ workspaces: [], activeWorkspace: null, workspacesLoaded: true })
    useDesktopAccountStore.setState({ account: null, signingIn: false, error: null })
  })

  it("keeps the technical address of a profile without an account out of sight", async () => {
    await openMenu()

    expect(screen.queryByText(/local\.invalid/)).not.toBeInTheDocument()
  })

  it("leads to signing in, in the account settings, when the app has no account", async () => {
    const user = await openMenu()

    expect(screen.queryByRole("menuitem", { name: "Log out" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("menuitem", { name: "Sign in" }))
    expect(openSettings).toHaveBeenCalledWith("account")
  })

  it("logs out of the account as before when one is signed in", async () => {
    state.bridge = { signedIn: true }
    state.email = "grace@example.com"
    const user = await openMenu()

    expect(screen.getAllByText("grace@example.com").length).toBeGreaterThan(0)
    await user.click(screen.getByRole("menuitem", { name: "Log out" }))
    expect(state.logout).toHaveBeenCalled()
  })

  it("reads the account of the moment when the menu opens: a session that ended online since the launch offers Sign in", async () => {
    // Connecté au lancement, la session a été fermée en ligne depuis : la coque a détaché le compte.
    state.bridge = { signedIn: true, account: vi.fn().mockResolvedValue({ signedIn: false, email: "" }) }
    state.email = "grace@example.com"
    await openMenu()

    expect(await screen.findByRole("menuitem", { name: "Sign in" })).toBeInTheDocument()
    expect(screen.queryByRole("menuitem", { name: "Log out" })).not.toBeInTheDocument()
  })

  it("takes an older shell, which always had an account, as signed in", async () => {
    state.bridge = {}
    state.email = "grace@example.com"
    await openMenu()

    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeInTheDocument()
  })

  it("offers neither Sign in nor Log out while online accounts are off, with or without an account", async () => {
    state.accounts = false
    for (const signedIn of [false, true]) {
      state.bridge = { signedIn }
      state.email = signedIn ? "grace@example.com" : "local-1f0c@local.invalid"
      const user = userEvent.setup()
      const view = render(<SidebarProvider><NavUser /></SidebarProvider>)
      await user.click(screen.getByRole("button", { name: /Grace Hopper/ }))

      expect(screen.getByRole("menuitem", { name: "Settings" })).toBeInTheDocument()
      expect(screen.queryByRole("menuitem", { name: "Sign in" })).not.toBeInTheDocument()
      expect(screen.queryByRole("menuitem", { name: "Log out" })).not.toBeInTheDocument()
      view.unmount()
    }
  })
})
