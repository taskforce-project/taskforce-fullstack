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
    render(await BillingReturnPage({ params: Promise.resolve({ outcome: "done" }) }))
    expect(screen.getByRole("heading", { name: "Thank you" })).toBeInTheDocument()
    await expect(BillingReturnPage({ params: Promise.resolve({ outcome: "paid" }) })).rejects.toThrow("NEXT_NOT_FOUND")
  })
})
