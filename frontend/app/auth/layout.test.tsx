import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

const auth = vi.hoisted(() => ({ isAuthenticated: false, isLoading: false }))
const nav = vi.hoisted(() => ({ pathname: "/auth/desktop" }))
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }))
vi.mock("next/image", () => ({ default: () => null }))
vi.mock("@/components/layout/app-footer", () => ({ AppFooter: () => null }))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => auth }))

import AuthLayout from "./layout"

const shown = () => render(<AuthLayout><p>The page</p></AuthLayout>)

/** La barre des pages /auth : la connexion, ou l'inscription sur la page de connexion, à qui n'est pas connecté. */
describe("AuthLayout", () => {
  beforeEach(() => {
    auth.isAuthenticated = false
    auth.isLoading = false
    nav.pathname = "/auth/desktop"
  })

  it("offers to sign in to a person who is not signed in, and to create an account on the sign-in page", () => {
    const { unmount } = shown()
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/auth/login")
    unmount()

    nav.pathname = "/auth/login"
    shown()
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/auth/register")
  })

  it("offers neither on the pages Stripe sends the browser back to: the plan shows in the app", () => {
    for (const page of ["/billing/done", "/billing/cancelled", "/billing/back"]) {
      nav.pathname = page
      const { unmount } = shown()
      expect(screen.getByText("The page")).toBeInTheDocument()
      expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull()
      expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull()
      unmount()
    }
  })

  it("offers neither to a person already signed in, nor while her session is being read", () => {
    auth.isAuthenticated = true
    const { unmount } = shown()
    expect(screen.getByText("The page")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull()
    unmount()

    auth.isAuthenticated = false
    auth.isLoading = true
    shown()
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull()
  })
})
