<p align="center">
  <a href="https://taskforce-project.fr">
    <img src=".github/assets/hero.jpg" alt="TaskForce: hand the work to AI, keep the proof. The record of a mission, checked: what the agent did, what you allowed and the tests." width="100%" />
  </a>
</p>

<p align="center">
  <b>TaskForce is a free, open source desktop app to hand work to an AI, then show anyone what it did and what you allowed, with a record they can check.</b><br />
  Each mission Claude Code runs leaves that record. Agents work on their own branch, ask before anything risky, and never merge without you.
</p>

<p align="center">
  <a href="https://taskforce-project.fr/download"><b>Download</b></a>
  &nbsp;·&nbsp;
  <a href="https://taskforce-project.fr"><b>Website</b></a>
  &nbsp;·&nbsp;
  <a href="https://docs.taskforce-project.fr"><b>Documentation</b></a>
  &nbsp;·&nbsp;
  <a href="./SELF_HOSTING.md"><b>Self-hosting</b></a>
  &nbsp;·&nbsp;
  <a href="./CONTRIBUTING.md"><b>Contributing</b></a>
</p>

<p align="center">
  <a href="https://github.com/taskforce-project/taskforce-fullstack"><img src="https://img.shields.io/badge/Star%20on%20GitHub-191715?logo=github&logoColor=white" alt="Star TaskForce on GitHub" /></a>
  <a href="https://github.com/taskforce-project/taskforce-fullstack/releases/tag/desktop-latest"><img src="https://img.shields.io/github/v/release/taskforce-project/taskforce-fullstack?include_prereleases&filter=desktop-v*&label=latest%20release&color=2f6bf6" alt="Latest desktop release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-191715" alt="License: AGPL-3.0" /></a>
  <a href="https://taskforce-project.fr/download"><img src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Linux-191715" alt="Platforms: Windows and Linux" /></a>
</p>

<br />

## Why TaskForce

Coding agents are fast. Working with them is still messy: context gets lost between tools, you can't see what an
agent is doing, and its results land unchecked.

TaskForce puts the plan, the project's memory and the agents in one app, on your computer, with you in charge.

<table>
  <tr>
    <td width="33%" valign="top">
      <b>Context comes with the task</b><br />
      Before it starts, Claude Code searches your notes for the decisions and conventions that relate to the task.
    </td>
    <td width="33%" valign="top">
      <b>Every step in plain sight</b><br />
      Follow each file an agent reads, each edit and each command, live, on the issue it is working on.
    </td>
    <td width="33%" valign="top">
      <b>Nothing ships without you</b><br />
      Risky actions wait for your answer, and the work comes back as a pull request for you to review.
    </td>
  </tr>
</table>

## How it works

1. **Write the issue.** Plan it on the board or in a cycle. Claude Code searches your notes for the decisions that relate to
   it before it starts; Copilot gets the issue's title and description.
2. **Assign it to an agent.** Pick Claude Code or GitHub Copilot in the assignee menu, the way you assign a teammate.
3. **Answer when it asks.** A Claude Code run shows up live on the issue. What the rules don't cover, such as
   installing a package, waits for you to allow or refuse it, and is refused after ten minutes without an answer.
4. **Review the pull request.** Once Claude Code is done, TaskForce runs the project's tests, if you accepted their
   command on this computer. It then pushes the agent's branch and opens the pull request, under your rules. Copilot
   opens its own. Nothing is merged without you.

## A look inside

<p align="center">
  <img src=".github/assets/dashboard.webp" alt="The TaskForce dashboard: operations, queue, recent activity and analytics" width="100%" />
</p>
<p align="center"><sub><b>Dashboard.</b> Your operations, what needs you next and how the work moves, on one screen.</sub></p>

<br />

<p align="center">
  <img src=".github/assets/board.webp" alt="A project board with backlog, priorities, labels and story points" width="100%" />
</p>
<p align="center"><sub><b>Board.</b> One set of issues, seen as a board, a list, a backlog or a roadmap.</sub></p>

<br />

<p align="center">
  <img src=".github/assets/integrations.webp" alt="The integrations catalog: GitHub, Slack, Plane and official MCP servers" width="100%" />
</p>
<p align="center"><sub><b>Integrations.</b> GitHub and Plane built in, Slack too on a self-hosted server, any other tool through its MCP server.</sub></p>

## What you get

**Plan the work.** Board, list, backlog, cycles and roadmap over one set of issues. Subtasks, relations, checklists,
due dates, story points, comments and time tracking come with every issue. My work gathers what needs you across
projects, and a command palette (Ctrl K or Cmd K) gets you anywhere.

**Keep the project's memory.** Specs and decisions are kept as Markdown notes that the assistant and Claude Code search
and cite, and that you open from the command palette. Their search finds a decision by what it means, not only by its
words, when an embedding model is available. Notes can be imported from Plane, and from GitHub and Slack on a self-hosted
server.

**Delegate to coding agents.** Claude Code runs on your computer with your own installation and your own account:
TaskForce never sees your Claude credentials. The GitHub Copilot coding agent works in GitHub's cloud under your
GitHub account. When a project has no repository, Claude Code answers with a comment instead: research, a draft, a
summary.

**Ask and measure.** An assistant answers questions about your projects in plain words, from your board and your notes,
and can use the tools you connect. Analytics are computed from your own board, without a spreadsheet.

**Connect your tools.** GitHub links pull requests and commits to issues and keeps their status up to date. On a
self-hosted server, Slack sends notifications per channel and event; the desktop app doesn't have them yet. Any MCP
server connects with one-click OAuth or a token; the catalog lists the official servers of about a hundred tools, of
which only Linear's was tried end to end so far. Outgoing webhooks are signed with HMAC-SHA256 and retried.

**Use the AI you choose.** A local model through Ollama, free and private, any OpenAI-compatible API with your own key
(OpenAI, Groq, Mistral, OpenRouter, LM Studio) or Anthropic's API. Without AI, the board, your notes and analytics keep
working.

## Private by design

- **Your work stays on your computer.** Projects, notes, attachments and settings live in the app's data folder. The
  app needs no account and sends nothing to a server of ours.
- **Nothing leaves unless you connect it.** The app makes at most two connections of its own: it checks this
  repository's releases for a new version, and downloads its speech model once from Hugging Face. Every other one is
  something you set up. The app sends no usage data.
- **Secrets stay in your system's keychain.** API keys and tokens are never stored in plain text.
- **Agents run inside fixed limits.** Each run works on its own branch. By default, Claude Code may read, edit and
  commit in its copy. What the rules don't cover, such as installing a package, waits for your approval. It can't push,
  or run `npm test` or `npm run` (nor their yarn and pnpm forms). Agents never delete anything in TaskForce. Missions
  don't start on public repositories yet.
- **Your data is copied before an update changes it.** The app keeps the three most recent copies of its database.

The full picture, connection by connection, is on the [security page](https://taskforce-project.fr/security).
To report a vulnerability, follow [SECURITY.md](./SECURITY.md).

## Download

| Platform | Package |
| --- | --- |
| Windows 10 and 11 | [Microsoft Store](https://apps.microsoft.com/detail/9PFC2ML6X5SF), or an installer (`.exe`) |
| Linux | `.deb` package or AppImage |
| macOS | Coming soon |

Get the current release on the [download page](https://taskforce-project.fr/download) or in the
[GitHub releases](https://github.com/taskforce-project/taskforce-fullstack/releases/tag/desktop-latest). Every
installer is scanned by VirusTotal, and the download page shows each report next to its file. The Store version is
signed by Microsoft. The `.exe` installer is not code-signed yet: the
[code signing policy](https://taskforce-project.fr/code-signing-policy) explains how the installers are built and how
to check a download.

You need a 64-bit computer with 8 GB of memory, and no account: the first time you open the app, type your name and
start. The app also works offline. To delegate, install Claude Code and sign in with your own account, or use GitHub
Copilot's coding agent.

Installed apps update themselves: they check for a new release at start and every six hours, download it in the
background and install it when you quit. The Microsoft Store updates its own version.

**Coming from the TaskForce web app?** It is no longer online. If you exported a workspace file from it, the desktop
app can import it: see [the web app's page](https://taskforce-project.fr/migrate).

**Prefer a server for your team?** The same app runs as a self-hosted web app with Docker:

```bash
git clone https://github.com/taskforce-project/taskforce-fullstack.git
cd taskforce-fullstack
./scripts/selfhost-init.sh        # Windows PowerShell: .\scripts\selfhost-init.ps1
docker compose up -d --build
```

Then open <http://localhost:3000> and create your account. [SELF_HOSTING.md](./SELF_HOSTING.md) covers AI, email,
access from other machines, coding agents, updates and backups.

## Architecture

The desktop app is the whole product, packed for one person. Its shell starts a complete local stack at each launch
and keeps it on your computer.

```mermaid
flowchart TB
    subgraph PC["Your computer"]
        direction TB
        SHELL["Desktop shell, Electron 44<br/>window, updates, keychain"]
        subgraph STACK["Local stack on 127.0.0.1"]
            direction LR
            UI["Interface<br/>Next.js 16, React 19"] --> API["API<br/>Spring Boot 4, Java 21"] --> DB[("PostgreSQL 18<br/>with pgvector")]
        end
        subgraph WORK["Agents and AI"]
            direction LR
            RUN["Runner"] --> CC["Claude Code<br/>your install, your login"]
            OLL["Ollama<br/>optional"]
        end
        SHELL --> STACK
        SHELL --> WORK
        API --> OLL
    end

    subgraph OUT["Outside your computer"]
        direction LR
        UPD["GitHub releases, Hugging Face<br/>updates, speech model"]
        LLM["OpenAI-compatible or Anthropic API<br/>your own key"]
        EXT["GitHub, Copilot, MCP servers<br/>what you connect"]
        UPD ~~~ LLM ~~~ EXT
    end

    PC -.-> OUT

    classDef tf fill:#eef3ff,stroke:#2f6bf6,color:#191715
    classDef plain fill:#ffffff,stroke:#a8a29b,color:#191715
    classDef ext fill:#ffffff,stroke:#a8a29b,color:#191715,stroke-dasharray:4 3
    class SHELL,UI,API,DB,RUN tf
    class CC,OLL plain
    class UPD,LLM,EXT ext
    style PC fill:#fbfaf9,stroke:#d6d3ce,color:#57534d
    style STACK fill:#ffffff,stroke:#e6e4e0,color:#57534d
    style WORK fill:#ffffff,stroke:#e6e4e0,color:#57534d
    style OUT fill:#ffffff,stroke:#d6d3ce,color:#57534d,stroke-dasharray:4 3
```

- **One origin, one key.** A local proxy serves the interface and the API on 127.0.0.1. A launch token drawn at each
  start is the only way into the API.
- **One database per profile.** PostgreSQL 18 with pgvector ships inside the app, with a cluster for each profile.
- **No account.** A profile starts with the name you type. The code for online accounts is there, switched off
  ([`online-accounts.ts`](./desktop/src/online-accounts.ts)): the released app calls no sign-in service.
- **AI from the API.** The API talks to the provider chosen in Settings itself: Ollama, an OpenAI-compatible API or
  Anthropic's API. The shell hands it that choice with the key from the keychain, and a change applies without a
  restart.
- **Claude Code through the runner.** The shell starts the runner with a secret drawn at each start; the runner claims
  delegated issues and drives your own Claude Code.

### Stack

<!-- BADGES:START -->
![Version](https://img.shields.io/badge/Version-1.19.0-blue.svg)
![License](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)
![Java](https://img.shields.io/badge/Java-21-orange.svg)
![Spring Boot](https://img.shields.io/badge/Spring_Boot-4.0.6-brightgreen.svg)
![Next.js](https://img.shields.io/badge/Next.js-16.4.5-black.svg)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-blue.svg)
![Keycloak](https://img.shields.io/badge/Keycloak-26.5.2-blue.svg)
![Self-hosted](https://img.shields.io/badge/Self--hosted-Docker-blue.svg)
<!-- BADGES:END -->

| Layer | Technology |
| --- | --- |
| Desktop shell | Electron 44, electron-builder, electron-updater; Microsoft Store package, NSIS installer, `.deb` and AppImage |
| Interface | Next.js 16, React 19, TypeScript, Tailwind CSS, Zustand |
| API | Java 21, Spring Boot 4, Flyway |
| Data | PostgreSQL 18 with pgvector, embedded in the desktop app |
| AI | Ollama, any OpenAI-compatible API or Anthropic's API, through the model gateway in the API |
| Coding agents | Local runner (Node.js) for Claude Code; GitHub Copilot coding agent |
| Accounts | None in the desktop app; Keycloak on a self-hosted server |
| Website and docs | Astro, Fern |

| Folder | What it is |
| --- | --- |
| [`desktop`](./desktop) | The desktop app shell (Electron) |
| [`backend/tf-api`](./backend/tf-api) | The API |
| [`frontend`](./frontend) | The interface, shared by the desktop app and the self-hosted server |
| [`taskforce-runner`](./taskforce-runner) | The local runner for Claude Code |
| [`taskforce-plugin`](./taskforce-plugin) | The Claude Code plugin (`/taskforce`) |
| [`keycloak`](./keycloak) | Sign-in realms |
| [`landing-page`](./landing-page) | The website, taskforce-project.fr |
| [`fern`](./fern) | The documentation, docs.taskforce-project.fr |
| [`marketing`](./marketing) | Launch emails and the Microsoft Store listing |

## Engineering

- **Tested in CI.** GitHub Actions runs the checks of each part: more than 1,800 backend tests against a real
  PostgreSQL with pgvector, and more than 1,100 frontend tests with coverage thresholds. The tests of the desktop shell
  run before every desktop build.
- **Scanned continuously.** CodeQL, Semgrep and Trivy run on every pull request, npm audit on those that change the
  website, and OWASP ZAP scans the web app every week.
- **Released by the pipeline.** Each part carries its own version from the labels of its pull requests. Desktop
  installers are built for each system by GitHub Actions, published as GitHub releases, then scanned by VirusTotal.
- **Decisions on record.** Architecture decisions, contracts, runbooks and security notes live in a
  [separate repository](https://github.com/taskforce-project/taskforce-docs), in French.

## Develop and contribute

[CONTRIBUTING.md](./CONTRIBUTING.md) sets up the development stack and explains how a change lands: branch from
`dev`, one concern per commit, a release label on each pull request. Coding assistants read
[AGENTS.md](./AGENTS.md), which lists the rules the code relies on. [desktop/README.md](./desktop/README.md) builds
and runs the desktop app from source.

Found a bug or have an idea? [Open an issue](https://github.com/taskforce-project/taskforce-fullstack/issues).

## Support the project

<p align="center">
  <a href="https://github.com/taskforce-project/taskforce-fullstack/stargazers">
    <img src=".github/assets/support.jpg" alt="Star TaskForce on GitHub" width="100%" />
  </a>
</p>

TaskForce is built in the open. If it is useful to you, or you want it to exist, help it grow:

- **Star the repository.** It is the simplest way to support the project, and it helps other teams find it.
- **Watch the releases.** Click Watch, then Custom, then Releases, to hear about each new version.
- **Follow [taskforce-project](https://github.com/taskforce-project)** on GitHub.
- **Share it** with a team that works with coding agents.

<p align="center">
  <a href="https://github.com/taskforce-project/taskforce-fullstack"><img src="https://img.shields.io/badge/Star%20on%20GitHub-191715?style=for-the-badge&logo=github&logoColor=white" alt="Star on GitHub" /></a>
  <a href="https://github.com/taskforce-project/taskforce-fullstack/releases"><img src="https://img.shields.io/badge/Watch%20releases-2f6bf6?style=for-the-badge&logo=github&logoColor=white" alt="Watch releases" /></a>
  <a href="https://github.com/taskforce-project"><img src="https://img.shields.io/badge/Follow%20taskforce--project-191715?style=for-the-badge&logo=github&logoColor=white" alt="Follow taskforce-project" /></a>
</p>

## License

TaskForce is free software under the [GNU Affero General Public License v3.0](./LICENSE). You can use it, change it
and host it, in a company too. If you offer a modified version to users over a network, you must give them the
source code of your changes, under the same license.

The TaskForce name and logo are not covered by this license: if you distribute a modified version, give it another
name. TaskForce is not affiliated with Anthropic or GitHub; Claude Code and GitHub Copilot are used with each
person's own account.

---

<p align="center">
  <sub>Built by <a href="https://github.com/Miche1-Pierre">Pierre Michel</a> · final project of a level 6 RNCP degree, Metz Numeric School · 2025-2026</sub>
</p>
