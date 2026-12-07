import { beforeEach, describe, expect, it, vi } from "vitest"

import { apiClient } from "./client"
import { addSource, getSources, removeSource } from "./sources-service"

vi.mock("./client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

const envelope = <T>(payload: T) => ({ data: { success: true, message: "ok", data: payload } })
const LIST = {
  sources: [{ id: 1, url: "https://docs.spring.io/spring-boot/", note: "The framework we use", addedBy: "Marie Martin",
    addedAt: "2026-12-06T09:00:00" }],
  canEdit: true,
  max: 100,
}

describe("sources-service", () => {
  beforeEach(() => vi.clearAllMocks())

  it("reads the workspace's sources, quietly", async () => {
    vi.mocked(apiClient.get).mockResolvedValue(envelope(LIST))

    expect(await getSources("acme")).toEqual(LIST)
    expect(apiClient.get).toHaveBeenCalledWith("/api/workspaces/acme/sources", { silentError: true })
  })

  it("adds a source with its note, and gets the list back", async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope(LIST))

    expect(await addSource("acme", "https://docs.spring.io/spring-boot/", "The framework we use")).toEqual(LIST)
    expect(apiClient.post).toHaveBeenCalledWith("/api/workspaces/acme/sources",
      { url: "https://docs.spring.io/spring-boot/", note: "The framework we use" })
  })

  it("removes a source by its id, and gets the list back", async () => {
    vi.mocked(apiClient.delete).mockResolvedValue(envelope({ ...LIST, sources: [] }))

    expect((await removeSource("acme", 1)).sources).toEqual([])
    expect(apiClient.delete).toHaveBeenCalledWith("/api/workspaces/acme/sources/1")
  })
})
