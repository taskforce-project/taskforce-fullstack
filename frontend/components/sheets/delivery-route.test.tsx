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

  it("des fichiers que le runner n'a pas pu compter : la carte le dit sur sa ligne, et où les voir avant de pousser", () => {
    const uncounted = "TaskForce couldn't count the files of this pull request: check them in the mission's changes before pushing.";
    const { container } = render(<DeliveryRoute delivery={delivery({ files: null, filesUnknown: true })} />);
    expect(pills(container)).toEqual(["tf/web-12main", "acme/web, private", "2 commits"]);
    expect(screen.getByText(uncounted)).not.toHaveAttribute("aria-hidden");
    // Un nombre dit l'emporte : la ligne ne se montre pas à côté.
    render(<DeliveryRoute delivery={delivery({ files: 3, filesUnknown: true })} />);
    expect(screen.getAllByText(uncounted)).toHaveLength(1);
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

  it.each([
    ["la branche", { branch: "tf/web\u202E-12" }, "tf/webU+202E-12main", "from tf/web[U+202E]-12 into main on acme/web"],
    ["la base", { base: "ma\u200Bin" }, "tf/web-12maU+200Bin", "from tf/web-12 into ma[U+200B]in on acme/web"],
    ["la base, sans branche", { branch: null, base: "ma\u200Bin" }, "into maU+200Bin", "into ma[U+200B]in on acme/web"],
    ["le dépôt", { repo: "acme/\u2066web" }, "acme/U+2066web, private", "into main on acme/[U+2066]web"],
  ])("un caractère qui ne se voit pas, dans %s, se montre par son code, à l'œil comme à la voix", (_, names, pill, said) => {
    const { container } = render(<DeliveryRoute delivery={delivery(names)} />);
    expect(pills(container)).toContain(pill);
    expect(container.querySelector(".sr-only")).toHaveTextContent(said);
    expect(container.textContent).not.toMatch(/\p{Cf}/u);
  });

  it("un nom se lit de gauche à droite, quelles que soient ses lettres", () => {
    const { container } = render(<DeliveryRoute delivery={delivery()} />);
    const names = Array.from(container.querySelectorAll("[data-slot='delivery-route'] [dir='ltr']"));
    expect(names).toHaveLength(2);
    for (const name of names) expect(name).toHaveClass("[unicode-bidi:bidi-override]");
  });

  it("un nom long passe à la ligne, entier : rien n'est coupé par des points", () => {
    const branch = "tf/web-12-a-very-long-branch-name-that-no-column-can-hold-on-one-line";
    render(<DeliveryRoute delivery={delivery({ branch })} />);
    const name = screen.getByText(new RegExp(branch), { selector: "[data-slot='delivery-route'] span" });
    expect(name).toHaveClass("wrap-anywhere");
    expect(name.className).not.toContain("truncate");
  });
});
