import { describe, it, expect, vi } from "vitest"

import { getLicenseStatus } from "./license-service"
import { apiClient } from "./client"
import { DESKTOP_LICENSE_ROUTES } from "../config/api-routes"

vi.mock("./client", () => ({ apiClient: { get: vi.fn() } }))

describe("license-service", () => {
  it("GET /api/desktop/license, sans toast d'erreur, et renvoie data", async () => {
    const status = { state: "ACTIVE", plan: "GRANTED", organization: "Analytical Engines", role: "OWNER", seats: 5,
      expiresAt: "2027-01-06T10:00:00", endsAt: "2027-03-31T00:00:00", graceUntil: null, renewsAt: null, paymentFailed: false }
    vi.mocked(apiClient.get).mockResolvedValue({ data: { success: true, data: status } })

    await expect(getLicenseStatus()).resolves.toEqual(status)
    expect(apiClient.get).toHaveBeenCalledWith(DESKTOP_LICENSE_ROUTES.STATUS, { silentError: true })
  })
})
