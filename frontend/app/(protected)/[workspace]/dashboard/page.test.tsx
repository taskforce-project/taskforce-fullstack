import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({ useParams: () => ({ workspace: "acme" }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user: { displayName: "Ada" } }) }))
// Les colonnes, la grille et le dialogue d'ajout lisent leurs propres données : ils ne comptent pas ici.
vi.mock("@/components/dashboard/quick-columns", () => ({ QuickColumns: () => null }))
vi.mock("@/components/dashboard/dashboard-grid", () => ({ DashboardGrid: () => null }))
vi.mock("@/components/dashboard/add-card-dialog", () => ({ AddCardDialog: () => null }))

import DashboardPage from "./page"
import { useDashboardCardsStore } from "@/lib/store/dashboard-cards-store"
import { useProjectStore } from "@/lib/store/project-store"

/** Les titres de la page, dans l'ordre, avec leur niveau. */
const outline = () => screen.getAllByRole("heading").map((h) => `${h.tagName.toLowerCase()} ${h.textContent?.trim()}`)

/** Le tableau de bord, dans le volet : la fenêtre a son titre (h1), le volet le sien (h2). */
describe("DashboardPage", () => {
  beforeEach(() => {
    useProjectStore.setState({ projects: [], fetchProjects: vi.fn(async () => []) })
    useDashboardCardsStore.setState({ cards: [], isLoading: false, error: null, fetchCards: vi.fn(async () => undefined) })
  })

  it("titles Analytics beside the headline, under the pane's title", () => {
    render(<DashboardPage />)

    expect(outline()).toEqual(["h3 Pick up where you left off.", "h3 Analytics"])
  })
})
