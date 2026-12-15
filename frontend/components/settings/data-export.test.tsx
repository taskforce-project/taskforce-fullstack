import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

const { toast, exportMyData } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  exportMyData: vi.fn(),
}))
vi.mock("sonner", () => ({ toast }))
vi.mock("@/lib/api/gdpr-service", () => ({ exportMyData }))

import { DataExport } from "./data-export"

/** L'export de ses données (RGPD, art. 20) : un fichier, tout de suite. */
describe("DataExport", () => {
  const saved = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:export")
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved(this.download)
    })
  })

  it("saves the person's data in a JSON file", async () => {
    exportMyData.mockResolvedValue({ profile: { email: "ada@example.com" } })
    render(<DataExport description="Your profile." />)

    expect(screen.getByText("Your profile.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Export my data" }))

    await waitFor(() => expect(saved).toHaveBeenCalledWith("taskforce-my-data.json"))
    const file = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob
    expect(JSON.parse(await file.text())).toEqual({ profile: { email: "ada@example.com" } })
    expect(toast.success).toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "Export my data" })).toBeEnabled()
  })

  it("says where to ask when it fails, and can be tried again", async () => {
    exportMyData.mockRejectedValue(new Error("down"))
    render(<DataExport description="Your profile." />)

    await userEvent.click(screen.getByRole("button", { name: "Export my data" }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("contact@taskforce-project.fr")))
    expect(saved).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "Export my data" })).toBeEnabled()
  })
})
