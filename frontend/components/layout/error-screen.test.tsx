import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { ErrorScreen } from "./error-screen"

describe("ErrorScreen", () => {
  it("dit ce qui s'est passé sous un seul titre, avec ses actions", () => {
    render(<ErrorScreen code="404" title="Page not found" text="It has moved."><button type="button">Home</button></ErrorScreen>)

    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument()
    expect(screen.getByText("It has moved.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Home" })).toBeInTheDocument()
    expect(screen.getByText("404")).not.toHaveClass("text-ink-red")
    expect(screen.queryByText(/^ref:/)).not.toBeInTheDocument()
  })

  it("un échec de l'app se dit en rouge et donne sa référence", () => {
    render(<ErrorScreen code="500" failed title="Unexpected error" text="Try again." reference="abc12">{null}</ErrorScreen>)

    expect(screen.getByText("500")).toHaveClass("text-ink-red")
    expect(screen.getByText("ref: abc12")).toBeInTheDocument()
  })
})
