# Harness contracts

The contracts that the parts of the harness share. They are written before the code (R16 of the v2 specification,
`taskforce-docs/v1/road_to_v2/Specification_V2_Harnais.md`), and each side proves it follows them by running the same
cases.

| Contract | Files | Read by | Proved by |
| --- | --- | --- | --- |
| Rules bundle, `taskforce-rules/1` | `rules/taskforce-rules-1.schema.json`, `rules/default.rules.json` | the server publishes it and judges its own tools with it, the runner applies it to the agent's actions | `rules/cases.json`: the same actions must get the same decision, and the same bundle the same digest, on both sides |
| Evidence file, `taskforce-evidence/1` and `/2` | `evidence/taskforce-evidence-1.schema.json`, `evidence/taskforce-evidence-2.schema.json`, an example of each (`evidence/example-mission.json`, `evidence/example-mission-2.json`), and one with sub-agents and notes (`evidence/example-mission-tree.json`) | the server writes the chain, anyone can check an export | `evidence/chain-cases.json`: the same events must give the same hashes on both sides; `evidence/work-tree-bounds.json`: the most the runner sends of the work tree, the server accepts |
| Agent adapter | `agent/adapter.md` | the runner, one adapter per agent | the adapter tests in `taskforce-runner` |
| Mission step, `taskforce-mission-steps/1` | `mission-steps/cases.json` | the server gives the step of each mission to the workflow view (`MissionSteps`), the screen draws the steps of one mission (`frontend/lib/delivery/mission-sequence.ts`) | the same cases: the same status, timeline and requests must give the same step on both sides |
| Process, `taskforce-process/1` | `process/README.md` (the BPMN 2.0 subset, the `tf:` extension), `process/taskforce-process-1.xsd`, `process/integrate-a-module.bpmn` | the server exports and imports it; any BPMN modeler opens it | `ProcessContractTest` (the XSD, the round trip, the subset frozen on E20) and `frontend/lib/process/bpmn-moddle.test.ts` (bpmn-moddle reads and rewrites it) |

## One engine for both sides

The rules engine and the evidence chain are written once, in Java, in `backend/tf-api`
(`core/harness`: `RulesEngine`, `Glob`, `RulesDigest`, `CanonicalJson`, `EvidenceChain`). The runner runs the same
code, compiled to JavaScript by TeaVM: `backend/rules-engine-js` builds `taskforce-runner/src/harness/engine/rules-engine.js`
and its TypeScript declarations, which are committed so that the runner needs no JDK. A rule, a glob or a hash cannot
mean one thing on the server and another in the runner (R90, decided on 02/11/2026).

"Both sides" above are therefore the Java engine and its compiled module: the server's tests replay the cases in Java,
the runner's tests replay them against the compiled module, which also catches a mistake of the compiler. The CI
compiles the module again from the Java sources and refuses a difference with the committed file
(`.github/workflows/rules-engine.yml`). What turns a tool call into facts stays the runner's own code
(`taskforce-runner/src/harness/facts.ts`), as the agent adapter says.

## Rules: how a decision is made

1. An action is described by facts: `action` (from the list in the schema), and when they apply `tool`, `command`,
   `path`, `branch`, `repoVisibility`, `server`, `sensitivity`. A reading of the web carries what leaves: `query` for a
   search (`web.search`); `url`, its `host` as the WHATWG URL standard reads it, and `source` (`provided` or `found`,
   only when TaskForce gave the mission its sources) for a page (`web.fetch`). Rules may test `host` (a glob) and
   `source` (by equality).
2. A rule matches when every condition in its `when` matches. Text conditions are globs, matched against the whole
   value: `*` matches any run of characters but `/`, `**` any run of characters, `{a,b}` one of its comma-separated
   alternatives (no nesting), and every other character itself. A missing fact never matches a condition that needs
   it. Enumerated conditions (`action`, `repoVisibility`, `sensitivity`) match by equality. A threshold (`over`) is
   read last: when the rule's other conditions match and its fact is missing or isn't a number, the threshold counts
   as exceeded.
3. Of the matching rules, `deny` beats `ask`, which beats `allow`. The decision names the rule that won; among rules of
   the same effect, the first in the bundle wins.
4. No matching rule: the action is unknown and the decision is `ask` (invariant 3). Nothing else is implied.
5. No model, no network, no clock: the same bundle and the same facts always give the same decision (invariant 1).
   One tool call may be described by several sets of facts (a compound command, one set per part): the strictest
   decision wins, the first one among equals. A call with no facts at all (an internal tool of the agent, with no
   effect outside its session) is allowed, with no rule.
6. The bundle's `digest` is `sha256:` followed by the hex SHA-256 of the canonical JSON (see below) of the bundle
   without its `digest` field and without any member whose value is `null`, at every level. The runner recomputes it
   and refuses a bundle that does not match: no mission starts without rules. The case `issued` of `cases.json` is a
   bundle in the form the server issues it, replayed on both sides.
7. Each rule names who answers for it (`owner`, R2 and invariant 8): a person, never a role (R32 replaced the generic
   `workspace-owner` with a named person) and never an email. The bundle names them by their opaque id in the
   workspace, `who:` and 32 hex digits, the id the evidence record names them by (People, below): TaskForce's table
   is answered for by the owner of the workspace, a company rule by the person who added it. A version of a layer
   stored before 1.18 named its author by email, and never changes: the server names them by their id when it issues
   the bundle, and gives that layer the digest of its rules named the same way, so that no digest of the bundle
   confirms an email. `who:unknown` names no one, a person TaskForce cannot find any more; `workspace-owner` is only
   the placeholder of `default.rules.json`. The owner never changes a decision.
8. The bundle's `floor` names the floor it was issued for (absent: 1); the server issues floor 2 (ADR-032). On floor 2,
   reading the web is a `read` when the floor sees what leaves (a search with its `query`, a page with its `url` and a
   `host` on the public internet), and irreversible otherwise: a local or private host is not the web. After content
   from outside (`untrusted`), with company data at hand (`sensitive`), a page whose `source` is not `provided` is an
   exit, and the floor asks a person (`floor-three-at-once`); a search never is. Titles or names alone from outside
   (`titles`, the light state) are enough for that page, and for a command its rule lets go out, and for nothing else:
   the agent composes the address they go to. A page whose `url` carries a tab, a line
   feed or a carriage return is refused as if it carried a secret (`floor-no-secret`): the URL standard removes them
   before sending, so what leaves is not what was judged. The runner also reads an address as it leaves (its `href`):
   when that carries a secret, the call is marked `secret` and the address withheld. Checking an item of the mission's
   own checklist (`issue.update` with `change: checklist.done`, `done: "true"` and `issue: "mission"`) changes
   nothing outside TaskForce and a person can uncheck it: the floor counts it as a write in the sandbox, never as three
   at once. Unchecking, or an item of another issue, stays a reversible exit. Floor 2 is frozen from the release that
   publishes it: anything it allows later takes a new number, or an older verifier would judge the allowed action as
   asked and read a sound record as changed. An engine refuses a bundle issued for a
   floor newer than its own, and the runner does not start the mission. An engine older than the `floor` field ignores
   it and judges with floor 1, where every reading of the web asks a person: its decisions are stricter, and a newer
   verifier, judging them again with floor 2 and the facts that runner wrote (no `url`, no `query`), finds the same.

## Evidence: how the chain is built

1. Each event has `seq` (1, 2, 3...), `at`, `type`, `actor` and `data`, plus `prev` and `hash`.
2. `prev` is the `hash` of the previous event; for the first event it is `sha256:` followed by 64 zeros.
3. `hash` is `sha256:` followed by the hex SHA-256 of `prev`, a line feed, then the canonical JSON of the event without
   its `hash` field.
4. Canonical JSON: object keys sorted by their UTF-16 code units (Java's `String.compareTo`), no whitespace, `true`,
   `false`, `null`, integers only (events never carry decimal numbers), and strings escaped exactly as ECMAScript's
   `JSON.stringify` does: `\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t` as two-character escapes, any other code unit below
   0x20 and any lone surrogate as `\u` with four lowercase hex digits, everything else as is.
5. The file's `root` is the `hash` of its last event. Changing or removing any event changes `root`.

### Canonical JSON and RFC 8785

On every value TaskForce writes, the canonical JSON above is RFC 8785 (JSON Canonicalization Scheme): a standard JCS
library finds the same bytes, hence the same hashes. The two cases of `chain-cases.json` named "RFC 8785" are the
examples of the RFC, replayed on both sides. Compared on the cases an evidence file holds:

| Case | RFC 8785 | TaskForce |
| --- | --- | --- |
| Object keys | Sorted by UTF-16 code units | Same |
| Strings | `\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, other controls as lowercase `\u00xx`, the rest as is | Same |
| `true`, `false`, `null`, arrays, nesting, no whitespace | | Same |
| Integers within ±(2^53−1) | ECMAScript number form: the digits | Same |
| A lone surrogate | Refused: not I-JSON | Never written: the server writes U+FFFD in its place when an event comes in (`EvidenceIntake`). A file written before 1.18 may hold one, escaped as `JSON.stringify` does, and still checks |
| An integer beyond ±(2^53−1) | Written as the double it rounds to | Never written: it comes in as a string |
| A decimal number | ECMAScript number form | Never written: it comes in as a string; an event holding one cannot be checked |

### The header comes from the chain

The export's `mission` is not written beside the chain: `mission.started` carries `mission` (the id), `workspace`,
`project`, `issue`, `requestedBy`, `agent` (`kind`, the `model` chosen), `rules` (`version`, `digest`), `runner`,
`runnerFacts` and `taskforce`, and the last `note` of kind `agent` gives the model that really ran and the agent's
`version`. Anyone rebuilds the header from the events and compares (`EvidenceHeader` in Java, `headerOf` in
`taskforce-runner`): a covered field that differs, or that the header lacks, fails. A file opened before 1.18 covers
only part of its header; the verifier says which fields are not covered, and its `requestedBy` is null.

### People

A person enters the chain by an opaque id, `who:` and 32 hex digits, drawn the first time, one per person and
workspace: the same in every mission of a workspace, and nothing links the ids of one person from a workspace to
another. The prefix is the record's own, and the rules bundle uses it for the owner of each rule (rule 7 above):
where the live rules need a member, they name them `person:<id>`, which the record never does. The id names
`requestedBy`, `accountable`, `request.reporter`, the `author` of each rules layer, the `owner` of each rule, the
person a request is `asked` of, and the actor of each gesture. A `note` of kind `person` introduces each one in a
dossier, once: `person`, and `email` and `name` as texts kept beside the chain. A GitHub account that merges the pull
request enters the same
way, by the text of its login. When an account is purged, its email and name are erased in every dossier, with their
salt, and a `note` of kind `erased` (`person`, `texts`, `reason: account-deleted`) says so; the id stays in the
chains, linked to no one. So is the login of its merges, whatever its case, when TaskForce knows it as the account's
(the login of a GitHub connection the account made); a dossier that holds only that login gets the note without
`person`. A chain written before 1.18 named people by their email (its `mission.started` has no
`accountable`): those events cannot change without breaking the chain. When the account of a person it names is
purged (its current email, whatever its case), the record gets a `note` of kind `erased` with `legacy: true`, the `events` that keep the email and the
`reason`, naming no one, then a late seal (below). TaskForce hides the emails of such a record when it shows it (the
page, the Markdown export), and only an owner or admin of the workspace exports its JSON or its seal, which carry them.
The rules bundle names the `owner` of each rule by their opaque id already, and the record introduces each owner by
their note. Where the live rules name a member by their account, `person:<id>` among the `approvers` of a rule and as
the `ref` of a person's layer, the copy of the bundle the record keeps names them by their opaque id too, each
introduced by its note (a person TaskForce no longer knows is `who:unknown`). A rule stays that of a named person
until their name is erased; then the `erased` note says when.

### What the file carries besides the chain

- `rules`: the rules bundle as the runner received and checked it (`taskforce-rules/1`), each person in it by their
  opaque id (above).
  When no rule of the bundle or of its layers names a member among its approvers, and no layer is a person's, it is
  the bundle the runner received, member for member: its digest is the one the runner checked at claim time, the one
  the mission notes, and the one `mission.started` holds. Otherwise the copy names those members by their id, and its
  digest, the one `mission.started` holds, is computed on the copy, as is each layer's, on that layer's rules named
  the same way: none confirms an email or an account once erased. `mission.started.rules` then also keeps the digest
  the runner checked, `issuedDigest`, and what the copy rewrote, `rewritten`: `approvers` (members named by their
  account), `person-layer` (a person's layer) or `owners` (owners named by their email, before 1.18). Anyone judges
  each `action.decided` of kind `decision` again with the `facts` it keeps.
- `texts`: the texts kept beside the chain, by their hash, each as `{ "salt": ..., "text": ... }`. The hash is `sha256:`
  and the SHA-256 of the UTF-8 bytes of the salt (32 hex digits, drawn for this text) followed by the text: a short
  text, erased, cannot be confirmed by guessing it. The chain holds only `{ "sha256": ..., "chars": ... }` for the
  request's title and description, the brief, what the agent says, its summary, the lines of the checklist, and the
  email, name or login of a person. Every text the file keeps must be named by the chain. A text can be erased with
  its salt: its hash stays, the chain still holds, and a `human.decision` of kind `erased` says who and when.
- `seal`: the last seal (below).

### What the runner reports

The runner's facts (its tests, the agent and its model, the numbers of its events) come from the computer where the
agent works, under the same user: they are worth what that computer is worth, whatever the custody of the key. When a
runner takes the mission, `mission.started` says so with `runnerFacts: "agent-machine"`, and the verifier repeats it.
A `test.result` lists in `definitionChanged` what changed of what defines how the tests run: the files of the branch
(`package.json` and the scripts its commands run, `pom.xml`, `mvnw` and `.mvn/`, Gradle's files and wrapper,
`pyproject.toml`, `setup.cfg`, `tox.ini`, `pytest.ini`, `conftest.py`, `noxfile.py`, Jest, Vitest and Playwright
configurations, Makefiles, a script the command names, and the like), `taskforce:test-command` when the project's
test command in TaskForce is no longer the one the runner ran, and `taskforce:changes-unread` when the runner could not
read which files the branch changes: it never says then that nothing changed. A file of the branch whose name starts with
`taskforce:` keeps a `./` in front, so it never reads as one of these. The result then only says that the agent's version of
the tests passes. A `test.result` also says under which yes the tests ran, as the runner reports it: `kept` when a person
allowed them in this mission (`true` when the runner kept that yes on the agent's computer, for this command and this
repository, `false` when it could not and will ask again), or `allowedEarlier` when they ran under a yes kept earlier on
that computer: `{ run, issue, at }`, the mission, the key of its task and the date of that yes, and nothing else of that
mission; an empty object for a yes kept before the runner noted where it came from. A record without them says neither.
An earlier yes never comes from the same mission, and a mission that asks a person to run its tests does not also run them
under an earlier yes: the verifier reports a record that says otherwise. The runner reads `definitions` and
`definitionChanged` in the branch's commits, before the tests run; what it cannot read there gives
`taskforce:changes-unread`. `definitions` lists the files of that kind the runner found, changed or not: it is the list
TaskForce looks for, so "none of these files changed", never "the tests are the same". The `note` of kind `agent` gives
the model the configuration asked for (`configured`), each model the answers named (`served`), and who serves it
(`provider`: `anthropic`, `amazon-bedrock`, `google-vertex`, or `another-endpoint`), as the configuration said when
the agent was launched (`providerFrom: launch-configuration`): the runner's environment, then the `env` of Claude
Code's user settings and of the organization's managed settings files, where Claude Code reads them
(`managed-settings.json` and the `*.json` of `managed-settings.d/` next to it, in `C:\Program Files\ClaudeCode`,
`/Library/Application Support/ClaudeCode` or `/etc/claude-code`, as https://code.claude.com/docs/en/managed-settings
describes). The repository's settings are not read: the runner launches Claude Code without them. What the runner
cannot read is listed rather than guessed (`providerUnread`): the Windows registry policy or macOS managed preferences,
and the settings Anthropic's server pushes; any of them may name another provider.

No secret leaves, not even into the record. Each text of a tool call's facts that carries a secret of a recognized
form, a path included, is replaced by `[TaskForce withheld this text: it carries a secret]` before the gate judges the
call, and so is any text the runner relays about the agent's work (the call as the timeline and the decision show it,
an error, what the agent writes), read whole before it is cut. Such a call, like a call that would send a secret, says
so in each of its facts (the floor's `secret` fact), and the floor refuses it on those facts, so whoever judges the
decision again with what the record keeps finds the same refusal: a call whose path carries a secret is refused. A
search whose pattern carries one still runs, since it stays on the machine, without a digest of its input: the record
keeps no digest of a call's input that carries a secret anywhere, nor of what a write would have left. The verifier
admits the mark only in a refusal whose marked facts say `secret: "true"`, by
`floor-no-secret` or by a rule that refused first (a refusal keeps its rule, and the first part of a compound command
wins between two). Anywhere else, or on a fact that is not a text, the decision counts as different, even when the
record says the runner decided it alone. A text equal to the mark is held as withheld. A text that leaves whole, the agent's final summary
(the result of the mission and the pull request), the end of the tests' output, the failure message of a run (the
result, the issue, the notification) and the brief the record keeps next to its chain (the agent receives it as
written), keeps what it says: only each secret is replaced by `[TaskForce withheld a secret here]`, a token to the end of
its characters, a private key from its first line to its last, two secrets that touch or overlap each to its own end,
before the text is cut. The engine does it (`SecretScan.mask`, `maskSecrets` in the runner), and
the cases `masks` of `rules/layer-cases.json` hold both sides together. A secret is recognized by its form, the same in
the server and in the runner, as written, once the `%XX` escapes of the text are decoded, once or twice, or once its
JSON escapes are read (`\n`, `\t`, `\u000a`...): a token is one when no ASCII letter, digit or underscore comes right
before it (nor right after, for an AWS key), whatever else does, an accented letter or an ideogram included. A word (a
run without blanks) that carries a secret only once decoded or read, an address or a text written in JSON most often,
is masked whole. The server, like the runner, reads the arguments of a tool call one text at a time, their names as
their values, and the server also reads them whole; the cases `arguments` of `rules/layer-cases.json` hold both sides
together. A secret encoded otherwise (base64), cut into pieces, or glued to an ASCII letter, a digit or an underscore is
not seen.

### Format 2: what the agent read on the web

A mission judged by floor 2 of the rules (ADR-032) has a record of the format `taskforce-evidence/2`: the fields of the
first format, and two more things. `mission.started.sources` lists the sources TaskForce gave the mission: the web
addresses written in the task (its title, its description, the comments of a follow-up), `from: "task"`, which count
only as written, without what follows the address; then the workspace's sources, `from: "workspace"`, with who gave
each (`by`, their opaque id) and when (`at`), an address that ends with `/` as it was given, before its query, covering
the pages under it, of the same origin: `https://github.com` is that page only, though the URL standard gives it the
path `/`. And each reading of the web is kept at its result, an `action.result` of kind `read`: what left (the address or
the query, whole, unless it carried a secret, withheld, or was longer than 4,000 characters, cut with a mark), `source`
for a page, what Claude Code says of the result (`status`, `statusText`, `contentType`, `pageChars`, `bytes`,
`finalUrl` when another address was read, `durationMs`), the addresses a search found (`results`, 20 at most), the
fingerprint of what the agent received (`received`: the SHA-256 of the tool result as its session keeps it, its
characters and bytes, `readAt` by the runner's clock), and `input`, the digest of the call that its decision carries
too. A reading the gate refused is kept as well, with the error the agent received. The runner sends readings only to a
server that gives the mission its sources: an older server would refuse the whole batch.

A tool TaskForce does not know to stay in the copy leaves it (`STAYS_IN_COPY`, in `verifier/commands.ts`, the one list
the gate and the verifier read): the file tools only when their facts are bounded in the copy, the commands part by
part, the session's own housekeeping, what a background task returned (its start was judged), a sub-agent without
`isolation`, and the web and TaskForce through their own path. A command leaves the agent's copy when it runs a program
TaskForce knows to leave, whatever its class, or when the rule that judges one of its parts classes it neither as a read
nor as a write in the copy, or when no rule does (the floor's own line). A workspace rule that keeps in the copy a
program TaskForce cannot place is relied on, and the verification says so; for `npx` (and `npm exec`, `npm x`), which
can fetch a package that is missing, it says that too. What an action that left brings back is content from outside once
the agent gets its result, whether it succeeded or not, whether a rule or a person let it run, from its start for a
sub-agent's call: the result is kept as an `action.result` of kind `output`, with `input`, the digest of the call that
its decision carries too, also when the runner could not see the result in time and counts it as received. The runner
sends it only to a server that says it keeps it (`keepsCommandOutputs` in the claim); with any other, the action counts
from its start. A `user` line of Claude Code's output that the runner did not write and that is no tool result counts as
content from outside too, except what Claude Code writes itself, known by its fields: a compaction's summary, the notice
of a task the session started, a sub-agent's brief. The `note` of kind `agent` carries `outsideRule`, the version of
this rule the runner follows: the verifier presumes that an action left only in a record that carries it, so that the
rule can change later without accusing the records of an earlier version.

The verifier reads both formats, and checks what the second adds: the format goes with the bundle's floor (the second
with floor 2, the first without); each page's `host` is the host of its `url`, and its `source` is the one the
mission's sources give, recomputed with the same code (`verifier/sources.ts`); after the first reading, the earlier of
the first decision that allows the agent to read the web and the first reading that returned something, or whose
request a person allowed, whatever came of it, every action of the agent carries `untrusted`; so it does after the first
output of an action that left the copy, or, in a whole record that carries `outsideRule` and keeps no output for an
action that a rule let leave, after the decision that let it run (an action a person allowed with no output in the
record is said, never failed: the runner may have stopped waiting before the answer; a record with a gap says the
actions that left could not be checked; a record without `outsideRule` says it was made before the rule); and from the
start when the task was imported from a company tool
(`mission.started.request.importedFrom`), when an agent wrote its text or one
of its comments through TaskForce (`mission.started.request.writtenByAgent`, `commentByAgent`: the mission reads the
comments with the task), or when a follow-up starts with
content from outside in hand (`mission.started.outside`: `session`, the conversation of the earlier mission that it
resumes; `web`, a reading of the web by a mission of its chain; `taskforce`, a text from outside that a mission of its
chain read in full through TaskForce; `command`, the output of a command of its chain that left the copy). A reading
with no decision that judged it is said, a
gap being able to explain it. A value withheld for a secret is compared to nothing. When the task's text was
drafted from titles from outside (`mission.started.request.textFromTitles`) or the name of its project comes from
outside (`projectNameMarked`), every action of the agent carries `titles`, or `untrusted`, from the start; a request
of the second format without `projectNameMarked` comes from a server that did not say where the texts came from, and the verifier says so in
one line. It lists what the server's `reads` note says the mission had through TaskForce's MCP server, each text read
whole or seen by its title only, and only a note the server wrote. A pull request opened under the approval of its push
(`coveredBy`) holds when that push request covered `pr.open`, a person approved it with `PUSH_AND_OPEN` before the
opening and at most 15 minutes before it, the approval covered no other pull request, the repository has the visibility the person saw, private or
public, the pull request is the one they read (title, body, its commits with their messages, head, base, repository, and
how many files it changes, or `filesUnknown: true` when the runner could not count them), its facts are those of the push,
and the rules, when their digest holds, neither refuse it nor ask it of more than the person who delegated. Faced with a
newer format, it says one
line, `This record is in a newer format (taskforce-evidence/3): use a newer verifier.`, and nothing else. A bundle issued for
a newer floor is not judged again either: the verifier checks everything else and says so. In both cases it cannot conclude:
the record neither holds nor fails, and its verdict says it takes a newer verifier. `npm run verify` exits with 0 when
everything holds, 1 when a check fails, 2 when the command is wrong, and 3 when it cannot conclude. A verifier
that reads only the first format answers `Not a TaskForce evidence file (taskforce-evidence/1) with events.`: it never
judges a record of floor 2 with floor 1, so it never passes one wrongly. A record made with a version of TaskForce is
checked with that version or a newer one.

### The work tree

A record can say which sub-agent did what, so that the work reads as a tree: the main agent, the sub-agents it launched,
those they launched. It does when its `note` of kind `agent` carries `treeRule` (1 today): in such a record an action
without `agent` is the main agent's; in any other record, it only means that the record does not say. The runner sends all
of this only to a server that says it keeps it (`keepsWorkTree` in the claim). `evidence/example-mission-tree.json` is a
whole mission: two sub-agents at the same time, one of which launches a third, a fourth that fails, a request to a person,
a refusal, a test that fails then passes, and notes written the day after.

**What the tree is worth.** The tree is what the agent's computer reports: Claude Code says which sub-agent acts, and the
runner sends it on. It helps a person understand who did what. It does not prove it: a program that controls that computer
can report another tree. The decisions of the rules do not depend on it: TaskForce writes them, whichever agent acts, and
the verifier judges them again; the requests to people and their answers are written by the server. Never present the tree
as proof of who did an action.

**Where each event belongs.** Two numbers of TaskForce's own, never Claude Code's ids:

| Field | Means | Carried by |
| --- | --- | --- |
| `agent` | The sub-agent, numbered in the order the runner first sees them, which is the order of the launches: 1, 2, 3. Absent for the main agent. | `action.requested`, `action.decided`, `action.result`, and the `note` of kind `text` |
| `call` | One tool call. The same number on its request, its decision, the request TaskForce opens to a person, and its result. | `action.requested`, `action.decided`, `action.result`, `agent.started` |

`unplaced: true`, in place of these numbers: TaskForce received a place it could not read, and kept the event without it.
Which agent did it is unknown. Never show it as the main agent's.

A person's answer (`human.decision`) is tied to its request by `approval`, and that request carries `call`. Tie events by
these numbers, never by their place: a person can answer long after, while the agents go on. A request the runner itself
opens (run the tests, push) belongs to no tool call: it has an `approval` and no `call`.

**What came of a call.** An `action.result` with `call`: `done` (it returned, without an error: `ok`, `tool`, no text),
`error` (what the agent received), `read` (a reading of the web), and `output` (when the output of a command that left the
copy counts as received: a mark, not an end). `durationMs` is the time the tool ran, as Claude Code gives it, without the
wait for a person; absent when it did not give it. A call with no result has none in the record: still running when the
mission ended, or not seen. A refused call usually has an `error` too, which is the refusal as the agent received it: its
decision says it was refused, so show it as refused, never as an action that ran and failed. The same `input` judged again
is the same action done again.

**`agent.started`** (actor `agent`): `agent`, `parent` (the sub-agent that launched it, absent for the main agent), `call`
(the call that launched it), `name` (the words the agent gave it, `nameFrom: "agent"`), `agentType`, `modelAsked` (absent
when the agent asked for none), `background` (true when the one that launched it goes on meanwhile), and `brief`, what it
was told: a text kept beside the chain, `{ sha256, chars }`, that can be erased. `unseen: true`: the runner did not see who
launched this sub-agent. A missing `parent` is then unknown, not the main agent, and so are `call`, `name` and `brief` when
they are missing: say "TaskForce did not see who launched it".

**`agent.ended`** (actor `agent`): `agent`, `status` (`completed`, `failed`, `stopped`: what Claude Code says, never that the
work is right), `text` (why it failed: a text kept beside the chain, `{ sha256, chars }`, that can be erased), `durationMs`,
`actions` (the tool calls Claude Code counts), `tokens` (`input`, `output`, `cacheRead`, `cacheWrite`), `tokensFrom`
(`transcript`, or `stream`, which does not give `output`), `models` (those its answers named) and `compactions` (how many
times its conversation was summed up). A sub-agent without `agent.ended`: Claude Code did not say how it ended. More `actions` than calls in the record: it worked without showing all of them, and
that is what to say, never that it did nothing.

**`mission.ended.usage`**: what the whole mission used, as Claude Code announces it (`from: "claude-code"`): TaskForce does
not measure it. `turns` and `main` (its tokens) are the main agent's alone; `models` is everything, sub-agents included, one line
per model; `durationMs` is how long Claude Code ran, by the runner's clock (`durationFrom: "runner"`). `apiPriceMicroUsd`, in
millionths of a dollar, is what these tokens would cost at the price of the API. It is not a bill, and with a subscription
nobody pays it: name it so. The main agent and its sub-agents can add up to less than `models`: Claude Code's own
requests, such as summing up a conversation, belong to none of them. `includesEarlier: true`: the session was resumed, and
these numbers also count the mission before. `unread: true`, with no number: TaskForce could not read what the agent's
computer announced, so what the mission used is unknown.

**A number that is missing is unknown, never zero**, and every number of this section comes from the agent's computer.

After `mission.ended`, events still come: a late answer and its push, the witness, notes. They belong to the mission, not to
a sub-agent: they have no `agent`.

The verifier fails a record whose tree contradicts itself: an `agent` or a `parent` never launched, a sub-agent launched or
ended twice, one that ends before it starts, a `call` used by two agents or two tools, a result whose `call` was neither
requested nor decided, a call that launches two sub-agents. It says "The record contradicts itself", never that someone
changed it: the chain and the seal tell that. When events may be missing (the record has a `gap` or a `limit.reached`, or no
`mission.ended` yet), a launch or a request that is not there may be among them: the verifier says so, and does not fail. Sums
that differ are never a fault. A sub-agent for which Claude Code counts more actions than the record shows is said too: never
read it as a sub-agent that did nothing.

### Notes and pins

Whoever can read a record can note it. Each gesture is a `note` added to the end of the chain, whose actor is the person, by
their opaque id, and it works on a record of either format:

- `{ kind: "remark", on, text }`: a note. `text` is kept beside the chain, `{ sha256, chars }`, and can be erased by its
  author, by the person who delegated the mission, or by an owner or admin of the workspace. It is erased with its author's
  account too. The note itself stays, and the record says its text was erased.
- `{ kind: "pin", on }`: a pin, without text. Every reader of the record sees it.
- `{ kind: "withdrawn", of }`: the note or pin at event `of` is withdrawn, by its author or by an owner or admin of the
  workspace. What it said stays in the record.

`on` is `{ event: <seq> }` or `{ agent: <number> }`. A record takes 200 notes and pins at most, and 50 from one person,
withdrawn ones included.

A note never touches what is written. The chain only grows: the seal of the end of the mission stays true for the event it
names, and a new seal, dated the day of the note, covers the chain with it. The verifier fails a note on an event or a
sub-agent that is not there before it, a withdrawal of something else than a note or a pin, a second withdrawal, and any of
the three that a person did not write.

### Gaps and the cap

The runner numbers its events (`n`: 1, 2, 3...) and sends a batch again until it gets through. The server keeps the
last number it received: a number already received is dropped, a number that skips first leaves a `note` of kind
`gap` (`from`, `to`). At the end, the runner says how many events it numbered; the ones that never came are marked too.
A runner that stops answering leaves a `gap` with `to: null`: any event after `from - 1` may be missing.

A dossier keeps 15,000 events of what the mission gives rise to: what comes from the agent's computer (actors `agent`,
`rule`, `runner`) and what the server writes because of it (a `gap`, a request for approval, its expiry). The next one
becomes a `limit.reached` written by the server (`max`, `stopped`), and TaskForce stops the mission, so that nothing
goes on without being written. A reserve of 1,000 more keeps only what the server and people write, and nothing else:
`mission.ended`, the people's gestures (`human.decision`), the `limit.reached` itself, the notes of kind `person`,
`checklist`, `witness`, `erased`, `late-seal`, `remark`, `pin` and `withdrawn`, and the `gap` of a lost runner. A text is kept beside the chain only
with the event that names it: an event the cap drops leaves none.

A fact longer than 4,000 characters (a long command) arrives cut, its end replaced by `[TaskForce cut this text here:
N characters in all]`. The rules judged the whole fact: a decision whose facts were cut is not judged again, and the
verifier says how many.

The runner also decides some actions itself, outside the bundle, under a name of its own that starts with `cap:`, which
no rule of the bundle can take: `cap:fact-length` (one part of the action is longer than 4,000 characters, so it is
refused and no one is asked), `cap:git-settings` (a command that changes git's settings: refused, no one is asked) and
`cap:taskforce-changes` (the cap on the changes the agent makes in TaskForce during a mission). The verifier does not judge those again: its first line counts them, "made by the runner itself, which no rule
judges". Any other `cap:` is judged again with the bundle, like every decision. So a verifier older than the runner that
wrote a record fails on a `cap:` it does not know: that is the price of judging every other decision again. A runner
that adds one adds it to the verifier (`RUNNER_CAPS`, in the runner and in the app's copy) and to the verification page.

An action the runner could not judge (an error, or an input too long to be read) is refused, and the record keeps that
refusal as a decision without a rule or facts: the verifier counts it, "without its facts", and does not judge it again.

When the bundle asks a person about an action that this person already allowed for the whole mission, the runner allows
it without asking again, and writes the decision as `allowed for this mission (<scope>)`, effect `allow`, without its
facts. A decision that binds (a rule of a company layer, a rule with obligations or a threshold, or the floor) is asked
every time, never covered by an allowance for the mission. The verifier does not judge such a decision again: its first
line counts it, "allowed by a person for this mission". A decision under that name that carries facts is judged again,
and holds only where the bundle gives `ask`, without binding, and the record says `allow`: an allowance for the mission
never covers an action the bundle refuses, allows without asking, or asks about every time. No tagged runner wrote such
a decision with its facts.

### Seal

No format of TaskForce's own (E34): the seal is an in-toto Statement v1 whose subject is the head of the chain
(`taskforce-mission-<id>`, `sha256` digest of the root), with predicate type
`https://taskforce-project.fr/contracts/` followed by the record's format (`taskforce-evidence/1` or `/2`, the same as
the predicate's `format` and the file's, or the seal does not hold) and the predicate `{ format, mission, root, seq,
sealedAt, key: { id, algorithm, publicKey, custody, kept }, late }` (`late` only on a late seal, below). The payload is the canonical JSON of the statement. It is
signed in Ed25519 over the DSSE pre-authentication encoding, `DSSEv1 <len> application/vnd.in-toto+json <len>
<payload>` (lengths in bytes), and kept in a DSSE envelope: `{ payload (base64), payloadType, signatures: [{ keyid, sig
(base64) }] }`. The key id is `sha256:` and the SHA-256 of the public key in SubjectPublicKeyInfo DER. The server seals
at the end of the mission, and again after each later gesture; `GET .../evidence?format=dsse` gives the envelope alone.

A record whose mission ended before TaskForce sealed records is sealed once, when the server starts: a `note` of kind
`late-seal` says so at the end of its chain, with the date, and the seal's predicate carries `late: true`. A late seal
proves the chain as it was on `sealedAt`, not what happened before; every later seal of that record is late too. The
verifier accepts it with `--key`, and its first line says "Sealed late, on ...".

`custody` says where the private key lives: `same-machine` (the default, and always in the desktop app) when an agent
may run on the machine that holds it, `separate-machine` when the operator declares that none does. A seal proves that
the key saw this chain up to `seq`; it proves nothing more than the custody of its key. The statement's subject is the
root it names: a verifier refuses a seal whose `subject[0].digest.sha256` is not `predicate.root` without its prefix.
`kept` says whether the key outlives a restart: by default the server keeps it in a file of its data volume, as the
desktop app does (`SELF_HOSTING.md`); a key drawn at start, because that file cannot be written, says `kept: false`.

The file carries the public key of its seal, so a seal checked with that key alone proves nothing: anyone who rewrites
a record can seal it again with a key of their own. Check a seal against the key the operator publishes, which a
member of the workspace also reads at `GET /api/workspaces/{slug}/delivery/evidence/key` (the key that seals today,
and the keys that sealed before, with the dates they were used):

```bash
npm run verify -- evidence-run-42.json --key sha256:<the key id the operator publishes>
```

With `--key`, a record without a seal, or sealed by another key, fails. Without it, the seal is only a warning, and the
first line of the output says that anyone can make it. Or check the signature with OpenSSL alone: write the PAE bytes to a file, the signature (`sig`, base64-decoded) to another, and the public
key (`publicKey`, base64-decoded, as DER) to a third, then
`openssl pkeyutl -verify -pubin -keyform DER -inkey key.der -rawin -in pae.bin -sigfile sig.bin`.

### Witness

At the end of the mission, the server writes the sealed head in the mission's pull request, then keeps a `note` of kind
`witness` (`root`, `seq`, `key`, `pullRequest`, `comment`, or `written: false` and its `reason`). GitHub dates the
comment: a chain rewritten afterwards no longer holds that head. The comment carries the head and the id of the key
that sealed it (`key`), from the desktop app too: compare the key id you are given with the one in the comment, which
the operator does not hold alone. It never names a workspace, a mission number, a person or a host. It links the
verification page only when GitHub says the repository is private, never from the desktop app or to the machine
itself: the link is `<the instance's address>/verify/<id>`, where `id` is an opaque, random id of the record (128
bits), and the page asks for a sign-in and checks access as any other. `pageLinked`, and `pageLeftOut` (`desktop-app`,
`turned-off` when the operator sets `witness-link: false`, `local-address`, `visibility-unknown`, `public-repository`,
`internal-repository`). Before posting, and before each new attempt, the server looks for any sealed head of the record
among the comments that the account of its token wrote (`user.login`, read once): someone who quotes the head does not
count, and a comment is never edited. A list it cannot read whole (an answer it cannot read, more than 1,000 comments)
is a failure, and it does not post. When GitHub does not say whether it wrote the comment (no answer in time, an error
on its side), the server does not post again at once: a regular pass looks for it later, so a reply lost after the
comment was written should not make a second one. A witness that GitHub prevents is tried again by that pass during the
seven days after the end, looking first each time; then the pass looks once more, and gives up. The record keeps at most
two `witness` notes: the first failure (`written: false`, `retrying: true` and the `reason`), then the outcome, written
or given up (`written: false`, `abandoned: true`). A note that cannot be kept ends the attempts. A mission without a pull
request gets one `witness` note, with `written: false` and the reason. `example-mission.json` is the export of a whole mission, sealed by a key
drawn for it; both sides check it.

## Mission steps: two codes, one set of cases

A mission goes through five steps: `understand`, `plan`, `do`, `check`, `handover`. The screen draws them from a
mission's timeline, and the server gives the current one with each mission of a project, so that the workflow view
does not read every timeline. Here the rules are written twice, in TypeScript (`missionSequence`, the step marked
`current`) and in Java (`MissionSteps.current`), and `mission-steps/cases.json` keeps them together: the frontend's
`mission-sequence.test.ts` and the server's `MissionStepsContractTest` replay every case. A rule changed on one side
only fails one of them; a new rule comes with its case.
