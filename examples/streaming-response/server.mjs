import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL(".", import.meta.url))
const PORT = Number(process.env.PORT ?? 4172)
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" }

function resolvePath(urlPath) {
  const clean = normalize(urlPath.split("?")[0]).replace(/^(\.\.[/\\])+/, "")
  if (clean === "/" || clean === "/index.html") return join(ROOT, "public", "index.html")
  if (clean === "/favicon.ico") return null
  if (clean.startsWith("/vendor/@phil8-li/open-answer-markdown/")) {
    return join(ROOT, "node_modules/@phil8-li/open-answer-markdown/dist", clean.slice("/vendor/@phil8-li/open-answer-markdown/".length))
  }
  if (clean.startsWith("/vendor/@phil8-li/open-resumable-chat-stream/")) {
    return join(ROOT, "node_modules/@phil8-li/open-resumable-chat-stream/dist", clean.slice("/vendor/@phil8-li/open-resumable-chat-stream/".length))
  }
  if (clean.startsWith("/src/")) return join(ROOT, clean)
  return join(ROOT, "public", clean)
}

export function startServer(port = PORT) {
  const server = createServer(async (req, res) => {
    const file = resolvePath(req.url ?? "/")
    if (!file) return res.writeHead(204).end()
    try {
      const body = await readFile(file)
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body)
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found")
    }
  })
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await startServer()
  console.log(`http://127.0.0.1:${server.address().port}`)
}
