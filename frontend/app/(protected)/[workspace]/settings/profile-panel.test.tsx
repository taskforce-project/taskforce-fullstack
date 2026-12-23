import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CONSTANTS_EN } from "@/lib/constants_en";
import { useAvailabilityStore } from "@/lib/store/availability-store";
import { useSkillStore } from "@/lib/store/skill-store";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import type { Workspace } from "@/lib/api/workspace-service";

/**
 * Settings, Profile : le formulaire passe par `profileChanges` avant d'enregistrer. Un nom vidé est refusé sans rien
 * envoyer, et seul ce qui a changé part.
 */
const { mockUpdateProfile, mockRefreshUser, mockToast } = vi.hoisted(() => ({
  mockUpdateProfile: vi.fn(),
  mockRefreshUser: vi.fn(),
  mockToast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

const user = {
  id: "7",
  email: "ada@example.com",
  firstName: "Ada",
  lastName: "Lovelace",
  displayName: "Ada Lovelace",
  avatarUrl: "",
};

vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user, refreshUser: mockRefreshUser }) }));
vi.mock("@/lib/store/user-store", () => ({ useUserStore: () => ({ updateProfile: mockUpdateProfile }) }));
vi.mock("sonner", () => ({ toast: mockToast }));
vi.mock("@/components/profile/profile-overview", () => ({ ProfileOverview: () => null }));

import { SettingsPanels } from "./page";

describe("Settings, Profile: the names", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["First name", CONSTANTS_EN.auth.errors.firstNameRequired],
    ["Last name", CONSTANTS_EN.auth.errors.lastNameRequired],
  ])("refuses an emptied %s and sends nothing", async (field, said) => {
    render(<SettingsPanels active="profile" />);

    await userEvent.clear(screen.getByPlaceholderText(field));
    await userEvent.click(screen.getByRole("button", { name: "Save profile" }));

    expect(mockToast.error).toHaveBeenCalledWith(said);
    expect(mockUpdateProfile).not.toHaveBeenCalled();
  });

  it("sends only the name that changed", async () => {
    render(<SettingsPanels active="profile" />);

    const firstName = screen.getByPlaceholderText("First name");
    await userEvent.clear(firstName);
    await userEvent.type(firstName, "Augusta");
    await userEvent.click(screen.getByRole("button", { name: "Save profile" }));

    expect(mockUpdateProfile).toHaveBeenCalledWith({ firstName: "Augusta" });
    expect(mockToast.success).toHaveBeenCalledWith("Profile updated");
  });
});

describe("Settings, Profile: with the keyboard and a screen reader", () => {
  it("names the button on the picture, which shows itself and its ring when it has the focus", () => {
    render(<SettingsPanels active="profile" />);

    const camera = screen.getByRole("button", { name: "Change profile picture" });
    // Le bouton reste invisible au repos : le focus du clavier le montre, comme le survol de la souris.
    expect(camera).toHaveClass("opacity-0", "focus-visible:opacity-100", "focus-visible:ring-2");
  });

  it("names each field by its label, not by the example it shows", () => {
    render(<SettingsPanels active="profile" />);

    // Le nom affiché montrait « Ada Lovelace » en exemple, que le lecteur d'écran prenait pour son nom ; l'adresse
    // n'en avait aucun.
    expect(screen.getByRole("textbox", { name: "First name" })).toHaveValue("Ada");
    expect(screen.getByRole("textbox", { name: "Last name" })).toHaveValue("Lovelace");
    expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue("Ada Lovelace");
    expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("ada@example.com");
    expect(screen.getByRole("textbox", { name: "Profile picture URL" })).toHaveValue("");
  });

  it("titles Skills and Availability as the section's other cards, under its title", () => {
    const acme: Workspace = {
      id: 1, uuid: "w-1", name: "Acme", slug: "acme", description: null, logoUrl: null, activity: null, ownerId: 7,
      ownerName: "Ada Lovelace", memberCount: 1, createdAt: "2026-12-01T09:00:00", updatedAt: "2026-12-01T09:00:00",
    };
    useWorkspaceStore.setState({ activeWorkspace: acme });
    useSkillStore.setState({ profilesByUser: {}, fetchMemberSkills: vi.fn(() => new Promise<never>(() => {})) });
    useAvailabilityStore.setState({ leavesByUser: {}, fetchLeaves: vi.fn(() => new Promise<never>(() => {})) });
    render(<SettingsPanels active="profile" />);

    // Le titre de la section, « Profile », est un h2 de la fenêtre des réglages : ses cartes sont des h3.
    expect(screen.getByRole("heading", { level: 3, name: /^Skills/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: /^Availability/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
  });
});
