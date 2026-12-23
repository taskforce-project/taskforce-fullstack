import { beforeEach, describe, expect, it, vi } from "vitest"

import * as service from "../api/sources-service"
import { useSourcesStore } from "./sources-store"

vi.mock("../api/sources-service", () => ({
  addSource: vi.fn(),
  getSources: vi.fn(),
  removeSource: vi.fn(),
}))

vi.mock("../api/client", () => ({
  getErrorMessage: (err: unknown) => (err instanceof Error ? err.message : "Something went wrong"),
  getErrorStatus: (err: unknown) => (err as { status?: number }).status,
  getErrorCode: (err: unknown) => (err as { code?: string }).code,
}))

/** Une erreur de l'API telle que les fonctions du client la lisent : son statut, son code, sa raison. */
const failed = (message: string, status?: number, code?: string) => Object.assign(new Error(message), { status, code })

const LIST = {
  sources: [{ id: 1, url: "https://docs.spring.io/spring-boot/", note: null, addedBy: "Marie Martin", addedAt: "2026-12-06T09:00:00" }],
  canEdit: true,
  max: 100,
}

describe("useSourcesStore", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSourcesStore.setState({ sources: null, slug: null, loadFailed: false, saving: false, error: null, refusal: null })
  })

  it("reads the sources of a workspace", async () => {
    vi.mocked(service.getSources).mockResolvedValue(LIST)

    expect(await useSourcesStore.getState().fetchSources("acme")).toEqual(LIST)
    expect(useSourcesStore.getState()).toMatchObject({ sources: LIST, slug: "acme", loadFailed: false })
  })

  it("reading the same workspace again keeps its list on screen until the new one comes", async () => {
    useSourcesStore.setState({ sources: LIST, slug: "acme" })
    let shown: unknown = null
    vi.mocked(service.getSources).mockImplementation(async () => {
      shown = useSourcesStore.getState().sources
      return { ...LIST, sources: [] }
    })

    await useSourcesStore.getState().fetchSources("acme")

    expect(shown).toEqual(LIST)
    expect(useSourcesStore.getState().sources?.sources).toEqual([])
  })

  it("says when the sources couldn't be read, and forgets another workspace's", async () => {
    useSourcesStore.setState({ sources: LIST, slug: "other" })
    vi.mocked(service.getSources).mockRejectedValue(new Error("offline"))

    expect(await useSourcesStore.getState().fetchSources("acme")).toBeNull()
    expect(useSourcesStore.getState()).toMatchObject({ sources: null, slug: "acme", loadFailed: true, error: "offline" })
  })

  it("adds a source and keeps the list the server gives back", async () => {
    vi.mocked(service.addSource).mockResolvedValue(LIST)

    expect(await useSourcesStore.getState().addSource("acme", "https://docs.spring.io/spring-boot/", null)).toBe(true)
    expect(service.addSource).toHaveBeenCalledWith("acme", "https://docs.spring.io/spring-boot/", null)
    expect(useSourcesStore.getState()).toMatchObject({ sources: LIST, saving: false, error: null })
  })

  it("a refused source returns false, with the server's reason", async () => {
    vi.mocked(service.addSource).mockRejectedValue(new Error("This address isn't on the public web."))

    expect(await useSourcesStore.getState().addSource("acme", "http://localhost:3000/", null)).toBe(false)
    expect(useSourcesStore.getState()).toMatchObject({ saving: false, error: "This address isn't on the public web." })
  })

  it("keeps the server's refusal of an address, for under the field, and says when the name is read otherwise (R161 of #595, M2)", async () => {
    const add = () => useSourcesStore.getState().addSource("acme", "https://stra\u00dfe.de/", null)

    vi.mocked(service.addSource).mockRejectedValueOnce(failed("Two sites.", 400, "SITE_NAME_READ_OTHERWISE"))
    expect(await add()).toBe(false)
    expect(useSourcesStore.getState().refusal).toEqual({ reason: "Two sites.", readOtherwise: true })

    vi.mocked(service.addSource).mockRejectedValueOnce(failed("Not the public web.", 400, "BUSINESS_ERROR"))
    expect(await add()).toBe(false)
    expect(useSourcesStore.getState().refusal).toEqual({ reason: "Not the public web.", readOtherwise: false })

    // Une panne n'est pas un refus de l'adresse : elle se dit comme avant, et le refus d'avant s'efface.
    vi.mocked(service.addSource).mockRejectedValueOnce(failed("Server down.", 503))
    expect(await add()).toBe(false)
    expect(useSourcesStore.getState()).toMatchObject({ refusal: null, error: "Server down." })
    vi.mocked(service.addSource).mockRejectedValueOnce(failed("Two sites.", 400, "SITE_NAME_READ_OTHERWISE"))
    await add()
    vi.mocked(service.addSource).mockResolvedValueOnce(LIST)
    expect(await add()).toBe(true)
    expect(useSourcesStore.getState().refusal).toBeNull()
  })

  it("removes a source, or says why it couldn't", async () => {
    vi.mocked(service.removeSource).mockResolvedValueOnce({ ...LIST, sources: [] })
    expect(await useSourcesStore.getState().removeSource("acme", 1)).toBe(true)
    expect(useSourcesStore.getState().sources?.sources).toEqual([])

    vi.mocked(service.removeSource).mockRejectedValueOnce(new Error("gone"))
    expect(await useSourcesStore.getState().removeSource("acme", 1)).toBe(false)
    expect(useSourcesStore.getState().error).toBe("gone")
  })
})
