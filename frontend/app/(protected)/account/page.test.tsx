import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

// Les panneaux viennent de la page des réglages, énorme : leurs titres suffisent ici.
vi.mock("@/app/(protected)/[workspace]/settings/page", () => ({
  SECTIONS: [
    { key: "account", label: "Account" },
    { key: "security", label: "Security" },
  ],
  SettingsPanels: ({ active }: { active: string }) => <h3>{`${active} panel`}</h3>,
  AccountInfo: () => <h3>account info</h3>,
  AccountDeletion: () => <h3>account deletion</h3>,
}))

import AccountPage from "./page"

describe("the account page, the online service's only page", () => {
  it("keeps its headings in order: the page, then each section, then the blocks of the settings, the deletion last", () => {
    render(<AccountPage />)

    const headings = screen.getAllByRole("heading").map((heading) => `${heading.tagName} ${heading.textContent}`)
    expect(headings).toEqual([
      "H1 Your TaskForce account", "H2 Account", "H3 account info", "H2 Security", "H3 security panel", "H2 Your data",
      "H3 account deletion",
    ])
  })
})
