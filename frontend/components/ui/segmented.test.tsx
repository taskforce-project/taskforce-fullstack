import { useState } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { ChoiceChip } from "./choice-chip"
import { Segmented } from "./segmented"

const OPTIONS = [{ value: "all", label: "All", count: 4 }, { value: "on", label: "Connected" }, { value: "off", label: "Not connected" }] as const
type Value = (typeof OPTIONS)[number]["value"]

function Picker({ start }: Readonly<{ start: Value }>) {
  const [value, setValue] = useState<Value>(start)
  return <Segmented label="Show" options={OPTIONS} value={value} onChange={setValue} />
}

describe("Segmented", () => {
  it("shows every choice, says which one is on, and takes a click", () => {
    render(<Picker start="all" />)
    expect(screen.getByRole("radiogroup", { name: "Show" })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "All 4" })).toBeChecked()
    fireEvent.click(screen.getByRole("radio", { name: "Connected" }))
    expect(screen.getByRole("radio", { name: "Connected" })).toBeChecked()
    expect(screen.getByRole("radio", { name: "All 4" })).not.toBeChecked()
  })

  it("is one stop of the keyboard, where the arrows choose, round and round", () => {
    render(<Picker start="all" />)
    expect(screen.getAllByRole("radio").map((radio) => radio.tabIndex)).toEqual([0, -1, -1])
    fireEvent.keyDown(screen.getByRole("radio", { name: "All 4" }), { key: "ArrowLeft" })
    expect(screen.getByRole("radio", { name: "Not connected" })).toBeChecked()
    expect(screen.getByRole("radio", { name: "Not connected" })).toHaveFocus()
    fireEvent.keyDown(screen.getByRole("radio", { name: "Not connected" }), { key: "ArrowRight" })
    expect(screen.getByRole("radio", { name: "All 4" })).toBeChecked()
    fireEvent.keyDown(screen.getByRole("radio", { name: "All 4" }), { key: "a" })
    expect(screen.getByRole("radio", { name: "All 4" })).toBeChecked()
  })

  it("names an icon with its word", () => {
    render(<Segmented label="View" size="sm" value="list" onChange={() => undefined} options={[{ value: "list", label: "List view", icon: <svg /> }]} />)
    expect(screen.getByRole("radio", { name: "List view" })).toHaveAttribute("title", "List view")
  })
})

describe("ChoiceChip", () => {
  it("says whether it is on, and how many it holds", () => {
    const { rerender } = render(<ChoiceChip pressed={false} count={12}>Design</ChoiceChip>)
    expect(screen.getByRole("button", { name: "Design 12" })).toHaveAttribute("aria-pressed", "false")
    rerender(<ChoiceChip pressed>Design</ChoiceChip>)
    expect(screen.getByRole("button", { name: "Design" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("button", { name: "Design" })).toHaveClass("ring-primary")
  })
})
