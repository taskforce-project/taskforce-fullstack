import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND")
  },
}))

import BillingReturnPage from "@/app/billing/[outcome]/page"
import { BillingReturn, isBillingOutcome } from "./billing-return"

describe("the pages Stripe sends the browser back to", () => {
  it("says the payment went through, and to go back to the app", () => {
    render(<BillingReturn outcome="done" />)

    expect(screen.getByRole("heading", { name: "Thank you, your payment went through" })).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveTextContent("Go back to TaskForce: your team plan appears there in a moment.")
  })

  it("says nothing was charged when the payment was cancelled, and that the portal's changes reach the app", () => {
    const { unmount } = render(<BillingReturn outcome="cancelled" />)
    expect(screen.getByRole("heading", { name: "The payment was cancelled" })).toBeInTheDocument()
    expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument()
    unmount()

    render(<BillingReturn outcome="back" />)
    expect(screen.getByRole("heading", { name: "Your subscription is up to date" })).toBeInTheDocument()
  })

  it("knows its three pages only", async () => {
    expect(["done", "cancelled", "back"].every(isBillingOutcome)).toBe(true)
    expect(isBillingOutcome("paid")).toBe(false)

    render(await BillingReturnPage({ params: Promise.resolve({ outcome: "done" }) }))
    expect(screen.getByRole("heading", { name: "Thank you, your payment went through" })).toBeInTheDocument()
    await expect(BillingReturnPage({ params: Promise.resolve({ outcome: "paid" }) })).rejects.toThrow("NEXT_NOT_FOUND")
  })
})
