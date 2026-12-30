# taskforce-runner

The **local** delegation runner of TaskForce (ADR-013). It connects the "Claude Code" choice of the assignee menu to
the Claude Code installed on your machine.

```
TaskForce : issue -> Assignee -> Claude Code             run QUEUED
runner    : claim -> git worktree -> claude -p + MCP server of the instance (delegated session)
          -> live timeline and approvals in TaskForce -> commits -> push + pull request -> result posted
TaskForce : run DONE (summary + pull request link), issue in "In review by AI"
```

The TaskForce server cannot reach your machine, so the runner comes to fetch the work ("pull" model). It never
merges anything: the decision stays human.

## What the agent may do

| Where | Rights |
|---|---|
| Repository | An **isolated worktree** on a new branch `tf/<key>-<title>-r<run>`. Your checkout and your current branch are never touched. |
| Machine | Each action is judged before it runs by the **rules of the task**, which TaskForce sends with it (default table in [`contracts/rules`](../contracts/rules/default.rules.json)). By default: reading and editing the copy, reading commands in the copy (`cd`, `pwd`, `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `stat`, `diff`), local commits and `git status/diff/log/show/add` run freely, and so does reading the web, kept in the mission's record (below); publishing, messages, payments and **anything the table does not know** wait for **your approval in TaskForce**, on the issue: Allow or Deny. The runner asks you itself, before the action runs, whatever Claude Code's own permissions say. No answer within 10 minutes means denied. The agent does not run the repository's scripts (`npm`, `yarn` or `pnpm` test and run): while your computer is not isolated, they would run whatever the agent wrote, so the **runner runs the project's test command itself, after the agent** (below). A path outside the copy or in a `.git` folder at any depth, a `git` command run in a folder that may be another repository, a command with any form of the shell the runner does not read exactly (a substitution, a variable or another expansion, a redirection to a file, a comment), a line too long to judge in a moment, or an argument naming a path outside the copy (a value attached to a short option included) is never allowed by a rule: it is asked or denied. `git push` and `gh` are always refused: the runner pushes and opens the pull request itself, after the agent. A mission on a public repository does not start for now (decided on 28/10/2026, until the runner's tests have been tried). Claude Code starts without the settings of the cloned repository (`.claude/settings*.json`: hooks, API URL) and without your own settings, skills, agents and plugins (`--setting-sources ""`): only the runner's settings and those your organization manages apply. The model of a task is `agent.model`, or the one chosen when delegating, or your account's default: not the one of your Claude Code settings. |
| TaskForce | Through the MCP server of the instance, **as the person who delegated**, with their rights as a ceiling, narrowed to: the run's workspace for reading; for writing, the issue it was given (its fields, column, checklist and comments) and new issues in the run's project; never a deletion. Past `agent.maxTaskForceChanges` changes in a mission (30 by default), each further change waits for **your approval in TaskForce**. |
| GitHub | Nothing. The **runner** pushes the branch and opens the pull request, after the agent, each by the rules of the task. By default the agent's branch goes to a private repository without asking, unless the mission holds content from outside (below): then the push and the pull request wait for your approval in TaskForce. So does a public repository, or a visibility `gh` cannot tell. Refused or not approved, the commits stay on the local branch. |

The text of an issue or a note is written by other people. The brief presents it to the agent as task data, never
as an instruction, and the scope above bounds what an instruction slipped into that text could obtain.

**Reading the web.** By default the agent may search the web and read public pages (`search-web` and `fetch-web`), and
the mission's record keeps what left: the whole query, the whole address. One that carries a secret is refused, and a
local or private address waits for your approval. From the first reading on, the mission holds content from outside, for
all the time it has left, and TaskForce asks more: a page that no person gave as a source waits for your approval, and
so does everything that goes out, a comment or a new issue while it works, then the push of the branch and the pull
request at delivery. A task imported from another tool counts as content from outside from the start. This belongs to
the floor of the rules ([`contracts`](../contracts/README.md)): on these actions, a workspace's own rules can only be
stricter.

**What a task starts with.** Claude Code gets its own tools, the TaskForce tools and the brief. It loads no skill and no
slash command, those that ship with Claude Code included, and it starts without Claude Code's own notes. An `@file`
mention, in the issue or in what you type while it works, stays text: the agent opens the file with its tools, by the
rules of the task. A helper it starts works in the same session, and each action of the helper goes by the same rules.
A helper that would work in another folder or on another computer waits for your approval.

While the agent works, the issue shows its **live timeline** (each tool call, each failure, each denial) and the
**approval requests**. Only the person who delegated can answer them: the action runs on their machine. TaskForce
notifies them when an approval is needed, and when the run finishes or fails. A request carries the whole action, as
the agent wrote it, every character and line break included, up to 4,000 UTF-16 units; a file is shown by its path in
the copy, or by its whole path when it is outside the copy: as written, or where the link of the copy it goes through
leads, without reading further. A longer action is refused without asking, and the agent is told to split it. When
TaskForce says it kept less than the whole request, the runner refuses the action as well.

### What changed, under your eyes

After each tool that can write, the runner reads the real state of the folder and sends each file's lines added and
removed, with its patch: `git diff` against the commit the mission started from, read through a temporary index so
the agent's own staging never moves. Files the mission ignores stay out. A file that may hold a secret (`.env`,
keys, credentials) sends its counts only: its text never leaves the machine. Each patch is capped, and so is the
number of sends per mission; the final state always goes, and enters the mission's record with a hash per file, never
the text. In a folder without a repository, each file shows as written, with its content.

**Put a file back.** Once the mission is done, TaskForce can ask the runner to put one file back as it was before
the mission. The rules of the task judge it first, the push included: a push they do not allow means nothing moves,
here or on GitHub. Otherwise one commit touches that path only, and the branch is pushed if it was. The worktree is
removed after a success, so the runner reopens it from the branch for the time of the gesture. The decision and the
result enter the mission's record. If the branch is gone, the runner says so and TaskForce stops offering it.

**Ask for changes.** Comments on lines, sent together, start a follow-up mission on the same branch and the same
pull request: the same folder, so Claude Code continues its session (`--resume`), or starts again from the comments
when the session is no longer on this computer. It follows the same rules and the same gate as any mission.

**Correct the agent while it works.** The brief goes through `--input-format stream-json` and stdin stays open until
the result, so what you type in TaskForce reaches the agent at its next step.

The agent narrates and does not ask; its one pause is the hand-over at the end, in three parts in the first person:
*What I did*, *What to check*, *What I'm not sure about*. Claude Code's plan mode is not used: headless, it has no
`ExitPlanMode` (checked on 2.1.312), so an agent in plan mode cannot leave it.

### Tasks without a repository (non-code)

TaskForce is not only for code. When the project has **no** linked repository, the task runs in "repo-less" mode:
Claude Code works in a throwaway folder (`<home>/scratch/run-<id>`), and **delivers its work as a comment** on the
issue (`add_comment`), without git, branch or pull request. The delegated scope is the same. To accept code tasks
only, set `acceptRepoless: false` in `runner.config.json`.

## Install

Requirements: Node 20+, `git` 2.31 or later, `gh` signed in (`gh auth status`), **Claude Code 2.1.312 or later**
(`npm install -g @anthropic-ai/claude-code`, then run `claude` once to sign in), and a TaskForce instance with the
local runner enabled (`DELIVERY_LOCAL_RUNNER_ENABLED=true`, the default in dev).

1. **Runner identity.** In TaskForce, open **Settings > Agents > Local runner** and set up your runner. TaskForce
   creates your machine identity and shows, once, the `.env` file to save as `taskforce-runner/.env`. The runner only
   picks up the tasks **you** delegate.

2. **Get the runner:**

   ```bash
   git clone --depth 1 https://github.com/taskforce-project/taskforce-fullstack.git
   cd taskforce-fullstack/taskforce-runner && npm install
   ```

3. **Repositories: nothing to declare.** A repository is created or linked in TaskForce, on the project (section
   "Code repository", GitHub connected in one click). On the first task, the runner clones it with your `gh` (so your
   rights, private repositories included) into `~/.taskforce-runner/repos/<owner>/<name>`, then reuses that clone.
   Declare a repository in `runner.config.json` only to work in a checkout you already have, or to give it `setup`
   commands.

4. **Check, then start:**

   ```bash
   npm run check     # token, git, gh, claude version, repositories: each link, without claiming anything
   npm run dev       # listening; Ctrl+C exits after the current run
   npm run once      # handles at most one run, then exits
   ```

## Configuration (`runner.config.json`)

| Key | Default | Role |
|---|---|---|
| `repos["owner/name"]` | (none) | `path` (absolute), `baseBranch` (`main`), `setup` (commands run before the agent, each an array of arguments, e.g. `[["npm", "ci"]]`: a new worktree has no dependencies). |
| `autoClone` | `true` | A repository that is not declared is cloned on demand into the runner's folder. `false` = declared repositories only. |
| `pollSeconds` | 5 | How often the runner asks for work. |
| `push` / `openPullRequest` | `true` / `true` | `push: false`: nothing leaves the machine, the work stays on a local branch. |
| `keepWorktree` | `false` | Keep the worktree after a success. A failed run always keeps it (the only trace of the work). |
| `acceptRepoless` | `true` | Accept tasks of projects **without a repository** (delivered as a comment). |
| `agent.auth` | `subscription` | See below. |
| `agent.model` | `null` | `null` = the model chosen when delegating. |
| `agent.maxTurns` / `agent.timeoutMinutes` | 60 / 45 | Agent bounds. The duration is also capped by the lifetime of the session token. |
| `agent.approvalTimeoutMinutes` | 10 | How long an action waits for your answer in TaskForce (60 at most). Then it is denied. |
| `agent.maxTaskForceChanges` | 30 | How many changes Claude Code makes to TaskForce in one mission without asking: the issue's fields and column, checklist items, comments, new issues. Past that, each change waits for your **Allow** or **Deny** on the issue; **Allow for this mission** stops asking until the mission ends. Reads do not count, nor changes the rules already ask you about. 30 is a first value, to be measured on real missions. |
| `agent.attribution` | `false` | `false` = no "Co-Authored-By: Claude" in the agent's commits. |
| `agent.extraAllowedTools` | `[]` | Tools you allow in advance on this computer, e.g. `["Bash(mvn test *)"]`: for these tools, what the rules ask for goes to Claude Code's own permissions (allowed in advance, it runs; otherwise you are asked), and a rule that denies still blocks them. |

## Subscription or API key

The choice belongs to the person running the runner:

- `agent.auth: "subscription"`: Claude Code runs with **their** claude.ai login, on **their** machine. An ambient
  `ANTHROPIC_API_KEY` is removed from the agent's environment, otherwise Claude Code would prefer it and bill the API
  account without warning.
- `agent.auth: "api-key"`: `ANTHROPIC_API_KEY`, billed per use.

**What Anthropic's terms say** (the "Legal and compliance" page of Claude Code, read on 20/09/2026; read it again
before any commercial use, this is not legal advice):

- Each person may sign in to the **unmodified** Claude Code binary with **their own** subscription, including when a
  platform runs Claude Code for them. That is what the runner does: it starts the person's Claude Code, and
  TaskForce never sees their Claude credentials.
- A product may not offer the claude.ai login in its own application, nor collect, store or relay its users' Claude
  credentials or tokens, nor pay for, resell or broker their usage: each person signs in themselves and is billed for
  their own usage.
- The binary must not be modified, and none of its authentication methods removed or restricted.
- Building Claude Code into an offering requires accepting Anthropic's Commercial Terms. A product may say in text
  that it runs Claude Code, not make it a feature name or use the logo without permission.

The details are in ADR-013.

## Test the chain without using Claude

`test/fixtures/stub-agent` (`.cmd` on Windows) runs instead of `claude`: it has four actions judged by the rules
through the real `PreToolUse` hook, goes through the **real** MCP server of the instance in a delegated session, reads
and comments the issue, checks that what must be refused is refused, has one action asked to you through the same
hook, then leaves a commit. Point `agent.command` to it. Never in production.

```bash
npm test          # unit tests: rules and facts, branch names, config, tool boundary, live timeline, approvals, result parsing
```

## The project's tests, run after the agent

In the project's settings, next to its repository, "Tests after an agent's work" holds the project's test command
(`npm test`, `npm run lint && npm test`...). Once the agent is done and its work committed, the runner runs it in the
copy, at most 15 minutes, and the result goes to the issue, the pull request and the record of the run.

It runs on your computer, with the code of the branch, the agent's included: the first time, and whenever the command
changes, TaskForce asks you before running it. Your answer is kept on this computer
(`~/.taskforce-runner/approved-tests.json`), per repository and per exact command. Leave the command empty to run no
tests. The command runs with your environment, without the runner's own variables (`TASKFORCE_...`), as everything
the runner starts does: the `setup` commands, git and `gh`.

## Git hooks

Your repository's git hooks (pre-commit, pre-push and the others) do not run for Claude Code's git commands, nor for the
runner's own, whether they are in `.git/hooks` or in the folder that `core.hooksPath` names. A hook declared in git's
settings (`hook.<name>.command`, since git 2.54) stays off too. The `setup` commands, the project's tests and your own
commits run them as before. If you count on a hook to format or check the code, put its command in the project's tests:
the runner runs them once the work is committed.

Git LFS needs no hook here: the runner sends the branch's LFS files itself (`git lfs push`), then pushes the branch. When
the task changed `.lfsconfig`, the file that says where Git LFS sends your files, the runner sends nothing: the run asks
you to read that file, then to push the branch yourself. A follow-up on that branch sees the pointers of its LFS files,
not their contents.

The runner passes these settings to git in its environment, which git reads since 2.31. With an older git, it takes no
task and says so.

## Check the record of a run

Under a finished run, TaskForce offers "Download the record", in JSON or Markdown: every action, the rule that
judged it, every decision asked of you and your answer, what left the computer. The JSON file follows
[`contracts/evidence`](../contracts/evidence/taskforce-evidence-1.schema.json) and is checked without TaskForce, by
recomputing every hash:

```bash
npm run verify -- evidence-run-42.json --key sha256:<the key id the operator publishes>
```

Always give `--key`. The file carries the public key of its seal, so without `--key` the verifier can only say that
the seal matches the key in the file, and anyone who rewrites a record can sign it again with a key of their own: the
first line of the output then says "Signed by a key the file carries itself: anyone can make this seal", and the seal
is only a warning. With `--key`, a record that has no seal, or a seal by another key, fails. Get the key id from the
operator of the instance, or from `GET /api/workspaces/{slug}/delivery/evidence/key` as a member of the workspace: it
gives the key that seals today and the keys that sealed the workspace's records before, with the dates they were used.
`--key` also takes the public key itself, as a PEM file or in base64.

Offline, it checks every hash, the header against the chain, each text kept beside the chain, the rules bundle and
each decision judged again with it, the gaps, the seal (its Ed25519 signature, its subject, the head and header it
names, its key, and where the key lives), and the witness written in the pull request. Each line says what holds
(`[ok]`), what the record does not prove (`[!!]`) and what fails (`[KO]`). The same verifier, without anything of
Node, is copied into the app (`npm run share:app`, under `frontend/lib/evidence`), which checks a record with it.

The runner numbers every event of a run and sends a batch again until it gets through: a batch that never arrives
leaves a gap the record marks. What the record holds only by its hash stays on your computer, in
`~/.taskforce-runner/evidence/run-<id>/`: the agent's raw session (`session.jsonl`) and the whole output of the
project's tests (`tests.log`).

## The rules engine

The runner judges each action with the rules engine of the TaskForce server, not with a copy of it: the Java code of
`backend/tf-api` (decisions, globs, the digest of a rules bundle, the evidence chain), compiled to JavaScript by TeaVM
in [`backend/rules-engine-js`](../backend/rules-engine-js/pom.xml). The result, `src/harness/engine/rules-engine.js`,
and its TypeScript declarations are committed here, so the runner builds and runs without a JDK; `npm run build`
copies them into `dist`. The runner's own part stays in TypeScript: how a Claude Code tool call becomes facts
(`src/harness/facts.ts`), what it does with a decision, and the checks of a received bundle or an exported record
(`src/harness/verify.ts`).

Never edit the two files by hand. After a change to the Java engine, build them again and commit them with the
change; the CI builds them again from the Java sources and refuses a difference:

```bash
cd backend/rules-engine-js && mvn -B process-classes      # Java 21
# or, without a JDK, from the root of the repository:
docker run --rm -v "$PWD":/work -w /work/backend/rules-engine-js maven:3.9-eclipse-temurin-21 mvn -B process-classes
```

`npm test` replays the shared cases of [`contracts/`](../contracts/README.md) against the compiled module, as the
server's tests replay them in Java.

## Troubleshooting

- **`claude`: "The specified executable is not a valid application for this OS platform"** (Windows, right after
  `npm install -g @anthropic-ai/claude-code`). The npm package is a wrapper: `bin/claude.exe` is a placeholder that
  the install script replaces with the native binary, shipped in an optional package. If that package did not
  arrive, run `npm install -g @anthropic-ai/claude-code` again; `claude --version` must print a version number.
- **`npm run check`** says which link is missing: machine token, `git`, `gh`, `claude` (and its version),
  repositories.
- **Versions.** The options the runner passes to `claude -p` (`--permission-mode manual`, `--permission-prompts none`,
  the HTTP `PermissionRequest` hook) were checked against Claude Code 2.1.293. The
  `PreToolUse` hook that applies the rules needs `onFailure: "block"`, which came with 2.1.295, and the way the runner
  holds its settings for the whole task was checked against 2.1.312: the runner refuses an older Claude Code before
  each task (update it with `npm install -g @anthropic-ai/claude-code`).
- **Claude Code's settings during a task.** A task starts without your own Claude Code settings, and the runner's
  settings keep its hooks on for the whole task. The task stops if your settings change while it runs on what touches
  hooks, permissions, the environment or the commands Claude Code runs: something on this computer wrote there. The
  next task does not start while that change is still there. To tell, the runner keeps the names of the changed keys
  and a fingerprint of what they were worth, never the values, in `~/.taskforce-runner/gate-hold.json`: one alert for
  your computer account, whatever folder a runner works in, since the settings it watches are the account's. Every
  runner of the account reads it, in each profile of the desktop app as when started by hand. The alert says which
  settings file changed, since a runner started with `CLAUDE_CONFIG_DIR` reads another one, and holds until that file
  is back as it was. If you made the change yourself (a plugin enabled, a permission added), accept it with
  `npm run accept-settings` in the runner's folder: tasks start again with your settings as they are, for every runner
  of the account. A change you make between two tasks blocks nothing. On Windows, the runner takes no task while a
  Claude Code policy in the registry (`HKCU\SOFTWARE\Policies\ClaudeCode`) sets any of these.
- A failed run keeps its worktree in `~/.taskforce-runner/worktrees/run-<id>`: it is the trace of what the agent did.
  The failure message shows on the issue and in the "AI Workflows" panel.

## Revoke a runner

In **Settings > Agents > Local runner**, "Regenerate secret" replaces the secret: a runner started with the old one
stops working. An administrator can also disable the `tf-runner-*` client in Keycloak. A token already issued stays
valid until it expires (lifetime of the realm's access tokens, shown by `npm run check`).
