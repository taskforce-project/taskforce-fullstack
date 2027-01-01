import { fireEvent, screen, within } from "@testing-library/react"

/** Dans un essai : ouvre un repli (`Fold`) par son titre, comme un clic le fait dans un navigateur, et rend son `<details>`. */
export function unfold(title: string | RegExp, at = 0, root: HTMLElement = document.body): HTMLDetailsElement {
  const summary = within(root).getAllByText(title).map((e) => e.closest("summary")).filter((e) => e !== null)[at]
  const fold = summary?.closest("details")
  if (!fold) throw new Error(`No fold named ${String(title)}: ${screen.getAllByText(title).length} texts`)
  fold.open = true
  fireEvent(fold, new Event("toggle"))
  return fold
}
