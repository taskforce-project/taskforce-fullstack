import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { WebhooksPanel } from "./webhooks-panel"
import type { Webhook } from "@/lib/api/integration-service"
import { useIntegrationStore } from "@/lib/store/integration-store"

const WEBHOOK: Webhook = {
  id: 3, url: "https://example.test/hook", eventTypes: [], active: true, lastFiredAt: null, lastStatus: null,
  createdAt: "2026-12-01T09:00:00",
}

describe("WebhooksPanel", () => {
  const initial = useIntegrationStore.getState()

  afterEach(() => {
    cleanup()
    useIntegrationStore.setState(initial, true)
  })

  it("gives the focus back to New signing secret once its question closes, without a new secret", async () => {
    const rotateWebhookSecret = vi.fn()
    useIntegrationStore.setState({
      webhooks: [WEBHOOK], fetchWebhooks: vi.fn().mockResolvedValue(undefined), rotateWebhookSecret,
    } as never)
    const user = userEvent.setup()
    render(<WebhooksPanel slug="acme" />)
    const rotate = await screen.findByRole("button", { name: "New signing secret" })

    await user.click(rotate)
    await screen.findByRole("alertdialog", { name: "Make a new signing secret?" })
    await user.keyboard("{Escape}")

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull())
    await waitFor(() => expect(rotate).toHaveFocus())
    expect(rotateWebhookSecret).not.toHaveBeenCalled()
  })
})
