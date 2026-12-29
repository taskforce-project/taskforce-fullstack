import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"

import { Conversation } from "./conversation"
import { useCortexStore } from "@/lib/store/cortex-store"

vi.mock("@/components/agent/agent-chat", () => ({ AgentChat: ({ layout }: { layout: string }) => <div data-testid="chat">{layout}</div> }))
vi.mock("@/components/agent/composer", () => ({ Composer: ({ variant }: { variant: string }) => <div data-testid="composer">{variant}</div> }))

/** La colonne de la conversation : au milieu de la hauteur tant que rien n'est dit, le compositeur en bas ensuite. */
describe("Conversation", () => {
  const before = useCortexStore.getState()
  beforeEach(() => useCortexStore.setState({ turns: [], conversationId: null, sentAt: null }))
  afterEach(() => useCortexStore.setState(before, true))

  const space = (container: HTMLElement) => container.querySelector("[data-slot=arrival-space]")

  it("holds the thread, then the composer, and stands in the middle while nothing is said", () => {
    const { container } = render(<Conversation />)
    const chat = screen.getByTestId("chat")
    expect(chat).toHaveTextContent("column")
    expect(chat.compareDocumentPosition(screen.getByTestId("composer")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(space(container)).toHaveAttribute("data-open")
    // Un espace, rien de plus : un lecteur d'écran ne le rencontre pas.
    expect(space(container)).toHaveAttribute("aria-hidden", "true")
  })

  it("sends the composer down with the first message, without a glide under reduced motion", () => {
    const { container } = render(<Conversation />)
    act(() => useCortexStore.setState({ sentAt: 1 }))
    expect(space(container)).not.toHaveAttribute("data-open")
    expect(space(container)).toHaveClass("h-0", "motion-reduce:transition-none")
  })

  it("an opened conversation has its composer at the bottom, even before its first turn", () => {
    useCortexStore.setState({ conversationId: 12 })
    const { container } = render(<Conversation />)
    expect(space(container)).not.toHaveAttribute("data-open")
  })
})
