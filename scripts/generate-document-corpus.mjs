import { existsSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function stripNode(node) {
  const out = {
    key: node.key,
    settled: node.settled,
    block: JSON.parse(JSON.stringify(node.block)),
  }
  if (node.indent) out.indent = node.indent
  if (node.marks && node.marks.length > 0) {
    out.marks = node.marks.map((m) =>
      m.number !== undefined ? { indent: m.indent, number: m.number } : { indent: m.indent },
    )
  }
  if (node.info !== undefined) out.info = node.info
  if (node.dropped) out.dropped = node.dropped
  return out
}

function stripSnapshot(snapshot) {
  return {
    withheld: snapshot.withheld,
    nodes: snapshot.nodes.map(stripNode),
  }
}

export function generateDocumentInputs({ count = 10000, seed = 20261224 } = {}) {
  const rand = mulberry32(seed)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const times = (min, max, make) =>
    Array.from({ length: min + Math.floor(rand() * (max - min + 1)) }, make)

  const words = [
    "revenue",
    "café",
    "cafe\u0301",
    "東京",
    "한국어",
    "👩‍💻",
    "🚀",
    "𐐀",
    "Αλφα",
    "Q3-2026",
    "x_1",
  ]
  const word = () => pick(words)
  const inline = () =>
    pick([
      word,
      word,
      () => `**${word()}**`,
      () => `*${word()}*`,
      () => `\`${word()}\``,
      () => `\\(${word()}*${word()}\\)`,
      () => `$$${word()}+${word()}$$`,
      () => `[${word()}](https://example.com/${pick(["a", "b"])})`,
      () => `[${word()}](ref:doc-${pick(["a", "b"])})`,
      () => `https://example.com/${pick(["a", "b_(c)", "d."])}`,
      () => `[${pick([1, 2])}]`,
      () => `[^${pick(["1", "fn-a"])}]`,
    ])()
  const line = () => times(2, 5, inline).join(" ")

  const block = () =>
    pick([
      () => `${pick(["#", "##", "###"])} ${line()}`,
      () => `**${word()}:**`,
      line,
      () => times(1, 3, line).join("\n"),
      () =>
        times(
          1,
          4,
          () => `${pick(["", "  ", "    ", "\t"])}${pick(["-", "*", "•"])} ${line()}`,
        ).join("\n"),
      () =>
        times(
          1,
          4,
          (_, i) => `${pick(["", "  ", "    "])}${i + 1}${pick([".", ")"])} ${line()}`,
        ).join("\n"),
      () => times(1, 3, () => `> ${pick(["[!NOTE] ", ""])}${line()}`).join("\n"),
      () => "---",
      () =>
        ["| A | B |", "| -- | :-: |", ...times(1, 3, () => `| ${inline()} | ${inline()} |`)].join(
          "\n",
        ),
      () => ["A | B", "--- | :-:", ...times(1, 3, () => `${inline()} | ${inline()}`)].join("\n"),
      () => `\`\`\`${pick(["", "ts", "ts title=demo", "diff", "embed"])}\n${times(1, 3, line).join("\n")}\n\`\`\``,
      () => `\`\`\`\`markdown\n\`\`\`js\n${word()}\n\`\`\`\n\`\`\`\``,
      () => `~~~${pick(["", "js", "tools", "a\`b"])}\n${line()}\n\`\`\`\n~~~`,
      () => `$$\n${word()} * ${word()}\n$$`,
      () => `$$${word()} * ${word()}$$`,
      () =>
        "```chart\n" +
        JSON.stringify({
          title: word(),
          kind: pick(["bar", "line"]),
          labels: [word(), word()],
          series: [{ label: word(), values: [1, 2.5] }],
        }) +
        "\n```",
      () => `\`\`\`options\n${pick([`${word()} :: ${word()}`, ":: bad"])}\n\`\`\``,
      () => `\`\`\`insights\n${pick([`${word()} :: 12% :: note`, "[bad"])}\n\`\`\``,
      () => `\`\`\`tools\n${pick([`search :: ${word()}`, "bad"])}\n\`\`\``,
      () => `\`\`\`context\ndoc-1\nrejected-id\nperson-a\n\`\`\``,
    ])()

  const atoms = [
    "*",
    "**",
    "***",
    "`",
    "```",
    "````",
    "~~~",
    "\n~~~\n",
    "$$",
    "\n$$x$$\n",
    "https://",
    "https://a.b",
    "HTTP://a.b/(c). ",
    "\\(",
    "\\)",
    "\\[",
    "\\]",
    "[",
    "]",
    "(",
    ")",
    "\\",
    " ",
    "\t",
    "\n",
    "\n\n",
    "\r\n",
    "|",
    "> ",
    "- ",
    "1. ",
    "-\n",
    "42.\n",
    "\n2)\n",
    "# ",
    "a",
    "é",
    "🚀",
    "\u0301",
    "\u000b",
    "\u0085",
    "\ufeff",
  ]

  const inputs = []
  for (let i = 0; i < count; i++) {
    const mode = i % 4
    let markdown
    if (mode === 0) {
      markdown = times(1, 5, block).join(pick(["\n\n", "\n", "\r\n\r\n"]))
    } else if (mode === 1) {
      const base = times(1, 4, block).join("\n\n")
      const pts = Array.from(base)
      markdown = pts.slice(0, Math.floor(rand() * pts.length)).join("")
    } else if (mode === 2) {
      markdown = times(1, 4, () => (rand() < 0.5 ? block() : pick(["**open", "| a | b |", "```options\n::\n```", "$$\nx", "```context\ndoc-1\npart"]))).join(
        pick(["\n", "\n\n", "\r\n"]),
      )
    } else {
      markdown = times(1, 30, () => pick(atoms)).join("")
    }

    const pts = Array.from(markdown)
    let cuts
    if (pts.length === 0) {
      cuts = [0]
    } else {
      const cutSet = new Set()
      const n = 2 + Math.floor(rand() * 8)
      for (let c = 0; c < n; c++) {
        cutSet.add(1 + Math.floor(rand() * Math.max(1, pts.length - 1)))
      }
      cutSet.add(pts.length)
      cuts = [...cutSet].sort((a, b) => a - b)
    }

    let edit = null
    if (rand() < 0.65) {
      const editKind = Math.floor(rand() * 5)
      if (editKind === 0) {
        edit = `# Prepended ${word()}\n\n${markdown}`
      } else if (editKind === 1) {
        const mid = Math.floor(pts.length / 2)
        edit = pts.slice(0, mid).join("") + `\n\nInserted **${word()}**\n\n` + pts.slice(mid).join("")
      } else if (editKind === 2) {
        edit = pts.slice(0, Math.floor(pts.length * 0.6)).join("")
      } else if (editKind === 3) {
        edit = `${markdown}\n\nAppended ${word()}`
      } else {
        const start = Math.floor(pts.length * 0.2)
        const end = Math.min(pts.length, start + Math.max(1, Math.floor(pts.length * 0.3)))
        edit = pts.slice(0, start).join("") + ` replaced ${word()} ` + pts.slice(end).join("")
      }
    }

    inputs.push({ markdown, cuts, edit })
  }
  return inputs
}

export function generateDocumentCorpus(createAnswerDocument, { count = 10000, seed = 20261224 } = {}) {
  const inputs = generateDocumentInputs({ count, seed })
  const out = new Array(inputs.length)
  for (let i = 0; i < inputs.length; i++) {
    const { markdown, cuts, edit } = inputs[i]
    const pts = Array.from(markdown)
    const doc = createAnswerDocument({ changeVersion: 2 })
    const snapshots = new Array(cuts.length)
    // The change of each call, as the JSON that a receiver gets.
    const changes = []
    let prev = 0
    for (let c = 0; c < cuts.length; c++) {
      const cut = cuts[c]
      const delta = pts.slice(prev, cut).join("")
      changes.push(JSON.stringify(doc.append(delta)))
      snapshots[c] = stripSnapshot(doc.snapshot())
      prev = cut
    }
    let edited = null
    if (edit !== null) {
      changes.push(JSON.stringify(doc.sync(edit)))
      edited = stripSnapshot(doc.snapshot())
    }
    changes.push(JSON.stringify(doc.finish()))
    const final = stripSnapshot(doc.snapshot())
    out[i] = { markdown, cuts, edit, snapshots, edited, final, changes }
  }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let count = 10000
  let seed = 20261224
  let outPath = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--count") {
      const raw = args[++i]
      if (raw === undefined || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
        console.error(`Invalid --count value: ${raw ?? "(missing)"} (expected a positive integer)`)
        process.exit(1)
      }
      count = Number(raw)
    } else if (arg === "--seed") {
      const raw = args[++i]
      if (raw === undefined || raw.trim() === "" || !Number.isSafeInteger(Number(raw))) {
        console.error(`Invalid --seed value: ${raw ?? "(missing)"} (expected an integer)`)
        process.exit(1)
      }
      seed = Number(raw)
    } else if (arg === "--out") {
      outPath = args[++i]
      if (!outPath) {
        console.error("Missing path after --out")
        process.exit(1)
      }
    }
  }

  const here = dirname(fileURLToPath(import.meta.url))
  const docApiPath = resolve(here, "../dist/answer-document.js")
  if (!existsSync(docApiPath)) {
    console.error("generate-document-corpus.mjs needs the document API (dist/answer-document.js is absent)")
    process.exit(1)
  }

  const mod = await import(pathToFileURL(docApiPath).href)
  if (typeof mod.createAnswerDocument !== "function") {
    console.error("generate-document-corpus.mjs needs the document API (createAnswerDocument export missing)")
    process.exit(1)
  }

  const cases = generateDocumentCorpus(mod.createAnswerDocument, { count, seed })
  const json = "[\n" + cases.map((c) => JSON.stringify(c)).join(",\n") + "\n]\n"
  if (outPath) {
    writeFileSync(outPath, json)
    console.log(`Wrote ${cases.length} document parity corpus cases to ${outPath}`)
  } else {
    console.log(`Generated ${cases.length} document parity corpus cases (pass --out <path> to write JSON).`)
  }
}
