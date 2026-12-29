"use client"

import { useId, useState } from "react"
import { Loader2, ShieldQuestion } from "lucide-react"
import { toast } from "sonner"

import { ApprovalCommand } from "@/components/sheets/approval-command"
import { DeliveryPreview } from "@/components/sheets/delivery-preview"
import { Button } from "@/components/ui/button"
import type { DeliveryChoice, DeliveryRunApproval } from "@/lib/api/delivery-service"
import { foldedRequest, readsTheWeb } from "@/lib/delivery/approval-command"
import { againLine, approvalWords, deadlineText, leavesLine, unshownLine, visibilityAgainLine, visibilityUnknown } from "@/lib/delivery/approval-words"
import { fillText } from "@/lib/delivery/result-card"
import { obligationWords } from "@/lib/rules/rule-words"
import { requestWant, requestWords, type SequencedRun } from "@/lib/delivery/mission-sequence"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { parseServerDate } from "@/lib/utils/server-date"

/** Minutes entières avant l'échéance d'une demande (0 si elle est passée). */
function minutesLeft(expiresAt: string | null): number {
  if (!expiresAt) return 0
  return Math.max(0, Math.ceil((parseServerDate(expiresAt).getTime() - Date.now()) / 60_000))
}

function Said({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd className="break-words text-foreground">{children}</dd>
    </div>
  )
}

/** Pourquoi la décision n'a pas été enregistrée : la phrase du serveur, sinon la nôtre. */
function decisionFailed(fallback: string): void {
  toast.error(useDeliveryStore.getState().decisionError || fallback)
}

/**
 * « Accorder » (R78, séance n°13) : la demande dite en mots, ce que l'agent veut faire, pourquoi on la pose (la raison
 * de la règle), sa tâche, ce qui se passe si l'on refuse ; la commande reste repliée (R49, R133), entière derrière un clic,
 * avant les boutons. Un accord de l'agent vaut pour le reste de la mission (R46) ; une demande de TaskForce lui-même (une
 * sortie, un départ), ou une décision qui lie (une règle de l'entreprise, des obligations, le socle), vaut une fois. Sans
 * réponse, c'est non, et le déroulé le dit ensuite. `compact` : dans la conversation et sur l'issue, une ligne, la commande
 * repliée et les deux boutons (ce qui attend se montre là où l'on regarde) ; le pourquoi se lit dans la vue du travail.
 * Une lecture du web montre son adresse ou sa requête entière, dépliée, sur l'une et l'autre carte : c'est tout ce que la
 * personne a à juger (R159 de #570, M3). Une poussée qu'une pull request suivra (B2) montre la pull request telle qu'elle
 * partira, en entier, et offre trois choix : la poussée et la pull request, la poussée seule, ou rien ; sur la carte
 * compacte, la pull request ne s'accorde qu'une fois montrée. Elle dit alors les deux gestes, la poussée et la pull request,
 * et, à côté des boutons qui restent en vue (B2, B3 de #609), qui pourra lire la pull request et ce qu'elle déclenche.
 * En tête, avant le texte de la pull request, une ligne dit ce qui part ; une pull request que la personne avait accordée
 * avec sa poussée dit pourquoi elle se redemande ; une poussée dont les commits ne tiennent pas sur la carte dit combien
 * partent, et que la pull request se demandera après elle.
 */
export function PendingApproval({ slug, runId, approval, goal, run, compact = false, showCommand = false }: Readonly<{
  slug: string
  runId: number
  approval: DeliveryRunApproval
  goal?: string
  run: SequencedRun
  compact?: boolean
  /** L'interrupteur « Show commands » de la vue du travail est mis. */
  showCommand?: boolean
}>) {
  const t = usePreferencesStore((s) => s.t.missions)
  const sequence = usePreferencesStore((s) => s.t.missionSequence)
  const rulesText = usePreferencesStore((s) => s.t.rules)
  const decide = useDeliveryStore((s) => s.decideApproval)
  const [busy, setBusy] = useState<"allow" | "deny" | "push" | null>(null)
  // Une commande repliée ne s'accorde qu'une fois montrée entière : sa fin ne se cache pas sous les boutons (R159 de #567, M1).
  // L'adresse ou la requête d'une lecture du web se montre toujours, entière (R159 de #570, M3).
  const [unfolded, setUnfolded] = useState(false)
  const web = readsTheWeb(approval)
  const unread = foldedRequest(approval) && !unfolded
  const delivery = approval.delivery ?? null
  const covers = approval.coversPullRequest === true && delivery !== null
  // La pull request qui partira se lit avant de s'accorder : montrée d'emblée sur la carte entière, derrière un clic sur la
  // carte compacte (B2).
  const [prShown, setPrShown] = useState(!compact)
  const prUnread = delivery !== null && !prShown
  const hintId = useId()
  const prHintId = useId()
  const dt = t.delivery
  const asked = approvalWords(approval, t, requestWant(approval, run, sequence))
  // La poussée qui couvre sa pull request le dit dès le titre, avec le verbe de ses boutons (B2, m6 de #609).
  // Une poussée dont TaskForce n'a pas pu lire la visibilité ne se dit pas privée.
  const unsure = visibilityUnknown(approval)
  const words = covers && delivery
    ? { ...asked, title: `${t.taskforce} ${t.wantsTo} ${dt.want}`, will: fillText(dt.will, { repo: delivery.repo }), ifRefused: dt.ifRefused }
    : unsure ? { ...asked, will: dt.willUnsure } : asked
  // Une décision qui lie (une règle de l'entreprise, des obligations, le socle) ne s'accorde qu'une fois.
  const forMission = approval.askedBy !== "runner" && !approval.binding
  // Le socle de TaskForce demande, pas une règle de l'espace : la carte le dit (R161 de #570, F5).
  const floorAsks = approval.rule != null && Object.prototype.hasOwnProperty.call(rulesText.floor, approval.rule)
  const deadline = deadlineText(minutesLeft(approval.expiresAt), t)
  // Une règle de l'entreprise désigne qui accorde (R98) : la carte dit qui, et combien de personnes.
  const obligations = obligationWords(approval, rulesText)
  const waiting = obligations.length > 0 ? obligations.join(" ") : t.waitingFor
  // Ce qui se lit avant tout le reste : ce qui part, pourquoi la carte se redemande, ce qu'elle ne peut pas montrer.
  const leaves = delivery ? leavesLine(delivery, t, approval.unshownCommits) : null
  const again = approval.notCovered ? againLine(approval.notCovered, t) : visibilityAgainLine(approval, t)
  const unshown = !delivery && approval.unshownCommits ? unshownLine(approval.unshownCommits, t) : null
  const first = [again, leaves, unshown].filter((line): line is string => line !== null)
  // La demande en gris, sous le titre ; pas quand le titre la dit déjà mot pour mot (n4 de #614).
  const request = requestWords(approval, run, sequence)
  const repeats = words.title.toLowerCase().includes(request.toLowerCase())

  async function onDecide(allow: boolean) {
    setBusy(allow ? "allow" : "deny")
    const ok = await decide(slug, runId, approval.id, allow, allow && forMission)
    setBusy(null)
    if (ok) toast.success(allow ? (forMission ? t.allowedForMission : t.allowed) : t.refused)
    else decisionFailed(t.decideFailed)
  }

  async function onDeliver(choice: DeliveryChoice | null) {
    setBusy(choice === "PUSH_AND_OPEN" ? "allow" : choice === "PUSH_ONLY" ? "push" : "deny")
    const ok = await decide(slug, runId, approval.id, choice !== null, false, null, choice)
    setBusy(null)
    if (ok) toast.success(choice === "PUSH_AND_OPEN" ? dt.allowedBoth : choice === "PUSH_ONLY" ? dt.allowedPush : dt.refused)
    else decisionFailed(t.decideFailed)
  }

  // Pendant la réponse, le bouton garde son libellé à côté de la roue : il ne rétrécit pas, et son nom se lit (m9 de #609).
  const spin = <Loader2 className="size-3 animate-spin" aria-hidden="true" />
  const label = (when: typeof busy, text: string) => busy === when ? <>{spin}{text}</> : text
  const deliveryButtons = (
    <div className="flex flex-wrap items-center gap-2">
      {/* « Don't push » se tient à l'écart des deux autres, discret (m6 de #609). */}
      <Button variant="ghost" size="sm" className="mr-3 h-7 px-2.5 text-[11px]" disabled={busy !== null} onClick={() => onDeliver(null)}>
        {label("deny", dt.dontPush)}
      </Button>
      <Button variant="outline" size="sm" className="h-7 px-2.5 text-[11px]" disabled={busy !== null || unread}
        onClick={() => onDeliver("PUSH_ONLY")} aria-describedby={unread ? hintId : undefined}>
        {label("push", dt.pushOnly)}
      </Button>
      <Button size="sm" className="h-7 px-2.5 text-[11px]" disabled={busy !== null || unread || prUnread}
        onClick={() => onDeliver("PUSH_AND_OPEN")} aria-describedby={prUnread ? prHintId : unread ? hintId : undefined}>
        {label("allow", dt.pushAndOpen)}
      </Button>
      {unread && <span id={hintId} className="text-[11px] text-muted-foreground">{t.commandShowAllFirst}</span>}
      {prUnread && <span id={prHintId} className="text-[11px] text-muted-foreground">{dt.showFirst}</span>}
    </div>
  )

  const buttons = covers ? deliveryButtons : (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" className="h-7 px-2.5 text-[11px]" disabled={busy !== null} onClick={() => onDecide(false)}>
        {label("deny", t.refuse)}
      </Button>
      <Button size="sm" className="h-7 px-2.5 text-[11px]" disabled={busy !== null || unread || prUnread} onClick={() => onDecide(true)}
        aria-describedby={prUnread ? prHintId : unread ? hintId : undefined}>
        {label("allow", forMission ? t.allowForMission : t.allowOnce)}
      </Button>
      {unread && <span id={hintId} className="text-[11px] text-muted-foreground">{t.commandShowAllFirst}</span>}
      {prUnread && <span id={prHintId} className="text-[11px] text-muted-foreground">{dt.showFirst}</span>}
    </div>
  )

  // Qui pourra lire la pull request, et ce qu'elle déclenche, à côté des boutons : sur un dépôt public, plus que le code part.
  // Une visibilité inconnue ne s'accorde pas avec la poussée : le serveur ne propose pas les trois choix.
  const reach = delivery && approval.canDecide ? (
    <div className="flex flex-col gap-0.5 text-[11px]">
      {delivery.visibility === "public"
        ? <><span className="font-semibold text-ink-yellow">{dt.public}</span><span className="text-muted-foreground">{dt.publicCarries}</span></>
        : delivery.visibility === "private" ? <span className="text-muted-foreground">{dt.private}</span> : null}
      <span className="text-muted-foreground">{dt.starts}</span>
    </div>
  ) : null

  if (compact) {
    return (
      <div className="flex flex-col gap-1.5 border border-shape-yellow/50 bg-tint-yellow px-2.5 py-2 text-xs" role="group" aria-label={words.title}>
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <ShieldQuestion className="size-3.5 shrink-0 text-ink-yellow" aria-hidden="true" />
          <span className="min-w-0 break-words">{words.title}</span>
        </span>
        {first.map((line) => <span key={line} className="break-words text-foreground">{line}</span>)}
        {approval.canDecide && <ApprovalCommand tool={approval.tool} text={approval.summary} whole={web} onUnfold={() => setUnfolded(true)} />}
        {approval.canDecide && delivery && <DeliveryPreview delivery={delivery} folded onShow={() => setPrShown(true)} />}
        {approval.canDecide ? (
          // Les boutons restent en vue quand la pull request ouverte remplit la colonne (B3 de #609).
          <div className="sticky bottom-0 flex flex-col gap-1 bg-tint-yellow py-1">{reach}{buttons}</div>
        ) : <span className="text-[11px] text-muted-foreground">{waiting}</span>}
        {approval.canDecide && obligations.length > 0 && <span className="text-[11px] text-muted-foreground">{obligations.join(" ")}</span>}
        <span className="text-[11px] text-muted-foreground">{deadline}</span>
      </div>
    )
  }

  return (
    <div className="flex flex-col border border-shape-yellow/50 bg-background text-xs" role="group" aria-label={words.title}>
      <div className="flex flex-col gap-0.5 border-b border-shape-yellow/40 bg-tint-yellow px-2.5 py-2">
        <span className="flex items-center gap-1.5 font-semibold text-foreground">
          <ShieldQuestion className="size-3.5 shrink-0 text-ink-yellow" aria-hidden="true" />
          {words.title}
        </span>
        {first.map((line) => <span key={line} className="break-words font-medium text-foreground">{line}</span>)}
        {!repeats && <span className="break-words text-muted-foreground">{request}</span>}
      </div>
      <dl className="flex flex-col gap-1.5 px-2.5 py-2">
        <Said label={t.willDo}>{words.will}</Said>
        <Said label={t.whyWeAsk}>{words.why}</Said>
        {goal && <Said label={t.understood}>{goal}</Said>}
        <Said label={t.ifRefused}>{words.ifRefused}</Said>
      </dl>
      <div className="flex flex-col gap-1.5 px-2.5 pb-2">
        {delivery && <DeliveryPreview delivery={delivery} />}
        <ApprovalCommand tool={approval.tool} text={approval.summary} open={showCommand} whole={web} onUnfold={() => setUnfolded(true)} />
      </div>
      {/* La rangée des boutons, avec ce qu'il faut savoir pour choisir, reste en vue pendant qu'on lit (B2, B3 de #609). Enfant
          de la carte elle-même : elle se voit dès l'ouverture, même quand le haut de la carte prend tout l'écran (m7 de #614). */}
      {approval.canDecide && (
        <div className="sticky bottom-0 z-10 flex flex-col gap-1 border-t border-shape-yellow/40 bg-background px-2.5 py-1.5">
          {reach}
          {buttons}
        </div>
      )}
      <div className="flex flex-col gap-1.5 px-2.5 pb-2.5">
        {approval.canDecide ? (
          <>
            {/* L'aide redit les noms des boutons : elle se lit une fois, hors de la rangée qui reste en vue. */}
            {covers && <span className="text-[11px] text-muted-foreground">{dt.hint}</span>}
            {obligations.length > 0 && <span className="text-[11px] text-muted-foreground">{obligations.join(" ")}</span>}
            <span className="text-[11px] text-muted-foreground">{deadline}</span>
            {forMission && <span className="text-[11px] text-muted-foreground">{t.forMissionHint}</span>}
            {approval.binding && <span className="text-[11px] text-muted-foreground">{floorAsks ? t.onceHintFloor : t.onceHint}</span>}
          </>
        ) : (
          <span className="text-[11px] text-muted-foreground">{waiting} {deadline}</span>
        )}
      </div>
    </div>
  )
}
