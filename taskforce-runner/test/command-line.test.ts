import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { after, before, describe, it } from "node:test";

import { readCommand, type Word } from "../src/harness/command-line.js";
import { decideAll, type RulesBundle } from "../src/harness/engine/rules-engine.js";
import { commandsIn, toolFacts } from "../src/harness/facts.js";

// Le shell et la langue de la personne. Sur un Mac, le bash de la machine se lit plus strictement : il a ses essais à lui.
process.env.CLAUDE_CODE_SHELL = "/bin/zsh";
process.env.LC_ALL = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";

const defaults = JSON.parse(readFileSync(new URL("../../contracts/rules/default.rules.json", import.meta.url), "utf8")) as RulesBundle;

describe("une ligne de commande : ses mots, comme le programme les reçoit", () => {
  const words = (line: string, onlyAscii = false): string[][] => readCommand(line, onlyAscii).commands.map((c) => c.words.map((w) => w.text));

  const read: Array<[string, string, string[][]]> = [
    ["un mot fait de plusieurs morceaux", `cat a"b c"'d'e`, [["cat", "ab cde"]]],
    ["un mot vide", `grep "" ''`, [["grep", "", ""]]],
    ["un guillemet dans un texte", `echo "a \\"b\\" c" d`, [["echo", `a "b" c`, "d"]]],
    ["un antislash qui ne protège rien reste", `cat "src\\app.ts" "a\\\\" 'b\\"'`, [["cat", "src\\app.ts", "a\\", `b\\"`]]],
    ["entre guillemets simples, rien ne change", `grep '$x \\ "y" # (z)' a`, [["grep", `$x \\ "y" # (z)`, "a"]]],
    ["les séparateurs", "ls&&cat a||cat b;pwd|wc -l\nls", [["ls"], ["cat", "a"], ["cat", "b"], ["pwd"], ["wc", "-l"], ["ls"]]],
    ["une commande qui continue à la ligne", "ls &&\n\n  cat a |\nwc", [["ls"], ["cat", "a"], ["wc"]]],
    ["une sortie qui rejoint l'autre n'est pas un mot", "ls 2>&1 | head; echo a >&2", [["ls"], ["head"], ["echo", "a"]]],
    ["les formes de git", "git show HEAD~1 HEAD^ stash@{0} @{u}..HEAD :/fix a#1", [["git", "show", "HEAD~1", "HEAD^", "stash@{0}", "@{u}..HEAD", ":/fix", "a#1"]]],
    ["un `=` entre guillemets, ou après autre chose qu'un nom", `a=b log "c=d" e.f=g 1h=i --j=k -l=m`, [["a=b", "log", "c=d", "e.f=g", "1h=i", "--j=k", "-l=m"]]],
    ["un nom et `[` sans `=` plus loin", "ls a[1] b[c]d", [["ls", "a[1]", "b[c]d"]]],
    ["un espace insécable est une lettre", "cat a\u00a0b é", [["cat", "a\u00a0b", "é"]]],
    ["un heredoc entre guillemets", "git commit -m \"a $(cat <<'EOF'\nFix it's \"b\"\n\n$x `y` (z\n\nEOF\n) c\"", [["git", "commit", "-m", "a Fix it's \"b\"\n\n$x `y` (z c"]]],
    ["un heredoc dont les tabulations partent", "echo \"$(cat <<-'E'\n\ta\n\t\tb\n\tE\n)\"", [["echo", "a\nb"]]],
  ];
  for (const [label, line, expected] of read) {
    it(label, () => {
      assert.deepEqual(words(line), expected);
      assert.equal(readCommand(line, false).sure, true);
    });
  }

  const unsure: Array<[string, string]> = [
    ["une variable", "echo $x"], ["une variable entre guillemets", `echo "$x"`], ["une substitution", "echo $(ls)"], ["des accents graves", "echo `ls`"],
    ["un antislash hors guillemets", "cat a\\ b"], ["une ligne coupée", "ls \\\n-l"], ["une ligne coupée entre guillemets", `echo "a\\\nb"`],
    ["une entrée", "cat < a"], ["une sortie", "ls > a"], ["une sortie vers un nom", "ls >&a"], ["une sortie qui rejoint l'autre, puis un nom", "ls 2>&1a"],
    ["une sortie vers un descripteur inconnu", "ls 2>&7"], ["un autre descripteur qui rejoint une sortie", "ls 7>&1"],
    ["une commande en arrière-plan", "ls & pwd"], ["un tube des deux sorties", "ls |& cat"], ["une parenthèse", "(ls)"], ["une parenthèse dans un motif", "ls a(b)"],
    ["un commentaire", "ls # a"], ["un nom de programme par `=`", "cat =ls"], ["le dossier personnel", "ls ~"], ["le dossier personnel après `=`", "cat a=~/b"],
    ["une accolade qui se déplie", "cat {a,b}"], ["une suite", "cat {1..3}"], ["une accolade seule", "echo }"], ["deux accolades imbriquées", "cat {{a},b}"],
    ["une virgule après une accolade fermée", "cat {a}b,c}"], ["une accolade qui ne suit pas un `@`", "cat {ab}"],
    ["un programme après `a=`", "cat a==ls"], ["après le programme, un nom et `=`", "git status a=b"], ["un nom et `+=`", "ls a+=b"],
    ["un nom et `[`", "ls a[1]=b"], ["un nom et `=`, dans un mot plus loin", "cat \"a\" b_1="], ["un programme après des guillemets vides", "cat \"\"=ls"], ["le dossier personnel après eux", "cat ''~/b"],
    ["une apostrophe doublée", "cat 'a''b'"], ["un texte que Claude Code réécrit", "echo 'a > NUL b'"],
    ["un guillemet jamais fermé", "echo 'a"], ["un guillemet double jamais fermé", `echo "a`],
    ["un séparateur sans commande", "ls && && pwd"], ["une ligne qui attend sa suite", "ls &&"], ["deux points-virgules", "ls ;; pwd"],
    ["un retour chariot", "ls\r\npwd"], ["un caractère de contrôle dans un texte", "ls 'a\rb'"], ["une moitié de lettre", "cat a\ud800*"], ["une suite après un `@`", "cat @{1..3}"],
    ["un heredoc hors guillemets", "echo $(cat <<'EOF'\na\nEOF\n)"], ["un heredoc qui se déplie", "echo \"$(cat <<EOF\na\nEOF\n)\""],
    ["un heredoc dont une ligne commence comme la fin", "echo \"$(cat <<'EOF'\na\nEOFb\nEOF\n)\""],
    ["un heredoc dont une ligne est la fin, après un blanc", "echo \"$(cat <<'EOF'\na\n EOF\nEOF\n)\""],
    ["un heredoc suivi d'une commande", "echo \"$(cat <<'EOF'\na\nEOF\nls)\""],
  ];
  for (const [label, line] of unsure) it(`ne se lit pas : ${label}`, () => assert.equal(readCommand(line, false).sure, false, line));

  it("ce qui ne se lit pas est découpé au mieux, pour les règles qui refusent", () => {
    const command = `echo "a \\" b" $x & git \\\npush origin`;
    assert.equal(readCommand(command).commands.at(-1)?.text, "git push origin");
    assert.equal(decideAll(defaults, toolFacts("Bash", { command }, tmpdir())).effect, "deny");
  });

  it("un retour chariot ne cache pas la commande d'après, ni celle qu'il coupe", () => {
    assert.deepEqual(readCommand("ls\r\nnpm te\rst\r\n").commands.map((c) => c.text), ["ls", "npm test"]);
  });

  it("une ligne se lit jusqu'à une longueur, où une apostrophe compte pour cinq, et qui est plus courte sous Windows", () => {
    const most = process.platform === "win32" ? 4_096 : 16_384;
    const line = (length: number): string => `echo 'b' ${"a".repeat(length - 17)}`;
    assert.deepEqual([line(most), line(most + 1)].map((l) => readCommand(l, false).sure), [true, false]);
  });

  it("deux antislashs de suite, loin d'un guillemet double, se lisent partout sauf sous Windows, où Git Bash n'en lit qu'un", () => {
    for (const line of ["cat \"a\\\\b\"", "cat 'a\\\\b'", "cat \"a\\\\\nb\"", "cat 'a\\\\'"]) {
      assert.equal(readCommand(line, false).sure, process.platform !== "win32", line);
    }
    assert.deepEqual(words("cat \"a\\\\b\" 'a\\\\b'"), [["cat", "a\\b", "a\\\\b"]]);
  });

  it("un shell qui ne lit que l'ASCII : ni heredoc, ni lettre accentuée hors guillemets ou devant un antislash", () => {
    for (const line of ["echo \"$(cat <<'EOF'\na\nEOF\n)\"", "cat é.txt", `grep "é\\|a" b`]) {
      assert.deepEqual([readCommand(line, false).sure, readCommand(line, true).sure], [true, false], line);
    }
    assert.deepEqual(words(`cat "é.txt"`, true), [["cat", "é.txt"]]);
  });

  it("la langue de la personne dit si son shell en est un", (t) => {
    const usual = process.env.LC_ALL;
    t.after(() => { process.env.LC_ALL = usual; });
    const sure = (language: string): boolean => { process.env.LC_ALL = language; return readCommand("cat é.txt").sure; };
    assert.deepEqual(["fr_FR.UTF-8", "C", "zh_CN.GBK", "fr_FR"].map(sure), [true, true, false, false]);
  });
});

/** La copie d'essai : des dossiers, des fichiers aux noms ordinaires, un lien de la copie vers elle-même. */
function makeCopy(root: string): string {
  const copy = join(root, "up", "up", "up", "copy");
  for (const dir of ["src/deep", "lib", "a b", "+1"]) mkdirSync(join(copy, dir), { recursive: true });
  for (const file of ["a.txt", "b.txt", "src/a.txt", "src/b.txt", "src/deep/c.txt", "lib/b.txt", "a b/a.txt", ".hidden", "src/-n"]) writeFileSync(join(copy, file), "x\n");
  return copy;
}

describe("une ligne de commande : les dossiers où chaque commande peut tourner", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tf-folders-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const copy = makeCopy(root);
  mkdirSync(join(copy, "s[r]c"));
  const folders = (line: string, cwd = copy): Array<readonly string[] | null> => commandsIn(line, copy, cwd).map((c) => c.folders);

  const cases: Array<[string, string, Array<string[] | null>]> = [
    ["le long d'une chaîne de `&&`, le dossier du `cd`", "pwd && cd src && ls | wc && cd deep && ls", [["."], ["."], ["src"], ["src"], ["src"], ["src/deep"]]],
    ["un `cd` suivi d'un autre séparateur a pu échouer", "cd src; ls", [["."], [".", "src"]]],
    ["après la chaîne aussi", "cd src && ls\nls", [["."], ["src"], [".", "src"]]],
    ["après la chaîne, et un `||`", "cd src && ls || ls", [["."], ["src"], [".", "src"]]],
    ["un `cd` après `||` a pu ne pas partir", "ls || cd src && ls", [["."], ["."], [".", "src"]]],
    ["un `cd` dans un tube", "ls | cd src && ls", [["."], ["."], [".", "src"]]],
    ["deux `cd`", `cd src; cd "${copy}/lib"; ls`, [["."], [".", "src"], [".", "src", "lib"]]],
    ["un `cd` qui ne part pas d'un seul endroit", "cd src; cd deep; ls", [["."], [".", "src"], null]],
    ["un `cd` vers un dossier qui n'est pas là", "cd none && ls", [["."], null]],
    ["un `cd` vers un fichier", "cd a.txt; ls", [["."], null]],
    ["un `cd` vers un motif, même s'il est aussi un nom", "cd s[r]c && ls", [["."], null]],
    ["un `cd` à deux mots", "cd src lib && ls", [["."], null]],
    ["un `cd` qu'on ne suit pas", "cd - && ls", [["."], null]],
    ["un `cd` par la pile des dossiers", "cd +1 && ls", [["."], null]],
    ["un `cd` qui sort de la copie", "cd .. && ls", [["."], null]],
    ["un `cd` écrit en plusieurs morceaux", `cd s"r"'c' && ls`, [["."], ["src"]]],
    ["une ligne qui ne se lit pas", "cd src && echo $x", [null, null]],
  ];
  for (const [label, line, expected] of cases) it(label, () => assert.deepEqual(folders(line), expected));

  it("elles partent du dossier où Claude Code est, ou d'aucun s'il est hors de la copie", () => {
    assert.deepEqual(folders("cd deep && ls", join(copy, "src")), [["src"], ["src/deep"]]);
    assert.deepEqual(folders("ls", root), [null]);
  });

  it("un `cd` par un lien, ou par un autre nom du dossier, ne se suit pas", (t) => {
    if (existsSync(join(copy, "SRC"))) assert.deepEqual(folders("cd SRC && ls"), [["."], null]);
    try {
      symlinkSync(join(copy, "src", "deep"), join(copy, "linked"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    for (const line of ["cd linked && ls", "cd linked/../src && ls"]) assert.deepEqual(folders(line), [["."], null], line);
  });

  it("trop de `cd` pour être suivis", () => {
    const line = (count: number): string => Array.from({ length: count }, (_, i) => {
      mkdirSync(join(copy, "many", String(i)), { recursive: true });
      return `cd "${copy}/many/${i}"; `;
    }).join("");
    assert.equal(folders(`${line(15)}ls`).at(-1)?.length, 16);
    assert.equal(folders(`${line(16)}ls`).at(-1), null);
  });
});

describe("une ligne de commande : ce que ses mots désignent", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tf-words-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const copy = makeCopy(root);
  const judge = (command: string): string => decideAll(defaults, toolFacts("Bash", { command }, copy)).effect;

  const cases: Array<[string, string, "allow" | "ask"]> = [
    ["un motif dans un dossier", "cat src/*.txt lib/[ab].txt", "allow"],
    ["un chemin ou un motif sous un fichier", "cat a.txt/b.txt b.txt/*/a.txt", "allow"],
    ["un motif dans la valeur d'une option", "grep -rn x --include=*.txt src", "allow"],
    ["un motif en tête de mot peut devenir une option", "wc -l *.txt", "ask"],
    ["un motif dans le nom d'une option aussi", "grep -rn x --i*=a src", "ask"],
    ["un motif après un point peut être `..`", "cat src/.?/a.txt", "ask"],
    ["un motif après deux points aussi", "ls src/..*", "ask"],
    ["un motif dans un nom qui commence par un point", "cat src/.n*/a.txt", "ask"],
    ["un motif dans un dossier qui commence par un point", "cat .notes/*.txt", "allow"],
    ["une option courte et sa valeur collée", "grep -fnotes a.txt", "allow"],
    ["la même, quand la valeur est un chemin", "grep -f/notes a.txt", "ask"],
    ["la même, quel que soit ce qui suit", `grep -f/notes/${"a".repeat(300)} a.txt`, "ask"],
    ["la même, aussi longue qu'un nom de fichier", `grep -f${"a".repeat(255)} a.txt`, "allow"],
    ["la même, plus longue que tout nom", `grep -f${"a".repeat(256)} a.txt`, "ask"],
    ["la valeur d'une option longue", "grep --file=notes a.txt", "allow"],
    ["la même, quand c'est un chemin", "grep --file=/notes a.txt", "ask"],
    ["une recherche dans un dossier", "grep -rn x src", "allow"],
    ["la même, qui entre par les liens", "grep -nR x src", "ask"],
    ["une comparaison de dossiers entre par les liens aussi", "diff -qr src lib", "ask"],
    ["une comparaison dont un côté est une option", "diff --from-file=src a.txt", "ask"],
    ["un compte dont les fichiers sont dans une liste", "wc --files0-from=a.txt", "ask"],
    ["une option qui écrit un fichier", "git log --output=notes.txt", "ask"],
    ["la même, sa valeur à part", "git diff --output notes.txt", "ask"],
    ["un chemin qui remonte dans la copie", "cat src/deep/../a.txt", "allow"],
    ["un chemin trop long pour être suivi", `cat ${`${"a".repeat(100)}/`.repeat(50)}${"../".repeat(50)}a.txt`, "ask"],
    ["le dossier où mène un `cd` réussi", "cd src && cat ../a.txt", "allow"],
    ["chaque dossier où la commande peut tourner", "cd src; cat ../a.txt", "ask"],
    ["le message d'un commit est un texte", "git commit -q -m 'see ../notes and /tmp' -m \"~/x\"", "allow"],
    ["le même, collé à ses options", "git commit --allow-empty -am '../notes' --message=/tmp", "allow"],
    ["le même, en heredoc", "git commit -m \"$(cat <<'EOF'\n../notes --output=x\nEOF\n)\"", "allow"],
    ["un fichier donné à un commit n'en est pas un", "git commit -F ../notes", "ask"],
    ["après le programme, un mot `nom=valeur` que bash peut lire comme une variable", "git status A=1 B=./a.txt", "ask"],
    ["le même entre guillemets est un argument", "git status \"A=1\" 'B=./a.txt'", "allow"],
    ["ni ce qui suit une option qu'on ne connaît pas", "git commit --template -m ../notes", "ask"],
    ["ni un motif", "git commit -m ../*", "ask"],
    ["ni le `-m` d'une autre commande", "git log -m ../notes", "ask"],
    ["le texte d'un heredoc, ailleurs, est un argument", "cat \"$(cat <<'EOF'\n../notes\nEOF\n)\"", "ask"],
  ];
  for (const [label, command, effect] of cases) it(`${label} -> ${effect}`, () => assert.equal(judge(command), effect, command.slice(0, 200)));

  it("chaque dossier où la commande peut tourner, d'où qu'elle parte -> ask", () => {
    const from = (command: string): string => decideAll(defaults, toolFacts("Bash", { command }, copy, join(copy, "src", "deep"))).effect;
    assert.deepEqual([from("cat ../a.txt"), from("cd ../..; cat ../a.txt")], ["allow", "ask"]);
  });

  it("une ligne qui fait chercher trop de noms, depuis tous ses dossiers -> ask", () => {
    const many = `grep ${`-${"a".repeat(250)} `.repeat(11)}a.txt`;
    const folders = ["src", "lib", "a b"].map((dir) => `cd "${copy}/${dir}"; `).join("");
    assert.deepEqual([many, `${folders}cat a.txt`, folders + many, many].map(judge), ["allow", "allow", "ask", "allow"]);
    // La limite est celle d'une ligne : l'outil d'après n'en hérite pas.
    judge(folders + many);
    assert.equal(decideAll(defaults, toolFacts("Read", { file_path: join(copy, "a.txt") }, copy)).effect, "allow");
  });

  it("un lien qui ne mène nulle part se juge par là où il mène, au prix de quelques noms", (t) => {
    try {
      symlinkSync(join(copy, "missing"), join(copy, "loose"), "junction");
      symlinkSync(join(root, "missing"), join(copy, "away"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    // Le lien se lit, puis le nom où il mène : rien d'autre à chercher, même pour beaucoup de liens.
    assert.deepEqual([1, 600].map((words) => judge(`cat ${"loose ".repeat(words)}`)), ["allow", "allow"]);
    assert.deepEqual(["cat loose/a.txt", "cat away", "cat away/a.txt"].map(judge), ["allow", "ask", "ask"]);
  });

  it("le temps de juger une ligne suit sa taille", () => {
    for (let i = 0; i < 200; i++) mkdirSync(join(copy, "folders", String(i)), { recursive: true });
    const long = "a".repeat(process.platform === "win32" ? 3_900 : 16_000);
    const started = performance.now();
    for (const line of [`cd ${"é/".repeat(2_000)}../b && ls`, `cat a${"~".repeat(400_000)}`, `echo "${"$(cat <<'E'\n".repeat(60_000)}"`,
      `echo "$(cat <<'E'\n${"\n".repeat(200_000)}a\nE\n)"`]) commandsIn(line, copy, copy);
    for (const word of [`-${"a".repeat(100_000)}`, "a".repeat(100_000), `folders/${"**/".repeat(8)}${long}*`]) assert.equal(judge(`cat ${word}`), "ask");
    // Moins d'une seconde sur un poste ; une lecture dont le temps monte avec le carré en prend bien plus de dix.
    assert.ok(performance.now() - started < 10_000, `${Math.round(performance.now() - started)} ms`);
  });

  it("un `..` après un lien remonte de là où mène le lien -> ask", (t) => {
    mkdirSync(join(root, "elsewhere", "deep"), { recursive: true });
    try {
      symlinkSync(join(root, "elsewhere", "deep"), join(copy, "src", "far"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    assert.equal(judge("cat src/far/../a.txt"), "ask");
  });

  it("au-dessus de la copie, un `..` ne revient dans la copie que par le chemin qui la porte", (t) => {
    const dots = makeCopy(join(root, "dots"));
    try {
      symlinkSync(dots, join(dots, "src", "deep", "top"), "junction");
      symlinkSync(join(dots, "src", "deep"), join(dots, "inner"), "junction");
      symlinkSync(root, join(dots, "out"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    const from = (command: string): string => decideAll(defaults, toolFacts("Bash", { command }, dots)).effect;
    // Le lien mène à la copie : le disque remonte au-dessus d'elle, puis y revient par son nom, ou en sort. Assez de `..` mènent
    // à la racine, d'où le chemin entier de la copie y revient, par les dossiers que le disque garde (sous Windows, un nom court
    // comme `RUNNER~1` au-dessus de la copie se demande).
    const real = realpathSync.native(dots);
    const { root: top } = parse(real);
    const whole = real.slice(top.length).split(/[\\/]/).join("/");
    const climb = `cat src/deep/top/${"../".repeat(whole.split("/").length + 5)}${whole}/a.txt`;
    assert.deepEqual(["cat src/deep/top/../copy/a.txt", "cat src/deep/top/../other/a.txt", "cat src/deep/top/none/../../a.txt", climb, "ls src/deep/top/.."].map(from),
      ["allow", "ask", "ask", "allow", "ask"]);
    // Le shell garde le chemin tel qu'il est écrit, au-dessus de la copie ; le disque, lui, y revient par le lien.
    assert.equal(from("cd inner/../.. && cat a.txt"), "ask");
    // Un motif part des deux dossiers : celui qui est écrit, où un nom mène dehors, et celui où le lien remonte.
    assert.equal(from("cat inner/../*/a.txt"), "ask");
  });

  it("un lien se suit, ou se demande, là où le chemin entier devient trop long pour le système", { skip: process.platform === "win32" && "Windows en lit un bien plus long" }, (t) => {
    // Une copie presque au bout de ce que le système lit d'un coup, et des dossiers qui le dépassent : depuis elle, ils se lisent.
    const room = (process.platform === "linux" ? 4_095 : 1_023) - 200 - root.length;
    const [top, folder, link, start] = [join(root, "a".repeat(99)), "é".repeat(25), "l".repeat(50), process.cwd()];
    const far = join(root, `${"a".repeat(99)}/`.repeat(Math.floor(room / 100)));
    t.after(() => { process.chdir(start); execFileSync("rm", ["-rf", top]); });
    mkdirSync(far, { recursive: true });
    process.chdir(far);
    for (let i = 0; i < 9; i++) {
      mkdirSync(folder);
      process.chdir(folder);
      symlinkSync(root, link);
      writeFileSync("a.txt", "x\n");
    }
    process.chdir(start);
    const from = (command: string): string => decideAll(defaults, toolFacts("Bash", { command }, far)).effect;
    const own = [];
    for (let depth = 1; depth < 9; depth++) {
      const deep = Array(depth).fill(folder).join("/");
      for (const line of [`cat ${deep}/${link}/a.txt`, `cat ${deep}/l*/a.txt`, `cat ${deep}/é*/l*/a.txt`, `cat ${deep}/é*/${link}/a.txt`,
        `cd ${deep} && cat ${link}`, `ls ${deep}/${link}/..`]) {
        assert.equal(from(line), "ask", `${depth} : ${line.replaceAll(folder, "d").replaceAll(link, "l")}`);
      }
      own.push(from(`cat ${deep}/a.txt`));
    }
    assert.deepEqual([own.at(0), own.at(-1)], ["allow", "ask"]);
  });

  it("un nom trop long pour tous les disques n'en est pas un", () => {
    for (const name of ["a".repeat(300), `${"a".repeat(300)}/b`]) assert.equal(judge(`grep -n ${name} a.txt`), "allow");
  });

  it("un motif se juge par les noms qu'il couvre", (t) => {
    for (const folder of ["../other", "docs", "accents", "greek", "turkish", "lib/deep", "near", "crowd", "nested/x/.git"]) mkdirSync(join(copy, folder), { recursive: true });
    for (const file of ["docs/a.txt", "nested/a.txt", "nested/x/.git/a.txt"]) writeFileSync(join(copy, file), "x\n");
    for (let i = 0; i < 110; i++) writeFileSync(join(copy, "crowd", `${i}.txt`), "");
    try {
      for (const name of ["docs/notes", "accents/e\u0301t", "greek/ΣΑΣΑ", "turkish/İnk"]) symlinkSync(join(copy, "..", "other"), join(copy, name), "junction");
      symlinkSync(join(copy, "lib"), join(copy, "docs", "own"), "junction");
      symlinkSync(join(copy, "docs"), join(copy, "near", "docs"), "junction");
    } catch {
      t.skip("liens non permis sur ce poste");
      return;
    }
    const read = (files: readonly string[]): Record<string, string> => Object.fromEntries(files.map((file) => [file, judge(`cat ${file}`)]));
    const inside = ["docs/a*", "docs/o*/b.txt", "docs/o*/*.txt", "lib/*/../b.txt", "lib/**/*.txt", "d**/a.txt", "near/**/a.txt", "crowd/**/*", "none/*",
      "nested/*.txt", "nested/x/*.txt", "nested/x/*x.git", "accents/t*", "docs/notes1*"];
    assert.deepEqual(read(inside), Object.fromEntries(inside.map((file) => [file, "allow"])));
    const outside = ["docs/*", "docs/n*/a.txt", "docs/N*", "d*/no?es", "docs/**", "./**/a.txt", "d*/notes/a.txt", "docs/own/../d*/notes/a.txt",
      "docs/o*/../../b.txt", "lib/**/../../b.txt", "near/***/a.txt", "accents/é*", "accents/e*", "greek/ΣΑΣ*/a.txt", "turkish/in*", "nested/x/*", "nested/x/*t", "nested/x/*İT", "nested/*/*/a.txt", "nested/**/a.txt",
      ...(existsSync(join(copy, "nested", "x", "GIT~1")) ? ["nested/*/GIT~1/a.txt"] : [])];
    assert.deepEqual(read(outside), Object.fromEntries(outside.map((file) => [file, "ask"])));
    // `diff` lit les fichiers d'un dossier qu'on lui donne.
    assert.deepEqual(["diff -u lib crowd", "diff lib/b.txt crowd", "diff docs lib", "diff a.txt docs/", "diff -- -n d*"].map(judge), ["allow", "allow", "ask", "ask", "ask"]);
    for (const many of [`crowd/${"**/".repeat(100)}b.txt`, "crowd/* ".repeat(100)]) assert.equal(judge(`cat ${many}`), "ask", "trop de noms à lire");
  });

  it("un nom qui n'est pas du texte ne se relit pas -> ask", (t) => {
    const odd = (...names: string[]): Buffer => Buffer.concat([Buffer.from(`${copy}/odd/`), Buffer.from([0xff]), Buffer.from(names.join(""))]);
    mkdirSync(join(copy, "odd"));
    try {
      mkdirSync(odd());
      symlinkSync(root, odd("/in"));
      symlinkSync(odd(), join(copy, "to-odd"));
    } catch {
      t.skip("ce disque ne prend pas un tel nom");
      return;
    }
    assert.deepEqual(["ls odd", "cat odd/*/in/a.txt", "cat odd/*/i*/a.txt", "cat to-odd/in/../a.txt"].map(judge), ["allow", "ask", "ask", "ask"]);
  });

  it("sous Windows, un chemin se lit comme Git Bash et Windows le lisent tous deux", { skip: process.platform !== "win32" }, () => {
    const [drive, path] = [copy.charAt(0), copy.slice(2).split("\\").join("/")];
    for (const root of [`/${drive.toLowerCase()}`, `${drive}:`]) {
      assert.deepEqual([judge(`cat '${root}${path}/a.txt'`), judge(`cd '${root}${path}/src' && ls`)], ["allow", "allow"], root);
    }
    for (const line of [`cat '${path}/a.txt'`, `cd '${path}/src' && ls`, `cat ${drive}:a.txt`, `cat ${drive}:..`, `cd ${drive}:src && ls`, `grep -f${drive}:a.txt a.txt`]) {
      assert.equal(judge(line), "ask", line);
    }
  });

  it("sous Windows, un nom se juge comme chaque programme le lit", { skip: process.platform !== "win32" }, () => {
    // Un programme de Git Bash range en U+F000 et au-delà les caractères que Windows refuse dans un nom, et prend `nom.exe` quand
    // `nom` n'est pas là ; un programme de Windows ne voit ni point ni espace à la fin d'un nom.
    const names = makeCopy(join(root, "names"));
    mkdirSync(`${names}.exe`);
    mkdirSync(join(names, "src/to\uf03aown"));
    mkdirSync(join(names, ".git"));
    symlinkSync(join(names, ".git"), join(names, "repo.exe"), "junction");
    for (const name of ["linked", "tool.exe", "src/to\uf03aol", "src/to\uf03aown/in"]) symlinkSync(root, join(names, name), "junction");
    const from = (command: string): string => decideAll(defaults, toolFacts("Bash", { command }, names)).effect;
    const read = (effect: string, ...commands: string[]): void => assert.deepEqual(commands.map((c) => [c, from(c)]), commands.map((c) => [c, effect]));
    read("ask", "cat src/to:ol/a.txt", `cat '${names}/src/to:ol/a.txt'`, "cd src && cat to:ol", "cat s*/to:ol/a.txt", "cat src/to:*/a.txt", "cat src/to:own/*/a.txt", "cat tool", "cat ./tool", "cat s*/../tool",
      "cat linked./a.txt", "ls linked.", "ls 'linked '", "cat .git./config", "cat '.git '", "cat tool/*.txt", "ls repo");
    read("allow", "git show HEAD:src/a.txt", "grep 'ab: \"c?\"' src/a.txt", "cat src./a.txt", "wc -l a.txt.", "cat none", "cat src/a:b", "cat src/to:", "cat s*/a:b", `ls -la '${names}'`, "cd src && ls ../../copy");
  });
});

// ------------------------------------------------------------------------------------------------------------------------
// La lecture, comparée à de vrais shells. Des lignes tirées au hasard, pleines de formes pénibles, passent par la porte ; celles
// qu'elle permet sont données à bash, et à zsh quand il est là, dans un dossier jetable où chaque programme est un faux qui
// note ses arguments et son dossier. Tout ce qui tourne doit être ce que la porte a lu. `DRAWS` et `SEED` changent le tirage.

/** Une suite de nombres, la même pour une même graine (mulberry32). */
function draws(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Des lignes de commande : des formes justes, puis pour une partie d'entre elles quelques caractères pénibles au hasard. */
function lines(seed: number, count: number): string[] {
  const random = draws(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)] as T;
  const some = (most: number): number => Math.floor(random() * (most + 1));
  const many = (most: number, one: () => string): string => Array.from({ length: some(most) }, one).join("");

  const PAINFUL = ["'", "\"", "\\", "#", ";", "&", "|", "\n", "\r", "\t", " ", "(", ")", "{", "}", "<", ">", "$", "`", "~", "=", "*", "?", "[", "]", "!", ",", "-", ".", "/", "..", "\u00a0", "\u3000", "é", "à", "Å", "a", "1"];
  const NAMES = ["a.txt", "src", "src/a.txt", "lib/b.txt", "none", "-n", "--stat", "HEAD~1", "HEAD^", "stash@{0}", "@{u}..HEAD", "@{1..2}", "x=y", "x==ls", "x{ab}", "{.}", "a#b", "1,5p", "é.txt", ".", "..", "../a.txt", "src/../a.txt", "--format=%h", "a:b", "%1", "!", "+x", "^"];
  const PATTERNS = ["src/*", "src/*.txt", "src/?.txt", "lib/[ab].txt", "src/**", "--include=*.txt", "a/*b*/c", "src/[!a]*"];
  const any = (): string => String.fromCharCode(1 + some(126));
  const inside = (): string => many(4, () => (random() < 0.1 ? any() : pick([...PAINFUL, "b c", "don't", "&&", "||", "EOF", "cd src"])));
  const piece = (): string => pick([
    () => pick(["a", "src", "b.txt", "/", "-", "x1", "~", "~/a", "=ls", "#", ":", "@{0}", "{ab}", "*", "?", "[a]"]),
    () => `'${inside().replaceAll("'", "")}'`,
    () => `"${inside().replace(/["\\$`]/g, (c) => `\\${c}`)}"`,
    () => `"${inside().replace(/["$`]/g, "")}"`,
    () => pick(["\"\"", "''"]),
  ])();
  const word = (): string => (random() < 0.45 ? pick(NAMES) : random() < 0.2 ? pick(PATTERNS) : piece() + many(3, piece));
  const heredoc = (): string => {
    const end = pick(["EOF", "E", "MSG"]);
    const body = many(3, () => `${pick(["", " ", "\t"])}${pick([inside(), `${end}x`, end, "Fix (a) it's \"b\" $c", ""])}\n`);
    return `"${pick(["", "a "])}$(cat <<${pick(["", "", "-"])}${pick(["'", "'", "\""])}${end}${pick(["'", "'", "\""])}\n${body}${pick(["", "", "\t"])}${end}\n)${pick(["", " z"])}"`;
  };
  const command = (): string => {
    const form = random();
    if (form < 0.25) return `cd ${pick(["src", "src", "lib", "src/deep", "deep", "none", "HOME", "+1", "a.txt", "..", ".", "\"src\"", "'l'ib", "src/../lib", "\"a b\"", word()])}`;
    if (form < 0.33) return `git commit ${pick(["-m", "-am", "--message", "-q -m", "-F"])} ${random() < 0.7 ? heredoc() : word()}`;
    if (form < 0.37) return `echo ${heredoc()}`;
    const program = pick(["git status", "git log", "git add", "git diff", "ls", "cat", "head", "grep", "echo", "pwd", "wc", "stat"]);
    return program + many(3, () => pick([" ", "  ", "\t"]) + word()) + pick(["", "", "", " 2>&1", " >&2"]);
  };
  const joint = (): string => pick([" && ", "&&", " || ", "; ", ";", " | ", "|", "\n", " &&\n", " |\n\n", "\n\n", " ;\n"]);
  return Array.from({ length: count }, () => {
    let line = command();
    for (let more = some(3); more > 0; more--) line += joint() + command();
    for (let change = random() < 0.4 ? 1 + some(2) : 0; change > 0; change--) {
      const at = some(line.length);
      line = line.slice(0, at) + (random() < 0.2 ? any() : random() < 0.8 ? pick(PAINFUL) : "") + line.slice(at + some(1));
    }
    return line;
  });
}

interface Call { folder: string; args: string[] }

/** Des options que des gens donnent à leur shell, et qui changent sa lecture : Claude Code les reporte. Une ligne sur deux les a. */
const OPTIONS: Readonly<Record<string, string>> = {
  bash: "shopt -s cdable_vars dotglob globstar nullglob; set -k",
  zsh: "setopt AUTO_PUSHD CDABLE_VARS MAGIC_EQUAL_SUBST RC_QUOTES GLOB_DOTS NULL_GLOB",
};

/**
 * Les programmes que chaque ligne a lancés dans ce shell, dans la copie d'essai. Les faux programmes sont des fonctions : le
 * shell leur donne les mêmes mots, et il n'y a pas de processus à créer. Les lignes lui arrivent comme Claude Code les donne, en un
 * argument de `-c` : sous Windows, Git Bash en relit une partie à sa façon.
 */
function run(name: string, shell: string, copy: string, log: string, commands: readonly string[]): Call[][] {
  const quoted = (text: string): string => `'${text.replaceAll("'", `'"'"'`)}'`;
  const programs = ["git", "ls", "head", "tail", "wc", "diff", "echo", "pwd"].map((program) => `${program}() { note ${program} "$@"; }`);
  const ready = `${[
    // Comme Claude Code prépare le shell ; `globskipdots` éteint, un bash d'aujourd'hui fait comme ceux d'avant.
    "{ shopt -u extglob globskipdots || setopt NO_EXTENDED_GLOB NO_BARE_GLOB_QUAL; } >/dev/null 2>&1",
    `PATH=/nowhere; unset CDPATH; HOME=${quoted(tmpdir().split("\\").join("/"))}`,
    `exec 9>>${quoted(log.split("\\").join("/"))}; cd ${quoted(copy.split("\\").join("/"))}; COPY=$PWD`,
    // Un seul `printf` par programme : ceux d'un même tube écrivent en même temps. Un shell peut écrire ligne à ligne : un retour à
    // la ligne s'y note \1, qu'une ligne permise ne porte pas, et la note part d'un bloc.
    "TF_NL=$'\\n'; TF_SOH=$'\\1'",
    "note() { printf '%s\\0' $'\\2'\"$N\" \"${PWD#\"$COPY\"}\" \"${@//$TF_NL/$TF_SOH}\" >&9; }",
    ...programs,
    // `cat` sans argument rend ce qu'il lit : le texte d'un heredoc.
    "cat() { note cat \"$@\"; if [ $# = 0 ]; then while IFS= read -r REPLY; do printf '%s\\n' \"$REPLY\"; done; fi; }",
    "grep() { note grep \"$@\"; return 1; }; stat() { note stat \"$@\"; return 1; }",
    "command_not_found_handle() { note \"$@\"; return 127; }; command_not_found_handler() { note \"$@\"; return 127; }",
  ].join("\n")}\n`;
  const played = commands.map((line, i) => `N=${i}; ( ${i % 2 ? `${OPTIONS[name]}; ` : ""}eval ${quoted(line)} ) </dev/null >/dev/null 2>&1`);
  const env = { ...process.env, BASH_ENV: "", ZDOTDIR: copy };
  writeFileSync(log, "");
  for (let next = 0; next < played.length;) {
    let script = ready;
    // Par paquets courts : sous Windows, Git Bash ne reçoit entier qu'un argument plus court (src/harness/command-line.ts).
    do script += `${played[next++]}\n`; while (next < played.length && script.length + (played[next]?.length ?? 0) < 8_000);
    const done = spawnSync(shell, [...(name === "zsh" ? ["-f"] : ["--norc", "--noprofile"]), "-c", script], { env, encoding: "utf8", timeout: 600_000 });
    assert.deepEqual([done.error, done.stderr], [undefined, ""]);
  }
  const calls: Call[][] = commands.map(() => []);
  for (const record of readFileSync(log, "utf8").split("\u0002").slice(1)) {
    assert.ok(record.endsWith("\0"), "une note coupée en deux");
    const [index = "", folder = "", ...args] = record.split("\0").slice(0, -1).map((field) => field.replaceAll("\u0001", "\n"));
    calls[Number(index)]?.push({ folder: folder.replace(/^\//, "") || ".", args });
  }
  return calls;
}

/** Ces arguments sont ceux que la porte a lus ; un motif y tient la place de noms qui gardent son début, ou d'aucun. */
function matches(words: readonly Word[], args: readonly string[]): boolean {
  const [word, ...rest] = words;
  if (!word) return args.length === 0;
  if (word.pattern && matches(rest, args)) return true;
  const [arg, ...others] = args;
  if (arg === undefined) return false;
  if (arg === word.text) return matches(rest, others);
  const lead = word.text.slice(0, word.text.search(/[*?[]/));
  if (!word.pattern || !lead || !arg.startsWith(lead) || arg.split("/").includes("..") !== word.text.split("/").includes("..")) return false;
  return matches(words, others);
}

/** Les shells que Claude Code peut prendre sur ce poste. Sous Windows, celui de Git, pas celui de WSL. */
function shellsHere(): Map<string, string> {
  const folders = process.platform === "win32"
    ? [join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "..", "..", "..", "usr", "bin")]
    : ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
  const found = new Map<string, string>();
  for (const name of ["bash", "zsh"]) {
    const path = folders.map((folder) => join(folder, process.platform === "win32" ? `${name}.exe` : name)).find((file) => existsSync(file));
    if (path) found.set(name, path);
  }
  return found;
}

describe("la lecture de la porte, comparée aux shells", () => {
  const total = Number(process.env.DRAWS ?? 1_000);
  const seed = Number(process.env.SEED ?? 577);
  const shells = shellsHere();
  let root = "";
  let copy = "";
  const judge = (command: string): string => decideAll(defaults, toolFacts("Bash", { command }, copy)).effect;
  before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "tf-shells-")));
    copy = makeCopy(root);
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  for (const name of ["bash", "zsh"]) {
    it(`${name} ne lance que ce que la porte a lu, avec ces arguments, dans ces dossiers`, { skip: name === "zsh" && !shells.has("zsh") ? "pas de zsh ici" : false }, (t) => {
      const shell = shells.get(name);
      assert.ok(shell, "Claude Code a besoin d'un bash");
      process.env.CLAUDE_CODE_SHELL = shell; // la porte lit comme ce shell-là
      let allowed = 0;
      let launched = 0;
      const apart: string[] = [];
      for (let done = 0; done < total; done += 2_000) {
        const drawn = lines(seed + done, Math.min(2_000, total - done));
        const permitted = [...drawn.entries()].filter(([, command]) => judge(command) === "allow");
        const calls = run(name, shell, copy, join(root, `${name}.log`), permitted.map(([, line]) => line));
        permitted.forEach(([n, line], i) => {
          const read = commandsIn(line, copy, copy);
          const ofHeredoc = (args: readonly string[]): boolean => args.length === 1 && args[0] === "cat" && line.includes("$(cat <<");
          const ran = (calls[i] ?? []).filter(({ args }) => !ofHeredoc(args));
          const own = read.filter((r) => r.command.words[0]?.text !== "cd" && !ofHeredoc(r.command.words.map((w) => w.text)));
          // Sans `&&`, `||` ni motif, chaque commande lue tourne.
          const all = read.every((r) => /^[;|]?$/.test(r.command.then) && !r.command.words.some((w) => w.pattern));
          const asRead = ran.every(({ folder, args }) => read.some((r) => r.folders?.includes(folder) && matches(r.command.words, args)));
          if (!asRead || (all ? ran.length !== own.length : ran.length > own.length)) {
            // Le journal de la CI dit seulement quelle ligne : le même tirage la redonne sur un poste.
            apart.push(process.env.CI ? `graine ${seed + done}, ligne ${n}`
              : `${JSON.stringify(line)}\n  lu : ${JSON.stringify(read.map((r) => [r.folders, r.command.words.map((w) => w.text)]))}\n  lancé : ${JSON.stringify(ran)}`);
          }
          launched += ran.length;
        });
        allowed += permitted.length;
      }
      t.diagnostic(`${name} : ${total} lignes tirées, ${allowed} permises, ${launched} programmes lancés`);
      assert.equal(apart.length, 0, `${apart.length} lignes où ce qui tourne n'est pas ce que la porte a lu :\n${apart.slice(0, 20).join("\n")}`);
      assert.ok(allowed > total / 10 && launched > allowed / 2, "le tirage ne dit plus rien : trop peu de lignes permises");
    });
  }
});
