/**
 * Ce que le formulaire du profil envoie (Settings, Profile) : les seuls champs changés.
 *
 * Un prénom ou un nom changé ne peut pas être vide : Keycloak n'ouvre pas la session d'un compte sans l'un d'eux, et le
 * serveur le refuse aussi (`PATCH /api/users/me`). Un nom qui manquait déjà et que la personne n'a pas touché n'est pas
 * envoyé : un compte préparé ailleurs, ou celui de l'app desktop, peut ne pas en avoir.
 */
import { CONSTANTS_EN } from "@/lib/constants_en";
import type { UpdateUserPayload } from "@/lib/api/user-service";

const FIELDS = ["firstName", "lastName", "displayName", "avatarUrl"] as const;

type ProfileField = (typeof FIELDS)[number];

/** Les champs du formulaire. */
export type ProfileForm = Record<ProfileField, string>;

/** Ce que le compte a enregistré : un champ peut y manquer. */
export type SavedProfile = Partial<Record<ProfileField, string | null>>;

export type ProfileChanges = { changes: UpdateUserPayload } | { refused: string };

export function profileChanges(form: ProfileForm, saved: SavedProfile | null | undefined): ProfileChanges {
  const changes: UpdateUserPayload = {};
  for (const field of FIELDS) {
    const value = form[field] ?? "";
    if (value !== (saved?.[field] ?? "")) changes[field] = value;
  }
  if (changes.firstName?.trim() === "") return { refused: CONSTANTS_EN.auth.errors.firstNameRequired };
  if (changes.lastName?.trim() === "") return { refused: CONSTANTS_EN.auth.errors.lastNameRequired };
  return { changes };
}
