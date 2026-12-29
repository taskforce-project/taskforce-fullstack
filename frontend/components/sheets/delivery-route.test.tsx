import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DeliveryRoute } from "@/components/sheets/delivery-route";
import type { PullRequestDelivery } from "@/lib/api/delivery-service";

const commit = { sha: "b".repeat(40), message: "Fix the footer" };
const delivery = (overrides: Partial<PullRequestDelivery> = {}): PullRequestDelivery => ({
  title: "Fix the footer", body: "", head: "a".repeat(40), base: "main", repo: "acme/web", visibility: "private",
  branch: "tf/web-12", files: 3, commits: [commit, commit], ...overrides,
});

const pills = (container: HTMLElement) => {
  const row = container.querySelector("[data-slot='delivery-route']");
  return Array.from(row?.children ?? []).map((pill) => pill.textContent);
};

describe("DeliveryRoute : ce qui part, en pastilles", () => {
  it("montre la branche vers sa base, le dépôt et sa visibilité, les commits, les fichiers", () => {
    const { container } = render(<DeliveryRoute delivery={delivery()} />);
    expect(pills(container)).toEqual(["tf/web-12main", "acme/web, private", "2 commits", "3 files"]);
  });

  it("un lecteur d'écran lit la phrase entière, une fois : les pastilles se taisent", () => {
    const { container } = render(<DeliveryRoute delivery={delivery()} />);
    expect(screen.getByText("2 commits, 3 files, from tf/web-12 into main on acme/web, private")).toHaveClass("sr-only");
    expect(container.querySelector("[data-slot='delivery-route']")).toHaveAttribute("aria-hidden", "true");
  });

  it("ce que personne n'a dit ne s'affiche pas : ni nombre, ni branche", () => {
    const { container } = render(<DeliveryRoute delivery={delivery({ branch: null, files: null, commits: null })} />);
    expect(pills(container)).toEqual(["into main", "acme/web, private"]);
  });

  it("une pull request qui se demande seule dit combien de commits partent", () => {
    const { container } = render(<DeliveryRoute delivery={delivery({ commits: [] })} unshown={140} />);
    expect(pills(container)).toContain("140 commits");
  });

  it.each([["public", "acme/web, public", true], [null, "acme/web, visibility unknown", true], ["private", "acme/web, private", false]] as const)(
    "la visibilité « %s » se remarque quand le dépôt n'est pas privé", (visibility, text, warns) => {
      render(<DeliveryRoute delivery={delivery({ visibility })} />);
      const pill = screen.getByText(text).parentElement;
      expect(pill?.className.includes("bg-tint-yellow")).toBe(warns);
    });

  it("un nom long passe à la ligne, entier : rien n'est coupé par des points", () => {
    const branch = "tf/web-12-a-very-long-branch-name-that-no-column-can-hold-on-one-line";
    render(<DeliveryRoute delivery={delivery({ branch })} />);
    const name = screen.getByText(new RegExp(branch), { selector: "[data-slot='delivery-route'] span" });
    expect(name).toHaveClass("wrap-anywhere");
    expect(name.className).not.toContain("truncate");
  });
});
