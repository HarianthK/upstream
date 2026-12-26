// Serves the folder, opens the page in headless Chrome for a user, prints what it rendered.
// Run: node scripts/check.mjs <username>   (UPSTREAM_TOKEN=... also exercises the detail pass)
// --fixture answers from scripts/fixtures/api.js instead of GitHub; --expect / --reject TEXT
// (repeatable) fail the check unless some pull request's note does, or does not, contain TEXT.
// --search-status N[:REMAINING] makes the fixture's search answer N; --status TEXT must then be shown.
// --search-total N makes the fixture search claim N results, more than it returns, as GitHub does past a thousand.
// --only LABEL clicks that total: the list must show just those pull requests, and all again on a second click.
// --start-only LABEL, with --fixture, opens ?user=USER&only=LABEL and expects the list already narrowed.
import { spawn } from "node:child_process"
import http from "node:http"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const server = http.createServer((req, res) => {
  const file = req.url.split("?")[0] === "/" ? "/index.html" : req.url.split("?")[0]
  try { res.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : "text/html"); res.end(readFileSync(ROOT + file)) }
  catch { res.statusCode = 404; res.end() }
}).listen(4177)
const CHROME = process.env.CHROME || "C:/Users/HARIANTH/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe"
const args = process.argv.slice(2)
const flagged = (flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))
const fixtureMode = args.includes("--fixture")
const user = args.find((a, i) => !a.startsWith("--") && !["--expect", "--reject", "--markdown", "--search-status", "--search-total", "--status", "--only", "--start-only"].includes(args[i - 1])) || "HarianthK"
const token = fixtureMode ? "fixture" : process.env.UPSTREAM_TOKEN
const chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9333", token ? "http://localhost:4177/" : `http://localhost:4177/?user=${user}`], { stdio: "ignore" })
await new Promise((r) => setTimeout(r, 1500))
const targets = await (await fetch("http://localhost:9333/json")).json()
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl)
let id = 0
const send = (method, params = {}) => new Promise((resolve) => { const me = ++id; const on = (e) => { const m = JSON.parse(e.data); if (m.id === me) { ws.removeEventListener("message", on); resolve(m.result) } }; ws.addEventListener("message", on); ws.send(JSON.stringify({ id: me, method, params })) })
await new Promise((r) => ws.addEventListener("open", r))
// The page's fetch is replaced with one that answers from the fixture, so nothing reaches GitHub.
function fakeFetch(data, refuse, total = 0) {
  window.fetch = async (url) => {
    const json = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body })
    const path = new URL(url).pathname
    if (refuse && path === "/search/issues") {
      const [code, remaining] = refuse.split(":")
      return { ok: false, status: Number(code), headers: { get: (h) => (h === "x-ratelimit-remaining" ? remaining ?? null : null) }, json: async () => ({}) }
    }
    const found = new URL(url).searchParams.get("q")?.includes("type:issue") ? data.issues : data.search
    if (path === "/search/issues") return json({ total_count: Math.max(total, found.length), items: found })
    const [, repo, kind, number, part] = path.match(/^\/repos\/([^/]+\/[^/]+)\/(pulls|issues)\/(\d+)(?:\/(\w+))?$/)
    const pr = data[`${repo}/${number}`]
    if (pr.fail === "network" && part) throw new TypeError("Failed to fetch")
    if (pr.fail && part) return { ok: false, status: 403, headers: { get: () => null }, json: async () => ({}) }
    if (part === "comments") return json(kind === "issues" ? pr.comments : pr.inline ?? [])
    return json(part === "reviews" ? [] : part === "commits" ? pr.commits ?? [] : pr.pull)
  }
}
await new Promise((r) => setTimeout(r, 800))
// A zone 12 hours off UTC, on the side where today's date differs from UTC's, so a UTC date shows.
const zone = new Date().getUTCHours() < 12 ? "Etc/GMT+12" : "Etc/GMT-12"
await send("Emulation.setTimezoneOverride", { timezoneId: zone })
if (fixtureMode) {
  const { fixture } = await import("./fixtures/api.js")
  const data = fixture((days) => new Date(Date.now() - days * 86400000).toISOString())
  await send("Runtime.evaluate", { expression: `(${fakeFetch})(${JSON.stringify(data)}, ${JSON.stringify(flagged("--search-status")[0] ?? null)}, ${Number(flagged("--search-total")[0] ?? 0)})` })
}
if (token) {
  await send("Runtime.evaluate", { expression: `document.getElementById("token").value = ${JSON.stringify(token)}; document.getElementById("user").value = ${JSON.stringify(user)}; document.getElementById("form").requestSubmit()` })
  await new Promise((r) => setTimeout(r, fixtureMode ? 2000 : 25000))
} else await new Promise((r) => setTimeout(r, 7000))
const r = await send("Runtime.evaluate", { expression: `JSON.stringify({ status: document.getElementById("status").textContent, totals: [...document.querySelectorAll("#totals > *")].map(d => d.textContent), repos: [...document.querySelectorAll(".repo h2")].map(h => h.textContent).slice(0, 6), first: document.querySelector(".pr")?.textContent,
  notes: [...document.querySelectorAll(".pr .note")].map(n => n.textContent), title: document.title })`, returnByValue: true })
const out = JSON.parse(r.result.value)
console.log(JSON.stringify({ ...out, notes: out.notes.slice(0, fixtureMode ? 10 : 6) }, null, 1))
const failed = [
  ...flagged("--expect").filter((t) => !out.notes.some((n) => n.includes(t))).map((t) => `no note contains "${t}"`),
  ...flagged("--reject").filter((t) => out.notes.some((n) => n.includes(t))).map((t) => `a note contains "${t}"`),
  ...flagged("--status").filter((t) => !out.status.includes(t)).map((t) => `the status line does not contain "${t}"`),
]
// --markdown LINE: the copied ledger must hold that line; {d:N} is the date N days ago, as in the fixture.
if (flagged("--markdown").length) {
  const c = await send("Runtime.evaluate", { expression: `new Promise((done) => { navigator.clipboard.writeText = async (t) => done(t); document.getElementById("copy").click() })`, awaitPromise: true, returnByValue: true })
  const md = c.result.value ?? ""
  console.log(md)
  const day = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: zone })
  for (const want of flagged("--markdown").map((t) => t.replace(/\{d:(\d+)\}/g, (_, n) => day(Number(n))))) {
    if (!md.split("\n").includes(want)) failed.push(`the markdown has no line "${want}"`)
  }
}
const read = `JSON.stringify({ rows: [...document.querySelectorAll(".pr:not(.issue)")].map(r => ({ state: r.querySelector(".state").textContent, cls: r.className })), issues: !!document.querySelector(".issues"), pressed: [...document.querySelectorAll("#totals button[aria-pressed=true] small")].map(s => s.textContent), only: new URLSearchParams(location.search).get("only") })`
for (const label of flagged("--only")) {
  const click = `[...document.querySelectorAll("#totals button")].find(b => b.querySelector("small").textContent === ${JSON.stringify(label)})?.click()`
  const total = Number(out.totals.find((t) => t.endsWith(label))?.replace(label, ""))
  await send("Runtime.evaluate", { expression: click })
  const on = JSON.parse((await send("Runtime.evaluate", { expression: read, returnByValue: true })).result.value)
  const fits = { merged: (r) => r.state === "merged", open: (r) => r.state === "open", closed: (r) => r.state === "closed", stale: (r) => r.cls.includes("stale"), "your turn": (r) => r.cls.includes("turn") }[label]
  console.log(JSON.stringify({ only: label, total, shown: on.rows.length, pressed: on.pressed }))
  if (!fits || on.rows.length !== total || !on.rows.every(fits) || on.issues || on.pressed.join() !== label) failed.push(`--only ${label}: ${on.rows.length} rows shown for a total of ${total}, pressed ${on.pressed}`)
  if (on.only !== label) failed.push(`--only ${label}: the address says only=${on.only}`)
  await send("Runtime.evaluate", { expression: click })
  const off = JSON.parse((await send("Runtime.evaluate", { expression: read, returnByValue: true })).result.value)
  const sent = Number(out.totals.find((t) => t.endsWith("sent")).replace("sent", ""))
  if (off.rows.length !== sent || off.pressed.length) failed.push(`--only ${label}, clicked again: ${off.rows.length} rows, not all ${sent}`)
  if (off.only !== null) failed.push(`--only ${label}, clicked again: the address still says only=${off.only}`)
}
// The fixture goes in before the page's own script this time, since the page looks itself up as it loads.
for (const label of flagged("--start-only")) {
  const { fixture } = await import("./fixtures/api.js")
  const data = fixture((days) => new Date(Date.now() - days * 86400000).toISOString())
  await send("Page.enable")
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${fakeFetch})(${JSON.stringify(data)}, null)` })
  await send("Page.navigate", { url: `http://localhost:4177/?user=${encodeURIComponent(user)}&only=${encodeURIComponent(label)}` })
  await new Promise((r) => setTimeout(r, 2500))
  const at = JSON.parse((await send("Runtime.evaluate", { expression: read, returnByValue: true })).result.value)
  const states = { merged: "merged", open: "open", closed: "closed" }
  console.log(JSON.stringify({ startOnly: label, shown: at.rows.length, pressed: at.pressed, only: at.only }))
  if (!at.rows.length || at.pressed.join() !== label || at.issues || !at.rows.every((r) => (states[label] ? r.state === states[label] : r.cls.includes(label)))) failed.push(`--start-only ${label}: ${at.rows.length} rows, pressed ${at.pressed}`)
}
for (const f of failed) console.error(`check: ${f}`)
chrome.kill(); server.close(); process.exit(failed.length ? 1 : 0)
