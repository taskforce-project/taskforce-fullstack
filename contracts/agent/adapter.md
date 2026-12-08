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
  only when every part of it that asks is already covered.
- Changes to TaskForce have a cap per mission (R110): the gate counts the calls of the TaskForce tools mapped to
  `issue.update`, `issue.create` and `comment.create` that the rules allow, and past `agent.maxTaskForceChanges` (30 by
  default) each one is asked like a rule that asks, with the number of changes already made as its reason. An approval
  for the mission lifts the cap until the mission ends.
- Both hooks use `onFailure: "block"`: if the runner does not answer, the action is blocked instead of let through.
  Claude Code 2.1.295 is the first version with it, according to its changelog, and the runner checks the version
  before each mission.
- The facts come from the tool call (`taskforce-runner/src/harness/facts.ts`):
  - files: `file.read`, `file.search`, `file.write`, with the path relative to the copy, links followed;
  - commands: split on `&&`, `||`, `;`, `|`, `&` and new lines outside quotes, each part judged alone, the strictest
    decision wins; `git commit` is `git.commit`, any other command is `shell`; `cd` changes the folder the next parts
    are read from, and after a `cd` that cannot be bounded no part is bounded;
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
  - internal tools of the agent (`TodoWrite`, `Task`, `ToolSearch`...): no facts, allowed. The actions of a subagent
    go through the hook themselves;
  - a call that carries a secret of a recognized form, in what it would send or in a text of its facts (a path or a
    search pattern included): each text of its facts that carries the secret withheld before the gate judges
    (`[TaskForce withheld this text: it carries a secret]`), and `secret` in each of its facts; the floor refuses it,
    and no text, fact or digest the runner reports of it carries the secret. No digest is kept of an input that
    carries a secret anywhere, even for a call the floor lets through (a search that stays on the machine).
- What cannot be bounded can be denied or asked by a rule, never allowed. That covers a path outside the copy or
  inside `.git` (a hook written there would run at the next commit), a search pattern that leaves the copy, and a
  command with a substitution, a variable or another expansion of the shell, a redirection to a file, `--output`, or an
  argument naming a path outside the copy (a link of the repository included, or a value attached to a short option)
  (`npm test --prefix ../elsewhere`, `--outDir=../../x`: an allowed name doing its work elsewhere). The commit message form that Claude Code uses
  (`"$(cat <<'EOF' ... EOF)"`, quoted delimiter) is plain text and is read as such.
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
