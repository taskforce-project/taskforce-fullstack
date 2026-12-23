import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND")
  },
}))

import BillingReturnPage from "@/app/billing/[outcome]/page"
import { BillingReturn } from "./billing-return"

describe("the pages Stripe sends the browser back to", () => {
  it("thanks, and says the plan reaches the app once Stripe confirms the payment, without saying it went through", () => {
    render(<BillingReturn outcome="done" />)

    expect(screen.getByRole("heading", { name: "Thank you" })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent(
      "Go back to TaskForce: your team plan appears there as soon as Stripe confirms the payment.")
    // La page s'ouvre avant le webhook, et à qui tape son adresse : elle n'affirme rien du paiement.
    expect(screen.getByRole("status")).not.toHaveTextContent(/went through|succeeded|is active/i)
  })

  it("says nothing was charged when the payment was cancelled, and that the portal's changes reach the app", () => {
    const { unmount } = render(<BillingReturn outcome="cancelled" />)
    expect(screen.getByRole("heading", { name: "The payment was cancelled" })).toBeInTheDocument()
    expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument()
    unmount()

    render(<BillingReturn outcome="back" />)
    // La page ne sait rien de ce qui a changé dans le portail : la personne vient peut-être de résilier.
    expect(screen.getByRole("heading", { name: "You're back from Stripe" })).toBeInTheDocument()
    expect(screen.getByRole("status")).not.toHaveTextContent(/up to date/i)
  })

  it("opens its three pages only", async () => {
    const none = Promise.resolve({})
    render(await BillingReturnPage({ params: Promise.resolve({ outcome: "done" }), searchParams: none }))
    expect(screen.getByRole("heading", { name: "Thank you" })).toBeInTheDocument()
    await expect(BillingReturnPage({ params: Promise.resolve({ outcome: "paid" }), searchParams: none }))
      .rejects.toThrow("NEXT_NOT_FOUND")
  })

  it("leads back to the app on its loopback address with a port and a key of the shell's, on each of its pages", async () => {
    const key = "k".repeat(42) + "_"
    const replaceState = vi.spyOn(window.history, "replaceState")
    window.history.pushState(null, "", `/billing/done?port=47822&key=${key}`)

    for (const outcome of ["done", "cancelled", "back"]) {
      const { unmount } = render(await BillingReturnPage({
        params: Promise.resolve({ outcome }),
        searchParams: Promise.resolve({ port: "47822", key }),
      }))
      const link = screen.getByRole("link", { name: "Return to TaskForce" })
      expect(link).toHaveAttribute("href", `http://127.0.0.1:47822/billing/return?key=${key}`)
      expect(link).toHaveAttribute("rel", "noreferrer")
      // L'anneau du focus en pleine couleur, à distance du bouton, et non à moitié transparent comme celui des boutons.
      expect(link.className.split(" ")).toEqual(expect.arrayContaining(["focus-visible:ring-ring", "focus-visible:ring-offset-2"]))
      expect(link.className).not.toMatch(/focus-visible:ring-ring\/50/)
      // Le lien est hors de la zone annoncée : elle dit la page, pas le bouton.
      expect(screen.getByRole("status")).not.toContainElement(link)
      unmount()
    }
    // La clé quitte la barre d'adresse dès la lecture.
    expect(replaceState).toHaveBeenCalled()
    expect(window.location.search).toBe("")
    expect(window.location.pathname).toBe("/billing/done")
    replaceState.mockRestore()
  })

  it("keeps its text without a button when the way back is missing, or not the shell's", async () => {
    const key = "k".repeat(43)
    const cases: Record<string, string | string[] | undefined>[] = [
      {},
      { port: "47822" },
      { key },
      { port: "3000", key },
      { port: "47812", key },
      { port: "047822", key },
      { port: "47822", key: key.slice(1) },
      { port: "47822", key: key + "k" },
      { port: "47822", key: key.slice(1) + "/" },
      { port: "47822", key: [key, key] },
      { port: "47822@evil.example", key },
    ]
    for (const search of cases) {
      const { unmount } = render(await BillingReturnPage({
        params: Promise.resolve({ outcome: "done" }),
        searchParams: Promise.resolve(search),
      }))
      expect(screen.getByRole("heading", { name: "Thank you" })).toBeInTheDocument()
      expect(screen.queryByRole("link")).not.toBeInTheDocument()
      unmount()
    }
  })
})
