import { describe, expect, it } from "vitest";

import { cn } from "@/lib/utils";

/** Les jetons de l'app que tailwind-merge ne connaît pas de lui-même : chacun remplace son semblable, et lui seul. */
describe("cn", () => {
  it("a named text size is not a text colour: both stay", () => {
    expect(cn("text-2xs", "text-muted-foreground")).toBe("text-2xs text-muted-foreground");
    expect(cn("text-foreground", "text-section")).toBe("text-foreground text-section");
  });

  it("a named text size replaces another size", () => {
    expect(cn("text-sm", "text-2xs")).toBe("text-2xs");
    expect(cn("text-title", "text-section")).toBe("text-section");
  });

  it("a page's height replaces the height of a control, and a named shadow another shadow", () => {
    expect(cn("h-control", "h-7")).toBe("h-7");
    expect(cn("shadow-card", "shadow-raised")).toBe("shadow-raised");
  });
});
