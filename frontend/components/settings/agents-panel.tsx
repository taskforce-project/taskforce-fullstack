"use client"

import { useEffect } from "react"
import { Check } from "lucide-react"

import type { DeliveryProvider } from "@/lib/api/delivery-service"
import { CONSTANTS_EN } from "@/lib/constants_en"
import { SectionHeader } from "@/components/ui/section-header"
import { BrandLogo } from "@/components/ui/brand-logo"
import { DesktopGitHubConnect } from "@/components/desktop/desktop-github-connect"
import { ClaudeCodeMcpSetup } from "@/components/settings/claude-code-mcp-setup"
import { claudeCodeReady, DesktopClaudeCodeSetup } from "@/components/settings/desktop-claude-code-setup"
import { LocalRunnerSetup } from "@/components/settings/local-runner-setup"
import { Badge } from "@/components/ui/badge"
import { IS_DESKTOP } from "@/lib/desktop"
import { TRIAL_AGENT } from "@/lib/delivery/result-card"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { useDesktopToolsStore } from "@/lib/store/desktop-tools-store"
import { useWorkspaceStore } from "@/lib/store/workspace-store"

type AgentTexts = typeof CONSTANTS_EN.settings.agentSetup

/**
 * Réglages « Agents » du workspace (TF-AGENT-DELIVERY A1) : les agents de code auxquels on peut déléguer
 * une issue, et la mise en route du runner local de Claude Code (ADR-013). L'issue ne montre ensuite que
 * l'action « déléguer », comme on assigne une personne. Chaque agent dit d'abord s'il peut travailler ; sa mise en route
 * se déplie dessous, ouverte tant qu'il manque quelque chose.
 */
export function AgentsPanel() {
  const slug = useWorkspaceStore((s) => s.activeWorkspace?.slug) ?? ""
  const models = usePreferencesStore((s) => s.t.models)
  const t = usePreferencesStore((s) => s.t.settings.agentSetup)
  const providers = useDeliveryStore((s) => s.providers)
  const fetchProviders = useDeliveryStore((s) => s.fetchProviders)
  // App desktop : Copilot travaille avec le compte GitHub de la personne (son GitHub CLI) ; une connexion faite ici
  // le rend prêt, d'où la relecture des agents quand elle change.
  const githubSignedIn = useDesktopToolsStore((s) => s.status?.github.signedIn ?? null)
  const desktopReady = useDesktopToolsStore((s) => claudeCodeReady(s.status))

  useEffect(() => { if (slug) fetchProviders(slug) }, [slug, fetchProviders, githubSignedIn])

  if (providers.length === 0) return <p className="text-sm text-muted-foreground">{t.loading}</p>

  return (
    <ul className="flex flex-col gap-4">
      {providers.map((p) => {
        const { what, needs } = descriptionFor(p, t, models.cortexAgent)
        const reason = p.available && !p.ready ? p.reason : null
        return (
          <li key={p.key} className="flex flex-col gap-4 rounded-lg bg-card p-5 shadow-card">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-block p-2">
                <BrandLogo slug={p.logoKey} name={p.displayName} className="size-full" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <SectionHeader title={p.displayName} description={what} help={needs} helpLabel={t.needs} actions={<StateBadge ready={readyOf(p, desktopReady)} t={t} />} />
                {reason && <p className="text-sm text-ink-yellow">{reason}</p>}
              </div>
            </div>

            {/* Runner local : identité machine en libre-service (ADR-013). L'app desktop le lance elle-même. */}
            {p.key === "claude-code" && p.available && !IS_DESKTOP && <LocalRunnerSetup />}
            {p.key === "claude-code" && IS_DESKTOP && <DesktopClaudeCodeSetup slug={slug} />}
            {/* Mode interactif : le Claude Code de la personne sur le serveur MCP de l'instance (lot 5). L'app
                desktop le branche elle-même (DesktopClaudeCodeSetup). */}
            {p.key === "claude-code" && slug && !IS_DESKTOP && <ClaudeCodeMcpSetup slug={slug} />}
            {p.key === "github-copilot" && IS_DESKTOP && (
              <DesktopGitHubConnect purpose="Copilot works with your GitHub account: sign in to GitHub to delegate issues to it." />
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Peut-il travailler ? `null` : éteint, ou pas encore vérifié. Claude Code, dans l'app desktop, se vérifie sur l'ordinateur. */
function readyOf(p: DeliveryProvider, desktopReady: boolean | null): boolean | "off" | null {
  if (!p.available) return "off"
  return p.key === "claude-code" && IS_DESKTOP ? desktopReady : p.ready
}

function StateBadge({ ready, t }: Readonly<{ ready: boolean | "off" | null; t: AgentTexts }>) {
  if (ready === null) return null
  if (ready === "off") return <Badge variant="secondary">{t.off}</Badge>
  return ready
    ? <Badge className="bg-tint-green text-ink-green"><Check aria-hidden="true" />{t.ready}</Badge>
    : <Badge className="bg-tint-yellow text-ink-yellow">{t.toSetUp}</Badge>
}

/** Ce que fait l'agent, en une phrase, et ce qu'il lui faut, replié. */
function descriptionFor(p: DeliveryProvider, t: AgentTexts, trial: string): { what: string; needs?: string } {
  if (p.key === TRIAL_AGENT) return { what: trial }
  if (p.key === "claude-code") return p.available ? { what: t.claudeCode } : { what: t.claudeCodeOff, needs: t.claudeCodeOffNeeds }
  if (p.key === "github-copilot") {
    if (IS_DESKTOP) return { what: t.copilotDesktop, needs: t.copilotDesktopNeeds }
    return p.available ? { what: t.copilot, needs: t.copilotNeeds } : { what: t.copilotOff, needs: t.copilotOffNeeds }
  }
  return { what: p.available ? t.other : t.otherOff }
}
