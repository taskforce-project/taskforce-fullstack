"use client"

import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { useSyncExternalStore } from "react"

import { TEAM_CONTACT } from "@/lib/desktop-billing"
import { desktopAccountsOn } from "@/lib/desktop-accounts"

const SOURCE_URL = "https://github.com/taskforce-project/taskforce-fullstack"

const noSubscription = () => () => {}

/**
 * Pages légales de l'app desktop : les projets restent sur l'ordinateur et seul le compte, facultatif, est en ligne
 * (décisions du 28/10 et du 06/12/2026). Ce que le service en ligne garde du compte est dans sa politique à lui
 * (AccountPrivacy).
 *
 * Comptes en ligne éteints (lib/desktop-accounts.ts) : l'app n'a pas de compte, et les comptes en ligne des versions
 * d'avant sont fermés, sans copie. Les pages ne parlent ni de connexion ni de suppression d'un compte : elles disent où
 * écrire pour une question sur ses données. Rendues d'abord comptes éteints, puis selon la coque.
 */
export function DesktopLegal({ kind }: Readonly<{ kind: "legal" | "privacy" }>) {
  const online = useSyncExternalStore(noSubscription, () => desktopAccountsOn(), () => false)
  const contact = (
    <a href={`mailto:${TEAM_CONTACT}`} className="select-text text-foreground underline underline-offset-2">
      {TEAM_CONTACT}
    </a>
  )
  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto max-w-3xl px-6 py-12">
        <Link
          href="/"
          className="mb-8 inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </Link>

        <h1 className="mb-8 text-3xl font-bold text-foreground">
          {kind === "legal" ? "Legal notices" : "Privacy"}
        </h1>

        <div className="space-y-6 text-sm leading-relaxed text-muted-foreground">
          {kind === "legal" ? (
            <>
              <p>
                TaskForce Desktop is published by Pierre Michel (individual publisher; sole-proprietor registration in
                progress), who is also the director of publication. For any legal inquiry, contact{" "}
                <a href="mailto:contact@taskforce-project.fr" className="text-foreground underline underline-offset-2">
                  contact@taskforce-project.fr
                </a>
                .
              </p>
              <p>
                TaskForce is open-source software released under the{" "}
                <a href={`${SOURCE_URL}/blob/main/LICENSE`} className="text-foreground underline underline-offset-2">
                  AGPL-3.0 license
                </a>
                , provided as is. The source code is available at{" "}
                <a href={SOURCE_URL} className="text-foreground underline underline-offset-2">
                  {SOURCE_URL.replace("https://", "")}
                </a>
                .
              </p>
              <p>
                The app runs on this computer and keeps your projects on it.
                {online && " Your TaskForce account is online: the terms of the TaskForce web service apply to the account itself."}
              </p>
            </>
          ) : (
            <>
              <p>
                Your projects, issues, notes and files are stored on this computer, in the app&apos;s folder. They leave
                it only when you ask: when you connect a tool, or delegate work to an agent.
              </p>
              {online ? (
                <p>
                  A TaskForce account is optional, and it is online. If you sign in, the app takes your name, email
                  address and profile photo from it; the photo is downloaded once on this computer.
                </p>
              ) : (
                <p>
                  TaskForce needs no account. The online accounts of earlier versions are closed, and we have no copy of
                  them. A question about your data? Write to us at {contact}.
                </p>
              )}
              <p>
                By default, the AI features use Ollama on this computer. If you choose another provider in Settings, AI,
                what you send to the AI features goes to that provider. Claude Code works on this computer and sends its
                work to Anthropic under your own account; GitHub Copilot works in GitHub&apos;s cloud; GitHub features
                go through your GitHub command-line tool.
              </p>
              <p>
                What you say into the microphone is transcribed on this computer and the audio goes nowhere. After its
                first start, the app downloads the speech model once from Hugging Face, which receives that request: it
                is Parakeet TDT 0.6b v3 by NVIDIA, under the CC BY 4.0 license.
              </p>
              <p>
                The app checks GitHub for new versions. It sends no usage data. You can export your data in Settings,
                Privacy &amp; Data{online ? ", and delete your account from your online account page (Settings, Account)" : ""}.
              </p>
              <p>Last updated: 28 December 2026.</p>
            </>
          )}
        </div>
      </div>
    </main>
  )
}
