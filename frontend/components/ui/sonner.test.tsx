import { describe, expect, it } from "vitest"
import { act, render, waitFor } from "@testing-library/react"
import { toast } from "sonner"

import { Toaster, toastBottom } from "./sonner"
import { THEMES, tokenContrast } from "@/lib/__tests__/contrast"

/** Où se posent les toasts : jamais sur le champ de la conversation (fenêtre de 1700 x 1000). */
describe("toastBottom", () => {
  const view = { width: 1700, height: 1000 }

  it("stays at the edge without a field, or beside one", () => {
    expect(toastBottom(null, view)).toBe(24)
    expect(toastBottom({ top: 860, right: 900, bottom: 960, width: 600 }, view)).toBe(24)
    expect(toastBottom({ top: 0, right: 0, bottom: 0, width: 0 }, view)).toBe(24)
  })

  it("goes above a field that takes the bottom right", () => {
    expect(toastBottom({ top: 860, right: 1680, bottom: 960, width: 1300 }, view)).toBe(152)
  })

  it("stays at the edge under a field in the middle of the window", () => {
    expect(toastBottom({ top: 500, right: 1500, bottom: 600, width: 700 }, view)).toBe(24)
  })
})

/** Les toasts de couleur (`richColors`, comme l'app les monte) : un texte lisible sur leur fond, en clair et en sombre. */
describe("Toaster", () => {
  it("gives each kind of toast a background and a text of the theme that read together, in light and dark", async () => {
    render(<Toaster richColors />)
    act(() => {
      toast.success("Code sent")
    })

    const list = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-sonner-toaster]")
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    for (const kind of ["success", "info", "warning", "error"]) {
      const text = list.style.getPropertyValue(`--${kind}-text`)
      const background = list.style.getPropertyValue(`--${kind}-bg`)
      for (const theme of THEMES) {
        expect(tokenContrast(text, background, theme), `${kind}, ${theme}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("rises above the field of the conversation when a toast arrives", async () => {
    const field = document.createElement("div")
    field.dataset.slot = "composer"
    field.getBoundingClientRect = () => ({ top: window.innerHeight - 120, bottom: window.innerHeight - 20, right: window.innerWidth, width: 700 }) as DOMRect
    document.body.append(field)
    render(<Toaster />)
    act(() => {
      toast("Mission finished")
    })

    await waitFor(() => {
      const list = document.querySelector<HTMLElement>("[data-sonner-toaster]")
      expect(list?.style.getPropertyValue("--offset-bottom")).toBe("132px")
    })
    field.remove()
  })
})
