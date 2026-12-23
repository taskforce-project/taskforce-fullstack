import { describe, expect, it } from "vitest"
import { act, render, waitFor } from "@testing-library/react"
import { toast } from "sonner"

import { Toaster } from "./sonner"
import { THEMES, tokenContrast } from "@/lib/__tests__/contrast"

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
})
