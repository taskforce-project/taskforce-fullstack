import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"

import { AgentsPanel } from "./agents-panel"
import type { DeliveryProvider } from "@/lib/api/delivery-service"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { useWorkspaceStore } from "@/lib/store/workspace-store"

vi.mock("@/components/settings/local-runner-setup", () => ({ LocalRunnerSetup: () => <p>the runner</p> }))
vi.mock("@/components/settings/claude-code-mcp-setup", () => ({ ClaudeCodeMcpSetup: () => <p>the terminal</p> }))

const agent = (o: Partial<DeliveryProvider>): DeliveryProvider => ({
  key: "claude-code", displayName: "Claude Code", logoKey: "claude", available: true, models: [], ready: true, reason: null, ...o,
})
const card = (name: string) => within(screen.getByRole("heading", { name }).closest("li") as HTMLElement)
const fetchProviders = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  useWorkspaceStore.setState({ activeWorkspace: { slug: "acme" } as never })
})

describe("AgentsPanel", () => {
  it("says first whether each agent can work, then what it does, its needs folded", () => {
    useDeliveryStore.setState({ fetchProviders, providers: [
      agent({}),
      agent({ key: "github-copilot", displayName: "GitHub Copilot", ready: false, reason: "Connect GitHub first." }),
      agent({ key: "other", displayName: "Another agent", available: false, ready: false }),
    ] })
    render(<AgentsPanel />)

    expect(fetchProviders).toHaveBeenCalledWith("acme")
    expect(card("Claude Code").getByText("Ready")).toBeInTheDocument()
    expect(card("Claude Code").getByText("the runner")).toBeInTheDocument()
    expect(card("Claude Code").getByText("the terminal")).toBeInTheDocument()

    const copilot = card("GitHub Copilot")
    expect(copilot.getByText("To set up")).toBeInTheDocument()
    expect(copilot.getByText("Connect GitHub first.")).toBeInTheDocument()
    expect(copilot.getByText(/Needs a Copilot plan/).closest("details")).not.toHaveAttribute("open")

    expect(card("Another agent").getByText("Off")).toBeInTheDocument()
    expect(card("Another agent").getByText("Not enabled on this instance.")).toBeInTheDocument()
  })

  it("an agent the instance keeps off says what an administrator would do", () => {
    useDeliveryStore.setState({ fetchProviders, providers: [
      agent({ available: false, ready: false }), agent({ key: "github-copilot", displayName: "GitHub Copilot", available: false, ready: false }),
    ] })
    render(<AgentsPanel />)

    expect(card("Claude Code").getByText(/DELIVERY_LOCAL_RUNNER_ENABLED=true/)).toBeInTheDocument()
    expect(card("Claude Code").queryByText("the runner")).toBeNull()
    expect(card("GitHub Copilot").getByText(/GITHUB_CLIENT_ID/)).toBeInTheDocument()
  })

  it("says it is loading while no agent is known", () => {
    useDeliveryStore.setState({ fetchProviders, providers: [] })
    render(<AgentsPanel />)
    expect(screen.getByText("Loading agents…")).toBeInTheDocument()
  })
})
