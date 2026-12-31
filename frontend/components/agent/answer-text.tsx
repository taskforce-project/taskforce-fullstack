"use client"

import { ShieldCheck } from "lucide-react"

import { useAnswerLinks } from "@/components/agent/answer-links"
import { Markdown } from "@/components/ui/lightweight-markdown"
import type { AssistantToolCall } from "@/lib/api/assistant-service"
import { splitAnswer, type AnswerKind } from "@/lib/cortex/taskforce-says"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Le texte d'une réponse de Cortex : son markdown, et ce que TaskForce y dit à la place d'une phrase où Cortex disait
 * avoir fait ce qu'aucune action du tour n'a fait (R116), ou à propos du modèle qui répond (R118), sous son nom et dans
 * son style, jamais mêlé aux mots du modèle. Tout le reste est dit par Cortex (R136), les questions d'un geste comprises :
 * quand leur carte est là (`withCard`), c'est elle qui les montre ; sans elle (une conversation rouverte), elles se lisent
 * comme ses mots. Les issues et les projets que Cortex nomme sont des liens vers leur volet (R120) ; les gestes de la
 * réponse (`toolCalls`) disent quelles issues. `deciding` : la réponse porte une carte où l'on décide ; ses mots se lisent
 * alors comme ceux d'un agent (`quoted`), sans l'allure de la carte, qui est, elle, dans sa propre boîte.
 */
export function AnswerText({ text, withCard = false, deciding = false, toolCalls }: Readonly<{
  text: string
  withCard?: boolean
  deciding?: boolean
  toolCalls?: readonly AssistantToolCall[]
}>) {
  const links = useAnswerLinks(toolCalls)
  return (
    <>
      {splitAnswer(text).map((part, i) => {
        if (part.by === "cortex") return <Markdown key={i} content={part.text} quoted={deciding} renderText={links} />
        if (part.kind === "asks") return withCard ? null : <Markdown key={i} content={part.lines.join("\n\n")} quoted={deciding} renderText={links} />
        return <TaskForceSays key={i} lines={part.lines} kind={part.kind} />
      })}
    </>
  )
}

/**
 * Ce que TaskForce dit, depuis les résultats du tour ou de sa banque ; ce que veut dire le bloc se lit au survol. Les
 * {@code children} suivent ses mots : le geste qu'il propose.
 */
export function TaskForceSays({ lines, kind, children }: Readonly<{
  lines: string[]
  kind?: AnswerKind
  children?: React.ReactNode
}>) {
  const t = usePreferencesStore((s) => s.t.cortex)
  const m = usePreferencesStore((s) => s.t.models)
  const says = kind === "models"
    ? { label: m.saysLabel, hint: m.saysHint, what: m.saysWhat }
    : kind === "done"
      ? { label: t.taskforceSaysLabel, hint: t.taskforceSaysDoneHint, what: t.taskforceSaysDoneWhat }
      : kind === "connections"
        ? { label: t.taskforceSaysConnectionsLabel, hint: t.taskforceSaysConnectionsHint, what: t.taskforceSaysConnectionsWhat }
        : kind === "record"
          ? { label: t.taskforceSaysRecordLabel, hint: t.taskforceSaysRecordHint, what: t.taskforceSaysRecordWhat }
          : { label: t.taskforceSaysLabel, hint: t.taskforceSaysHint, what: t.taskforceSaysWhat }
  return (
    <div
      role="note"
      aria-label={says.label}
      title={says.hint}
      data-by="taskforce"
      className="my-2 flex gap-2 rounded-md bg-tint-blue px-3 py-2"
    >
      <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-ink-blue" aria-hidden="true" />
      <div className="min-w-0 space-y-0.5 text-sm leading-relaxed">
        <p className="text-xs">
          <span className="font-semibold text-ink-blue">{t.taskforceSays}</span>
          <span className="text-muted-foreground"> · {says.what}</span>
        </p>
        {lines.map((line, i) => (
          <p key={i} className="text-foreground">{line}</p>
        ))}
        {children}
      </div>
    </div>
  )
}
