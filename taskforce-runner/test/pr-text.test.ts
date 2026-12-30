import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import type { Claim } from "../src/api.js";
import type { RepoConfig } from "../src/config.js";
import {
  addressHeld, addressSentElsewhere, carriesLfsFiles, commitsOf, gitIdentity, gitSettings, inertCommits, lfsSentElsewhere, MAX_COMMIT_TEXT,
  MAX_PR_BODY, missionCommits, missionRange, originAddress, originReadsWhereItPushes, originRefusal, prepareWorktree, pullRequestBody,
  pullRequestText, pushBranch, pushChecked, readSettings, remoteBase, remoteHead, repoOfRemote, sameSettings, GIT_SETTINGS_CHANGED, GIT_SETTINGS_UNREAD,
  withoutCoAuthors, type GitSettings, type Worktree,
} from "../src/git.js";
import { changedPaths, commitsSince, countedFiles, pullRequestPaths, repoChanges } from "../src/changes.js";
import { codeBlock, inertInline, inertMarkdown, inertPlain, pullRequestTitle, visibleText } from "../src/pr-text.js";

// Ce que le runner écrit sur GitHub, rendu inerte (B2) : rien du texte d'un modèle ou d'une issue importée n'y agit.

describe("le texte sans ce qui ne se voit pas", () => {
  it("garde les lignes, les tabulations et les espaces ; retire les contrôles, les formats et le bidi", () => {
    assert.equal(visibleText("a\r\nb\rc\td e"), "a\nb\nc\td e");
    assert.equal(visibleText("ab\u200Bc\u202Ed\u2066e\u2069f\u0007g\uFEFFh\u00ADi"), "abcdefghi");
  });

  it("un autre espace devient l'espace ordinaire ; une moitié de paire seule, U+FFFD", () => {
    assert.equal(visibleText("a\u00A0b\u2003c"), "a b c");
    assert.equal(visibleText("x\uD800y"), "x\uFFFDy");
    assert.equal(visibleText("\u{1F600}"), "\u{1F600}");
  });

  it("retire les remplisseurs et les sélecteurs de variante", () => {
    assert.equal(visibleText("a\u3164b\u2800c\u{E0101}d\u034Fe"), "abcde");
  });

  it("retire ce qui se rend en blanc, la zone privée et ce qu'Unicode n'a pas attribué, comme l'app les marque", () => {
    assert.equal(visibleText("a\u{1D159}b\uFFFCc\uE000d\u{F0000}e\u{10FFFD}f\u{16FE4}g\u0378h"), "abcdefgh");
  });
});

describe("un résumé Markdown rendu inerte", () => {
  const cases: Array<[string, string, string]> = [
    ["une balise HTML s'écrit en entités", "<img src=x onerror=alert(1)> & co", "&lt;img src=x onerror=alert(1)&gt; &amp; co"],
    ["une image devient un lien écrit", "![badge](https://example.test/p.png)", "badge (https://example.test/p.png)"],
    ["un lien montre sa cible", "[the docs](https://example.test/a?b=c \"Title\")", "the docs (https://example.test/a?b=c)"],
    ["un lien sans cible garde son libellé", "[only]()", "only"],
    ["une mention se met entre accents graves", "Thanks @octocat and @acme/core.", "Thanks `@octocat` and `@acme/core`."],
    ["une adresse électronique reste", "write to a@b.test", "write to a@b.test"],
    ["une référence se met entre accents graves", "Fixes #12, acme/web#3 and GH-5", "Fixes `#12`, `acme/web#3` and `GH-5`"],
    ["une référence échappée aussi", "\\@octocat \\#4", "`@octocat` `#4`"],
    ["une adresse d'issue aussi, sans le point qui finit la phrase", "See https://github.com/acme/web/issues/4.",
      "See `https://github.com/acme/web/issues/4`."],
    ["un mot collé n'est pas une référence", "item#12 and x@y", "item#12 and x@y"],
    ["un code en ligne se lit avec ses accents", "run `npm test` now", "run \\`npm test\\` now"],
    ["les crochets s'échappent", "[x] done", "\\[x\\] done"],
    ["une barre oblique inverse devant une ponctuation reste", "a \\* b \\\\ c", "a \\* b \\\\ c"],
    ["une barre oblique inverse seule s'échappe", "C:\\dir", "C:\\\\dir"],
  ];
  for (const [label, input, expected] of cases) {
    it(label, () => assert.equal(inertMarkdown(input), expected));
  }

  it("un bloc de code ouvert en première colonne reste tel quel", () => {
    const text = "Before @x\n```ts\nconst a = \"<b>\" // @y #1\n```\nAfter #2";
    assert.equal(inertMarkdown(text), "Before `@x`\n```ts\nconst a = \"<b>\" // @y #1\n```\nAfter `#2`");
  });

  it("un bloc de code de tildes, fermé par une clôture au moins aussi longue", () => {
    assert.equal(inertMarkdown("~~~~\n~~~\n@a\n~~~~\n@b"), "~~~~\n~~~\n@a\n~~~~\n`@b`");
  });

  it("un bloc de code ouvert et jamais fermé se ferme à la fin du résumé", () => {
    assert.equal(inertMarkdown("````\n<script>"), "````\n<script>\n````");
  });

  it("trois accents graves suivis d'un accent grave ne sont pas une clôture", () => {
    assert.equal(inertMarkdown("``` a`b"), "\\`\\`\\` a\\`b");
  });

  it("les caractères qui ne se voient pas tombent avant tout", () => {
    assert.equal(inertMarkdown("@\u200Boctocat"), "`@octocat`");
  });
});

describe("un texte de TaskForce sur une ligne, et la sortie des tests", () => {
  it("une ligne inerte, sans retour à la ligne", () => {
    assert.equal(inertInline("  WEB-12:\nFix <b>@x</b>  "), "WEB-12: Fix &lt;b&gt;`@x`&lt;/b&gt;");
  });

  it("la clôture est plus longue que toute suite d'accents graves de la sortie", () => {
    assert.equal(codeBlock("ok\n"), "```\nok\n```");
    assert.equal(codeBlock("a ```` b\n``\n\n"), "`````\na ```` b\n``\n`````");
  });
});

describe("un texte brut que GitHub lit pour ses références (titre, commit)", () => {
  it("une référence se casse d'un espace : rien ne se ferme à la fusion", () => {
    assert.equal(inertPlain("Fixes #12, closes acme/web#3, GH-5, gh-6"), "Fixes # 12, closes acme/web# 3, GH 5, GH 6");
    assert.equal(inertPlain("Closes https://github.com/acme/web/issues/7 and https://github.com/acme/web/pull/8"),
      "Closes https://github.com/acme/web/issues/ 7 and https://github.com/acme/web/pull/ 8");
  });

  it("le titre de la pull request tient sur une ligne", () => {
    assert.equal(pullRequestTitle("WEB-12", "Fix\n#3 \u202Eevil"), "WEB-12: Fix # 3 evil");
  });

  it("un titre trop long se coupe à 200 unités, sans couper une paire de substitution", () => {
    const long = pullRequestTitle("K-1", "a".repeat(300));
    assert.equal(long.length, 200);
    const pair = pullRequestTitle("K-1", `${"a".repeat(194)}\u{1F600}tail`);
    assert.equal(pair.length, 199);
    assert.ok(!/[\uD800-\uDBFF]$/.test(pair));
  });
});

describe("le corps de la pull request", () => {
  const claim: Claim = {
    runId: 42, issueId: 5, issueKey: "WEB-12", title: "Fix <i>it</i> #3", description: null, projectId: 1,
    projectName: "Web @team", workspaceSlug: "acme", repoFullName: "acme/web", model: null, sessionExpiresAt: "",
  };

  it("le titre de l'issue, le nom du projet et le résumé sont inertes ; le run s'écrit sans « # »", () => {
    const body = pullRequestBody(claim, { facts: ["Pushed."], summary: "Done for @boss, fixes #9.", testOutput: "```\nok" });
    assert.match(body, /^## WEB-12: Fix &lt;i&gt;it&lt;\/i&gt; `#3`$/m);
    assert.match(body, /Done for `@boss`, fixes `#9`\./);
    assert.match(body, /\(Web `@team`, run 42\)/);
    assert.match(body, /^````\n```\nok\n````$/m);
    assert.doesNotMatch(body, /#42/);
  });

  it("tient en MAX_PR_BODY caractères, quelle que soit la longueur du résumé et des tests", () => {
    const body = pullRequestBody(claim, { facts: [], summary: "&".repeat(80_000), testOutput: "x".repeat(50_000) });
    assert.ok(body.length <= MAX_PR_BODY, `${body.length}`);
    assert.match(body, /TaskForce cut this text here/);
    assert.match(body, /TaskForce cut the start of this text/);
  });

  it("le titre et le corps ensemble, tels que la carte les montre et que GitHub les reçoit", () => {
    const text = pullRequestText(claim, { facts: [], summary: "ok" });
    assert.equal(text.title, "WEB-12: Fix <i>it</i> # 3");
    assert.equal(text.body, pullRequestBody(claim, { facts: [], summary: "ok" }));
  });
});

// Collée à un souligné ou à une lettre accentuée, une mention ou une référence agit encore sur GitHub : seule
// une lettre ou un chiffre ASCII juste avant la laisse en paix, dans le corps, le titre et les commits.
describe("une mention ou une référence collée à un souligné ou à une lettre accentuée", () => {
  const forms = ["_@nom_", "__GH-1__", "_#12_", "\u00e9@nom"];
  const plain = ["_@ nom_", "__GH 1__", "_# 12_", "\u00e9@ nom"];
  const claim: Claim = {
    runId: 42, issueId: 5, issueKey: "WEB-1", title: "Fix", description: null, projectId: 1, projectName: "Web",
    workspaceSlug: "acme", repoFullName: "acme/web", model: null, sessionExpiresAt: "",
  };

  it("dans le corps, chacune entre accents graves", () => {
    assert.deepEqual(forms.map(inertMarkdown), ["_`@nom`_", "__`GH-1`__", "_`#12`_", "\u00e9`@nom`"]);
    const body = pullRequestBody(claim, { facts: [], summary: forms.join(" ") });
    assert.match(body, /_`@nom`_ __`GH-1`__ _`#12`_ \u00e9`@nom`/);
    // Une adresse reste une adresse : la lettre ASCII avant l'arobase.
    assert.equal(inertMarkdown("person@example.com"), "person@example.com");
  });

  it("dans le titre, chacune cassée d'un espace", () => {
    for (const [i, form] of forms.entries()) assert.equal(pullRequestTitle("WEB-1", form), `WEB-1: ${plain[i]}`);
    assert.equal(inertPlain("person@example.com, a#1, xGH-2"), "person@example.com, a# 1, xGH-2");
  });

  it("dans les commits, chacune cassée d'un espace", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-joined-"));
    try {
      const run = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
      run("init", "--quiet");
      run("config", "user.name", "Ada");
      run("config", "user.email", "ada@example.com");
      run("config", "commit.gpgsign", "false");
      writeFileSync(join(dir, "a.txt"), "a");
      run("add", "a.txt");
      run("commit", "--quiet", "-m", "base");
      const base = run("rev-parse", "HEAD");
      writeFileSync(join(dir, "b.txt"), "b");
      run("add", "b.txt");
      run("commit", "--quiet", "-m", forms.join(" "));
      assert.equal(await inertCommits({ path: dir, baseSha: base }), 1);
      assert.equal(run("log", "-1", "--format=%B"), plain.join(" "));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Les commits que la pull request montre, que la personne lit sur la carte (B2) : chacun en entier, du plus ancien.
describe("les commits que la carte montre", () => {
  it("chacun son SHA et son message entier, du plus ancien au plus récent ; trop longs pour une carte, aucun", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-commits-"));
    try {
      const run = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
      run("init", "--quiet");
      run("config", "user.name", "Ada");
      run("config", "user.email", "person@example.com");
      run("config", "commit.gpgsign", "false");
      writeFileSync(join(dir, "a.txt"), "a");
      run("add", "a.txt");
      run("commit", "--quiet", "-m", "base");
      const base = run("rev-parse", "HEAD");
      for (const [file, message] of [["b.txt", "WEB-12: Fix\n\nThe footer links."], ["c.txt", "WEB-12: Fix\n\nThe footer links."]]) {
        writeFileSync(join(dir, file ?? "x"), file ?? "x");
        run("add", file ?? "x");
        run("commit", "--quiet", "-m", message ?? "");
      }
      const head = run("rev-parse", "HEAD");
      const commits = await commitsOf({ path: dir, baseSha: base }, head);
      assert.deepEqual(commits, [
        { sha: run("rev-parse", "HEAD~1"), message: "WEB-12: Fix\n\nThe footer links." },
        { sha: head, message: "WEB-12: Fix\n\nThe footer links." },
      ]);
      assert.equal(await commitsOf({ path: dir, baseSha: head }, head), null);

      writeFileSync(join(dir, "d.txt"), "d");
      run("add", "d.txt");
      // Un message trop long pour la ligne de commande de Windows : il passe par un fichier.
      writeFileSync(join(dir, "message.txt"), "x".repeat(MAX_COMMIT_TEXT + 1));
      run("commit", "--quiet", "-F", join(dir, "message.txt"));
      assert.equal(await commitsOf({ path: dir, baseSha: base }, run("rev-parse", "HEAD")), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Une ligne `Co-authored-by:` que l'agent écrit attribuerait le commit, sur GitHub, à quelqu'un qui n'y est pour rien.
describe("les lignes qui attribuent un commit", () => {
  const message = "Fix the footer\n\nCo-authored-by: Someone <someone@example.com>\nco-authored-by: Claude <noreply@anthropic.com>\n";

  it("tombent toutes, sans le réglage de la personne", () => {
    assert.equal(withoutCoAuthors(message, false), "Fix the footer\n");
  });

  it("avec le réglage (`agent.attribution`), seule reste celle de Claude Code", () => {
    assert.equal(withoutCoAuthors(message, true), "Fix the footer\n\nco-authored-by: Claude <noreply@anthropic.com>\n");
  });

  it("une ligne qui nomme une autre adresse avant celle de Claude Code tombe aussi", () => {
    const both = "Fix\n\nCo-authored-by: Someone <person@example.com> <noreply@anthropic.com>\n";
    assert.equal(withoutCoAuthors(both, true), "Fix\n");
  });

  it("un message sans elles reste tel quel", () => {
    assert.equal(withoutCoAuthors("Fix\n\n", false), "Fix\n\n");
  });
});

describe("le dépôt d'un remote", () => {
  const cases: Array<[string, string | null]> = [
    ["https://github.com/acme/web.git", "acme/web"],
    ["https://x-access-token@github.com/acme/web", "acme/web"],
    ["git@github.com:acme/web.git", "acme/web"],
    ["ssh://git@github.com/acme/web.js/", "acme/web.js"],
    ["https://gitlab.com/acme/web.git", null],
    ["https://github.com/acme", null],
    ["", null],
  ];
  for (const [url, repo] of cases) {
    it(`${url || "(vide)"} -> ${repo ?? "aucun"}`, () => assert.equal(repoOfRemote(url), repo));
  }
});

describe("les messages des commits, rendus inertes avant de partir", () => {
  const root = mkdtempSync(join(tmpdir(), "tf-inert-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]): string => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  for (const [key, value] of [["user.email", "agent@example.test"], ["user.name", "Agent"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) {
    git("config", key, value);
  }
  writeFileSync(join(root, "a.txt"), "a");
  git("add", "a.txt");
  git("commit", "--quiet", "-m", "base");
  const base = git("rev-parse", "HEAD");

  it("rien à changer : la branche reste où elle est", async () => {
    writeFileSync(join(root, "b.txt"), "b");
    git("add", "b.txt");
    git("commit", "--quiet", "-m", "Add b");
    const head = git("rev-parse", "HEAD");
    assert.equal(await inertCommits({ path: root, baseSha: base }), 0);
    assert.equal(git("rev-parse", "HEAD"), head);
  });

  it("chaque message est réécrit, l'arbre, l'auteur et la date restent", async () => {
    writeFileSync(join(root, "c.txt"), "c");
    git("add", "c.txt");
    git("commit", "--quiet", "--date", "2026-01-02T03:04:05Z", "-m", "Fixes #12\n\nSee https://github.com/acme/web/issues/3");
    const before = git("log", "-1", "--format=%T %an %ae %aI");
    assert.equal(await inertCommits({ path: root, baseSha: base }), 1);
    assert.equal(git("log", "-1", "--format=%B"), "Fixes # 12\n\nSee https://github.com/acme/web/issues/ 3");
    assert.equal(git("log", "-1", "--format=%T %an %ae %aI"), before);
    assert.equal(git("log", "-1", "--format=%s", "HEAD~1"), "Add b");
    assert.equal(git("rev-list", "--count", `${base}..HEAD`), "2");
    assert.equal(git("status", "--porcelain"), "");
  });

  it("un auteur que l'agent a écrit (`--author`) laisse la place à l'identité git de la personne", async () => {
    writeFileSync(join(root, "e.txt"), "e");
    git("add", "e.txt");
    git("commit", "--quiet", "--author", "Someone <someone@example.com>", "--date", "2026-01-02T03:04:05Z", "-m", "Add e");
    const tree = git("log", "-1", "--format=%T");
    assert.equal(await inertCommits({ path: root, baseSha: base }), 1);
    assert.equal(git("log", "-1", "--format=%an <%ae>|%cn <%ce>"), "Agent <agent@example.test>|Agent <agent@example.test>");
    // Le message, l'arbre et la date de l'auteur restent.
    assert.equal(git("log", "-1", "--format=%s|%T|%aI"), `Add e|${tree}|2026-01-02T03:04:05Z`);
  });

  it("l'identité relue avant le travail de l'agent passe avant un réglage qu'il changerait dans le dépôt", async () => {
    const before = await gitIdentity(root);
    git("config", "user.name", "Someone");
    git("config", "user.email", "someone@example.com");
    writeFileSync(join(root, "f.txt"), "f");
    git("add", "f.txt");
    git("commit", "--quiet", "-m", "Add f");
    try {
      assert.equal(await inertCommits({ path: root, baseSha: base }, false, before), 1);
      assert.equal(git("log", "-1", "--format=%an <%ae>|%cn <%ce>"), "Agent <agent@example.test>|Agent <agent@example.test>");
    } finally {
      git("config", "user.name", "Agent");
      git("config", "user.email", "agent@example.test");
    }
  });

  it("une ligne `Co-authored-by:` de l'agent tombe avant que le commit ne parte", async () => {
    writeFileSync(join(root, "d.txt"), "d");
    git("add", "d.txt");
    git("commit", "--quiet", "-m", "Add d\n\nCo-authored-by: Someone <someone@example.com>");
    assert.equal(await inertCommits({ path: root, baseSha: base }), 1);
    assert.equal(git("log", "-1", "--format=%B"), "Add d");
  });
});

// Les commits qui partent se comptent depuis le départ de la mission, jamais depuis `origin/<base>`, que tout git du dépôt
// peut déplacer ; ce que le dépôt a déjà sur sa branche de base ne part pas.
describe("d'où se comptent les commits de la mission", () => {
  const repo = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    git("init", "--quiet", "-b", "main");
    for (const [key, value] of [["user.email", "agent@example.test"], ["user.name", "Agent"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) {
      git("config", key, value);
    }
    const commit = (file: string, message: string): string => {
      writeFileSync(join(dir, file), file);
      git("add", file);
      git("commit", "--quiet", "-m", message);
      return git("rev-parse", "HEAD");
    };
    return { dir, git, commit };
  };

  it("une référence `origin/<base>` déplacée sur un commit de la mission ne le fait sortir ni de la carte ni de la réécriture", async () => {
    const { dir, git, commit } = repo("tf-range-");
    try {
      const base = commit("a.txt", "base");
      const first = commit("b.txt", "Fixes #12");
      const head = commit("c.txt", "Add c");
      git("update-ref", "refs/remotes/origin/main", first);
      const shown = await commitsOf({ path: dir, baseSha: base }, head);
      assert.deepEqual(shown?.map((c) => c.message), ["Fixes #12", "Add c"]);
      assert.equal(await inertCommits({ path: dir, baseSha: base }), 1);
      assert.equal(git("log", "-1", "--format=%B", "HEAD~1"), "Fixes # 12");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ce que le dépôt a déjà sur sa branche de base, relu sur lui, ne part pas ; un commit que ce poste n'a pas ne compte pas", async () => {
    const remote = mkdtempSync(join(tmpdir(), "tf-remote-"));
    const { dir, git, commit } = repo("tf-remote-base-");
    try {
      execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
      const base = commit("a.txt", "base");
      const upstream = commit("u.txt", "Upstream work");
      git("remote", "add", "origin", remote);
      git("push", "--quiet", "origin", "main");
      const mine = commit("m.txt", "Add m");
      const config: RepoConfig = { path: dir, baseBranch: "main", setup: [], managed: false };
      assert.equal(await remoteBase({ path: dir }, config), upstream);
      assert.deepEqual((await commitsOf({ path: dir, baseSha: base }, mine, upstream))?.map((c) => c.sha), [mine]);
      assert.deepEqual(missionRange({ baseSha: base }, mine, base), [mine, "--not", base]);
      // La branche de base a avancé ailleurs, et ce poste n'a pas ce commit ; ou le dépôt ne l'a pas : depuis le départ seul.
      const other = mkdtempSync(join(tmpdir(), "tf-elsewhere-"));
      try {
        execFileSync("git", ["clone", "--quiet", remote, other]);
        const elsewhere = (...args: string[]): string => execFileSync("git", ["-C", other, ...args], { encoding: "utf8" }).trim();
        for (const [key, value] of [["user.email", "person@example.com"], ["user.name", "Person"], ["commit.gpgsign", "false"]]) elsewhere("config", key, value);
        writeFileSync(join(other, "x.txt"), "x");
        elsewhere("add", "x.txt");
        elsewhere("commit", "--quiet", "-m", "Elsewhere");
        elsewhere("push", "--quiet", "origin", "main");
      } finally {
        rmSync(other, { recursive: true, force: true });
      }
      assert.equal(await remoteBase({ path: dir }, config), null);
      assert.equal(await remoteBase({ path: dir }, { ...config, baseBranch: "nowhere" }), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(remote, { recursive: true, force: true });
    }
  });

  it("la base et la branche se lisent sur la ligne de leur référence exacte, jamais sur une autre qui finit de même", async () => {
    const remote = mkdtempSync(join(tmpdir(), "tf-remote-ref-"));
    const { dir, git, commit } = repo("tf-exact-ref-");
    try {
      execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
      commit("a.txt", "base");
      const other = commit("o.txt", "Other");
      const upstream = commit("u.txt", "Upstream work");
      git("remote", "add", "origin", remote);
      git("push", "--quiet", "origin", "main");
      // Une référence qui finit comme la base, et qui sort avant elle dans `ls-remote`.
      git("push", "--quiet", "origin", `${other}:refs/heads/a/refs/heads/main`, `${other}:refs/heads/a/refs/heads/tf/web-12`);
      git("push", "--quiet", "origin", `${upstream}:refs/heads/tf/web-12`);
      const config: RepoConfig = { path: dir, baseBranch: "main", setup: [], managed: false };
      assert.match(execFileSync("git", ["-C", dir, "ls-remote", "origin", "refs/heads/main"], { encoding: "utf8" }).split("\n")[0] ?? "", /a\/refs\/heads\/main$/);
      assert.equal(await remoteBase({ path: dir }, config), upstream);
      assert.equal(await remoteHead({ path: dir, branch: "tf/web-12" }, config), upstream);
      assert.equal(await remoteHead({ path: dir, branch: "web-12" }, config), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(remote, { recursive: true, force: true });
    }
  });

  it("les fichiers de la carte se comptent comme GitHub : une base fusionnée n'y entre pas, un changement défait de la base y entre", async () => {
    const remote = mkdtempSync(join(tmpdir(), "tf-remote-files-"));
    const { dir, git, commit } = repo("tf-pr-files-");
    const seed = mkdtempSync(join(tmpdir(), "tf-seed-"));
    try {
      execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
      for (const file of ["b.txt", "c.txt", "d.txt"]) writeFileSync(join(dir, file), `${file}0\n`);
      git("add", "-A");
      git("commit", "--quiet", "-m", "c0");
      const base = git("rev-parse", "HEAD");
      git("remote", "add", "origin", remote);
      git("push", "--quiet", "origin", "main");
      git("checkout", "--quiet", "-b", "tf/web-12");
      // La base avance ailleurs : b, c et d changent.
      execFileSync("git", ["clone", "--quiet", remote, seed]);
      const other = (...args: string[]): string => execFileSync("git", ["-C", seed, ...args], { encoding: "utf8" }).trim();
      for (const [key, value] of [["user.email", "person@example.com"], ["user.name", "Person"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) other("config", key, value);
      for (const file of ["b.txt", "c.txt", "d.txt"]) writeFileSync(join(seed, file), `${file}1\n`);
      other("commit", "--quiet", "-am", "c1 on main");
      other("push", "--quiet", "origin", "main");
      // La mission ajoute x, fusionne la base, puis remet b comme au départ.
      commit("x.txt", "m1 mission");
      git("fetch", "--quiet", "origin");
      git("merge", "--quiet", "--no-edit", "origin/main");
      writeFileSync(join(dir, "b.txt"), "b.txt0\n");
      git("commit", "--quiet", "-am", "m2 puts b back");
      const head = git("rev-parse", "HEAD");
      const config: RepoConfig = { path: dir, baseBranch: "main", setup: [], managed: false };
      const upstream = await remoteBase({ path: dir }, config);
      assert.equal(upstream, other("rev-parse", "HEAD"));
      assert.deepEqual((await pullRequestPaths(dir, upstream ?? base, head))?.sort(), ["b.txt", "x.txt"]);
      assert.deepEqual((await commitsOf({ path: dir, baseSha: base }, head, upstream))?.map((c) => c.message.split("\n")[0]),
        ["m1 mission", "Merge remote-tracking branch 'origin/main' into tf/web-12", "m2 puts b back"]);
      assert.equal(await pullRequestPaths(dir, "0".repeat(40), head), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(remote, { recursive: true, force: true });
      rmSync(seed, { recursive: true, force: true });
    }
  });

  it("une révision ne se lit jamais comme un fichier de la copie : la carte compte ses fichiers, les commits se lisent", async () => {
    const { dir, git, commit } = repo("tf-pr-names-");
    try {
      const base = commit("a.txt", "c0");
      const head = commit("b.txt", "m1 mission");
      // La copie porte des fichiers aux noms des révisions que le runner passe à git : sans la fin des révisions, git
      // s'arrête sur l'ambiguïté, comme il s'arrête sur un chemin trop long pour le système.
      for (const name of ["HEAD", base, head, `${base}...${head}`, `${base}..HEAD`]) writeFileSync(join(dir, name), "x");
      const worktree = { path: dir, baseSha: base };
      assert.deepEqual(await pullRequestPaths(dir, base, head), ["b.txt"]);
      assert.deepEqual(await changedPaths(dir, base), ["b.txt"]);
      assert.equal(await commitsSince(dir, base), 1);
      assert.equal(await missionCommits(worktree), 1);
      assert.equal(await inertCommits(worktree), 0);
      assert.deepEqual((await commitsOf(worktree, head))?.map((c) => c.message.split("\n")[0]), ["m1 mission"]);
      assert.equal(await carriesLfsFiles(dir, head, base), false);
      assert.deepEqual((await repoChanges(dir, base)).files.map((file) => file.path), ["b.txt"]);
      // Ce qui ne se lit pas ne vaut jamais « rien » : ni aucun fichier changé, ni aucun commit.
      assert.equal(await changedPaths(dir, "0".repeat(40)), null);
      assert.equal(await commitsSince(dir, "0".repeat(40)), null);
      // La carte dit alors qu'elle n'a pas pu compter les fichiers, dans le format que le runner envoie.
      assert.equal(JSON.stringify(countedFiles(await pullRequestPaths(dir, "0".repeat(40), head))), '{"filesUnknown":true}');
      assert.equal(JSON.stringify(countedFiles(await pullRequestPaths(dir, base, head))), '{"files":1}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("le runner ne relit la base que là où `origin` pousse : une autre adresse, ou une de plus, et rien ne part", async () => {
    const { dir, git } = repo("tf-origin-urls-");
    try {
      git("remote", "add", "origin", "https://github.com/acme/web.git");
      assert.equal(await originReadsWhereItPushes(dir), true);
      // La même, écrite autrement pour pousser.
      git("remote", "set-url", "--push", "origin", "git@github.com:Acme/web.git");
      assert.equal(await originReadsWhereItPushes(dir), true);
      // Lire ailleurs que là où l'on pousse.
      git("remote", "set-url", "origin", "https://github.com/acme/elsewhere.git");
      assert.equal(await originReadsWhereItPushes(dir), false);
      git("remote", "set-url", "origin", join(dir, "other.git"));
      assert.equal(await originReadsWhereItPushes(dir), false);
      // Pousser sur deux dépôts à la fois.
      git("remote", "set-url", "origin", "https://github.com/acme/web.git");
      git("remote", "set-url", "--add", "--push", "origin", "https://github.com/acme/copy.git");
      assert.equal(await originReadsWhereItPushes(dir), false);
      git("remote", "remove", "origin");
      assert.equal(await originReadsWhereItPushes(dir), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("l'adresse où `origin` pousse, vérifiée : celle du dépôt de la tâche, et seulement quand chacune de ses adresses le nomme", async () => {
    const { dir, git } = repo("tf-origin-address-");
    try {
      git("remote", "add", "origin", "https://github.com/acme/web.git");
      git("remote", "set-url", "--push", "origin", "git@github.com:Acme/web.git");
      assert.equal(await originAddress(dir, "acme/web"), "git@github.com:Acme/web.git");
      assert.equal(await originAddress(dir, "acme/other"), null);
      assert.equal(await originAddress(dir, null), null);
      git("remote", "set-url", "origin", join(dir, "other.git"));
      assert.equal(await originAddress(dir, "acme/web"), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("les réglages de git : relevés au début de la mission, comparés entrée par entrée, sauf ceux qui s'écrivent d'eux-mêmes", async () => {
    const { dir, git } = repo("tf-settings-");
    try {
      git("remote", "add", "origin", "https://github.com/acme/web.git");
      const start = await gitSettings(dir);
      assert.ok(start);
      for (const [key, value] of [["branch.tf/web-4.remote", "origin"], ["branch.tf/web-4.merge", "refs/heads/tf/web-4"],
        ["remote.origin.gh-resolved", "base"], ["lfs.https://github.com/acme/web.git/info/lfs.access", "basic"], ["lfs.repositoryformatversion", "0"]]) {
        git("config", key, value);
      }
      const alone = await gitSettings(dir);
      assert.ok(alone && sameSettings(start, alone));
      // Tout autre réglage compte.
      for (const [key, value] of [["gc.auto", "0"], ["maintenance.auto", "false"], ["core.autocrlf", "input"],
        ["url.https://mirror.example.test/.pushInsteadOf", "https://github.com/"], ["remote.origin.lfsurl", "https://lfs.example.test/web"]]) {
        git("config", key, value);
        const now = await gitSettings(dir);
        assert.ok(now && !sameSettings(start, now), key);
        git("config", "--unset", key);
      }
      git("config", "core.autocrlf", "false");
      const back = await gitSettings(dir);
      assert.ok(back && sameSettings(start, back));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("une valeur sur plusieurs lignes reste une entrée, un réglage sans valeur n'a pas la valeur vide, et l'ordre compte", () => {
    const one = readSettings("a.b\nx\nc.d\ny\0");
    const two = readSettings("a.b\nx\0c.d\ny\0");
    assert.deepEqual([one.entries.length, two.entries.length], [1, 2]);
    assert.equal(sameSettings(one, two), false);
    assert.equal(sameSettings(readSettings("core.bare\0"), readSettings("core.bare\n\0")), false);
    assert.equal(sameSettings(readSettings("a.b\n1\0a.b\n2\0"), readSettings("a.b\n2\0a.b\n1\0")), false);
    assert.equal(sameSettings(readSettings("a.b\n1\0branch.x.merge\nm\0"), readSettings("a.b\n1\0")), true);
  });

  it("deux missions du même clone : la préparation et la poussée de l'une ne retiennent pas l'autre", async () => {
    const root = mkdtempSync(join(tmpdir(), "tf-two-missions-"));
    const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
    try {
      const origin = join(root, "origin.git");
      execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", origin]);
      const clone = join(root, "clone");
      execFileSync("git", ["init", "--quiet", "-b", "main", clone]);
      for (const [key, value] of [["user.email", "agent@example.test"], ["user.name", "Agent"], ["commit.gpgsign", "false"]]) git(clone, "config", key, value);
      git(clone, "remote", "add", "origin", origin);
      writeFileSync(join(clone, "a.ts"), "a");
      git(clone, "add", "a.ts");
      git(clone, "commit", "--quiet", "-m", "a");
      git(clone, "push", "--quiet", "-u", "origin", "main");
      const repo: RepoConfig = { path: clone, baseBranch: "main", setup: [] };
      const claim: Claim = {
        runId: 1, issueId: 1, issueKey: "WEB-1", title: "One", description: null, projectId: 1, projectName: "Web",
        workspaceSlug: "acme", repoFullName: "acme/web", model: null, sessionExpiresAt: "",
      };
      const home = join(root, "home");
      const first = await prepareWorktree(repo, claim, home);
      const since = await gitSettings(first.path);
      const second = await prepareWorktree(repo, { ...claim, runId: 2, issueKey: "WEB-2", title: "Two" }, home);
      writeFileSync(join(second.path, "b.ts"), "b");
      git(second.path, "add", "b.ts");
      git(second.path, "commit", "--quiet", "-m", "b");
      await pushBranch(second, repo);
      const now = await gitSettings(first.path);
      assert.ok(since && now);
      assert.notDeepEqual(since.entries, now.entries);
      assert.ok(sameSettings(since, now));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("les fichiers LFS d'une mission se lisent sur ce poste ; une lecture qui échoue répond qu'il y en a", async () => {
    const { dir, git, commit } = repo("tf-lfs-pointers-");
    try {
      const base = commit("a.ts", "a");
      const plain = commit("b.ts", "b");
      assert.equal(await carriesLfsFiles(dir, plain, base), false);
      assert.equal(await carriesLfsFiles(dir, base, base), false);
      writeFileSync(join(dir, "c.bin"), `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 3\n`);
      git("add", "c.bin");
      git("commit", "--quiet", "-m", "c");
      git("rm", "--quiet", "c.bin");
      git("commit", "--quiet", "-m", "no c");
      // Ajouté puis retiré par la mission : il partirait quand même.
      assert.equal(await carriesLfsFiles(dir, git("rev-parse", "HEAD"), base), true);
      assert.equal(await carriesLfsFiles(dir, plain, "f".repeat(40)), true);
      // L'ancienne forme d'un pointeur, que Git LFS lit encore.
      const old = git("rev-parse", "HEAD");
      writeFileSync(join(dir, "d.bin"), `version http://git-media.io/v/2\noid sha256:${"1".repeat(64)}\nsize 3\n`);
      git("add", "d.bin");
      git("commit", "--quiet", "-m", "d");
      assert.equal(await carriesLfsFiles(dir, git("rev-parse", "HEAD"), old), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("les fichiers LFS ne partent que si aucun réglage de git ne leur donne une autre adresse", () => {
    const address = "https://github.com/acme/web.git";
    const read = (entries: string[]): GitSettings => readSettings(`${entries.join("\0")}\0`);
    assert.equal(lfsSentElsewhere(read(["core.bare\nfalse"]), address, "acme/web"), false);
    assert.equal(lfsSentElsewhere(read(["url.git@github.com:.insteadof\nhttps://github.com/"]), address, "acme/web"), false);
    assert.equal(lfsSentElsewhere(read(["url.https://mirror.example.test/.insteadof\nhttps://gitlab.example.test/"]), address, "acme/web"), false);
    for (const key of ["lfs.url", "lfs.pushurl", "remote.origin.lfsurl", "remote.origin.lfspushurl", "remote.other.lfsurl"]) {
      assert.equal(lfsSentElsewhere(read([`${key}\nhttps://github.com/acme/web.git/info/lfs`]), address, "acme/web"), true, key);
      assert.equal(lfsSentElsewhere(read([`${key}\nhttps://lfs.example.test/web`])), true, key);
    }
    assert.equal(lfsSentElsewhere(read([`url.https://lfs.example.test/.insteadof\n${address}/info/lfs`]), address, "acme/web"), true);
    assert.equal(lfsSentElsewhere(read(["url.https://lfs.example.test/.pushinsteadof\nhttps://github.com/acme/web.git/info"]), address, "acme/web"), true);
    assert.equal(lfsSentElsewhere(read(["url.https://lfs.example.test/.insteadof\nhttps://github.com/acme/web.git/info/lfs"]),
      "https://github.com/acme/web", "acme/web"), true);
    assert.equal(lfsSentElsewhere(null, address, "acme/web"), true);
  });

  describe("la branche ne part que si aucun réglage de git n'envoie l'adresse vérifiée ailleurs", () => {
    const checked = "https://github.com/acme/web.git";
    const sends = "git's settings on this computer could send the address TaskForce checked elsewhere than acme/web";
    const read = (rewrites: Array<[string, string]>, names: string[] = []): GitSettings =>
      ({ entries: [], rewrites: rewrites.map(([base, value]) => ({ base, value })), names });

    it("la règle courante, une règle sans rapport, les réglages d'`origin` ou de gh : rien ne l'envoie ailleurs", () => {
      assert.equal(addressSentElsewhere(read([["git@github.com:", "https://github.com/"]]), checked, "acme/web"), null);
      assert.equal(addressSentElsewhere(read([["ssh://git@github.com/", "https://github.com/"], ["git@github.com:", "https://github.com/"]]), checked, "Acme/Web"), null);
      assert.equal(addressSentElsewhere(read([["https://mirror.example.test/", "https://gitlab.example.test/"]]), checked, "acme/web"), null);
      assert.equal(addressSentElsewhere(read([], ["remote.origin.url", "remote.origin.pushurl", "remote.origin.gh-resolved", `remote.${checked}.x.url`]),
        checked, "acme/web"), null);
    });

    it("une règle qui vise l'adresse et mène ailleurs : refusé, même à côté d'une qui mène au dépôt", () => {
      assert.equal(addressSentElsewhere(read([["https://mirror.example.test/", "https://github.com/"]]), checked, "acme/web"), sends);
      assert.equal(addressSentElsewhere(read([["git@github.com:", "https://github.com/"], ["https://github.com/acme/fork", "https://github.com/acme/web"]]),
        checked, "acme/web"), sends);
      // Une règle sans valeur vise toute adresse.
      assert.equal(addressSentElsewhere(read([["https://mirror.example.test/", ""]]), checked, "acme/web"), sends);
    });

    it("deux règles en chaîne : chacune se juge sur l'adresse vérifiée, telle qu'`origin` la donne", () => {
      const rules = read([["git@github.com:", "https://github.com/"], ["https://mirror.example.test/", "git@github.com:"]]);
      assert.equal(addressSentElsewhere(rules, "git@github.com:acme/web.git", "acme/web"), sends);
    });

    it("un réglage qui porte l'adresse pour nom : refusé, `url` comme `pushurl`", () => {
      for (const key of ["url", "pushurl"]) {
        assert.equal(addressSentElsewhere(read([], ["remote.origin.url", `remote.${checked}.${key}`]), checked, "acme/web"), sends, key);
      }
    });

    it("des réglages que git n'a pas donnés : rien ne part", () => {
      assert.equal(addressSentElsewhere(null, checked, "acme/web"), GIT_SETTINGS_UNREAD);
    });

    it("un vrai git : rien ne part, qu'un réglage nomme l'adresse, la réécrive, ou vienne d'un include", async () => {
      const root = mkdtempSync(join(tmpdir(), "tf-sent-elsewhere-"));
      const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
      try {
        const other = join(root, "other.git");
        execFileSync("git", ["init", "--quiet", "--bare", other]);
        const clone = join(root, "clone");
        execFileSync("git", ["init", "--quiet", "-b", "main", clone]);
        for (const [key, value] of [["user.email", "agent@example.test"], ["user.name", "Agent"], ["commit.gpgsign", "false"]]) git(clone, "config", key, value);
        writeFileSync(join(clone, "a.ts"), "a");
        git(clone, "add", "a.ts");
        git(clone, "commit", "--quiet", "-m", "a");
        git(clone, "remote", "add", "origin", checked);
        const path = join(root, "worktree");
        git(clone, "worktree", "add", "--quiet", "-b", "tf/web-3", path);
        const head = git(path, "rev-parse", "HEAD");
        const worktree: Worktree = { path, branch: "tf/web-3", base: "main", baseSha: head };
        const repo: RepoConfig = { path: clone, baseBranch: "main", setup: [] };
        assert.equal(await originAddress(path, "acme/web"), checked);
        const elsewhere = pathToFileURL(other).href;
        const extra = join(root, "extra.gitconfig");
        writeFileSync(extra, `[url "${elsewhere}"]\n\tinsteadOf = ${checked}\n`);
        for (const [key, value] of [[`remote.${checked}.url`, elsewhere], [`remote.${checked}.pushurl`, elsewhere],
          [`url.${elsewhere}.pushInsteadOf`, checked], ["include.path", extra]] as const) {
          git(clone, "config", key, value);
          // Déjà là au début de la mission : seul ce que git fait de l'adresse la retient.
          const since = await gitSettings(path);
          assert.equal(addressSentElsewhere(since, checked, "acme/web"), sends, key);
          assert.equal(await pushChecked(worktree, repo, head, checked, "acme/web", since), sends, key);
          assert.equal(git(other, "for-each-ref"), "", key);
          git(clone, "config", "--unset", key);
        }
        // Un réglage posé pendant la mission : rien ne part.
        const before = await gitSettings(path);
        git(clone, "config", `remote.${checked}.url`, elsewhere);
        assert.equal(await pushChecked(worktree, repo, head, checked, "acme/web", before), GIT_SETTINGS_CHANGED);
        assert.equal(git(other, "for-each-ref"), "");
        git(clone, "config", "--unset", `remote.${checked}.url`);
        git(clone, "config", "url.git@github.com:.insteadOf", "https://github.com/");
        assert.equal(await addressHeld(path, checked, "acme/web", before), GIT_SETTINGS_CHANGED);
        // La règle courante, déjà là au début : rien ne la retient. Sans relevé du début, rien ne part.
        assert.equal(await addressHeld(path, checked, "acme/web", await gitSettings(path)), null);
        assert.equal(await addressHeld(path, checked, "acme/web", null), GIT_SETTINGS_UNREAD);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("le refus dit d'abord où `origin` pousse, puis qu'il lit ailleurs", () => {
    // Un alias d'hôte ssh, lu et poussé à la même adresse : il ne lit pas ailleurs, TaskForce ne le lit pas comme GitHub.
    assert.equal(originRefusal(null, false, "acme/web"),
      "the worktree pushes to an address that TaskForce does not read as a repository on GitHub, not to acme/web");
    assert.equal(originRefusal("acme/fork", false, "acme/web"), "the worktree pushes to acme/fork, not to acme/web");
    assert.equal(originRefusal("Acme/Web", false, "acme/web"),
      "the worktree reads its repository at another address than the one it pushes to, so TaskForce cannot read what acme/web already has");
    assert.equal(originRefusal("Acme/Web", true, "acme/web"), null);
  });

  it("une base lue ailleurs pendant la mission ne garde pas un commit hors de la réécriture : la carte la refait sur sa base", async () => {
    const real = mkdtempSync(join(tmpdir(), "tf-real-"));
    const fake = mkdtempSync(join(tmpdir(), "tf-fake-"));
    const { dir, git, commit } = repo("tf-card-inert-");
    try {
      for (const bare of [real, fake]) execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", bare]);
      const base = commit("a.txt", "base");
      git("push", "--quiet", real, "main");
      const raw = "Fixes #12, thanks @someone\n\nCo-authored-by: Mallory <mallory@example.test>";
      const m1 = commit("m1.txt", raw);
      commit("m2.txt", "Add m2");
      // Pendant la mission, `origin` lit un dépôt où la base est m1 : la réécriture de la fin de mission ne le voit pas.
      git("push", "--quiet", fake, `${m1}:refs/heads/main`);
      git("remote", "add", "origin", fake);
      const config: RepoConfig = { path: dir, baseBranch: "main", setup: [], managed: false };
      const identity = await gitIdentity(dir);
      const seenThen = await remoteBase({ path: dir }, config);
      assert.equal(seenThen, m1);
      assert.equal(await inertCommits({ path: dir, baseSha: base }, false, identity, seenThen), 0);
      assert.equal(git("log", "-1", "--format=%B", "HEAD~1"), raw);
      assert.equal(await missionCommits({ path: dir, baseSha: base }, seenThen), 1);
      // La carte lit la base à l'adresse vérifiée, et refait la réécriture sur elle : ce qu'elle montre, et ce qui part, est inerte.
      const card = await remoteBase({ path: dir }, config, real);
      assert.equal(card, base);
      assert.equal(await inertCommits({ path: dir, baseSha: base }, false, identity, card), 1);
      const shown = await commitsOf({ path: dir, baseSha: base }, git("rev-parse", "HEAD"), card);
      assert.equal(shown?.length, 2);
      // Et ce qui part se compte sur elle : deux commits, pas le seul que la base lue ailleurs laissait.
      assert.equal(await missionCommits({ path: dir, baseSha: base }, card), 2);
      assert.doesNotMatch(shown?.[0]?.message ?? "", /#12|@someone|Co-authored-by/);
      // D'ordinaire, rien ne change : la même réécriture, refaite, ne touche à rien.
      assert.equal(await inertCommits({ path: dir, baseSha: base }, false, identity, card), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(real, { recursive: true, force: true });
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

// Chez une personne qui a réglé `log.showSignature`, `git log` écrit la vérification de la signature avant le message : elle
// ne doit entrer ni dans la carte ni dans le message réécrit, qui part.
describe("un commit signé, chez une personne qui montre les signatures", () => {
  const keygen = (() => {
    try {
      execFileSync("ssh-keygen", ["-?"], { stdio: "ignore" });
      return true;
    } catch (e) {
      return (e as { status?: number }).status !== undefined;
    }
  })();

  it("la carte et le message réécrit gardent le message seul", { skip: !keygen && "ssh-keygen is not on this computer" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "tf-signed-"));
    try {
      const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
      git("init", "--quiet", "-b", "main");
      execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "agent@example.test", "-f", join(dir, ".key")]);
      const key = execFileSync("ssh-keygen", ["-y", "-f", join(dir, ".key")], { encoding: "utf8" }).trim();
      writeFileSync(join(dir, ".allowed"), `agent@example.test ${key}\n`);
      for (const [k, value] of [["user.email", "agent@example.test"], ["user.name", "Agent"], ["core.autocrlf", "false"],
        ["gpg.format", "ssh"], ["user.signingkey", join(dir, ".key")], ["gpg.ssh.allowedSignersFile", join(dir, ".allowed")],
        ["commit.gpgsign", "true"], ["log.showSignature", "true"]]) {
        git("config", k, value);
      }
      writeFileSync(join(dir, "a.txt"), "a");
      git("add", "a.txt");
      git("commit", "--quiet", "-m", "base");
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(dir, "b.txt"), "b");
      git("add", "b.txt");
      git("commit", "--quiet", "-m", "Fixes #12");
      assert.match(git("log", "-1", "--format=%B"), /signature/); // ce que git écrit chez cette personne
      assert.deepEqual((await commitsOf({ path: dir, baseSha: base }, git("rev-parse", "HEAD")))?.map((c) => c.message), ["Fixes #12"]);
      assert.equal(await inertCommits({ path: dir, baseSha: base }), 1);
      assert.equal(git("log", "--no-show-signature", "-1", "--format=%B"), "Fixes # 12");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
