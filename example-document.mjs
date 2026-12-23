// A server parses an answer as it arrives and sends small changes. A client applies them and never parses text.
import { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot } from "./dist/index.js"

const document = createAnswerDocument({ acceptReference: (id) => id.startsWith("doc-") })
let view = emptyAnswerSnapshot
const send = (change) => {
  const message = JSON.stringify(change)
  view = applyAnswerChange(view, JSON.parse(message))
  console.log(`revision ${view.revision}, ${message.length} characters:`, view.nodes.map(({ key, settled, block }) => `${key} ${block.type}${settled ? "" : " (open)"}`).join(", "))
}

for (const piece of ["# Fore", "cast\n\n- Ra", "in\n- Wind", "\n\n| Day | Rain |\n", "| --- | --- |\n| Mon | 3 mm |"]) send(document.append(piece))
send(document.finish())
