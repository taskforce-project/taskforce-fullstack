import { describe, it, expect } from "vitest";

import { profileChanges } from "./profile-changes";

const saved = { firstName: "Ada", lastName: "Lovelace", displayName: "Ada Lovelace", avatarUrl: null };
const form = { firstName: "Ada", lastName: "Lovelace", displayName: "Ada Lovelace", avatarUrl: "" };

describe("profileChanges", () => {
  it("n'envoie que ce qui a changé", () => {
    expect(profileChanges({ ...form, displayName: "Ada L." }, saved)).toEqual({ changes: { displayName: "Ada L." } });
    expect(profileChanges(form, saved)).toEqual({ changes: {} });
  });

  it.each([
    ["firstName", "", "First name is required"],
    ["firstName", "   ", "First name is required"],
    ["lastName", "", "Last name is required"],
    ["lastName", " \t", "Last name is required"],
  ] as const)("refuse un %s vidé (« %s ») et dit lequel", (field, value, refused) => {
    expect(profileChanges({ ...form, [field]: value }, saved)).toEqual({ refused });
  });

  it("n'envoie pas un nom qui manquait déjà et que la personne n'a pas touché", () => {
    const withoutNames = { firstName: null, lastName: null, displayName: "ada", avatarUrl: null };

    expect(profileChanges({ ...form, firstName: "", lastName: "", displayName: "Ada" }, withoutNames)).toEqual({
      changes: { displayName: "Ada" },
    });
  });

  it("envoie un nom tapé là où il n'y en avait pas", () => {
    const withoutNames = { firstName: null, lastName: null, displayName: "ada", avatarUrl: null };

    expect(profileChanges({ ...form, displayName: "ada" }, withoutNames)).toEqual({
      changes: { firstName: "Ada", lastName: "Lovelace" },
    });
  });

  it("garde l'avatar retiré comme un champ changé", () => {
    expect(profileChanges(form, { ...saved, avatarUrl: "https://example.test/a.png" })).toEqual({
      changes: { avatarUrl: "" },
    });
  });

  it("compte tout ce qui est rempli quand le compte n'est pas encore lu", () => {
    expect(profileChanges({ ...form, avatarUrl: "" }, null)).toEqual({
      changes: { firstName: "Ada", lastName: "Lovelace", displayName: "Ada Lovelace" },
    });
  });
});
