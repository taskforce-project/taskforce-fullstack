import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { listConversations } from "@/lib/api/ai-conversation-service"
import type { AiStatus } from "@/lib/api/ai-status-service"
import { THEMES, lowestContrast } from "@/lib/__tests__/contrast"
import { useAiStatusStore } from "@/lib/store/ai-status-store"
import { useCortexStore } from "@/lib/store/cortex-store"
import { useEvalStore } from "@/lib/store/eval-store"
import { useSettingsStore } from "@/lib/store/settings-store"
import { AgentChat } from "./agent-chat"

/** Le fil de Cortex dans l'app desktop, sans modèle joignable : la carte le dit, et mène aux réglages de l'IA. */
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme",
  useParams: () => ({ workspace: "acme" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
vi.mock("@/lib/desktop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/desktop")>()),
  IS_DESKTOP: true,
}))
vi.mock("@/lib/api/ai-conversation-service", () => ({
  listConversations: vi.fn(), getConversation: vi.fn(), deleteConversation: vi.fn(), compactConversation: vi.fn(),
}))
vi.mock("@/lib/api/ai-status-service", () => ({ getAiStatus: vi.fn().mockResolvedValue(null) }))
vi.mock("@/lib/hooks/use-cortex-work", () => ({ useCortexWork: vi.fn() }))
vi.mock("./arrival", () => ({ Arrival: () => <p>arrival</p> }))

const noModel: AiStatus = {
  configured: true, chatAvailable: false, chatModel: null, fastModel: null, embeddingsAvailable: false,
  embeddingModel: null, contextWindow: null, fastContextWindow: null,
}

describe("AgentChat in the desktop app, without a model", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(listConversations).mockResolvedValue([])
    useEvalStore.setState({ bank: null, fetchBank: vi.fn().mockResolvedValue(null) })
    useAiStatusStore.setState({ status: noModel, fetchedAt: Date.now() })
    useCortexStore.setState({ workspace: "acme", turns: [], sentAt: null, conversationId: null })
    useSettingsStore.setState({ open: false, section: "profile" })
    Element.prototype.scrollTo = vi.fn()
  })

  it("writes « Set up AI » in a blue that reads on its card, in light and dark, and opens the AI settings", () => {
    render(<AgentChat layout="column" />)

    expect(screen.getByText("AI is not configured")).toBeInTheDocument()
    const setUp = screen.getByRole("button", { name: "Set up AI" })
    for (const theme of THEMES) {
      expect(lowestContrast(setUp, theme), theme).toBeGreaterThanOrEqual(4.5)
    }
    fireEvent.click(setUp)
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: "ai" })
  })
})
