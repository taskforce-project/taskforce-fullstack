import { createRef } from "react"
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { SettingsBlock } from "./settings-block"

describe("SettingsBlock", () => {
  it("names itself, says what it is for, and folds the longer help", () => {
    render(<SettingsBlock title="Webhooks" description="Send the workspace's events." help={<p>One address per event.</p>}>content</SettingsBlock>)
    expect(screen.getByRole("heading", { level: 3, name: "Webhooks" })).toBeInTheDocument()
    expect(screen.getByText("Send the workspace's events.")).toBeInTheDocument()
    expect(screen.getByText("One address per event.").closest("details")).not.toHaveAttribute("open")
  })

  it("has no heading when the page already says it", () => {
    render(<SettingsBlock>content</SettingsBlock>)
    expect(screen.queryByRole("heading")).toBeNull()
    expect(screen.getByText("content")).toBeInTheDocument()
  })

  it("lets a link bring the focus to its title", () => {
    const section = createRef<HTMLElement>(), heading = createRef<HTMLHeadingElement>()
    render(<SettingsBlock title="Plan" target={{ section, heading }}>content</SettingsBlock>)
    heading.current?.focus()
    expect(screen.getByRole("heading", { name: "Plan" })).toHaveFocus()
    expect(section.current).toContainElement(heading.current)
  })
})
