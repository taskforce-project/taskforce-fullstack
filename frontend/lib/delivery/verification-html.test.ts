import { describe, expect, it } from "vitest"

import { CONSTANTS_EN } from "@/lib/constants_en"

import { brokenChain, example, exampleKey, manyFiles } from "./__tests__/records"
import { verificationPage } from "./verification"
import { checkRecord } from "./verification-check"
import { CONTENT_SECURITY_POLICY, embedJson, escapeHtml, verificationHtml, type ExportHead } from "./verification-html"
import { alertLines, alertTitle, exportHowTo, FOLD, pageTitle, summarySentence, verdictLines, verificationSections, type Section } from "./verification-words"

/**
 * La page exportée avec son dossier (R212) : un fichier qui se lit seul, sans code (R159 P6), qui dit en tête ce qui a été
 * vérifié à l'export, par quelle instance et quand, et qu'il ne prouve rien par lui-même (R161 B1, F5), et qui porte le
 * dossier tel quel (R161 M6).
 */
const t = CONSTANTS_EN.verification
const at = () => new Date("2026-11-24T09:00:00.000Z")

async function exported() {
  const file = example()
  const page = verificationPage(file, await checkRecord(file, [exampleKey()], at))
  const sections = verificationSections(page, t, { runId: 42, desktop: false })
  const head: ExportHead = {
    title: pageTitle(page, t),
    assembled: "Assembled by TaskForce 1.18.0 (app.example.com) on 2026-11-24 09:00 UTC, from the record of mission 42 of the workspace acme.",
    verdict: verdictLines(page, t),
    proves: t.export.proves,
    sentence: summarySentence(page, t),
    notes: [t.audience, t.assembled, t.scope],
    howTo: exportHowTo(page, t, { runId: 42, desktop: false }),
  }
  return { file, page, sections, head, html: verificationHtml(head, sections, JSON.stringify(file, null, 2)) }
}

const line = (text: string) => ({ text })

describe("la page exportée avec son dossier", () => {
  it("R159 P6 : aucun code ; le seul bloc de script est le dossier, en données", async () => {
    const { html } = await exported()
    expect(CONTENT_SECURITY_POLICY).toBe("default-src 'none'; style-src 'unsafe-inline'")
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`)
    expect(html.match(/<script/g)).toEqual(["<script"])
    expect(html).toContain("<script type=\"application/json\" id=\"taskforce-evidence\">")
    expect(html).not.toMatch(/ on[a-z]+=|javascript:/i)
  })

  it("R161 B1 et F5 : en tête, le titre de la demande, ce qui a été vérifié, par quelle instance et quand, et ce que le fichier ne prouve pas", async () => {
    const { html, head } = await exported()
    expect(html).toContain("<title>Verification of WEB-48: Fix the footer links</title>")
    expect(html).toContain("<h1>Verification of WEB-48: Fix the footer links</h1>")
    expect(html).toContain(escapeHtml(head.assembled))
    expect(html).toContain(escapeHtml(head.verdict[0]?.text ?? "?"))
    expect(html).toMatch(/Checked in this app on 2026-11-24 09:00 UTC: every digest of the chain holds/)
    expect(html).toContain(`<p class="warn">${escapeHtml(t.export.proves)}</p>`)
    expect(html.indexOf(escapeHtml(t.export.proves))).toBeLessThan(html.indexOf("<main>"))
    expect(html).toContain("<main>")
    expect(html).toContain("</main>")
  })

  it("les mêmes rubriques que l'écran, dépliables, et les liens vers GitHub seulement", async () => {
    const { html, sections } = await exported()
    for (const section of sections) {
      expect(html).toContain(`<details class="section" id="${section.id}" open><summary><h2>${escapeHtml(section.title)}</h2></summary>`)
    }
    expect(html).toContain("<a href=\"https://github.com/acme/website/pull/212\">https://github.com/acme/website/pull/212</a>")
    expect(html).toContain("<div class=\"agent\" data-agent=\"true\"><h3>What I did</h3>")
    expect(html).toContain("<code>src/components/footer.tsx</code>")
    // R161 O3 du troisième tour de #552 : repliés à l'écran, comme dans l'app ; la copie imprimée les garde ouverts (N4 du
    // second tour), la description, le brief et les fichiers.
    expect(html).toContain("<details class=\"fold\"><summary class=\"muted\">The brief given to the agent")
    expect(html).toContain("<details class=\"fold\"><summary>Description</summary><pre>")
    expect(html).toContain("<div class=\"print\"><p>Description</p><pre>")
    expect(html).not.toMatch(/<details open>|<details class="fold" open/)
    expect(html).toContain("overflow-wrap:anywhere")
  })

  it("R161 M6 : la consigne dit où est le dossier dans ce fichier, et la commande exacte", async () => {
    const { html } = await exported()
    expect(html).toContain(escapeHtml("save what lies between <script type=\"application/json\" id=\"taskforce-evidence\"> and </script> as evidence-run-42.json"))
    expect(html).toContain("npm run verify -- evidence-run-42.json")
    expect(html).not.toMatch(/evidence-run-N|\{id\}|\{key\}/)
  })

  it("le dossier y est tel qu'exporté : on le relit, et il se vérifie comme le fichier", async () => {
    const { html, file } = await exported()
    const embedded = /<script type="application\/json" id="taskforce-evidence">([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
    expect(JSON.parse(embedded)).toEqual(file)
    expect((await checkRecord(JSON.parse(embedded), [exampleKey()], at)).chain).toBe("holds")
  })

  it("R161 N1 : un dossier changé a son alerte dans la page exportée aussi, et la phrase vient après « What the changed record says: »", async () => {
    const file = brokenChain().file
    const page = verificationPage(file, await checkRecord(file, [exampleKey()], at))
    const verdict = verdictLines(page, t)
    const html = verificationHtml({ title: "x", assembled: "", verdict: verdict.filter((l) => !l.alert),
      alert: { title: t.changedRecord.title, lines: alertLines(verdict), says: t.changedRecord.says }, proves: "p", sentence: "THE SENTENCE",
      notes: [], howTo: [] }, [], null)
    expect(html).toMatch(new RegExp(`<div class="alert" role="alert"><p><strong>${t.changedRecord.title}</strong></p><p>Checked in this app on [^<]*: its chain breaks at event \\d+`))
    expect(html.indexOf(t.changedRecord.says)).toBeLessThan(html.indexOf("THE SENTENCE"))
    // Un arbre du travail qui se contredit garde son propre titre dans la page téléchargée.
    const tree = alertTitle([{ text: "a", alert: true, tree: true }], t)
    const contradicts = verificationHtml({ title: "x", assembled: "", verdict: [], alert: { ...tree, lines: [{ text: "a", alert: true, tree: true }] },
      proves: "p", sentence: "THE SENTENCE", notes: [], howTo: [] }, [], null)
    expect(contradicts).toContain("<strong>This record contradicts itself</strong>")
    expect(contradicts).not.toContain(t.changedRecord.title)
    const { html: sound } = await exported()
    expect(sound).not.toContain("class=\"alert\"")
    expect(sound).not.toContain(t.changedRecord.says)
  })

  it("R161 N5 et v-e du second tour de #552, et le cinquième tour : la consigne de l'écran, une fois, à la fin, sans son bouton", async () => {
    const { html } = await exported()
    expect(html).not.toContain("Download the record (JSON)")
    // Une seule consigne, à la fin : la même qu'à l'écran, qui dit comment sortir le dossier du fichier.
    const verify = html.slice(html.indexOf("<section id=\"verify\">"))
    expect(html.split(escapeHtml(t.record.verifyIntro))).toHaveLength(2)
    expect(verify).toContain(escapeHtml(t.record.verifyIntro))
    expect(verify).toContain("The record is inside this file")
    expect(verify).toContain(`<p class="muted">${escapeHtml(t.record.verifyOpenSsl)}</p>`)
    // Son seul lien : la pull request que nomme la fin de la mission, sous la tête du témoin.
    expect(verify.match(/<a href="[^"]*">/g)).toEqual(["<a href=\"https://github.com/acme/website/pull/212\">"])
  })

  it("N4 du second tour de #551 : la page exportée d'un dossier d'avant la 1.18 ne porte pas ce dossier, ni ses courriels", () => {
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [],
      howTo: [{ text: t.export.howToLegacy.replace("{id}", "3") }] }, [], null)
    expect(html).not.toContain("<script")
    expect(html).toContain(escapeHtml("this file does not carry it. An owner or admin of the workspace can download it as JSON"))
  })

  it("R161 M1 : une longue liste se replie avec son nombre", () => {
    const files = Array.from({ length: FOLD + 2 }, (_, i) => line(`file-${i}.ts`))
    const sections: Section[] = [{ id: "changed", title: "2. What changed", lines: [{ text: "12 files changed",
      list: { lines: files, fold: FOLD, show: "Show all 12 files" } }] }]
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] },
      sections, "{}")
    expect(html).toContain("<p>file-9.ts</p><details class=\"fold\"><summary class=\"muted\">Show all 12 files</summary><p>file-10.ts</p><p>file-11.ts</p></details>"
      + "<div class=\"print\"><p>file-10.ts</p><p>file-11.ts</p></div>")
  })

  it("R161 de #595, F2 : l'adresse lue se marque comme à l'écran, chaque caractère trompeur par son code, et le reste échappé", () => {
    const address = "https://g\u0456thub.com/<a>"
    const sections: Section[] = [{ id: "read", title: "2. What the agent read", lines: [
      { text: `Read ${address} (1 KB), at 2026-12-06 10:42 UTC.`, marked: address, body: address }] }]
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
    expect(html).toContain('<p>Read https://g<span class="mark">U+0456</span>thub.com/&lt;a&gt; (1 KB), at 2026-12-06 10:42 UTC.</p>')
    expect(html).toContain('<pre>https://g<span class="mark">U+0456</span>thub.com/&lt;a&gt;</pre>')
    expect(html).toMatch(/\.mark\{[^}]*white-space:nowrap/)
  })

  it("R159 de #598, M1 : un nom tout en cyrillique se marque dans l'export comme à l'écran, avec la liste stricte", () => {
    const address = "https://\u0475\u0456\u0455\u0430.com/"
    const sections: Section[] = [{ id: "read", title: "2. What the agent read", lines: [
      { text: `Read ${address} (1 KB), at 2026-12-06 10:42 UTC.`, marked: address, body: address }] }]
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
    expect(html).toContain('<pre>https://<span class="mark">U+0475</span><span class="mark">U+0456</span><span class="mark">U+0455</span>'
      + '<span class="mark">U+0430</span>.com/</pre>')
  })

  it("R159 de #598, second tour, N1 : un point que le navigateur lit comme un point coupe le nom dans l'export, et s'y marque", () => {
    const address = "https://\u043e\u0440\u0435\u043f\u0430\u0456\u3002com/"
    const sections: Section[] = [{ id: "read", title: "2. What the agent read", lines: [
      { text: `Read ${address} (1 KB), at 2026-12-06 10:42 UTC.`, marked: address, body: address }] }]
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
    expect(html).toContain('<pre>https://<span class="mark">U+043E</span><span class="mark">U+0440</span><span class="mark">U+0435</span>'
      + '<span class="mark">U+043F</span><span class="mark">U+0430</span><span class="mark">U+0456</span><span class="mark">U+3002</span>com/</pre>')
  })

  it("R159 de #602 : une étiquette dont les écritures ne vont pas ensemble se marque dans l'export comme à l'écran", () => {
    const address = "https://\u0440\u0430\u0443\u0440\u0430\u4e28.com/"
    const sections: Section[] = [{ id: "read", title: "2. What the agent read", lines: [
      { text: `Read ${address} (1 KB), at 2026-12-06 10:42 UTC.`, marked: address, body: address }] }]
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
    expect(html).toContain('<pre>https://<span class="mark">U+0440</span><span class="mark">U+0430</span><span class="mark">U+0443</span>'
      + '<span class="mark">U+0440</span><span class="mark">U+0430</span><span class="mark">U+4E28</span>.com/</pre>')
  })

  it("R159 de #603 : un sosie entier suivi d'un signe se marque dans l'export, le signe avec lui, quelle que soit l'écriture du signe", () => {
    for (const [sign, code] of [["\u0374", "U+0374"], ["\u02b9", "U+02B9"]]) {
      const address = `https://\u03bf\u03c1\u03c1\u03bf${sign}.com/`
      const sections: Section[] = [{ id: "read", title: "2. What the agent read", lines: [
        { text: `Read ${address} (1 KB), at 2026-12-06 10:42 UTC.`, marked: address, body: address }] }]
      const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
      expect(html).toContain('<pre>https://<span class="mark">U+03BF</span><span class="mark">U+03C1</span><span class="mark">U+03C1</span>'
        + `<span class="mark">U+03BF</span><span class="mark">${code}</span>.com/</pre>`)
    }
  })

  it("R161 de #595, second tour, M1 : un vrai nom russe se lit tel quel dans l'export, sans marque", () => {
    const address = "https://\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444/"
    const sections: Section[] = [{ id: "read", title: "2. What the agent read", lines: [
      { text: `Read ${address} (1 KB), at 2026-12-06 10:42 UTC.`, marked: address, body: address }] }]
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
    expect(html).toContain(`<p>Read ${address} (1 KB), at 2026-12-06 10:42 UTC.</p>`)
    expect(html).not.toContain('<span class="mark">')
  })

  it("R161 O3 du troisième tour : repliés à l'écran, ouverts à l'impression par une copie réservée à @media print, sans script", async () => {
    const { html, page } = await exported()
    // Chaque dépliant de l'export est replié, et chacun a sa copie imprimée, juste après lui.
    const folds = html.match(/<details class="fold">/g) ?? []
    expect(folds.length).toBeGreaterThan(1)
    expect(html.match(/<\/details><div class="print">/g)).toHaveLength(folds.length)
    expect(html).toContain(".print{display:none}@media print{.print{display:block}details.fold{display:none}}")
    const description = page.request.description.state === "text" ? page.request.description.text : "?"
    expect(html).toContain(`<div class="print"><p>Description</p><pre>${escapeHtml(description)}</pre></div>`)
    // Sans script ni ressource : la politique de sécurité ne change pas (R159 P6).
    expect(html.match(/<script/g)).toEqual(["<script"])
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`)
    expect(CONTENT_SECURITY_POLICY).toBe("default-src 'none'; style-src 'unsafe-inline'")
  })

  it("R161 N7 du second tour : 345 fichiers dont 300 listés, la page exportée compte les 300 et dit les 45 autres", () => {
    const sections = verificationSections(verificationPage(manyFiles(300, 45)), t, { runId: 9, desktop: false })
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] }, sections, "{}")
    expect(html).toContain("<details class=\"fold\"><summary class=\"muted\">Show the 300 listed files</summary>")
    expect(html).toContain("<p>345 files changed: 345 lines added, 0 removed. The record names 300 of them, as the agent wrote them, "
      + "and counts the other 45 without their names:</p>")
    expect(html).not.toMatch(/Show all 301 files|And 45 more files/)
  })

  it("un lien se lit tel que le dossier l'écrit, quels que soient ses caractères", () => {
    const link = "https://github.com/acme/website/pull/212?a=$&b=$$"
    const html = verificationHtml({ title: "x", assembled: "", verdict: [], proves: "", sentence: "", notes: [], howTo: [] },
      [{ id: "request", title: "x", lines: [{ text: `Pull request: ${link}`, link }] }], "{}")
    expect(html).toContain(`Pull request: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`)
  })

  it("R159 P7 : rien de ce que le dossier porte ne devient du code ni un lien ailleurs que GitHub", () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">&`)).toBe("&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;")
    const json = JSON.stringify({ text: "</script><script>alert(1)</script>   & <!--" })
    const embedded = embedJson(json)
    expect(embedded).not.toContain("</script>")
    expect(embedded).not.toContain("<!--")
    expect(JSON.parse(embedded)).toEqual(JSON.parse(json))
    const hostile = verificationHtml({ title: "<b>", assembled: "<i>", verdict: [{ text: "<u>", tone: "warn" }], proves: "<s>", sentence: "<q>",
      notes: ["<em>"], howTo: [{ text: "<script>z</script>" }, { text: "Open: javascript:alert(2)", link: "javascript:alert(2)" }] },
      [{ id: "request", title: "<i>", lines: [
        { text: "<script>x</script>", body: "</pre><script>y</script>" },
        { text: "Pull request: javascript:alert(1)", link: "javascript:alert(1)" },
        { text: "Look: https://evil.example/x", link: "https://evil.example/x" },
        { text: "Summary", tone: "agent", blocks: [{ kind: "paragraph", parts: [{ code: true, text: "<img src=x>" }] }] },
      ] }], json)
    expect(hostile).not.toMatch(/<script>[xyz]/)
    expect(hostile.match(/<script/g)).toHaveLength(1)
    expect(hostile).not.toContain("<a href")
    expect(hostile).toContain("<code>&lt;img src=x&gt;</code>")
  })
})
