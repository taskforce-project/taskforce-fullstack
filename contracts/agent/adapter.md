# Agent adapter contract

Every agent the runner can drive (Claude Code today, the internal loop with a local model next, then Codex, Cursor,
Gemini CLI) plugs in through one adapter. The adapter knows the agent; the runner owns the sandbox, the rules and the
evidence. The TypeScript types will live in `taskforce-runner/src/adapters/types.ts`, with the second adapter; until
then, the Claude Code adapter is `taskforce-runner/src/agent.ts` and `approvals.ts` (below).

## What an adapter declares

| Field | Meaning |
| --- | --- |
| `kind` | `claude-code`, `internal`, `codex`, `cursor`, `gemini` or `copilot` (the evidence file uses the same names) |
| `governance` | What the harness holds for this agent (specification §10.2): `complete` (every action goes through the gate, a person can be asked), `internal` (TaskForce runs the loop), `partial` (allow or deny only, no ask without a screen), `boundaries` (only the request and the result) |
| `check()` | Says whether the agent can run on this computer: installed, version, signed in. It never starts work |

## What the runner gives an adapter for one mission

| Input | Meaning |
| --- | --- |
| `mission` | The request (title, description, acceptance checks), the sandbox folder, the model chosen for the task, the time and turn limits, and the sources given for the task (ADR-032) |
| `gate` | `decide(facts)`, the local rules (contracts/README.md): `allow`, `ask` or `deny`, with the rule that decided. Deterministic, no network |
| `ask` | `request(facts, summary)`, for a decision of `ask`: resolves with the person's decision, or `deny` when the shared waiting time runs out |
| `events` | `emit(event)`: one numbered event per fact worth keeping (actions, decisions, sources read, results). The runner writes it to disk first, then sends it |
| `signal` | Aborted when the mission must stop (time, turns, cost, or a person's stop) |

## What an adapter must do

1. Describe every action as facts before it runs, call `gate.decide`, and obey the decision. With `ask`, call `ask.request`
   and wait. An adapter that cannot hold an action until a decision (a `partial` agent) refuses it instead.
2. Never give the agent a secret, a token of the company's tools, or the rules file to edit (invariants 1 and 6).
3. Report every action through `events`, including those the gate allowed without asking (R7').
4. Return an outcome: `done` (with what the agent says it did), `failed` (with the cause), or `stopped` (with the
   limit that was reached). The runner, not the adapter, runs the checks and decides what leaves the sandbox.

## Claude Code today

Claude Code is the first `complete` adapter. Two HTTP hooks hold the gate. The runner serves them on 127.0.0.1, behind
a token that is random for each run (`taskforce-runner/src/approvals.ts`):

| Hook | When | What the runner answers |
| --- | --- | --- |
| `PreToolUse` | Before every tool call | The rules' decision: `allow` or `deny`, naming the rule and its reason. For `ask`, the person's decision in TaskForce, asked before answering, or `deny` when the wait runs out |
| `PermissionRequest` | What Claude Code still asks for (a tool the person allowed in advance) | The person's decision in TaskForce, or `deny` when the wait runs out |

- The gate never leaves an action without a decision: what the rules ask for, the person decides before the action
  runs, whatever Claude Code's own permissions say. In headless mode, an `ask` returned to Claude Code would end as a
  refusal. A person can still allow tools in advance on their own computer (`agent.extraAllowedTools`): for those
  tools, what the rules ask for goes to Claude Code's own permissions; a rule that denies blocks them anyway.
- An approval for the mission (R46) covers each part of the command that asked: a later command passes without asking
  only when every part of it that asks is already covered. A part is known by its program, as the command names it. A
  line the gate does not read exactly is covered as a whole: the same line, from the same folder.
- Changes to TaskForce have a cap per mission (R110): the gate counts the calls of the TaskForce tools mapped to
  `issue.update`, `issue.create` and `comment.create` that the rules allow, and past `agent.maxTaskForceChanges` (30 by
  default) each one is asked like a rule that asks, with the number of changes already made as its reason. An approval
  for the mission lifts the cap until the mission ends.
- Both hooks use `onFailure: "block"`: if the runner does not answer, the action is blocked instead of let through.
  Claude Code 2.1.295 is the first version with it, according to its changelog, and the runner checks the version
  before each mission (2.1.312 or later since 25/11/2026).
- Claude Code starts with `--setting-sources ""`: neither the settings of the cloned repository nor the person's own
  settings, skills, agents and plugins are loaded. Only the runner's settings (`--settings`) and the settings an
  organization manages apply. Checked against Claude Code 2.1.312, with a subscription sign-in.
- It also starts with `--disable-slash-commands`: no skill and no command, those that ship with Claude Code included. A
  file mention (`@path`) in the brief or in a correction stays text (`CLAUDE_CODE_DISABLE_FILE_MENTIONS`): the agent
  opens the file with its tools, through the gate. A mission starts without the notes Claude Code keeps from one session
  to the next (`CLAUDE_CODE_DISABLE_AUTO_MEMORY`). Its task list is its own, one per run (`CLAUDE_CODE_TASK_LIST_ID`),
  and no team of agents shares it (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` is removed). Checked against Claude Code 2.1.312.
- The session settings also keep the hooks on: `disableAllHooks: false`, the address and the variable of the runner's
  HTTP hooks in `allowedHttpHookUrls` and `httpHookAllowedEnvVars`, and neither safe mode nor bare mode. They do not
  change once the session runs (checked against Claude Code 2.1.312).
- A third hook, `ConfigChange` on `user_settings`, holds back any change to the person's settings during the mission.
  The runner stops the mission when the change touches hooks, permissions, the environment or the commands Claude Code
  runs (`taskforce-runner/src/guard.ts`); it checks the same keys, and on Windows Claude Code's registry policy, before
  the agent, after it, and after the project's tests (`taskforce-runner/src/checkpoints.ts`). Such an alert holds: the
  next mission does not start while what it saw change is still there, unless the person accepts the change
  (`npm run accept-settings`). The runner keeps the names of the changed keys and a fingerprint of what they were
  worth, never the values. A change made between two missions blocks nothing, since missions start without the
  person's settings.
- Every tool call read in the `stream-json` output must have reached `PreToolUse` (same `tool_use_id`) before its
  result: otherwise the runner stops Claude Code and the run fails, with the runner's decision in the evidence record.
  Claude Code's own refusals before the hook (an input it rejects, an unknown tool, a tool's own check) do not count,
  since the tool did not run.
- The facts come from the tool call (`taskforce-runner/src/harness/facts.ts`):
  - files: `file.read`, `file.search`, `file.write`, with the path the tool uses, relative to the copy, links followed.
    It is read as Claude Code reads it (`taskforce-runner/src/harness/tool-path.ts`): from the folder Claude Code is in,
    which the hook gives (`cwd`) and which a search without a path reads, blanks around it dropped, `~` for the home
    folder. When Read does not find a Mac screenshot, it tries the other space before `AM.png` or `PM.png`: both names
    are judged;
  - commands: a line is read as the person's shell reads it, bash or zsh, with the options Claude Code takes over from
    that shell, and as it reaches that shell (`taskforce-runner/src/harness/command-line.ts`). What is read is a list:
    words made of plain characters, `'...'` and `"..."`, glued pieces being one word; `&&`, `||`, `;`, `|` and new
    lines between commands; `2>&1`. Each command is judged alone and the strictest decision wins; `git commit` is
    `git.commit`, any other command is `shell`.
    The line starts from `cwd`, and a command is judged from every folder it may run in: what `&&` joins to a `cd` runs
    where it leads, what follows another separator may run in either folder, since the `cd` may have failed. On
    Windows, a path in a command is judged in each way its programs may read it, those of Git Bash and the others.
    TaskForce does not let an agent change git's settings: a command that runs `git config`, in any piece of the line
    and after git's own options, is refused without asking (`cap:git-settings`), in Bash and in PowerShell;
  - TaskForce MCP tools: one action each (`issue.read`, `comment.create`...);
  - web (ADR-032): `web.search` with its `query`; `web.fetch` with its `url`, its `host` (the WHATWG URL standard) and,
    when TaskForce gave the mission its sources, `source`: `provided` for an address of the task as written or a page
    under a source of the workspace, `found` for any other. On floor 2 a reading is allowed by default, and kept whole
    in the record: after the agent has read the web, on a mission with company data at hand, a page no one gave waits
    for a person, each time, as the floor binds. An address or a query longer than 4,000 characters, what the record
    keeps of a fact, is refused without asking (`cap:fact-length`): nothing leaves without being kept whole. The person
    asked sees the whole address. Each reading is kept at its result, subagents included, read from the agent's
    stream: what left, what the tool says of it, and the fingerprint of what the agent received (contracts/README.md,
    Format 2);
  - the session's own housekeeping and what a background task returns, as the list of what stays in the copy names them
    (`STAYS_IN_COPY.session` and `.background`: `TodoWrite`, `TaskCreate`, `TaskUpdate`, `TaskList`, `ToolSearch`, the
    plan mode, `TaskOutput`...), and a subagent of the session (`Agent`, `Task`): no facts, allowed, so no card.
    The actions of a subagent go through the hook themselves. With `isolation`, a subagent works in
    another folder or on another computer: the call is asked, and an approval for the mission covers that isolation
    only;
  - a call that carries a secret of a recognized form, in what it would send or in a text of its facts (a path
    included): each text of its facts that carries the secret withheld before the gate judges
    (`[TaskForce withheld this text: it carries a secret]`), and `secret` in each of its facts; the floor refuses it,
    and no text, fact or digest the runner reports of it carries the secret. A call whose path carries a secret is
    refused. A search whose pattern carries one still runs, since it stays on the machine, without a digest of its
    input: no digest is kept of an input that carries a secret anywhere.
- What cannot be bounded can be denied or asked by a rule, never allowed. That covers:
  - a path outside the copy, judged without being read: a path that does not start with the copy, a network path
    included, and a link of the copy that leads out of it, which is read but not followed;
  - a path the system cannot follow to its end;
  - a path in a `.git` folder, at any depth and in any case (a hook written there would run at the next commit);
  - a name that may not be read as written: on Windows, one that ends with a dot or a space or holds a colon; anywhere,
    one that holds an invisible character;
  - a file tool without a path, and a search pattern that leaves the copy;
  - a command line with any form that is not in the list above: a substitution, a variable or another expansion of the
    shell, a redirection to a file, a comment, a command in the background, a word after the program written
    `name=value` outside quotes, `name+=value` and `name[...]=value` included (with `set -k`, bash makes it a variable the
    program receives); and a line that may not reach the shell as written;
  - a line too long to judge in a moment, or one that would make the gate look for too many names on the disk: the time
    to judge a line follows its size;
  - a command that starts outside the copy, or after a `cd` that cannot be followed: without a written folder, outside
    the copy, through a link, or to a folder that is not there;
  - `--output`, and a pattern that the name of a file could turn into an option, `..` or `.git`: at the start of a word
    (`*.ts`; `src/*.ts` is read), in the name of an option, in a name that starts with a dot. Any other pattern is judged
    by the names it may stand for, hidden ones included: one that covers a `.git` or a link out of the copy, or that has
    too many names to read, is not bounded;
  - an option that makes a program enter the links it meets (`grep -R`, `diff -r`, `ls -L`), or choose by itself files
    the line does not name, abbreviated or not. A folder given to `diff` is judged by the files it holds;
  - a command with an argument naming a path outside the copy, a link of the repository included, or a value attached to a
    short option (`npm test --prefix ../elsewhere`, `--outDir=../../x`: an allowed name doing its work elsewhere); on
    Windows, also a path that its programs and those of Git Bash do not read the same way (`/name`, `D:name`);
  - a `git` command run in a folder of the copy that holds a `HEAD`, or below one: the repository git would find there
    may not be the copy's.

  The form that Claude Code uses for a commit message (`"$(cat <<'EOF' ... EOF)"`, quoted delimiter) is read as the text
  it holds: the message of a `git commit` (`-m`, `--message`) names no file, and anywhere else that text is an argument
  like any other.
- Not described yet, so always asked: the `PowerShell` tool, and any tool this list does not name.
- The default table denies the agent the scripts of the repository (`npm`, `yarn` or `pnpm` test and run, R32): while
  the computer is not isolated (S3), they run whatever the agent wrote. The runner runs the project's declared test
  command itself, after the agent (S1), once the person who delegated has accepted that command on this computer.
- The start of a mission is an action too (`mission.start`, with the repository's visibility): by default, none starts
  on a public repository until S1 has been tried (R33).
- Each request says who asks (J4): `askedBy: agent` for an action of the agent, `runner` when the runner itself asks
  (an exit, the project's tests, the start of a mission).

## Proved by

The adapter tests in `taskforce-runner`: a scripted agent replays fixed sequences of actions; the decisions must follow
`contracts/rules/cases.json`, and the emitted events must chain as `contracts/evidence/chain-cases.json` says.
