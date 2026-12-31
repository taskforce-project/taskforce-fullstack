"use client"

import { useState, useEffect, useId, useRef } from "react"
import { useSearchParams, useRouter, useParams } from "next/navigation"
import {
  User, Bell, Mail, Zap, Globe, Key, Palette, Webhook,
  Upload, Camera, Trash2, Shield, Loader2, RotateCcw,
  Activity, Gauge, Search, Bot, Sparkles, FlaskConical, Scale, HardDrive,
} from "lucide-react"
import { toast } from "sonner"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { serviceOf } from "@/lib/cortex/work-lines"
import { useTheme } from "next-themes"

import { Button, buttonVariants } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Zone } from "@/components/ui/zone"
import { UserAvatar } from "@/components/ui/user-avatar"
import { Separator } from "@/components/ui/separator"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useAuth } from "@/lib/contexts/auth-context"
import { useUserStore } from "@/lib/store/user-store"
import { profileChanges } from "@/lib/validation/profile-changes"
import { useWorkspaceStore } from "@/lib/store/workspace-store"
import { DeleteConfirmDialog } from "@/components/dialogs/delete-confirm-dialog"
import { useSettingsStore } from "@/lib/store/settings-store"
import { getAuditLogs, type AuditLogEntry } from "@/lib/api/workspace-service"
import { useIntegrationStore } from "@/lib/store/integration-store"
import { getGitHubRepos, getGitHubRepoIssues, syncGitHub, syncSlack, type GitHubRepo, type GitHubRepoIssue } from "@/lib/api/integration-service"
import { IntegrationsCatalog } from "@/components/integrations/integrations-catalog"
import { DisconnectConfirmDialog, DISCONNECT_CONSEQUENCES } from "@/components/integrations/disconnect-confirm-dialog"
import { WebhooksPanel } from "@/components/settings/webhooks-panel"
import { EventPicker } from "@/components/settings/event-picker"
import { AgentsPanel } from "@/components/settings/agents-panel"
import { RulesPanel } from "@/components/rules/rules-panel"
import { StoragePanel } from "@/components/storage/storage-panel"
import { DesktopAiPanel } from "@/components/settings/desktop-ai-panel"
import { EvalBankPanel } from "@/components/settings/eval-bank-panel"
import { InstanceAiPanel } from "@/components/settings/instance-ai-panel"
import { DesktopSessionsCard } from "@/components/settings/desktop-sessions-card"
import { DataExport } from "@/components/settings/data-export"
import { showUpdateState } from "@/components/desktop/desktop-update-toast"
import { DesktopOtherWork } from "@/components/desktop/desktop-other-work"
import { DesktopPlanCard } from "@/components/desktop/desktop-plan-card"
import { DesktopSignInPrompt } from "@/components/desktop/desktop-sign-in-prompt"
import { PasskeysCard } from "@/components/settings/passkeys-card"
import { BrandLogo } from "@/components/ui/brand-logo"
import { ProfileOverview } from "@/components/profile/profile-overview"
import { MemberSkillsCard } from "@/components/members/member-skills-card"
import { MemberAvailabilityCard } from "@/components/members/member-availability-card"
import { deleteMyAccount, deleteMyAccountImmediately, restoreMyAccount } from "@/lib/api/gdpr-service"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { getTwoFactorStatus, disableTwoFactor } from "@/lib/api/user-service"
import { TwoFactorSetupDialog } from "@/components/dialogs/two-factor-setup-dialog"
import { getAiUsage, type AiUsage } from "@/lib/api/ai-usage-service"
import {
  getNotificationPreferences,
  updateNotificationPreferences,
  type NotificationPreference,
  type NotificationEventKey,
} from "@/lib/api/notification-service"
import { apiClient, getErrorMessage } from "@/lib/api/client"
import { USER_ROUTES } from "@/lib/config/api-routes"
import { cn } from "@/lib/utils"
import { notifyProgress } from "@/lib/notify"
import { downloadWorkspaceBundle } from "@/lib/api/workspace-service"
import { ACCOUNT_ONLY } from "@/lib/account-only"
import { desktopBridge, IS_DESKTOP } from "@/lib/desktop"
import { desktopAccountsOn } from "@/lib/desktop-accounts"
import { TEAM_CONTACT } from "@/lib/desktop-billing"
import { useDesktopAccountStore } from "@/lib/store/desktop-account-store"
import { useSettingsFocus } from "@/lib/hooks/use-settings-focus"
import { parseServerDate } from "@/lib/utils/server-date"
import { BundleOrigin } from "@/components/transfer/bundle-origin"
import type { BundleFrom } from "@/lib/api/project-service"

export type SettingsSection =
  | "profile"
  | "account"
  | "appearance"
  | "notifications"
  | "security"
  | "workspace"
  | "usage"
  | "evals"
  | "ai"
  | "audit"
  | "integrations"
  | "agents"
  | "rules"
  | "storage"
  | "privacy"

interface SectionConfig {
  key: SettingsSection
  label: string
  icon: React.ReactNode
  group: string
}

const ALL_SECTIONS: SectionConfig[] = [
  { key: "profile",       label: "Profile",        icon: <User className="h-4 w-4" />,       group: "Personal" },
  { key: "account",       label: "Account",        icon: <Globe className="h-4 w-4" />,      group: "Personal" },
  { key: "appearance",    label: "Appearance",     icon: <Palette className="h-4 w-4" />,    group: "Personal" },
  { key: "notifications", label: "Notifications",  icon: <Bell className="h-4 w-4" />,       group: "Personal" },
  { key: "security",      label: "Security",       icon: <Key className="h-4 w-4" />,        group: "Personal" },
  { key: "workspace",     label: "General",        icon: <Globe className="h-4 w-4" />,      group: "Workspace" },
  { key: "usage",         label: "Cortex usage",   icon: <Gauge className="h-4 w-4" />,       group: "Workspace" },
  { key: "evals",         label: "Test bank",      icon: <FlaskConical className="h-4 w-4" />, group: "Workspace" },
  { key: "ai",            label: "AI",             icon: <Sparkles className="h-4 w-4" />,    group: "Workspace" },
  { key: "integrations",  label: "Integrations",   icon: <Webhook className="h-4 w-4" />,    group: "Workspace" },
  { key: "agents",        label: "Agents",         icon: <Bot className="h-4 w-4" />,        group: "Workspace" },
  // Les règles de l'entreprise par couches (R157) : le libellé vient des textes de l'interface.
  { key: "rules",         label: CONSTANTS_EN.rules.settingsLabelWorkspace, icon: <Scale className="h-4 w-4" />, group: "Workspace" },
  // Où TaskForce range ce qu'il écrit (R156).
  { key: "storage",       label: CONSTANTS_EN.storage.settingsLabel, icon: <HardDrive className="h-4 w-4" />, group: "Workspace" },
  { key: "audit",         label: "Audit log",      icon: <Activity className="h-4 w-4" />,    group: "Workspace" },
  { key: "privacy",       label: "Privacy & Data", icon: <Shield className="h-4 w-4" />,     group: "Personal" },
]

/**
 * App desktop : le mot de passe et la double authentification se règlent sur le compte en ligne (« Account »). « AI »
 * existe des deux côtés : l'app desktop y choisit son fournisseur sur l'ordinateur ; la webapp, où l'instance règle le
 * sien, y montre ce que sait faire chaque modèle servi et le modèle de Cortex choisi par la personne (R113).
 */
const DESKTOP_HIDDEN_SECTIONS: readonly SettingsSection[] = ["security"]

export const SECTIONS: SectionConfig[] = ALL_SECTIONS.filter((s) => !IS_DESKTOP || !DESKTOP_HIDDEN_SECTIONS.includes(s.key))

export const SECTION_GROUPS = [
  { label: "Personal",  keys: ["profile", "account", "appearance", "notifications", "security", "privacy"] as const },
  { label: "Workspace", keys: ["workspace", "ai", "usage", "evals", "integrations", "agents", "rules", "storage", "audit"] as const },
]

// SKILL_OPTIONS + SkillsTagInput retirés avec le faux champ « Skills » du Profil (TF-SETTINGS-FAKE) :
// le vrai éditeur de compétences vit sur la fiche membre (/members/{id}).

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/**
 * Un champ des réglages, son libellé à gauche. Avec `htmlFor`, le libellé est un vrai `<label>` de son champ : un
 * lecteur d'écran l'annonce par lui, et non par son exemple (`placeholder`), qui n'est pas un nom.
 */
function FormField({ label, hint, htmlFor, children }: Readonly<{ label: string; hint?: string; htmlFor?: string; children: React.ReactNode }>) {
  // Mobile : le label passe AU-DESSUS du champ (grid-cols-1) ; >= sm on repasse en 2 colonnes
  // 180px + champ. Sans ca le label fixe a 180px ecrasait le champ sur ecran etroit (« pas responsive »).
  return (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[180px_1fr] sm:items-start sm:gap-4">
      <div className="sm:pt-2">
        {htmlFor
          ? <label htmlFor={htmlFor} className="text-sm font-medium text-foreground">{label}</label>
          : <span className="text-sm font-medium text-foreground">{label}</span>}
        {hint && <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/**
 * Section de réglages « façon Claude » : plus de carte encadrée - juste un titre, une description et le
 * contenu directement, séparés par un filet discret entre sections (retour user : « pas de cards à
 * l'intérieur, juste le contenu direct à droite »). Le variant danger garde un titre rouge pour l'alerte. Une section
 * qu'un lien peut viser (cf. `useSettingsFocus`) donne la section et son titre : le titre peut alors prendre le focus.
 * Il garde la largeur de son texte : l'anneau du focus entoure le titre, et non toute la ligne comme un champ vide.
 */
function SectionCard({ title, description, children, danger = false, target }: Readonly<{
  title: string
  description?: string
  children: React.ReactNode
  danger?: boolean
  target?: { section: React.Ref<HTMLElement>; heading: React.Ref<HTMLHeadingElement> }
}>) {
  return (
    <section ref={target?.section} className={cn(
      "border-b border-border pb-6 last:border-b-0 last:pb-0"
    )}>
      <div className="mb-4">
        <h3
          ref={target?.heading}
          tabIndex={target ? -1 : undefined}
          className={cn(
            "text-sm font-semibold",
            danger ? "text-destructive" : "text-foreground",
            target && "w-fit rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
          )}
        >
          {title}
        </h3>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function StyledInput(props: Readonly<React.InputHTMLAttributes<HTMLInputElement>>) {
  return (
    <input
      {...props}
      className={cn(
        "h-control w-full rounded-md px-3 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/30 transition-all border border-input bg-field",
        props.readOnly && "bg-block-soft text-muted-foreground cursor-default",
        props.className
      )}
    />
  )
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

function ProfilePanel() {
  const { user, refreshUser } = useAuth()
  const { updateProfile } = useUserStore()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fieldId = useId()

  const [firstName, setFirstName] = useState(user?.firstName ?? "")
  const [lastName, setLastName]   = useState(user?.lastName ?? "")
  const [displayName, setDisplayName] = useState(user?.displayName ?? "")
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl ?? "")
  const [saving, setSaving] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)

  // Reset SUR CHANGEMENT D'IDENTITÉ uniquement (pas à chaque refresh du user) : sinon un refreshUser()
  // - par ex. après upload d'avatar - écraserait les champs nom en cours d'édition non sauvegardés.
  useEffect(() => {
    if (user) {
      setFirstName(user.firstName)
      setLastName(user.lastName)
      setDisplayName(user.displayName)
      setAvatarUrl(user.avatarUrl ?? "")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id])

  const hasCustomAvatar = Boolean(avatarUrl)

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 3 * 1024 * 1024) {
      toast.error("Image too large - max 3 MB")
      return
    }
    setUploadingAvatar(true)
    try {
      const formData = new FormData()
      formData.append("file", file)
      // `Content-Type: undefined` (et NON "multipart/form-data") : le client Axios a un défaut
      // `application/json` ; en le forçant à undefined, Axios détecte le FormData et pose lui-même
      // `multipart/form-data; boundary=…`. Sans le boundary, le back ne parse pas → upload cassé.
      const res = await apiClient.post<{ data: { avatarUrl: string } }>(USER_ROUTES.AVATAR, formData, {
        headers: { "Content-Type": undefined },
      })
      const newUrl = res.data.data.avatarUrl ?? ""
      setAvatarUrl(newUrl)
      // L'upload PERSISTE déjà l'avatar côté backend, mais sans resynchroniser le user global la nouvelle
      // photo ne se propageait NULLE PART (sidebar, nav-user, cartes membres) → « ça ne marche pas ».
      await refreshUser()
      toast.success("Avatar updated")
    } catch {
      toast.error("Couldn't upload the avatar")
    } finally {
      setUploadingAvatar(false)
      // reset input so the same file can be re-selected
      e.target.value = ""
    }
  }

  const handleSave = async () => {
    const result = profileChanges({ firstName, lastName, displayName, avatarUrl }, user)
    if ("refused" in result) {
      toast.error(result.refused)
      return
    }
    if (Object.keys(result.changes).length === 0) {
      toast.info("No changes to save")
      return
    }
    setSaving(true)
    try {
      await updateProfile(result.changes)
      await refreshUser()
      toast.success("Profile updated")
    } catch {
      toast.error("Failed to update profile")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Public profile" description="This information is visible to all workspace members.">
        <div className="flex flex-col gap-5">

          {/* ---- Avatar ---- */}
          <FormField label="Profile picture">
            <div className="flex items-center gap-4">
              {/* Avatar preview */}
              <div className="relative group shrink-0">
                <UserAvatar
                  email={user?.email}
                  name={displayName}
                  firstName={firstName}
                  lastName={lastName}
                  avatarUrl={avatarUrl || null}
                  className="h-14 w-14"
                  imageClassName="object-cover"
                />
                {/* L'appareil photo sur l'image, sous la souris et au clavier : le bouton a un nom, et le focus le montre
                    avec son anneau, comme le survol. */}
                <button
                  type="button"
                  aria-label={CONSTANTS_EN.settings.changePicture}
                  onClick={() => fileInputRef.current?.click()}
                  className="absolute inset-0 rounded-full flex items-center justify-center bg-black/50 opacity-0 outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background transition-opacity"
                >
                  <Camera className="h-4 w-4 text-white" aria-hidden="true" />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/gif,image/webp"
                  className="hidden"
                  onChange={handleFileChange}
                />
              </div>

              {/* Actions + URL input */}
              <div className="flex-1 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs gap-1.5"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingAvatar}
                  >
                    {uploadingAvatar
                      ? <><span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />Uploading…</>
                      : <><Upload className="h-3 w-3" />Upload image</>}
                  </Button>
                  {hasCustomAvatar && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs text-muted-foreground"
                      onClick={() => setAvatarUrl("")}
                    >
                      Remove
                    </Button>
                  )}
                </div>
                <StyledInput
                  aria-label={CONSTANTS_EN.settings.pictureUrl}
                  value={avatarUrl}
                  onChange={(e) => setAvatarUrl(e.target.value)}
                  placeholder="Or paste a URL…"
                />
                <p className="text-xs text-muted-foreground">JPG, PNG, GIF, WEBP - max 3 MB</p>
              </div>
            </div>
          </FormField>

          <Separator />

          <FormField label="First name" htmlFor={`${fieldId}-first`}>
            <StyledInput id={`${fieldId}-first`} value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="First name" />
          </FormField>
          <FormField label="Last name" htmlFor={`${fieldId}-last`}>
            <StyledInput id={`${fieldId}-last`} value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Last name" />
          </FormField>
          <FormField label="Display name" hint="Shown across Taskforce. Defaults to First + Last." htmlFor={`${fieldId}-display`}>
            <StyledInput id={`${fieldId}-display`} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={`${firstName} ${lastName}`.trim() || "Display name"} />
          </FormField>
          <FormField label="Email" hint={CONSTANTS_EN.accountPage.emailHint} htmlFor={`${fieldId}-email`}>
            <StyledInput id={`${fieldId}-email`} type="email" value={user?.email ?? ""} readOnly />
          </FormField>
          {/* Les champs « Role / Title » et « Skills » ont été RETIRÉS : ils n'étaient jamais chargés ni
              enregistrés (le payload de sauvegarde = firstName/lastName/displayName/avatarUrl), et le hint
              « Used for smart issue assignment » MENTAIT - le vrai éditeur de compétences (le seul lu par
              le smart-assign) vit sur la fiche d'un membre (/members/{id}). Cf. TF-SETTINGS-FAKE. */}
        </div>
      </SectionCard>
      <div className="flex justify-end">
        <Button size="sm" className="h-8 text-xs" onClick={handleSave} disabled={saving}>
          {saving ? "Saving…" : "Save profile"}
        </Button>
      </div>

      {/* Compétences & disponibilité - attributs de profil (utilisés par le Smart Assign). Rapatriés de
          l'ancienne section « Compétences » du menu : tout dans Profile (retour user « tout dans profil »). */}
      <Separator className="mt-2" />
      <CompetencesPanel />

      {/* Aperçu « Mon profil » (ex-page /profile, supprimée) : stats + heatmap + activité - tout dans le modal. */}
      <Separator className="mt-2" />
      <ProfileOverview />
    </div>
  )
}

/**
 * Compte dans l'app desktop. Il est facultatif (le CEO, 06/12/2026) : sans lui, l'app propose de se connecter, ce qui
 * relie un compte au travail de cet ordinateur ; avec lui, le compte vit en ligne (adresse, mot de passe, double
 * authentification, suppression) et l'app ne garde que la session de cet ordinateur. Le travail ouvert porte un nom, et
 * celui des autres personnes du poste se rouvre d'ici (R159, B1 de la PR 1).
 *
 * Comptes en ligne éteints (lib/desktop-accounts.ts) : ni connexion, ni compte en ligne, ni déconnexion. Le panneau dit
 * que l'app marche sans compte et où nous écrire, sans annoncer d'offre ; un travail relié à un compte montre son adresse,
 * et que rien ne part en ligne.
 */
function DesktopAccountPanel() {
  const { user, logout } = useAuth()
  const t = usePreferencesStore((s) => s.t.desktopAccount)
  const plan = usePreferencesStore((s) => s.t.desktopLicense)
  const account = useDesktopAccountStore((s) => s.account)
  const profiles = useDesktopAccountStore((s) => s.profiles)
  const load = useDesktopAccountStore((s) => s.load)
  const loadProfiles = useDesktopAccountStore((s) => s.loadProfiles)
  const planCard = useRef<HTMLElement>(null)
  const planTitle = useRef<HTMLHeadingElement>(null)
  // Le compte et les profils lus : les cartes au-dessus de l'offre ont leur taille, l'offre ne bouge plus.
  const [settled, setSettled] = useState(false)
  const online = desktopAccountsOn()
  // Le compte auquel le travail ouvert est relié, connecté ou non : comptes éteints, il se montre sans session.
  const linkedEmail = profiles?.current?.email || (account?.signedIn ? account.email : "")
  const [contactBefore, contactAfter = ""] = t.accountsOff.split("{email}")
  const [linkedBefore, linkedAfter = ""] = t.linkedClosed.split("{email}")
  // Le travail d'avant illisible, avec l'adresse où écrire, une fois : après la liste des autres travaux quand il y en a
  // une, et « Other » quand un autre travail est listé, ou que le travail ouvert vient lui-même d'une version d'avant.
  const unreadable = profiles?.earlierUnreadable === true
  const listed = (profiles?.others.length ?? 0) > 0
  const [earlierBefore, earlierAfter = ""] = (listed || linkedEmail ? t.earlierOffOther : t.earlierOff).split("{email}")
  const earlierNote = !online && unreadable ? (
    <p className="text-sm text-muted-foreground">
      {earlierBefore}
      <a href={`mailto:${TEAM_CONTACT}`} className="select-text text-ink-blue underline">{TEAM_CONTACT}</a>
      {earlierAfter}
    </p>
  ) : null

  useEffect(() => {
    let current = true
    void Promise.allSettled([load(), loadProfiles()]).then(() => {
      if (current) setSettled(true)
    })
    return () => {
      current = false
    }
  }, [load, loadProfiles])
  // « See your plan », dans le bandeau de la licence, vise la carte de l'offre.
  useSettingsFocus("plan", planCard, planTitle, settled)

  // Comptes éteints, un autre travail ne se commence qu'au premier accueil : l'aide n'en parle pas.
  const workName = profiles?.current ? (
    <FormField label={t.workName} hint={online ? t.workNameHint : undefined}>
      <StyledInput aria-label={t.workName} value={profiles.current.name || t.unnamed} readOnly />
    </FormField>
  ) : null

  return (
    <div className="flex flex-col gap-4">
      {!online && account !== null && (
        <SectionCard title={t.thisComputer}>
          <div className="flex flex-col gap-5">
            {linkedEmail && (
              <p className="text-sm text-muted-foreground">
                {linkedBefore}
                {/* Lue, pas à remplir : l'adresse est du texte, qui se sélectionne. */}
                <span className="select-text break-all text-foreground">{linkedEmail}</span>
                {linkedAfter}
              </p>
            )}
            {workName}
            {!listed && earlierNote}
            {unreadable ? (
              <p className="text-sm text-muted-foreground">{t.accountsOffShort}</p>
            ) : (
              <p className="text-sm text-muted-foreground">
                {contactBefore}
                <a href={`mailto:${TEAM_CONTACT}`} className="select-text text-ink-blue underline">{TEAM_CONTACT}</a>
                {contactAfter}
              </p>
            )}
          </div>
        </SectionCard>
      )}
      {online && account?.signedIn === false && (
        <SectionCard title={t.title} description={t.withoutAccount}>
          <div className="flex flex-col gap-5">
            {workName}
            <DesktopSignInPrompt />
          </div>
        </SectionCard>
      )}
      {online && account?.signedIn === true && (
        <SectionCard title={t.infoTitle} description={t.infoDescription}>
          <div className="flex flex-col gap-5">
            <FormField label={t.email} hint={t.emailHint}>
              <StyledInput type="email" aria-label={t.email} value={account.email || user?.email || ""} readOnly />
            </FormField>
            {workName}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void desktopBridge()?.openAccountPage()}>
                {t.manageOnline}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void logout()}>
                {t.signOut}
              </Button>
            </div>
          </div>
        </SectionCard>
      )}
      {profiles && profiles.others.length > 0 && (
        <SectionCard title={t.otherWorkTitle} description={online ? t.otherWorkDescription : t.otherWorkDescriptionOff}>
          <div className="flex flex-col gap-5">
            <DesktopOtherWork others={profiles.others} />
            {earlierNote}
          </div>
        </SectionCard>
      )}
      {/* L'offre du poste : gratuite pour une personne seule, l'équipe sinon (le CEO, 06/12/2026). */}
      <SectionCard title={plan.title} description={online ? plan.description : plan.descriptionOff} target={{ section: planCard, heading: planTitle }}>
        <DesktopPlanCard />
      </SectionCard>
      <DesktopAppSection />
    </div>
  )
}

/**
 * L'app elle-même : ce que donnait le menu Aide avant que la fenêtre perde sa barre de menus (version, mises à jour,
 * journaux, documentation, signalement d'un problème).
 */
function DesktopAppSection() {
  const bridge = desktopBridge()
  const [checking, setChecking] = useState(false)
  // Version du Microsoft Store : le Store installe les mises à jour, l'app ne les cherche pas.
  const fromStore = bridge?.updates === "store"

  async function checkUpdates() {
    if (!bridge) return
    setChecking(true)
    const result = await bridge.checkForUpdates().catch(() => ({ status: "unavailable" as const }))
    setChecking(false)
    switch (result.status) {
      case "up-to-date":
        toast.success(`TaskForce ${result.version} is up to date`)
        break
      case "downloading":
      case "ready": {
        // Le toast de la mise à jour en montre l'avancement, puis le redémarrage (cf. DesktopUpdateToast).
        const state = await bridge.updater?.state().catch(() => null)
        if (state && state.status !== "idle") {
          showUpdateState(state, () => void bridge.updater?.install(), () => void checkUpdates())
        } else {
          toast.success(`TaskForce ${result.version} is downloading`, { description: "It installs when you quit TaskForce." })
        }
        break
      }
      case "development":
        toast.info("Updates are checked in the installed app.")
        break
      case "store":
        toast.info("Updates come from the Microsoft Store.")
        break
      default:
        toast.error("Couldn't check for updates. Check your connection and try again.")
    }
  }

  return (
    <SectionCard
      title="TaskForce Desktop"
      description={`Version ${bridge?.version ?? ""}. ${
        fromStore
          ? "Updates come from the Microsoft Store."
          : "Updates download by themselves and install when you quit TaskForce."
      }`}
    >
      <div className="flex flex-wrap gap-2">
        {!fromStore && (
          <Button size="sm" variant="outline" onClick={() => void checkUpdates()} disabled={checking}>
            {checking && <Loader2 className="size-3.5 animate-spin" />}
            Check for updates
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => void bridge?.openLogs?.()}>
          Open logs folder
        </Button>
        <Button size="sm" variant="ghost" asChild>
          <a href="https://docs.taskforce-project.fr" target="_blank" rel="noreferrer">Documentation</a>
        </Button>
        <Button size="sm" variant="ghost" asChild>
          <a href="https://github.com/taskforce-project/taskforce-fullstack/issues" target="_blank" rel="noreferrer">
            Report an issue
          </a>
        </Button>
      </div>
    </SectionCard>
  )
}

/** Le compte dans les réglages : son adresse, puis son effacement (la page du compte les montre à part). */
function AccountPanel() {
  return (
    <div className="flex flex-col gap-4">
      <AccountInfo />
      <AccountDeletion />
    </div>
  )
}

/** L'adresse du compte, qui ne change pas. */
export function AccountInfo() {
  const { user } = useAuth()
  const t = usePreferencesStore((s) => s.t.accountPage)

  return (
    <SectionCard title="Account info" description="Manage your login and account preferences.">
      <div className="flex flex-col gap-5">
        <FormField label="Email" hint={t.emailHint}>
          <StyledInput type="email" aria-label="Email" value={user?.email ?? ""} readOnly />
        </FormField>
      </div>
    </SectionCard>
  )
}

/** L'effacement du compte (RGPD art. 17), planifié ou immédiat. La page du compte le met en dernier, après l'export. */
export function AccountDeletion() {
  const { user, refreshUser, logout } = useAuth()
  // Au service en ligne, le compte seul : aucun espace à supprimer ni à transmettre avec lui.
  const t = usePreferencesStore((s) => s.t.accountPage)
  const [deleting, setDeleting] = useState(false)
  // Deux options d'effacement, au choix de l'utilisateur : planifier (grâce 30 j, récupérable) ou
  // supprimer immédiatement (irréversible). Le défaut sûr = planifier.
  const [mode, setMode] = useState<"schedule" | "immediate">("schedule")
  const [restoring, setRestoring] = useState(false)

  // Suppression de compte = droit à l'effacement RGPD (Art. 17) : vit ici, dans « Account »
  // (l'export des données, lui, est dans « Privacy & Data »). La confirmation (saisie de l'email,
  // façon GitHub) est portée par le DeleteConfirmDialog ci-dessous.
  //
  // On PLANIFIE (délai de grâce), on ne purge pas : le back renvoie la date de purge. On NE déconnecte
  // donc PAS - le compte reste actif et récupérable. On rafraîchit le profil pour que le bandeau de
  // restauration (piloté par `scheduledPurgeAt`) apparaisse aussitôt.
  const handleDelete = async () => {
    setDeleting(true)
    try {
      const scheduledPurgeAt = await deleteMyAccount()
      const when = parseServerDate(scheduledPurgeAt)
      const label = Number.isNaN(when.getTime())
        ? null
        : when.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })
      await refreshUser()
      toast.success(
        label
          ? `Deletion scheduled for ${label}. You can restore your account until then.`
          : "Deletion scheduled. You can restore your account during the grace period."
      )
    } catch {
      toast.error("Deletion failed. Try again or contact contact@taskforce-project.fr.")
    } finally {
      setDeleting(false)
    }
  }

  // Variante IMMÉDIATE (RGPD Art. 17, choix explicite) : purge maintenant, puis on déconnecte
  // (le compte n'existe plus). Pas de délai de grâce, aucune restauration possible.
  const handleDeleteImmediate = async () => {
    setDeleting(true)
    try {
      await deleteMyAccountImmediately()
      toast.success("Your account has been permanently deleted.")
      await logout() // efface la session + redirige vers /auth/login
    } catch {
      toast.error("Deletion failed. Try again or contact contact@taskforce-project.fr.")
      setDeleting(false)
    }
  }

  const immediate = mode === "immediate"

  // Compte déjà planifié pour suppression : on montre l'état + « Restore » (pas les options de
  // suppression). `scheduledPurgeAt` est posé par le droit à l'effacement (délai de grâce).
  const purgeAt = user?.scheduledPurgeAt
  const scheduled = Boolean(purgeAt)
  const purgeLabel = (() => {
    if (!purgeAt) return null
    const d = parseServerDate(purgeAt)
    return Number.isNaN(d.getTime())
      ? null
      : d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })
  })()

  const handleRestore = async () => {
    setRestoring(true)
    try {
      await restoreMyAccount()
      await refreshUser()
      toast.success("Account restored. Welcome back.")
    } catch {
      toast.error("Could not restore your account. Try again or contact contact@taskforce-project.fr.")
      setRestoring(false)
    }
  }

  return (
    <Zone
      variant="danger"
      title={scheduled ? "Account deletion scheduled" : "Delete account"}
      description={
        scheduled
          ? "Your account is scheduled for deletion. You can restore it during the grace period."
          : "Choose how to delete your account: schedule with a 30-day grace period, or delete immediately."
      }
    >
      {scheduled ? (
        <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            Scheduled for deletion
            {purgeLabel ? <> on <span className="font-medium text-foreground">{purgeLabel}</span></> : null}.{" "}
            {ACCOUNT_ONLY ? t.restoreBefore : "Restore it before then to keep your workspaces and access."}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={handleRestore}
            disabled={restoring}
            className="h-8 shrink-0 gap-2 text-xs"
          >
            {restoring ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RotateCcw className="size-3.5" aria-hidden />}
            Restore account
          </Button>
        </div>
      ) : (
      <div className="flex flex-col gap-4">
        <RadioGroup
          value={mode}
          onValueChange={(v) => setMode(v === "immediate" ? "immediate" : "schedule")}
          className="flex flex-col gap-2"
        >
          <label
            htmlFor="del-schedule"
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md bg-block-soft p-3 transition-colors",
              mode === "schedule" ? "ring-1 ring-inset ring-primary" : "hover:bg-block-hover"
            )}
          >
            <RadioGroupItem value="schedule" id="del-schedule" className="mt-0.5" />
            <div>
              <p className="text-sm font-medium text-foreground">
                Schedule deletion <span className="text-xs font-normal text-muted-foreground">(recommended)</span>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Your account stays restorable for a <span className="font-medium text-foreground">30-day grace period</span>.{" "}
                {ACCOUNT_ONLY
                  ? t.scheduleAfter
                  : "After that, solo workspaces are deleted and shared ones you own are handed over to their longest-standing member."}
              </p>
            </div>
          </label>

          <label
            htmlFor="del-immediate"
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md p-3 transition-colors",
              mode === "immediate" ? "bg-tint-red ring-1 ring-inset ring-destructive" : "bg-block-soft hover:bg-block-hover"
            )}
          >
            <RadioGroupItem value="immediate" id="del-immediate" className="mt-0.5" />
            <div>
              <p className="text-sm font-medium text-foreground">Delete immediately</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Permanent and irreversible</span>, with no grace period.{" "}
                {ACCOUNT_ONLY
                  ? t.immediateErases
                  : "Your data is erased right now (GDPR Art. 17). Shared workspaces you own are still handed over so their work isn't lost."}
              </p>
            </div>
          </label>
        </RadioGroup>

        {/* Confirmation façon GitHub : il faut ressaisir son email, quel que soit le mode. */}
        <div className="flex justify-end">
          <DeleteConfirmDialog
            title={immediate ? "Delete your account permanently?" : "Schedule account deletion?"}
            description={
              immediate
                ? "This permanently deletes your account right now. It cannot be undone."
                : "Your account will be scheduled for deletion after a 30-day grace period. You can restore it anytime before then."
            }
            details={
              immediate ? (
                <ul className="list-disc space-y-1 pl-4">
                  <li>Your account and personal data are <span className="font-medium text-foreground">erased immediately</span>, with no grace period.</li>
                  {ACCOUNT_ONLY ? <li>{t.immediateSignsOut}</li> : (
                    <>
                      <li>Your solo workspaces and all their data are <span className="font-medium text-foreground">permanently deleted now</span>.</li>
                      <li>Shared workspaces you own are <span className="font-medium text-foreground">handed over to their longest-standing member</span>, so their work isn&apos;t lost.</li>
                    </>
                  )}
                  <li>You will be signed out. <span className="font-medium text-foreground">This cannot be undone.</span></li>
                </ul>
              ) : (
                <ul className="list-disc space-y-1 pl-4">
                  <li>Your access stays active during a <span className="font-medium text-foreground">30-day grace period</span> - you can restore the account until then.</li>
                  {ACCOUNT_ONLY ? <li>{t.scheduleSignsOut}</li> : (
                    <>
                      <li>After that, your solo workspaces and all their data are <span className="font-medium text-foreground">permanently deleted</span>.</li>
                      <li>Shared workspaces you own are <span className="font-medium text-foreground">handed over to their longest-standing member</span>, so their work isn&apos;t lost.</li>
                    </>
                  )}
                </ul>
              )
            }
            confirmLabel={immediate ? "Delete permanently" : "Schedule deletion"}
            confirmText={user?.email ?? ""}
            confirmTextLabel={
              <>
                To confirm, type your email{" "}
                <span className="font-medium text-foreground">{user?.email}</span>
              </>
            }
            onConfirm={immediate ? handleDeleteImmediate : handleDelete}
          >
            <Button variant="destructive" size="sm" className="h-8 shrink-0 text-xs" disabled={deleting}>
              {immediate ? "Delete immediately" : "Schedule deletion"}
            </Button>
          </DeleteConfirmDialog>
        </div>
      </div>
      )}
    </Zone>
  )
}

function AppearancePanel() {
  // Source de vérité du thème = next-themes (cf. app/layout.tsx). Appliqué et persisté en direct.
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)
  // Pattern next-themes : on attend le montage pour éviter un mismatch d'hydratation.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setMounted(true), [])
  const current = mounted ? (theme ?? "system") : "system"

  // Accessibilité - persistée dans le store de préférences (appliquée en direct via des classes racine).
  const fontSize = usePreferencesStore((s) => s.fontSize)
  const setFontSize = usePreferencesStore((s) => s.setFontSize)
  const dyslexiaFont = usePreferencesStore((s) => s.dyslexiaFont)
  const setDyslexiaFont = usePreferencesStore((s) => s.setDyslexiaFont)
  const highContrast = usePreferencesStore((s) => s.highContrast)
  const setHighContrast = usePreferencesStore((s) => s.setHighContrast)
  const reducedMotion = usePreferencesStore((s) => s.reducedMotion)
  const setReducedMotion = usePreferencesStore((s) => s.setReducedMotion)
  const colorblindMode = usePreferencesStore((s) => s.colorblindMode)
  const setColorblindMode = usePreferencesStore((s) => s.setColorblindMode)

  const FONT_SIZES: { value: "normal" | "large" | "x-large"; label: string }[] = [
    { value: "normal", label: "Normal" },
    { value: "large", label: "Large" },
    { value: "x-large", label: "Extra large" },
  ]
  const COLORBLIND_MODES: { value: "none" | "protanopia" | "deuteranopia" | "tritanopia"; label: string }[] = [
    { value: "none", label: "None" },
    { value: "protanopia", label: "Protanopia (red)" },
    { value: "deuteranopia", label: "Deuteranopia (green)" },
    { value: "tritanopia", label: "Tritanopia (blue)" },
  ]

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Theme" description="Applies immediately and is remembered.">
        <div className="flex gap-3">
          {(["system", "light", "dark"] as const).map((opt) => (
            <button
              key={opt}
              onClick={() => setTheme(opt)}
              className={cn(
                "flex flex-col items-center gap-2 rounded-md bg-block-soft p-3 transition-colors capitalize",
                current === opt ? "ring-2 ring-inset ring-primary" : "hover:bg-block-hover"
              )}
            >
              <div
                className={cn(
                  "h-8 w-12 rounded-sm",
                  opt === "light" && "bg-white border border-border",
                  opt === "dark" && "bg-night",
                  opt === "system" && "bg-gradient-to-r from-white to-night border border-border"
                )}
              />
              <span className="text-xs font-medium text-foreground">{opt}</span>
            </button>
          ))}
        </div>
      </SectionCard>

      <SectionCard title="Accessibility" description="Reading comfort and visual adjustments. Applied immediately and remembered.">
        <div className="flex flex-col gap-6">
          {/* Taille du texte */}
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground">Text size</p>
            <div className="inline-flex p-0.5 rounded-full bg-block">
              {FONT_SIZES.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={fontSize === f.value}
                  onClick={() => setFontSize(f.value)}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-sm transition-colors",
                    fontSize === f.value ? "bg-card text-foreground shadow-card dark:bg-block-hover" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <Separator />

          {/* Confort de lecture (dyslexie) */}
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-foreground">Reading comfort (dyslexia)</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                More legible font and increased spacing (line height, letters, words).
              </p>
            </div>
            <Switch checked={dyslexiaFont} onCheckedChange={setDyslexiaFont} aria-label="Reading comfort" />
          </div>

          <Separator />

          {/* Contraste élevé - alternative saine au « filtre daltonien » : on renforce les contrastes
              (WCAG) plutôt que de transformer les couleurs. L'info n'est jamais portée par la couleur
              seule (couleur + icône + libellé dans les composants d'état). */}
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-foreground">High contrast</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Strengthens text/background/border contrast (useful for low vision or bright light).
              </p>
            </div>
            <Switch checked={highContrast} onCheckedChange={setHighContrast} aria-label="High contrast" />
          </div>

          <Separator />

          {/* Mouvement réduit : allumé, il l'emporte ; éteint, le réglage du système décide (`use-reduced-motion`). */}
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-foreground">{CONSTANTS_EN.accessibility.reduceMotion}</p>
              <p id="reduce-motion-hint" className="mt-0.5 text-xs text-muted-foreground">{CONSTANTS_EN.accessibility.reduceMotionHint}</p>
            </div>
            <Switch checked={reducedMotion} onCheckedChange={setReducedMotion} aria-label={CONSTANTS_EN.accessibility.reduceMotion} aria-describedby="reduce-motion-hint" />
          </div>

          <Separator />

          {/* Mode daltonien (option) - filtre de correction, EN PLUS du contraste et des repères non colorés. */}
          <div className="grid grid-cols-[1fr_auto] items-start gap-4">
            <div>
              <p id="color-blind-mode-label" className="text-sm font-medium text-foreground">Color-blind mode</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Color-correction filter based on the type of color blindness (red-green / blue-yellow).
              </p>
            </div>
            <Select value={colorblindMode} onValueChange={(v) => setColorblindMode(v as typeof colorblindMode)}>
              <SelectTrigger aria-labelledby="color-blind-mode-label" className="w-52 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COLORBLIND_MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </SectionCard>
    </div>
  )
}

/** Événements réglables (regroupent les 12 `type` de notifications back). */
const NOTIF_EVENTS: { key: NotificationEventKey; label: string; description: string }[] = [
  { key: "assigned",      label: "Assigned to you", description: "When an issue is assigned to you" },
  { key: "mention",       label: "Mentions",        description: "When someone @mentions you in a comment" },
  { key: "commented",     label: "Comments",        description: "New comments on issues you report or are assigned to" },
  { key: "statusChanged", label: "Status changes",  description: "When an issue you're involved in changes status or is completed" },
  { key: "dueDate",       label: "Due dates",       description: "Reminders when your issues are due soon or overdue" },
  { key: "overload",      label: "Team overload",   description: "When a teammate's workload gets too high (managers)" },
  { key: "agent",         label: "Coding agents",   description: "When an agent you delegated to asks for approval, finishes or fails" },
]

/**
 * Panneau Notifications - de VRAIS réglages, par événement et par canal.
 *
 * <p>In-app (cloche + temps réel) et email (opt-in) sont réglables pour chacun des 6 événements.
 * Persisté côté back (`/api/me/notification-preferences`, portée compte) : `NotificationService`
 * lit ces réglages avant de persister/pousser (in-app) et avant d'envoyer un email. « Absence =
 * défaut » (in-app ON, email OFF), donc rien à seeder.</p>
 *
 * <p>Mise à jour <b>optimiste</b> : l'état local fait foi, PUT en arrière-plan, revert + toast si
 * échec. On n'écrase pas l'état avec la réponse (évite les races entre bascules rapides).</p>
 */
function NotificationsPanel() {
  const [prefs, setPrefs] = useState<NotificationPreference[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    getNotificationPreferences()
      .then((p) => { setPrefs(p); setFailed(false) })
      .catch(() => setFailed(true))
  }, [])

  const setChannel = async (
    eventKey: NotificationEventKey,
    channel: "inApp" | "email",
    value: boolean,
  ) => {
    if (!prefs) return
    const previous = prefs
    const next = prefs.map((p) => (p.eventKey === eventKey ? { ...p, [channel]: value } : p))
    setPrefs(next) // optimiste - l'état local fait foi
    try {
      await updateNotificationPreferences(next)
    } catch {
      setPrefs(previous) // revert
      toast.error("Couldn't save your notification settings.")
    }
  }

  const find = (eventKey: NotificationEventKey) => prefs?.find((p) => p.eventKey === eventKey)

  return (
    <div className="flex flex-col gap-4">
      <SectionCard
        title="Notifications"
        description="Choose how Taskforce reaches you for each type of event."
      >
        {prefs === null ? (
          failed ? (
            <div className="flex items-center justify-between gap-3 py-4">
              <p className="text-sm text-muted-foreground">Couldn&apos;t load your preferences.</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFailed(false)
                  getNotificationPreferences()
                    .then((p) => { setPrefs(p); setFailed(false) })
                    .catch(() => setFailed(true))
                }}
              >
                Retry
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
              <Loader2 className="size-4 animate-spin" /> Loading your preferences…
            </div>
          )
        ) : (
          <div className="flex flex-col">
            {/* En-têtes de colonnes */}
            <div className="flex items-center gap-3 pb-2 mb-1 border-b border-border/60 text-xs font-medium text-muted-foreground">
              <div className="flex-1" />
              <div className="w-16 flex items-center justify-center gap-1"><Bell className="size-3.5" /> In-app</div>
              <div className="w-16 flex items-center justify-center gap-1"><Mail className="size-3.5" /> Email</div>
            </div>

            {NOTIF_EVENTS.map((ev) => {
              const p = find(ev.key)
              return (
                <div
                  key={ev.key}
                  className="flex items-center gap-3 py-3 border-b border-border/40 last:border-0"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">{ev.label}</p>
                    <p className="text-xs text-muted-foreground">{ev.description}</p>
                  </div>
                  <div className="w-16 flex justify-center">
                    <Switch
                      aria-label={`In-app for ${ev.label}`}
                      checked={p?.inApp ?? true}
                      onCheckedChange={(v) => setChannel(ev.key, "inApp", v)}
                    />
                  </div>
                  <div className="w-16 flex justify-center">
                    <Switch
                      aria-label={`Email for ${ev.label}`}
                      checked={p?.email ?? false}
                      onCheckedChange={(v) => setChannel(ev.key, "email", v)}
                    />
                  </div>
                </div>
              )
            })}

            <p className="text-xs text-muted-foreground mt-3 leading-relaxed">
              In-app notifications appear in the bell in real time. Email is opt-in and delivered only
              when email is configured for your instance.
            </p>
          </div>
        )}
      </SectionCard>
    </div>
  )
}

function SecurityPanel() {
  // Le métier auth est piloté par Keycloak via son API admin - l'utilisateur ne voit jamais Keycloak.
  // Reset mot de passe → parcours brandé de l'app (`/auth/forgot-password` : code par email templaté,
  // puis nouveau mot de passe). 2FA (TOTP) → gérée par l'app (secret + QR, V79).
  const router = useRouter()
  const [twoFa, setTwoFa] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  // Désactiver le 2FA demande le code en cours : une session ouverte ne suffit plus (R42).
  const [disabling, setDisabling] = useState(false)
  const [code, setCode] = useState("")

  useEffect(() => {
    getTwoFactorStatus().then(setTwoFa).catch(() => setTwoFa(null))
  }, [])

  const onResetPassword = () => {
    // Réutilise le VRAI parcours brandé (`/auth/forgot-password`) : code OTP par email (template
    // `reset-password-email`) → nouveau mot de passe → API admin Keycloak. Jamais de page Keycloak.
    router.push("/auth/forgot-password")
  }

  const onDisable2fa = async () => {
    setBusy(true)
    try {
      await disableTwoFactor(code)
      setTwoFa(false)
      setDisabling(false)
      setCode("")
      toast.success("Two-factor authentication disabled.")
    } catch (e) {
      // Le message du serveur dit la vraie cause : code faux, trop d'essais (attendre une minute), ou panne.
      toast.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionCard
        title="Authentication & security"
        description="Manage your password and two-factor authentication."
      >
        <div className="flex flex-col divide-y divide-border/50">
          {/* Mot de passe */}
          <div className="flex items-center justify-between gap-3 py-3 first:pt-0">
            <div className="flex items-start gap-3">
              <Key className="size-4 text-muted-foreground mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-foreground">Password</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  We&apos;ll email you a code to set a new password - all inside TaskForce.
                </p>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={onResetPassword} disabled={busy}>
              Reset password
            </Button>
          </div>

          {/* 2FA */}
          <div className="flex items-center justify-between gap-3 py-3 last:pb-0">
            <div className="flex items-start gap-3">
              <Shield className="size-4 text-muted-foreground mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-medium text-foreground">
                  Two-factor authentication (2FA)
                  {twoFa === true && (
                    <Badge variant="secondary" className="ml-2 align-middle">Enabled</Badge>
                  )}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {disabling
                    ? "To turn it off, enter the code your authenticator app shows now."
                    : twoFa
                      ? "An authenticator app is required at sign-in."
                      : "Add an authenticator app (TOTP) for an extra layer of security."}
                </p>
              </div>
            </div>
            {twoFa === null ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : twoFa && disabling ? (
              <div className="flex shrink-0 items-center gap-2">
                <StyledInput
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="6-digit code"
                  aria-label="Current authenticator code"
                  className="w-28"
                />
                <Button size="sm" variant="outline" onClick={onDisable2fa} disabled={busy || code.length !== 6}>
                  Confirm
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setDisabling(false); setCode("") }} disabled={busy}>
                  Cancel
                </Button>
              </div>
            ) : twoFa ? (
              <Button size="sm" variant="outline" onClick={() => setDisabling(true)} disabled={busy}>
                Disable
              </Button>
            ) : (
              <TwoFactorSetupDialog onEnabled={() => setTwoFa(true)}>
                <Button size="sm">Enable 2FA</Button>
              </TwoFactorSetupDialog>
            )}
          </div>
        </div>
      </SectionCard>
      <PasskeysCard />
      <DesktopSessionsCard />
    </div>
  )
}

/**
 * Déplacer ou garder l'espace entier : son fichier (Brain OS et projets), et l'import d'un tel fichier comme nouvel
 * espace, sur cet ordinateur ou sur un autre.
 */
function WorkspaceMoveCard({ slug }: Readonly<{ slug: string }>) {
  const router = useRouter()
  const importWorkspace = useWorkspaceStore((s) => s.importWorkspace)
  const [importing, setImporting] = useState(false)
  // D'où vient le fichier : rien n'est choisi d'avance, le fichier ne se choisit qu'après la réponse (V142).
  const [from, setFrom] = useState<BundleFrom | null>(null)

  async function handleDownload() {
    const progress = notifyProgress("Exporting the workspace", { description: "Packing its notes and projects…" })
    try {
      await downloadWorkspaceBundle(slug, (pct) => progress.setProgress(pct))
      progress.success("Workspace file ready")
    } catch {
      progress.error("Export failed. Please try again.")
    }
  }

  async function handleImport(file: File | undefined) {
    if (!file || !from) return
    setImporting(true)
    const workspace = await importWorkspace(file, from)
    setImporting(false)
    if (!workspace) {
      toast.error(useWorkspaceStore.getState().importError ?? "Import failed. Please try again.")
      return
    }
    toast.success(`Workspace "${workspace.name}" created`)
    router.push(`/${workspace.slug}`)
  }

  return (
    <SectionCard
      title="Move or back up this workspace"
      description="The whole workspace in one file: its notes and documents, and every project you can see with its issues, history and attachments."
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-foreground">Workspace file</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Download it to keep a copy, or to open it {IS_DESKTOP ? "on another computer" : "in the desktop app"}.
            </p>
          </div>
          <Button variant="outline" size="sm" className="h-8 shrink-0 text-xs" onClick={() => void handleDownload()}>
            Download
          </Button>
        </div>
        {/* La question vient avant le bouton qu'elle débloque, à l'écran et au clavier ; le focus du champ se voit sur le bouton. */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <div>
              <p className="text-sm font-medium text-foreground">Import a workspace file</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Creates a new workspace from a TaskForce workspace file.</p>
            </div>
            <BundleOrigin value={from} onChange={setFrom} disabled={importing} />
          </div>
          <label className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-8 shrink-0 text-xs has-[:focus-visible]:border-ring has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50", from ? "cursor-pointer" : "pointer-events-none opacity-50")}
            aria-disabled={!from || importing}>
            {importing ? "Importing…" : "Choose a file"}
            <input
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              disabled={importing || !from}
              onChange={(e) => void handleImport(e.target.files?.[0])}
            />
          </label>
        </div>
      </div>
    </SectionCard>
  )
}

function WorkspacePanel() {
  const router = useRouter()
  const { activeWorkspace, updateWorkspaceInfo, deleteCurrentWorkspace } = useWorkspaceStore()
  const currentUser = useUserStore((s) => s.user)
  const [name,        setName]        = useState(activeWorkspace?.name ?? "")
  const [description, setDescription] = useState(activeWorkspace?.description ?? "")
  const [activity,    setActivity]    = useState(activeWorkspace?.activity ?? "")
  const [saving, setSaving] = useState(false)
  const fieldId = useId()

  const isOwner = !!activeWorkspace && activeWorkspace.ownerId === Number(currentUser?.id)

  async function handleDeleteWorkspace() {
    if (!activeWorkspace) return
    try {
      const next = await deleteCurrentWorkspace(activeWorkspace.slug)
      toast.success("Workspace deleted")
      router.push(next ? `/${next}/dashboard` : "/")
    } catch {
      toast.error("Couldn't delete the workspace (owner only)")
    }
  }

  useEffect(() => {
    if (activeWorkspace) {
      setName(activeWorkspace.name)
      setDescription(activeWorkspace.description ?? "")
      setActivity(activeWorkspace.activity ?? "")
    }
  }, [activeWorkspace])

  async function handleSave() {
    setSaving(true)
    try {
      const payload: { name?: string; description?: string; activity?: string } = {}
      if (name !== activeWorkspace?.name)                       payload.name        = name
      if (description !== (activeWorkspace?.description ?? "")) payload.description = description
      if (activity !== (activeWorkspace?.activity ?? ""))      payload.activity    = activity
      if (Object.keys(payload).length === 0) { toast.info("No changes to save"); return }
      // updateWorkspaceInfo avale l'erreur et renvoie null : on branche sur le retour
      // (sinon "Workspace updated" s'affiche meme quand l'ecriture a echoue).
      const updated = await updateWorkspaceInfo(payload)
      if (!updated) {
        toast.error("Failed to update workspace")
        return
      }
      toast.success("Workspace updated")
    } catch {
      toast.error("Failed to update workspace")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Workspace settings" description="Manage your workspace name and description.">
        <div className="flex flex-col gap-5">
          <FormField label="Workspace name" htmlFor={`${fieldId}-name`}>
            <StyledInput
              id={`${fieldId}-name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My Workspace"
            />
          </FormField>
          <FormField label="Description" hint="Optional - shown to workspace members." htmlFor={`${fieldId}-description`}>
            <textarea
              id={`${fieldId}-description`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe your workspace…"
              rows={3}
              className="w-full rounded-md px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/30 transition-all resize-none border border-input bg-field"
            />
          </FormField>
          <FormField label="Activity" hint="What does your company / team do? It gives the AI your context." htmlFor={`${fieldId}-activity`}>
            <textarea
              id={`${fieldId}-activity`}
              value={activity}
              onChange={(e) => setActivity(e.target.value)}
              placeholder="e.g. We build a CRM for independent craftspeople"
              rows={2}
              maxLength={500}
              className="w-full rounded-md px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/30 transition-all resize-none border border-input bg-field"
            />
          </FormField>
          <FormField label="Slug" htmlFor={`${fieldId}-slug`}>
            <StyledInput id={`${fieldId}-slug`} value={activeWorkspace?.slug ?? ""} readOnly />
          </FormField>
          <div className="flex justify-end">
            <Button size="sm" className="h-8 text-xs" disabled={saving || !name.trim()} onClick={handleSave}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      </SectionCard>

      {activeWorkspace && <WorkspaceMoveCard slug={activeWorkspace.slug} />}

      {isOwner && (
        <Zone variant="danger" title="Danger zone" description="Irreversible actions. Use with caution.">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-foreground">Delete this workspace</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Permanently deletes the workspace and all its data (projects, issues, teams…).
              </p>
            </div>
            <DeleteConfirmDialog
              title="Delete workspace?"
              description={`“${activeWorkspace?.name}” and all its data will be permanently deleted. This cannot be undone.`}
              confirmLabel="Delete workspace"
              onConfirm={handleDeleteWorkspace}
            >
              <Button variant="destructive" size="sm" className="h-8 shrink-0 text-xs">
                Delete
              </Button>
            </DeleteConfirmDialog>
          </div>
        </Zone>
      )}
    </div>
  )
}


// ── Journal d'audit (OWNER/ADMIN) : ce qui a changé dans l'espace, et qui l'a changé ──────────
function AuditLogPanel() {
  const slug = useWorkspaceStore((s) => s.activeWorkspace?.slug)
  const [logs, setLogs] = useState<AuditLogEntry[]>([])
  // Vide, réservé, ou en échec : trois cas que l'écran ne confond plus (recette du 29/10/2026, R38).
  const [access, setAccess] = useState<"loading" | "ready" | "denied" | "error">("loading")

  useEffect(() => {
    if (!slug) return
    let alive = true
    getAuditLogs(slug)
      .then((l) => { if (alive) { setLogs(l); setAccess("ready") } })
      .catch((e: unknown) => {
        const status = (e as { response?: { status?: number } } | null)?.response?.status
        if (alive) setAccess(status === 403 ? "denied" : "error")
      })
    return () => { alive = false }
  }, [slug])

  const emptyText = {
    loading: "Loading the audit log…",
    ready: "No audit entries yet. Role changes and member removals show up here.",
    denied: "Only the workspace's owners and admins can read the audit log.",
    error: "The audit log couldn't be loaded. Try again in a moment.",
  }[access]

  function exportAuditCsv() {
    const esc = (v: unknown) => `"${String(v ?? "").replaceAll('"', '""')}"`
    const header = "date,action,entityType,entityId,actorUserId,details"
    const lines = logs.map((l) => [l.createdAt, l.action, l.entityType, l.entityId, l.actorUserId, l.details].map(esc).join(","))
    const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `audit-${slug ?? "workspace"}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="flex flex-col gap-5 max-w-2xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Audit log</h2>
          <p className="text-xs text-muted-foreground mt-0.5">What changed in this workspace, and who changed it.</p>
        </div>
        <Button variant="outline" size="sm" className="h-7 gap-1.5 text-xs" onClick={exportAuditCsv} disabled={logs.length === 0}>
          <Upload className="h-3.5 w-3.5" /> Export CSV
        </Button>
      </div>

      <div className="rounded-lg overflow-hidden bg-card shadow-card">
        {logs.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">{emptyText}</p>
        ) : (
          logs.slice(0, 30).map((l, i) => (
            <div key={l.id} className={cn("flex items-center gap-3 px-4 py-2.5", i < Math.min(logs.length, 30) - 1 && "border-b border-border/50")}>
              <Badge variant="secondary" className="shrink-0 font-mono text-2xs">{l.action}</Badge>
              <span className="flex-1 truncate text-xs text-muted-foreground">
                {l.entityType ? `${l.entityType}${l.entityId ? ` #${l.entityId}` : ""}` : (l.details ?? "-")}
              </span>
              <span className="shrink-0 text-2xs text-subtle">
                {parseServerDate(l.createdAt).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" })}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** Parcours des dépôts GitHub connectés + leurs issues/PR (PROD-5.1 sync read). */
function GitHubRepoBrowser({ slug }: { readonly slug: string }) {
  const [repos, setRepos] = useState<GitHubRepo[]>([])
  const [repo, setRepo] = useState<string>("")
  const [issues, setIssues] = useState<GitHubRepoIssue[]>([])
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [loadingIssues, setLoadingIssues] = useState(false)
  const [syncing, setSyncing] = useState(false)

  useEffect(() => {
    let active = true
    setLoadingRepos(true)
    getGitHubRepos(slug)
      .then((r) => { if (active) setRepos(r) })
      .catch((e) => { if (active) toast.error(getErrorMessage(e)) })
      .finally(() => { if (active) setLoadingRepos(false) })
    return () => { active = false }
  }, [slug])

  function selectRepo(full: string) {
    setRepo(full)
    setIssues([])
    if (!full) return
    setLoadingIssues(true)
    getGitHubRepoIssues(slug, full)
      .then(setIssues)
      .catch((e) => toast.error(getErrorMessage(e)))
      .finally(() => setLoadingIssues(false))
  }

  async function handleSync() {
    if (!repo) return
    setSyncing(true)
    try {
      const r = await syncGitHub(slug, repo)
      toast.success(`Added to the workspace's knowledge: ${r.created} created, ${r.updated} updated`)
    } catch (e) {
      toast.error(getErrorMessage(e))
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-border/50 pt-4">
      <div className="flex items-center gap-2">
        <p id="browse-repository-label" className="text-xs font-medium text-muted-foreground">Browse a repository</p>
        {loadingRepos && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
      </div>
      <Select value={repo} onValueChange={selectRepo}>
        <SelectTrigger aria-labelledby="browse-repository-label" className="h-control"><SelectValue placeholder="Choose a repository…" /></SelectTrigger>
        <SelectContent>
          {repos.map((r) => (
            <SelectItem key={r.fullName} value={r.fullName}>
              {r.fullName}{r.isPrivate ? " 🔒" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {repo && (
        <div className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 bg-block-soft">
          <p className="text-2xs text-muted-foreground">Add this repository&apos;s issues &amp; PRs to the workspace&apos;s knowledge.</p>
          <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs shrink-0" onClick={handleSync} disabled={syncing}>
            {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <Zap className="size-3.5" />}
            {syncing ? "Syncing…" : "Sync"}
          </Button>
        </div>
      )}

      {loadingIssues && <p className="text-xs text-muted-foreground">Loading issues…</p>}
      {!loadingIssues && repo && issues.length === 0 && (
        <p className="text-xs text-muted-foreground italic">No issues / PRs.</p>
      )}
      {issues.length > 0 && (
        <div className="max-h-64 divide-y divide-border/50 overflow-y-auto rounded-lg bg-block-soft">
          {issues.map((i) => (
            <a
              key={i.number}
              href={i.htmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-3 py-2 text-xs hover:bg-block-soft"
            >
              <Badge variant="outline" className={cn("h-5 px-1.5 text-2xs", i.pullRequest ? "text-ink-pink" : "text-muted-foreground")}>
                {i.pullRequest ? "PR" : "Issue"} #{i.number}
              </Badge>
              <span className="flex-1 truncate text-foreground">{i.title}</span>
              <span className={cn("text-2xs", i.state === "open" ? "text-ink-green" : "text-muted-foreground")}>{i.state}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

function IntegrationsPanel() {
  const { activeWorkspace } = useWorkspaceStore()
  const slug = activeWorkspace?.slug ?? ""
  const ti = usePreferencesStore((s) => s.t.integrations)
  const {
    githubStatus, slackStatus, slackChannels,
    fetchGitHubStatus, disconnectGitHub,
    fetchSlackStatus, disconnectSlack,
    fetchSlackChannels, addSlackChannel, removeSlackChannel,
  } = useIntegrationStore()

  // Slack channel form
  const [channelId,   setChannelId]   = useState("")
  const [channelName, setChannelName] = useState("")
  const [channelEvents, setChannelEvents] = useState<string[]>(["issue.created"])
  const [addingChannel, setAddingChannel] = useState(false)
  const [syncingChannel, setSyncingChannel] = useState<string | null>(null)
  // Déconnexion en attente de confirmation (elle révoque l'accès chez le service).
  const [confirmDisconnect, setConfirmDisconnect] = useState<"github" | "slack" | null>(null)

  useEffect(() => {
    if (!slug) return
    fetchGitHubStatus(slug).catch(() => null)
    fetchSlackStatus(slug).catch(() => null)
  }, [slug, fetchGitHubStatus, fetchSlackStatus])

  useEffect(() => {
    if (slug && slackStatus?.connected) {
      fetchSlackChannels(slug).catch(() => null)
    }
  }, [slug, slackStatus?.connected, fetchSlackChannels])

  async function handleDisconnect(provider: "github" | "slack") {
    const name = provider === "github" ? "GitHub" : "Slack"
    try {
      if (provider === "github") await disconnectGitHub(slug)
      else await disconnectSlack(slug)
      toast.success(`${name} disconnected`)
    } catch (e) {
      toast.error(getErrorMessage(e))
    }
  }

  async function handleAddChannel() {
    if (!channelId.trim() || !channelName.trim()) return
    setAddingChannel(true)
    try {
      await addSlackChannel(slug, { channelId: channelId.trim(), channelName: channelName.trim(), eventTypes: channelEvents })
      setChannelId("")
      setChannelName("")
      toast.success("Slack channel added")
    } catch (e) {
      toast.error(getErrorMessage(e))
    } finally {
      setAddingChannel(false)
    }
  }

  async function handleSyncChannel(chId: string) {
    setSyncingChannel(chId)
    try {
      const r = await syncSlack(slug, chId)
      toast.success(`Added to the workspace's knowledge: ${r.created} created, ${r.updated} updated`)
    } catch (e) {
      toast.error(getErrorMessage(e))
    } finally {
      setSyncingChannel(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {/* ---- Catalogue (le pool générique) ---- */}
      <SectionCard
        title="Integrations catalog"
        description={IS_DESKTOP ? ti.catalogDesktop : ti.catalogWeb}
      >

        {slug && <IntegrationsCatalog slug={slug} />}
      </SectionCard>

      {/* ---- GitHub - affiché UNIQUEMENT une fois connecté (gestion des dépôts). La connexion se fait
             via le Catalogue ci-dessus ; plus de card « Connect » redondante ici. ---- */}
      {githubStatus?.connected && (
        <SectionCard title="GitHub" description="Repositories linked to issues (PRs and commits).">
          <div className="flex items-center gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg p-2 bg-block">
              <BrandLogo slug="github" name="GitHub" className="size-full" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground">GitHub</p>
              {githubStatus.meta?.login && (
                <p className="text-xs text-muted-foreground">Connected as <span className="font-medium">@{githubStatus.meta.login}</span></p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-xs text-ink-green bg-tint-green">Connected</Badge>
              <Button variant="outline" size="sm" className="h-7 text-xs text-destructive hover:bg-tint-red" onClick={() => setConfirmDisconnect("github")}>
                Disconnect
              </Button>
            </div>
          </div>
          <GitHubRepoBrowser slug={slug} />
        </SectionCard>
      )}

      {/* ---- Slack - affiché UNIQUEMENT une fois connecté (canaux de notification). Connexion via le Catalogue. ---- */}
      {slackStatus?.connected && (
        <SectionCard title="Slack" description="Activity notifications in your Slack channels.">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg p-2 bg-block">
                <BrandLogo slug="slack" name="Slack" className="size-full" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground">Slack</p>
                {slackStatus.meta?.teamName && (
                  <p className="text-xs text-muted-foreground">Connected to <span className="font-medium">{slackStatus.meta.teamName}</span></p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="text-xs text-ink-green bg-tint-green">Connected</Badge>
                <Button variant="outline" size="sm" className="h-7 text-xs text-destructive hover:bg-tint-red" onClick={() => setConfirmDisconnect("slack")}>
                  Disconnect
                </Button>
              </div>
            </div>

            {/* Canaux de notification */}
            <Separator />
            <div className="flex flex-col gap-2">
              <p className="text-xs font-medium text-foreground">Notification channels</p>
              {slackChannels.length === 0 && (
                <p className="text-xs text-muted-foreground">No channels configured yet.</p>
              )}
              {slackChannels.map((ch) => (
                <div key={ch.id} className="flex items-center justify-between rounded-md px-3 py-2 bg-block-soft">
                  <div>
                    <p className="text-sm font-medium text-foreground">#{ch.channelName}</p>
                    <p className="text-xs text-muted-foreground">{ch.eventTypes.length === 0 ? "All events" : ch.eventTypes.join(", ")}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 text-xs"
                      disabled={syncingChannel === ch.channelId}
                      onClick={() => handleSyncChannel(ch.channelId)}
                      title="Add this channel's recent messages to the workspace's knowledge"
                    >
                      {syncingChannel === ch.channelId ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                      Sync
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-destructive hover:bg-tint-red"
                      onClick={async () => {
                        try { await removeSlackChannel(slug, ch.id); toast.success("Channel removed") }
                        catch { toast.error("Couldn't remove the channel") }
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
              {/* Add channel form */}
              <div className="flex gap-2 mt-1">
                <StyledInput
                  placeholder="Channel ID (e.g. C0123456789)"
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                />
                <StyledInput
                  placeholder="Channel name"
                  value={channelName}
                  onChange={(e) => setChannelName(e.target.value)}
                />
                <Button size="sm" className="h-control text-xs shrink-0" onClick={handleAddChannel} disabled={addingChannel || !channelId || !channelName}>
                  {addingChannel ? "Adding…" : "Add"}
                </Button>
              </div>
              <EventPicker value={channelEvents} onChange={setChannelEvents} />
            </div>
          </div>
        </SectionCard>
      )}

      {/* ---- Webhooks sortants (OSS-6.2) ---- */}
      <SectionCard title="Webhooks" description="Send workspace events to n8n, Zapier, Make or your own endpoint.">
        {slug && <WebhooksPanel slug={slug} />}
      </SectionCard>

      <DisconnectConfirmDialog
        open={confirmDisconnect !== null}
        onOpenChange={(open) => { if (!open) setConfirmDisconnect(null) }}
        name={confirmDisconnect === "slack" ? "Slack" : "GitHub"}
        consequence={DISCONNECT_CONSEQUENCES[confirmDisconnect ?? "github"]}
        onConfirm={() => {
          const provider = confirmDisconnect
          setConfirmDisconnect(null)
          if (provider) handleDisconnect(provider)
        }}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Privacy & Data Panel (RGPD)
// ---------------------------------------------------------------------------

/**
 * Dans l'app desktop, rien ne se garde dans le navigateur : la fenêtre reçoit à chaque lancement la clé qui ouvre le
 * travail (lib/session-token.ts), et la session d'un compte connecté reste chiffrée par le système. Comptes en ligne
 * éteints, il n'y a pas de compte à supprimer : les comptes en ligne des versions d'avant sont fermés, sans copie, et le
 * panneau dit où écrire.
 */
function PrivacyPanel() {
  const setSection = useSettingsStore((s) => s.setSection)
  const online = !IS_DESKTOP || desktopAccountsOn()

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Your data" description="Understand what personal data TaskForce stores about you.">
        <ul className="text-sm text-muted-foreground space-y-1.5">
          <li>• <strong className="text-foreground">{online ? "Account" : "Profile"}</strong>: name, email, profile picture</li>
          <li>• <strong className="text-foreground">Workspace activity</strong>: issues, projects, comments</li>
          {IS_DESKTOP ? (
            <li>
              • <strong className="text-foreground">Access</strong>: a key made on this computer each time TaskForce
              starts{online ? ", and the session of your account, encrypted by the system" : ""} (never shared)
            </li>
          ) : (
            <li>• <strong className="text-foreground">Authentication tokens</strong>: stored in your browser&apos;s local storage (never shared)</li>
          )}
        </ul>
        <p className="text-xs text-muted-foreground mt-3">
          Read our full{" "}
          <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 text-foreground hover:text-ink-blue">
            Privacy Policy
          </a>
          .
        </p>
      </SectionCard>

      <SectionCard title="Request your data">
        <DataExport description={CONSTANTS_EN.dataExport.settingsDescription} />
      </SectionCard>

      {IS_DESKTOP && (
        <SectionCard
          title="Copies before updates"
          description="Before an update changes its data, TaskForce keeps a copy of this computer's database."
        >
          <div className="flex items-start justify-between gap-4">
            <p className="text-xs text-muted-foreground">
              The three most recent copies stay in the backups folder. To move or keep a single project, use Export,
              then TaskForce project file, on the project.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 h-8 text-xs"
              onClick={() => void desktopBridge()?.openBackups?.()}
            >
              Open backups folder
            </Button>
          </div>
        </SectionCard>
      )}

      {online ? (
        <SectionCard title="Delete your data" description="Erasing your personal data is done by deleting your account.">
          <p className="text-xs text-muted-foreground">
            Your personal data is erased when you delete your account (GDPR Art. 17 - right to erasure). Manage this from{" "}
            <button
              type="button"
              onClick={() => setSection("account")}
              className="underline underline-offset-2 transition-colors hover:text-foreground"
            >
              Account
            </button>
            .
          </p>
        </SectionCard>
      ) : (
        <SectionCard title="Accounts">
          <p className="text-sm text-muted-foreground">
            TaskForce needs no account. The online accounts of earlier versions are closed, and we have no copy of them.
            A question about your data? Write to us at{" "}
            <a href={`mailto:${TEAM_CONTACT}`} className="select-text text-ink-blue underline">{TEAM_CONTACT}</a>.
          </p>
        </SectionCard>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Usage IA Panel (conso tokens réelle du mois vs plafond de l'instance)
// ---------------------------------------------------------------------------

function MiniStat({ label, value }: Readonly<{ label: string; value: number }>) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{value.toLocaleString("en-US")}</p>
    </div>
  )
}

function UsagePanel() {
  const slug = useWorkspaceStore((s) => s.activeWorkspace?.slug)
  const [usage, setUsage] = useState<AiUsage | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!slug) return
    let alive = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    getAiUsage(slug)
      .then((u) => { if (alive) setUsage(u) })
      .catch(() => { /* non bloquant */ })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [slug])

  const unlimited = usage ? usage.limitTokens < 0 : false
  const pct = usage && !unlimited && usage.limitTokens > 0
    ? Math.min(100, Math.round((usage.usedTokens / usage.limitTokens) * 100))
    : 0

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title="Cortex usage" description="Tokens used by the Cortex agent this month, and the monthly cap of this instance, if it sets one.">
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : !usage ? (
          <p className="text-sm text-muted-foreground">Usage unavailable right now.</p>
        ) : (
          <div className="flex flex-col gap-5">
            <p className="text-xs text-muted-foreground">Period {usage.period} · resets on {usage.resetAt}</p>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Tokens this month</span>
                <span className="tabular-nums font-medium text-foreground">
                  {usage.usedTokens.toLocaleString("en-US")} {unlimited ? "/ unlimited" : `/ ${usage.limitTokens.toLocaleString("en-US")} (${pct}%)`}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full rounded-full transition-[width] duration-500", pct >= 90 ? "bg-shape-red" : pct >= 70 ? "bg-shape-yellow" : "bg-primary")}
                  style={{ width: `${unlimited ? 4 : pct}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <MiniStat label="Prompt" value={usage.promptTokens} />
              <MiniStat label="Completion" value={usage.completionTokens} />
              <MiniStat label="Requests" value={usage.requestCount} />
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed">
              Unlimited by default. An instance backed by a paid AI API can set a monthly cap per account
              (AI_MONTHLY_TOKENS_PER_ACCOUNT); the count resets on the first day of each month.
            </p>
          </div>
        )}
      </SectionCard>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** Navigation latérale des sections - réutilisée par la page ET le modal Settings. */
export function SettingsNav({
  active,
  onSelect,
  className,
}: Readonly<{ active: SettingsSection; onSelect: (s: SettingsSection) => void; className?: string }>) {
  const [q, setQ] = useState("")
  const query = q.trim().toLowerCase()

  const renderBtn = (s: SectionConfig) => (
    <button
      key={s.key}
      onClick={() => onSelect(s.key)}
      aria-current={active === s.key || undefined}
      className={cn(
        "flex h-control w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors",
        active === s.key
          ? "bg-primary text-primary-foreground font-medium"
          : "text-muted-foreground hover:bg-soft hover:text-foreground"
      )}
    >
      {s.icon}
      {s.label}
    </button>
  )

  const results = query ? SECTIONS.filter((s) => s.label.toLowerCase().includes(query)) : []

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {/* Recherche dans les réglages */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search settings…"
          aria-label="Search settings"
          className="h-control w-full rounded-md border border-transparent bg-card pl-9 pr-2 text-sm text-foreground shadow-card outline-none transition-colors placeholder:text-subtle focus:border-ring focus:ring-[3px] focus:ring-ring/30"
        />
      </div>

      <nav className="flex flex-col gap-6">
        {query ? (
          results.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">No settings found.</p>
          ) : (
            <div className="flex flex-col gap-0.5">{results.map(renderBtn)}</div>
          )
        ) : (
          SECTION_GROUPS.map((group) => (
            <div key={group.label} className="flex flex-col gap-0.5">
              <p className="px-2.5 mb-1 text-xs font-medium text-subtle">{group.label}</p>
              {SECTIONS.filter((s) => (group.keys as readonly string[]).includes(s.key)).map(renderBtn)}
            </div>
          ))
        )}
      </nav>
    </div>
  )
}

/** Compétences + disponibilité de SON propre profil (mêmes cartes que la fiche membre). Rendu à
 *  l'intérieur de « Profile » (plus une section de menu séparée) - retour user « tout dans profil ». Leurs titres sont
 *  au rang des cartes de la section (h3), sous son titre (h2). */
function CompetencesPanel() {
  const { user } = useAuth()
  const slug = useWorkspaceStore((s) => s.activeWorkspace?.slug ?? "")
  if (!user || !slug || !Number.isFinite(Number(user.id))) return null
  return (
    <div className="flex flex-col gap-6">
      <MemberSkillsCard slug={slug} userId={Number(user.id)} canEdit headingLevel={3} />
      <MemberAvailabilityCard slug={slug} userId={Number(user.id)} canEdit headingLevel={3} />
    </div>
  )
}

/** Rendu du panneau de la section active - réutilisé par la page ET le modal Settings. */
export function SettingsPanels({ active }: Readonly<{ active: SettingsSection }>) {
  return (
    <>
      {active === "profile"       && <ProfilePanel />}
      {active === "account"       && (IS_DESKTOP ? <DesktopAccountPanel /> : <AccountPanel />)}
      {active === "appearance"    && <AppearancePanel />}
      {active === "notifications" && <NotificationsPanel />}
      {active === "security"      && <SecurityPanel />}
      {active === "workspace"     && <WorkspacePanel />}
      {active === "usage"         && <UsagePanel />}
      {active === "evals"         && <EvalBankPanel />}
      {active === "ai"            && (IS_DESKTOP ? <DesktopAiPanel /> : <InstanceAiPanel />)}
      {active === "integrations"  && <IntegrationsPanel />}
      {active === "agents"        && <AgentsPanel />}
      {active === "rules"         && <RulesPanel />}
      {active === "storage"       && <StoragePanel />}
      {active === "audit"         && <AuditLogPanel />}
      {active === "privacy"       && <PrivacyPanel />}
    </>
  )
}

/**
 * Route `/settings` - la page standalone a été RETIRÉE (redondante avec le modal Settings, monté
 * globalement dans `app-shell` et ouvrable depuis n'importe quel CTA via `useSettingsStore`). Cette
 * route se contente désormais d'OUVRIR le modal par-dessus le dashboard, en préservant le deep-link
 * `?section=` et le retour OAuth GitHub, Slack et serveurs MCP (toast + ouverture directe sur
 * « Integrations »). Le toast se fait ici : l'URL est remplacée avant que le catalogue ne la lise.
 * Les briques (`SECTIONS`, `SettingsNav`, `SettingsPanels`, panneaux) restent exportées ci-dessus
 * et sont réutilisées par le modal.
 */
/** Le nom d'un outil revenu du navigateur : sa clé de connecteur, lisible (`github-mcp` devient « GitHub »). */
function connectorName(key: string | null): string {
  return (key ? serviceOf(`${key}__`) : null) ?? "The tool"
}

export default function SettingsPage() {
  const router = useRouter()
  const params = useParams()
  const searchParams = useSearchParams()
  const openSettings = useSettingsStore((s) => s.openSettings)
  const finishConnection = useIntegrationStore((s) => s.finishConnection)
  const workspace = typeof params.workspace === "string" ? params.workspace : ""

  useEffect(() => {
    const section = searchParams.get("section")
    const github = searchParams.get("github")
    const slack = searchParams.get("slack")
    const mcp = searchParams.get("mcp")
    // L'outil revient avec sa clé, jamais avec le compte : son nom se lit dans le catalogue, sinon « The tool ».
    const tool = connectorName(searchParams.get("connector"))
    // Un id par service : l'effet peut repasser avant que router.replace n'ait retiré les paramètres, un seul toast.
    if (github === "connected") toast.success("GitHub connected successfully!", { id: "oauth-github" })
    if (github === "error") toast.error("GitHub wasn't connected. Try again, and accept the access on GitHub.", { id: "oauth-github" })
    if (slack === "connected") toast.success("Slack connected successfully!", { id: "oauth-slack" })
    if (slack === "error") toast.error("Slack wasn't connected. Try again, and allow the access on Slack.", { id: "oauth-slack" })
    const said = (outcome: string | null) => {
      const connected = /-mcp$/.test(searchParams.get("connector") ?? "")
        ? CONSTANTS_EN.connect.liveReturnedConnected : CONSTANTS_EN.connect.returnedConnected
      if (outcome === "connected") toast.success(connected.replace("{name}", tool), { id: "oauth-mcp" })
      if (outcome === "admin") toast.warning(CONSTANTS_EN.connect.returnedAdmin.replace("{name}", tool), { id: "oauth-mcp" })
      if (outcome === "error") toast.error(CONSTANTS_EN.connect.returnedError.replace("{name}", tool), { id: "oauth-mcp" })
    }
    // Le retour du navigateur a gardé le code : l'app, connectée, finit la connexion de la personne qui l'a lancée, et
    // le catalogue, déjà ouvert, se relit quand elle aboutit.
    const finishing = finishConnection(new URLSearchParams(searchParams.toString()))
    if (finishing) void finishing.then(({ outcome }) => said(outcome))
    else said(mcp)
    const target = github || slack || mcp
      ? "integrations"
      : section && SECTIONS.some((s) => s.key === section)
        ? section
        : undefined
    openSettings(target)
    router.replace(workspace ? `/${workspace}/dashboard` : "/")
  }, [searchParams, openSettings, finishConnection, router, workspace])

  return null
}