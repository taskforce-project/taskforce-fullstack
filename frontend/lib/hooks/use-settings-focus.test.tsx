import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { useRef } from "react"

import { useSettingsStore } from "@/lib/store/settings-store"
import { useSettingsFocus } from "./use-settings-focus"

/** Une section de réglages dont la carte « plan » peut être visée ; `settled` dit si le reste de la section est lu. */
function Section({ settled }: Readonly<{ settled: boolean }>) {
  const card = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useSettingsFocus("plan", card, heading, settled)
  return (
    <>
      <input aria-label="Search settings" />
      <section ref={card} data-testid="plan">
        <h3 ref={heading} tabIndex={-1}>Plan</h3>
      </section>
    </>
  )
}

describe("useSettingsFocus", () => {
  const scrolled: Element[] = []

  beforeEach(() => {
    scrolled.length = 0
    // jsdom ne fait pas défiler : on retient ce qui l'aurait été.
    Element.prototype.scrollIntoView = vi.fn(function (this: Element, options?: boolean | ScrollIntoViewOptions) {
      expect(options).toEqual({ block: "nearest" })
      scrolled.push(this)
    })
    act(() => useSettingsStore.setState({ open: false, section: "profile", focus: null }))
  })
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it("gives the focus to the card's title and scrolls the card into view, once", () => {
    act(() => useSettingsStore.getState().openSettings("account", "plan"))

    const { getByRole, getByTestId, rerender } = render(<Section settled={false} />)

    expect(document.activeElement).toBe(getByRole("heading", { name: "Plan" }))
    expect(scrolled).toEqual([getByTestId("plan")])
    expect(useSettingsStore.getState().focus).toBeNull()
    // Le reste de la section lu, la carte défile de nouveau : ce qui est au-dessus a pu la pousser.
    rerender(<Section settled />)
    expect(scrolled).toHaveLength(2)
    // Puis plus rien : la carte reste où la personne la met.
    rerender(<Section settled={false} />)
    rerender(<Section settled />)
    expect(scrolled).toHaveLength(2)
  })

  it("leaves the focus and the scroll alone when the settings open on their own", () => {
    act(() => useSettingsStore.getState().openSettings("account"))

    const { rerender } = render(<Section settled={false} />)
    rerender(<Section settled />)

    expect(document.activeElement).toBe(document.body)
    expect(scrolled).toEqual([])
  })

  it("leaves another card alone", () => {
    act(() => useSettingsStore.getState().openSettings("account", "sessions"))

    render(<Section settled />)

    expect(scrolled).toEqual([])
    expect(useSettingsStore.getState().focus).toBe("sessions")
  })
})
