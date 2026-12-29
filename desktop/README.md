# TaskForce Desktop

The desktop app runs TaskForce for one person on their computer: projects, Brain OS, AI and coding agents, with the
data on the disk. It needs no account: the person types a name and starts, and nothing is sent to our service.

- **Online accounts, off for now.** Until our account service is online, the app never calls it: no sign-in, no
  license renewal, no account photo, no payment (`src/online-accounts.ts`). Two switches go together:
  `PRODUCTION_ACCOUNTS` in the shell, or `TF_DESKTOP_ACCOUNTS=1` in a development build only, and
  `NEXT_PUBLIC_ACCOUNTS=true` when the interface is built (`frontend/lib/desktop-accounts.ts`). The interface shows
  accounts only with both; what the shell asks the service follows the shell's switch alone, so the release keeps the
  two equal, and a test compares the shell's with the release workflow's. With accounts off, a profile already linked
  to an account opens as it does offline, with no question; from Settings > Account, other work linked to an account
  opens after a confirmation that names the account, without signing in. The link is kept and none of your work is
  deleted. Work that an earlier version left in a folder under an account, with nobody signed in, opens the same way
  (`src/earlier-work.ts`): the shell reads the account in the folder's own database (`postgres --single`, without a
  port, and it changes nothing in the tables), only where the computer keeps that database's password under an
  identifier that gives the folder's name, and only when the database names that one account. The welcome offers it
  above the name, and Settings > Account lists it with the other work; it becomes a profile linked to that account,
  with no session. A folder that can't be read doesn't open, and the app says where to write. The rest of this page
  describes the app with accounts on.

This folder holds the Electron shell. The app itself is the rest of the repository, packed as resources:

| Resource | From | What runs |
| --- | --- | --- |
| `jre/` | a JDK 21 (`jlink`) | the Java of the backend |
| `backend/` | `backend/tf-api` | the API, with the Spring profile `desktop` |
| `postgres/` | the `desktop-postgres` workflow | PostgreSQL 18 with pgvector, one cluster per profile; on Windows, the empty cluster and `pgcmd.exe` of the Store version |
| `frontend/` | `frontend`, built with `NEXT_PUBLIC_DESKTOP=true` | the interface, a Next standalone server |
| `runner/` | `taskforce-runner` | the runner that lets Claude Code work on delegated tasks |

## How it works

- **Profiles, with or without an account.** The account is optional. The work of a person lives in a profile
  (`src/profiles.ts`): its data folder, settings and secrets. On the first start the person types a name and gets
  started, or signs in; when an earlier version left folders on the computer, the welcome invites to sign in to find
  that work. An account links to a profile and unlinks from it without moving anything. A sign-in opens the profile
  already linked to that account, else the folder that account has on the computer. It asks before anything else:
  linking a profile linked to the same address on an account service the app knows, linking the open profile started
  without an account (naming who started it), or opening a separate space when the open profile is linked to another
  account; the work of another account is never linked. Other work of the computer opens again from Settings >
  Account, the account signing out first: work linked to an account only by signing in with that account, work
  without an account under its own name. A session that ends online, a sign-out or an account of another account
  service unlink the account; the app keeps running on the same work. When the account's address belongs to another
  person of that work, the backend does not start in their name (exit code 78) and the person continues without the
  account.
- **Sign-in.** The shell opens the web app's `/auth/desktop` page in the browser, where the person signs in or creates
  their account as on the web, then lets the app in. The app gets a one-time code back on 127.0.0.1 (PKCE), exchanges
  it for its own session and keeps it encrypted by the system keychain; no Keycloak page is shown. Signing in from
  Settings restarts the app on the linked profile, so that the backend gets the account's identity.
- **Team license.** The app is free for a person on their own; a team pays. At each start online, then once a day
  while it runs, as soon as the network comes back and when the computer wakes up (`src/renewal.ts`), the shell asks
  the account service for the license of the account's team, signed for this computer's session, and keeps it in the
  profile's folder (`src/license.ts`); without an active team, the file is removed, and the interface reads the plan
  again. The local backend opens it with the public keys the app carries (`PRODUCTION_LICENSE_KEYS`;
  `TF_DESKTOP_LICENSE_KEYS` replaces them in a development build only, never in the installed app), without network:
  30 days at most without being renewed online, then 14 days of grace with a notice; a plan with an end (a trial, an
  offered plan) is announced two weeks before and has no grace. A license copied to another computer does not open.
- **Local stack.** At each start the shell starts the profile's database, the backend and the interface, then a local
  proxy that gives the interface and the API one origin on 127.0.0.1. A launch token drawn at each start is the only
  way into the API; the window gets it through the preload bridge.
- **AI.** The backend talks to the provider chosen in Settings > AI itself: Ollama on the computer, an
  OpenAI-compatible API or Anthropic's API. The shell passes that choice to the backend at start, as the `AI_*`
  variables a server reads, and again when the person changes it, through a local call protected by a secret drawn at
  each start: the backend uses it right away, without restarting. The API key stays in the keychain; the backend keeps
  it in memory only.
- **Connecting a tool.** A tool's sign-in opens in the system browser and comes back to the shell on
  `http://127.0.0.1:<port>/mcp/callback`, ports 47816 to 47819 (`src/mcp-callback.ts`), which hands the code to the
  local backend. To a tool whose sign-in reads client documents, the backend presents the site's,
  `https://taskforce-project.fr/mcp/desktop-client.json` (`landing-page/public/mcp/desktop-client.json`), without
  reading it: connecting a tool calls no server of TaskForce. There is no fallback: if the site does not serve that
  file, the sign-in of such a tool fails in the browser. The site ships first and the app after, and the launch
  checklist checks the file online: 200 with no redirect, JSON, its own address as `client_id`, and the four return
  addresses.
- **Claude Code.** The shell starts the runner with a secret drawn at each start. Claude Code must be installed and
  signed in on the computer. When the runner stops a mission because Claude Code's settings changed, and holds the next
  ones, the app shows it where the mission stopped: which settings changed, during which mission, and "Accept my
  current settings". The shell then runs the embedded runner with `--accept-settings` (`src/runner-gate.ts`), as
  `npm run accept-settings` does. The card of an older mission does not offer it. The alert is one for the computer
  account, in `~/.taskforce-runner`, outside the profiles: the settings the runner watches are the account's, so the
  missions of every profile wait for it, and any profile accepts it. An alert raised in another profile, or by a runner
  started by hand, does not name its mission.
- **Voice.** The microphone of the composer records in the window and the shell transcribes on the computer, in a
  utility process (`src/voice.ts`, `src/voice-worker.ts`), with sherpa-onnx (npm, prebuilt N-API binaries, unpacked
  from the app's archive) and Parakeet TDT 0.6b v3 by NVIDIA (CC BY 4.0, int8 export for sherpa-onnx, 671 MB). The model
  is downloaded once from Hugging Face a few minutes after the app opens, in the background and at a limited rate, from
  a pinned revision, checked against SHA-256 and kept in the app's folder (`voice/`). A click on the microphone during
  the download shows its progress on the icon and lifts the limit; a failure retries at the next start. There is no
  download in the Microsoft Store version, which has no microphone. Audio never leaves the computer; the log keeps
  durations, never the text.
- **Screens.** Every window outside the main one is the same screen: the sign-in's window (1000 x 640), with the
  painted panel on the left, and only the right side changes. The welcome (`static/signin.html`: a name to start
  without an account, or the sign-in), then the start, an update, signing in or out and their failures (`static/splash.html`: a step, a bar, a note, and for a failure what to do,
  with its buttons) share one stylesheet (`static/shell.css`) and one left panel (`static/panel.js`). A screen opens
  where the one before it was, so that only its right side seems to change.
- **Updates.** The app checks the `desktop-latest` release at start and every six hours, downloads in the background
  and installs on quit. The installer never shows a system window for an update: on quit it installs silently. With
  "Restart now", there is a TaskForce window on screen from the click to the new version: the app's update screen
  while the app stops, then the same screen drawn by the installer at the same place (`installer.nsh`, with the NSIS
  `System` plugin, Windows' GDI and GDI+: no extra executable, no script), which says so if the install fails and opens
  the app again. The app names its screen to the installer (`--screen`, the window's handle); the installer draws the
  left panel from images of the real one (`installer/panel-*.jpg`, one per display scale, made by
  `npm run screen-panel`: a test fails when the panel changes without them), and the right side at the measures and in
  the colors of `static/shell.css`. The installer runs twice from the same file: the first process holds that window
  and starts the second, which is the unchanged, silent electron-builder install. The two hand the screen over through
  a file in the app's folder (`update-screen`, `src/update-pending.ts`): it exists while the installer's window is on
  screen, and says where it is, so that the new version opens its first window over it. The app notes the version it
  installs (`update-pending.json` in its folder): if the next start still runs the version before, its first screen
  and the update toast say it didn't install, and the toast offers to restart again. The Microsoft Store version
  leaves its updates to the Store.

The full design is in the docs repository: `v1/03-architecture/Specification_App_Desktop.md`.

## Develop

Build the parts once, assemble the resources, then start the shell:

```bash
(cd ../backend/tf-api && ./mvnw -DskipTests package)
(cd ../frontend && npm ci && NEXT_PUBLIC_DESKTOP=true npx next build)
(cd ../taskforce-runner && npm ci && npm run build)
npm ci
JAVA_HOME=/path/to/jdk-21 TF_POSTGRES_BUNDLE=/path/to/postgres-bundle.zip npm run resources
npm start
```

The team plan is not on sale in the published app: its plan card says what Team will bring and where to write. Build
the interface with `NEXT_PUBLIC_TEAM_ON_SALE=true` as well to get the payment instead, as the payment trial does.

`TF_POSTGRES_BUNDLE` is the archive of the `desktop-postgres` workflow for your system. On Windows the same step
compiles `pgcmd.exe` with the C# compiler of .NET Framework, which every Windows has, and prepares the empty cluster of
the Store version. Variables read by a development build:

| Variable | Use |
| --- | --- |
| `TF_DESKTOP_WEB_URL` | web app whose sign-in page the app opens, for example `http://localhost:3000` |
| `TF_DESKTOP_API_URL` | API of that web app, for example `http://localhost:8080` |
| `TF_DESKTOP_USER_DATA` | settings and data folder, to keep test accounts apart from the installed app |
| `TF_DESKTOP_ACCOUNTS=1` | turns online accounts on in the shell; the interface also needs `NEXT_PUBLIC_ACCOUNTS=true` at its build |
| `TF_DESKTOP_LICENSE_KEYS` | public keys of the licenses the app opens, separated by commas, in place of the production ones |
| `TF_DESKTOP_SIGNIN_IN_LOG=1` | writes the sign-in page to the log instead of opening the default browser |
| `TF_DESKTOP_RESOURCES` | resources folder, when not `desktop/resources` |

`npm test` runs the shell's tests. The logs are in the app's folder (`logs/desktop.log`) and in each account's folder
(`accounts/<id>/logs`: database, backend, interface, runner); Help > Open logs folder opens the first one.

## Package and release

`npm run dist:win` builds the Windows installer (per user, no administrator rights, one click: a small window with the
app icon and a progress bar for the first install, none for an update) and `npm run dist:linux` the .deb and AppImage,
in `release/`. `npm run icon` draws the app icon from the brand mark first, with the logos of the
Microsoft Store package (`build/appx`). `npm run screen-panel` renders the left panel of the screens for the installer,
on Windows 11, and is run again whenever that panel changes.

`npm run dist:store` builds the Microsoft Store package (`release/TaskForce-<version>-store.appx`), with the identity
that Partner Center reserved for TaskForce. It is not signed: Microsoft signs it when it publishes it, so neither
SmartScreen nor Smart App Control stops it. In this version:

- the Store installs the updates; the app does not look for them;
- the data goes in the package's folder, `%LOCALAPPDATA%\Packages\<package family>\LocalState`, which Windows deletes
  when the app is uninstalled; it stays separate from the data of the version from the website;
- the notifications keep the identity of the package;
- there is no microphone: the package would have to declare the capability, which cannot be tried without installing it;
- the database starts without `cmd.exe`. In a Store package, a program of the package may start another one only
  directly: through `cmd.exe`, a system program, Windows refuses ("Access is denied"). `initdb` and `pg_ctl start` go
  through `cmd.exe`, and so does the server when it checks its own version at start. So the build prepares an empty
  cluster (`postgres/empty-cluster`, copied for each account, the password set by `postgres --single`), the shell
  starts `postgres` itself, and `pgcmd.exe` (`scripts/pgcmd.cs`) stands in for `cmd.exe` for the database
  (`COMSPEC`). `pg_ctl` only stops the server or tells whether it runs, which starts no program;
- the interface writes nothing next to itself: the package's folder is read-only, so the desktop build serves the
  images as they are, with no cache on disk (`frontend/next.config.ts`).

A child process stays in the package as long as its program is in the package: the backend, the interface, the runner
and PostgreSQL can start each other. The person's tools (Claude Code, git, GitHub CLI) run outside it, like any program
of the computer.

Releases are built by the `Desktop - Release` workflow, run by hand once `package.json` carries the new version. It
publishes the versioned release `desktop-v<version>`, which the website's download page reads, and refreshes the
rolling release `desktop-latest`, which the installed apps check for updates. The builds are not signed yet: Windows
SmartScreen warns on the first launch. The same run keeps the Store package as its `store-package` artifact, to upload
in Partner Center (Packages); it is never published on GitHub.
