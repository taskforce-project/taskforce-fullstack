import type { ReactNode, Ref } from "react"

import { SectionHeader } from "@/components/ui/section-header"

/**
 * Un bloc d'une section des réglages : son titre, une phrase, et son contenu directement dessous. Pas de cadre ni de filet :
 * la taille du titre et l'air suffisent à les séparer. Sans titre quand il est le premier de sa section : le titre de la
 * page le dit déjà.
 *
 * Un bloc qu'un lien peut viser (cf. `useSettingsFocus`) donne `target`, la section et son titre, qui peut alors prendre le
 * focus.
 */
export function SettingsBlock({ title, description, help, actions, danger = false, target, children }: Readonly<{
  title?: string
  description?: ReactNode
  help?: ReactNode
  actions?: ReactNode
  danger?: boolean
  target?: { section: Ref<HTMLElement>; heading: Ref<HTMLHeadingElement> }
  children: ReactNode
}>) {
  return (
    <section ref={target?.section} className="flex flex-col gap-4 pb-6 last:pb-0">
      {title && (
        <SectionHeader title={title} description={description} help={help} actions={actions} danger={danger} headingRef={target?.heading} />
      )}
      {children}
    </section>
  )
}
