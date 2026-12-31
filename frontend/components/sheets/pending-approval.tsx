"use client"

import { useId, useRef, useState } from "react"
import { Loader2, ShieldQuestion } from "lucide-react"
import { toast } from "sonner"

import { Fold } from "@/components/ui/fold"
import { ApprovalCommand, UnseenNotice } from "@/components/sheets/approval-command"
import { DeliveryPreview } from "@/components/sheets/delivery-preview"
import { DeliveryRoute } from "@/components/sheets/delivery-route"
import { Button } from "@/components/ui/button"
import type { DeliveryChoice, DeliveryRunApproval } from "@/lib/api/delivery-service"
import { foldedRequest, namedPlainly, readsTheWeb, requestCodes } from "@/lib/delivery/approval-command"
import { againLine, approvalWords, deadlineText, unshownLine, visibilityAgainLine, visibilityUnknown } from "@/lib/delivery/approval-words"
import { fillText } from "@/lib/delivery/result-card"
import { obligationWords } from "@/lib/rules/rule-words"
import { requestWant, requestWords, type SequencedRun } from "@/lib/delivery/mission-sequence"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { useStaysInView } from "@/lib/hooks/use-stays-in-view"
import { usePreferencesStore } from "@/lib/store/preferences-store"
import { cn } from "@/lib/utils"
import { parseServerDate } from "@/lib/utils/server-date"

/** Minutes entières avant l'échéance d'une demande (0 si elle est passée). */
function minutesLeft(expiresAt: string | null): number {
  if (!expiresAt) return 0
  return Math.max(0, Math.ceil((parseServerDate(expiresAt).getTime() - Date.now()) / 60_000))
}

function Said({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="break-words text-foreground">{children}</dd>
    </div>
  )
}

/** Le titre de la carte : l'orange de ce qui attend la personne tient dans l'icône, pas autour de la carte. */
function CardTitle({ title, compact }: Readonly<{ title: string; compact: boolean }>) {
  return (
    <span className={cn("flex items-start text-foreground", compact ? "gap-2 text-sm font-semibold" : "gap-3 text-section")}>
      <span className={cn("flex shrink-0 items-center justify-center rounded-md bg-tint-yellow text-ink-yellow", compact ? "size-6" : "size-8")}>
        <ShieldQuestion className={compact ? "size-4" : "size-5"} aria-hidden="true" />
      </span>
      <span className={cn("min-w-0 break-words", compact ? "pt-0.5" : "pt-1")}>{title}</span>
    </span>
  )
}

/** Pourquoi la carte se redemande, ou ce qu'elle ne peut pas montrer : une phrase à lire avant le reste. */
function Notice({ children }: Readonly<{ children: React.ReactNode }>) {
  return <span className="break-words rounded-md bg-tint-yellow px-3 py-2 font-medium text-foreground">{children}</span>
}

/**
 * La rangée des boutons, sur un fond plein : le texte de la carte défile dessous sans se lire au travers. Collée au bord bas
 * du volet, sa marge comprise (`--pane-end`, que le volet pose) : rien ne dépasse sous elle. Son trait dit où le texte
 * passe dessous. Elle ne colle que s'il reste de quoi lire (`useStaysInView`), et ne monte jamais plus haut que le bloc qui
 * la porte : la carte met son titre et ses avertissements au-dessus de ce bloc.
 */
function Actions({ className, children }: Readonly<{ className: string; children: React.ReactNode }>) {
  const ref = useRef<HTMLDivElement>(null)
  const stays = useStaysInView(ref)
  return (
    <div ref={ref} data-slot="actions" className={cn("z-10 flex flex-col border-t border-border bg-card", stays && "sticky bottom-[var(--pane-end,0px)]", className)}>
      {children}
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
 * repliée et les deux boutons (ce qui attend se montre là où l'on regarde). La raison de la demande se lit toujours, sur
 * l'une et l'autre carte, au-dessus de la rangée des boutons : c'est ce que la personne lit pour décider ; sa tâche et ce qui
 * se passe si l'on refuse sont à un clic, dans la vue du travail.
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
  // Des caractères que l'écran ne montre pas : dit en tête, la commande ouverte juste dessous, avant tout le reste de la
  // carte, et redit au bouton qui accorde. Sinon la commande garde sa place, au plus près des boutons.
  const codes = !compact || approval.canDecide ? requestCodes(approval) : []
  const delivery = approval.delivery ?? null
  const covers = approval.coversPullRequest === true && delivery !== null
  // La pull request qui partira se lit avant de s'accorder : montrée d'emblée sur la carte entière, derrière un clic sur la
  // carte compacte (B2).
  const [prShown, setPrShown] = useState(!compact)
  const prUnread = delivery !== null && !prShown
  const hintId = useId()
  const prHintId = useId()
  const codesId = useId()
  const beforeAllowing = unread ? hintId : codes.length > 0 ? codesId : undefined
  const dt = t.delivery
  const asked = approvalWords(approval, t, requestWant(approval, run, sequence))
  // La poussée qui couvre sa pull request le dit dès le titre, avec le verbe de ses boutons (B2, m6 de #609).
  // Une poussée dont TaskForce n'a pas pu lire la visibilité ne se dit pas privée.
  const unsure = visibilityUnknown(approval)
  const words = covers && delivery
    ? { ...asked, title: `${t.taskforce} ${t.wantsTo} ${dt.want}`, will: fillText(dt.will, { repo: namedPlainly(delivery.repo) }), ifRefused: dt.ifRefused }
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
  const again = approval.notCovered ? againLine(approval.notCovered, t) : visibilityAgainLine(approval, t)
  const unshown = !delivery && approval.unshownCommits ? unshownLine(approval.unshownCommits, t) : null
  const command = (
    <ApprovalCommand tool={approval.tool} text={approval.summary} open={words.openCommand || (compact ? Boolean(words.kept) : showCommand)}
      whole={web} warned={codes.length > 0} onUnfold={() => setUnfolded(true)} />
  )
  const first = (
    <>
      {codes.length > 0 && <><UnseenNotice id={codesId} codes={codes} />{command}</>}
      {again && <Notice>{again}</Notice>}
      {delivery && <DeliveryRoute delivery={delivery} unshown={approval.unshownCommits} />}
      {unshown && <Notice>{unshown}</Notice>}
      <p className="max-w-prose break-words text-foreground"><span className="font-medium">{t.whyWeAsk}: </span>{words.why}</p>
    </>
  )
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
  const size = compact ? "sm" : "default"
  const aside = "text-xs text-muted-foreground"
  const deliveryButtons = (
    <div className="flex flex-wrap items-center gap-2">
      {/* « Don't push » se tient à l'écart des deux autres, discret (m6 de #609). */}
      <Button variant="ghost" size={size} className="mr-3" disabled={busy !== null} onClick={() => onDeliver(null)}>
        {label("deny", dt.dontPush)}
      </Button>
      <Button variant="outline" size={size} disabled={busy !== null || unread}
        onClick={() => onDeliver("PUSH_ONLY")} aria-describedby={beforeAllowing}>
        {label("push", dt.pushOnly)}
      </Button>
      <Button size={size} disabled={busy !== null || unread || prUnread}
        onClick={() => onDeliver("PUSH_AND_OPEN")} aria-describedby={prUnread ? prHintId : beforeAllowing}>
        {label("allow", dt.pushAndOpen)}
      </Button>
      {unread && <span id={hintId} className={aside}>{t.commandShowAllFirst}</span>}
      {prUnread && <span id={prHintId} className={aside}>{dt.showFirst}</span>}
    </div>
  )

  const buttons = covers ? deliveryButtons : (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size={size} disabled={busy !== null} onClick={() => onDecide(false)}>
        {label("deny", t.refuse)}
      </Button>
      <Button size={size} disabled={busy !== null || unread || prUnread} onClick={() => onDecide(true)}
        aria-describedby={prUnread ? prHintId : beforeAllowing}>
        {label("allow", forMission ? t.allowForMission : t.allowOnce)}
      </Button>
      {unread && <span id={hintId} className={aside}>{t.commandShowAllFirst}</span>}
      {prUnread && <span id={prHintId} className={aside}>{dt.showFirst}</span>}
    </div>
  )

  // Qui pourra lire la pull request, et ce qu'elle déclenche, à côté des boutons : sur un dépôt public, plus que le code part.
  // Une visibilité inconnue ne s'accorde pas avec la poussée : le serveur ne propose pas les trois choix.
  const reach = delivery && approval.canDecide ? (
    <div className="flex flex-col gap-0.5">
      {delivery.visibility === "public"
        ? <><span className="font-semibold text-ink-yellow">{dt.public}</span><span className="text-muted-foreground">{dt.publicCarries}</span></>
        : delivery.visibility === "private" ? <span className="text-muted-foreground">{dt.private}</span> : null}
      <span className="text-muted-foreground">{dt.starts}</span>
    </div>
  ) : null

  if (compact) {
    return (
      <div className="flex flex-col gap-2 rounded-lg bg-card px-3.5 pb-3.5 pt-3 text-xs shadow-card" role="group" aria-label={words.title}>
        <CardTitle title={words.title} compact />
        {first}
        {/* Un oui gardé « for this command » se donne la commande sous les yeux : sa boîte est ouverte dès l'arrivée, et la phrase
            et les boutons la suivent dans le fil de la carte, sans jamais passer par-dessus. */}
        {approval.canDecide ? (
          <div className="flex flex-col gap-2">
            {codes.length === 0 && command}
            {delivery && <DeliveryPreview delivery={delivery} folded onShow={() => setPrShown(true)} />}
            {words.kept
              ? <div className="flex flex-col gap-1.5"><span className={aside}>{words.kept}</span>{buttons}</div>
              // Les boutons restent en vue quand la pull request ouverte remplit la colonne (B3 de #609).
              : <Actions className="-mx-3.5 gap-2 px-3.5 py-2.5">{reach}{buttons}</Actions>}
          </div>
        ) : <span className={aside}>{waiting}</span>}
        {approval.canDecide && obligations.length > 0 && <span className={aside}>{obligations.join(" ")}</span>}
        <span className={aside}>{deadline}</span>
      </div>
    )
  }

  return (
    <div className="flex flex-col rounded-lg bg-card text-sm shadow-raised" role="group" aria-label={words.title}>
      <div className="flex flex-col gap-3 px-5 pb-3 pt-5">
        <CardTitle title={words.title} compact={false} />
        {first}
      </div>
      {/* La rangée des boutons, avec ce qu'il faut savoir pour choisir, reste en vue pendant qu'on lit (B2, B3 de #609), dès que
          le titre et ce qui se lit avant tout le reste sont à l'écran (m7 de #614) : elle passe sur la suite, jamais sur eux. */}
      <div className="flex flex-col">
        {/* Ce qui se passe si l'on dit oui se lit d'emblée ; la tâche, et ce qui se passe si l'on refuse, d'un clic. */}
        <div className="flex flex-col gap-3 px-5 pb-5">
          {!repeats && <span className="break-words font-medium text-foreground">{request}</span>}
          <p className="max-w-prose break-words text-foreground"><span className="sr-only">{t.willDo}: </span>{words.will}</p>
          <Fold title={goal ? t.taskAndIfRefused : t.whatIfRefused}>
            <dl className="flex max-w-prose flex-col gap-3">
              {goal && <Said label={t.understood}>{goal}</Said>}
              <Said label={t.ifRefused}>{words.ifRefused}</Said>
            </dl>
          </Fold>
        </div>
        {(delivery || codes.length === 0) && (
          <div className="flex flex-col gap-3 px-5 pb-5">
            {delivery && <DeliveryPreview delivery={delivery} />}
            {codes.length === 0 && command}
          </div>
        )}
        {approval.canDecide && <Actions className="gap-3 px-5 py-3.5">{reach}{buttons}</Actions>}
      </div>
      <div className="flex flex-col gap-1 rounded-b-lg px-5 pb-5 text-xs text-muted-foreground">
        {approval.canDecide ? (
          <>
            {/* L'aide redit les noms des boutons : elle se lit une fois, hors de la rangée qui reste en vue. */}
            {covers && <span>{dt.hint}</span>}
            {obligations.length > 0 && <span>{obligations.join(" ")}</span>}
            <span>{deadline}</span>
            {forMission && <span>{t.forMissionHint}</span>}
            {approval.binding && <span>{floorAsks ? t.onceHintFloor : t.onceHint}</span>}
          </>
        ) : (
          <span>{waiting} {deadline}</span>
        )}
      </div>
    </div>
  )
}
