"use client"

import { Counts, FileRow } from "@/components/delivery/mission-changes"
import { Fold } from "@/components/ui/fold"
import type { DeliveryRun } from "@/lib/api/delivery-service"
import { fillText } from "@/lib/delivery/result-card"
import { useDeliveryStore } from "@/lib/store/delivery-store"
import { usePreferencesStore } from "@/lib/store/preferences-store"

/**
 * Les fichiers que la mission a changés, en une ligne, là où l'on juge et avant « Apply » : on n'applique pas sans que ce qui
 * change soit montré. Un clic ouvre la liste sur place, chaque fichier avec son diff. Lu dans ce que le runner a relevé,
 * jamais dans ce que l'agent en dit. Une liste pas encore lue, qui n'a pas pu se lire, ou que le runner n'a pas relevée se dit :
 * jamais une ligne absente. Remettre un fichier et commenter une ligne se font dans le bloc « Changes » de la mission.
 */
export function ChangedFilesLine({ slug, run, nothingToApply, pullRequest, canRetry }: Readonly<{
  slug: string
  run: Pick<DeliveryRun, "id" | "issueId">
  /** La mission n'a rien rendu qui s'applique : la ligne ne dit alors que des fichiers relevés. */
  nothingToApply: boolean
  /** Le résultat a une pull request : les fichiers s'y lisent quand TaskForce n'en a pas la liste. */
  pullRequest: boolean
  /** Faux quand la carte alerte déjà, et propose de relire toute la mission. */
  canRetry: boolean
}>) {
  const t = usePreferencesStore((s) => s.t.missionChanges)
  const changes = useDeliveryStore((s) => s.missionChanges[run.id])
  const failed = useDeliveryStore((s) => s.missionChangesFailed[run.id] ?? false)
  const fetchMissionChanges = useDeliveryStore((s) => s.fetchMissionChanges)

  if (failed) {
    return (
      <p role={canRetry ? "alert" : undefined} className="flex flex-wrap items-baseline gap-x-2 text-ink-red">
        {t.line.failed}
        {canRetry && (
          <button type="button" className="text-foreground underline underline-offset-2" onClick={() => void fetchMissionChanges(slug, run.id)}>
            {t.line.retry}
          </button>
        )}
      </p>
    )
  }
  // Une liste lue pendant que l'agent travaillait n'est pas encore celle du résultat.
  if (!changes || changes.live) return <p role="status" className="text-muted-foreground">{t.line.reading}</p>

  const count = changes.files.length + changes.more
  if (count === 0) {
    // Un résultat qui s'applique et une liste vide : le runner n'a rien relevé, ce qui ne veut pas dire que rien n'a changé.
    if (nothingToApply) return null
    return <p className="text-foreground">{t.line.unknown}{pullRequest && ` ${t.line.onPullRequest}`}</p>
  }
  return (
    <Fold variant="row" title={
      <>
        {count === 1 ? t.line.one : fillText(t.line.many, { count })}
        {changes.mode === "repo" && <>, <Counts added={changes.added} removed={changes.removed} t={t} /></>}
      </>
    }>
      <ul aria-label={t.line.list} className="-mx-2 flex flex-col">
        {changes.files.map((file) => (
          <FileRow key={file.path} slug={slug} issueId={run.issueId} runId={run.id} file={file} canRevert={false} canComment={false}
            error={undefined} t={t} />
        ))}
      </ul>
      {changes.more > 0 && <p className="pt-1 text-xs text-muted-foreground">{fillText(t.more, { count: changes.more })}</p>}
    </Fold>
  )
}
