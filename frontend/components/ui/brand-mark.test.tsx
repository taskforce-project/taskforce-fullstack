import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { BrandMark } from "./brand-mark"

describe("BrandMark", () => {
  it("sans nom, elle ne se lit pas : le mot TaskForce est à côté", () => {
    render(<BrandMark />)
    expect(screen.queryByRole("img")).not.toBeInTheDocument()
    expect(screen.getByRole("presentation")).toHaveClass("dark:invert")
  })

  it("seule, elle porte le nom ; sur la peinture, elle reste noire dans les deux thèmes", () => {
    render(<BrandMark alt="TaskForce" onPaint className="size-9" />)
    const mark = screen.getByRole("img", { name: "TaskForce" })
    expect(mark).not.toHaveClass("dark:invert")
    expect(mark.parentElement).toHaveClass("size-9")
  })
})
