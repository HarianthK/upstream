// Asks GitHub's search for a user's pull requests and issues outside their own repositories,
// then groups the pull requests by project. See DOCS.md for what the search can and cannot say.
const form = document.getElementById("form")
const userBox = document.getElementById("user")
const tokenBox = document.getElementById("token")
const go = document.getElementById("go")
const status = document.getElementById("status")
const totals = document.getElementById("totals")
const list = document.getElementById("list")
const copy = document.getElementById("copy")
// The last result as markdown, kept for the copy button.
let ledger = ""
// A total that can be clicked narrows the list to its pull requests; null shows them all.
const FILTERS = { merged: (p) => p.state === "merged", open: (p) => p.state === "open", stale: (p) => p.stale, "your turn": (p) => p.turn, closed: (p) => p.state === "closed" }
let only = null
// Said after the status line when GitHub's thousand-result cap hid some of the pull requests.
let cut = ""
// The address carries the narrowing too, so ?user=X&only=stale is a view to bookmark.
const address = (user) => "?" + new URLSearchParams(only ? { user, only } : { user })

const API = "https://api.github.com/search/issues"
const PAGE = 100
const DAY = 86400000
// An open pull request nobody has moved for this long is marked stale.
const STALE_DAYS = 14

function say(text, bad = false) {
  status.textContent = text
  status.classList.toggle("bad", bad)
}

async function page(user, n, token, type) {
  const q = `author:${user} type:${type} -user:${user}`
  const url = `${API}?q=${encodeURIComponent(q)}&sort=created&order=desc&per_page=${PAGE}&page=${n}`
  const headers = { Accept: "application/vnd.github+json" }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(url, { headers })
  if (res.status === 401) throw new Error("GitHub turned the token down. It may be mistyped, expired or revoked; check the one in the box below.")
  // A 403 is a rate limit only when GitHub says so; otherwise waiting would not help.
  if (res.status === 429 || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after")))) {
    const reset = Number(res.headers.get("x-ratelimit-reset") || 0) * 1000
    const wait = reset ? `about ${plural(Math.max(1, Math.round((reset - Date.now()) / 60000)), "minute")}` : "a few minutes"
    throw new Error(`GitHub is asking this browser to wait ${wait}. A token in the box below lifts the limit.`)
  }
  if (res.status === 403) throw new Error("GitHub refused the search (403). A token for an organisation with single sign-on has to be authorised for it first.")
  if (res.status === 422) throw new Error(`GitHub does not know a user called ${user}.`)
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`)
  return res.json()
}

// The search stops at a thousand results; nobody sends more upstream than that.
async function fetchAll(user, token, type = "pr") {
  const items = []
  for (let n = 1; n <= 10; n++) {
    const data = await page(user, n, token, type)
    items.push(...data.items)
    items.total = data.total_count
    say(`${items.length} of ${data.total_count} ${type === "pr" ? "pull requests" : "issues"} read`)
    if (items.length >= data.total_count || data.items.length < PAGE) break
  }
  items.total = Math.max(items.length, items.total ?? 0)
  return items
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`
// The reader's own calendar day; toISOString's is UTC's, a day ahead on an American evening.
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

function describe(pr) {
  const repo = pr.repository_url.replace("https://api.github.com/repos/", "")
  const sent = new Date(pr.created_at)
  const merged = pr.pull_request?.merged_at ? new Date(pr.pull_request.merged_at) : null
  const closed = pr.closed_at ? new Date(pr.closed_at) : null
  const state = merged ? "merged" : pr.state === "open" ? "open" : "closed"
  const days = (a, b) => Math.max(0, Math.round((b - a) / DAY))
  let note
  if (merged) note = days(sent, merged) === 0 ? "merged the same day" : `merged after ${plural(days(sent, merged), "day")}`
  else if (closed) note = `closed without merging after ${plural(days(sent, closed), "day")}`
  else note = `open for ${plural(days(sent, Date.now()), "day")}, ${plural(pr.comments, "comment")}`
  if (pr.draft) note = `draft, ${note}`
  // Without a token the only clock is the last activity of any kind, the author's own included.
  const quiet = state === "open" ? days(new Date(pr.updated_at), Date.now()) : 0
  return { repo, owner: repo.split("/")[0], title: pr.title, url: pr.html_url, sent, merged, closed, state, note, number: pr.number, quiet, stale: quiet >= STALE_DAYS }
}

// An issue is fixed or turned down only as far as GitHub's close reason says.
function describeIssue(issue) {
  const repo = issue.repository_url.replace("https://api.github.com/repos/", "")
  const sent = new Date(issue.created_at), closed = issue.closed_at ? new Date(issue.closed_at) : null
  const days = (a, b) => Math.max(0, Math.round((b - a) / DAY))
  const comments = plural(issue.comments, "comment")
  let note
  if (!closed) note = `open for ${plural(days(sent, Date.now()), "day")}, ${comments}`
  else if (issue.state_reason === "not_planned") note = `closed as not planned after ${plural(days(sent, closed), "day")}, ${comments}`
  else if (issue.state_reason === "duplicate") note = `closed as a duplicate after ${plural(days(sent, closed), "day")}`
  else note = `closed as completed after ${plural(days(sent, closed), "day")}, ${comments}`
  return { repo, title: issue.title, url: issue.html_url, number: issue.number, sent, state: closed ? "closed" : "open", note }
}

// With a token the budget allows two requests per pull request: its size and
// who merged it, and whether anyone other than the author has written on it.
async function enrich(prs, token, user) {
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` }
  // A dropped connection throws rather than answering; it is a failed read like any other, not the end of the pass.
  const get = async (path) => { try { const r = await fetch(`https://api.github.com/${path}`, { headers }); return r.ok ? await r.json() : null } catch { return null } }
  let done = 0
  const queue = [...prs]
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      // Review points usually arrive as comments on lines of code, which the issue thread does not include.
      const [pull, thread, reviews, inline, commits] = await Promise.all([
        get(`repos/${p.repo}/pulls/${p.number}`),
        get(`repos/${p.repo}/issues/${p.number}/comments?per_page=100`),
        get(`repos/${p.repo}/pulls/${p.number}/reviews?per_page=100`),
        get(`repos/${p.repo}/pulls/${p.number}/comments?per_page=100`),
        get(`repos/${p.repo}/pulls/${p.number}/commits?per_page=100`),
      ])
      if (pull) { p.size = `+${pull.additions} -${pull.deletions}`; p.mergedBy = pull.merged_by?.login ?? null }
      // A refused request (a rate limit, say) is not an empty thread, so nothing is said about replies.
      const comments = thread && inline && [...thread, ...inline]
      if (!comments || !reviews) { p.unread = true; say(`${++done} of ${plural(prs.length, "pull request")} read in detail`); continue }
      // Bots do not count as a reply; the CLA one has a plain user account, so it is named.
      const isBot = (c) => c.user?.type === "Bot" || /\[bot\]$|^CLAassistant$/i.test(c.user?.login ?? "")
      // GitHub logins ignore case, so "harianthk" typed in the box is still the author HarianthK.
      const isAuthor = (c) => c.user.login.toLowerCase() === user.toLowerCase()
      const others = [...(comments || []), ...(reviews || [])].filter((c) => !isBot(c) && c.user?.login && !isAuthor(c))
      const voices = others.map((c) => c.user.login)
      p.answered = voices.length > 0
      p.voices = [...new Set(voices)]
      // With the comments in hand, stale means nobody but the author has written for a while:
      // an author's own nudge resets the activity date but is not an answer.
      if (p.state === "open") {
        const at = (c) => Date.parse(c.created_at ?? c.submitted_at)
        const last = Math.max(p.sent.getTime(), ...others.map(at))
        p.waiting = Math.max(0, Math.round((Date.now() - last) / DAY))
        // Your turn: somebody else wrote after the author last did. Then the wait is on the
        // author, so it is not stale, however long ago that was.
        // A pushed fix answers a review as well as a comment does; a maintainer's own commit does not.
        const pushed = (commits || []).filter((c) => c.author?.login && isAuthor({ user: c.author })).map((c) => Date.parse(c.commit.committer.date))
        const mine = Math.max(p.sent.getTime(), ...pushed, ...[...comments, ...reviews].filter((c) => c.user?.login && isAuthor(c)).map(at))
        const newest = others.reduce((a, c) => (!a || at(c) > at(a) ? c : a), null)
        p.turn = newest && at(newest) > mine ? newest.user.login : null
        p.stale = !p.turn && p.waiting >= STALE_DAYS
      }
      say(`${++done} of ${plural(prs.length, "pull request")} read in detail`)
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
}

function fullNote(p) {
  const bits = [p.note]
  if (p.size) bits.push(p.size)
  if (p.mergedBy) bits.push(`by ${p.mergedBy}`)
  else if (p.answered) bits.push(`${p.voices.slice(0, 2).join(" and ")} replied`)
  else if (p.answered === false && p.state === "open") bits.push("no reply yet")
  else if (p.unread) bits.push("replies could not be read")
  if (p.turn) bits.push(`your turn: ${p.turn} wrote ${p.waiting === 0 ? "today" : p.waiting === 1 ? "yesterday" : `${plural(p.waiting, "day")} ago`}`)
  if (p.stale && p.waiting !== undefined) bits.push(`stale: nobody else has written in ${plural(p.waiting, "day")}`)
  else if (p.stale) bits.push(`stale: quiet for ${plural(p.quiet, "day")}`)
  return bits.join(", ")
}

// The page as the markdown ledger it replaced: one table per project, then the issues.
function markdown(user, prs, issues) {
  const cell = (s) => s.replace(/\|/g, "\\|")
  const day = localDay
  const merged = prs.filter((p) => p.state === "merged").length
  const repos = [...new Set(prs.map((p) => p.repo))]
  const lines = [`# Upstream: ${user}`, "", `${plural(prs.length, "pull request")} sent to ${plural(repos.length, "project")}, ${merged} merged, as of ${day(new Date())}.`]
  const table = (head, what, rows) => ["", head, `| Sent | State | ${what} | Note |`, "| --- | --- | --- | --- |", ...rows]
  for (const repo of repos) {
    const items = prs.filter((p) => p.repo === repo)
    lines.push(...table(`## ${repo}`, "Pull request", items.map((p) => `| ${day(p.sent)} | ${p.state} | [#${p.number} ${cell(p.title)}](${p.url}) | ${cell(fullNote(p))} |`)))
  }
  if (issues.length) lines.push(...table("## Issues opened", "Issue", issues.map((i) => `| ${day(i.sent)} | ${i.state} | [${i.repo}#${i.number} ${cell(i.title)}](${i.url}) | ${cell(i.note)} |`)))
  return lines.join("\n") + "\n"
}

function median(values) {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v
    else if (k === "text") node.textContent = v
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v)
    else node.setAttribute(k, v)
  }
  node.append(...children)
  return node
}

function render(user, prs, issues) {
  // A narrowing none of the list fits yet, your turn before the token pass say, shows them all.
  const active = only && prs.some(FILTERS[only]) ? only : null
  const byRepo = new Map()
  for (const pr of prs) {
    if (!byRepo.has(pr.repo)) byRepo.set(pr.repo, [])
    byRepo.get(pr.repo).push(pr)
  }
  const mergedDays = prs.filter((p) => p.merged).map((p) => (p.merged - p.sent) / DAY)
  const count = (state) => prs.filter((p) => p.state === state).length
  const cards = [
    [prs.length, "sent"],
    [count("merged"), "merged"],
    [count("open"), "open"],
    [prs.filter((p) => p.stale).length, "stale"],
    ...(prs.some((p) => p.turn) ? [[prs.filter((p) => p.turn).length, "your turn"]] : []),
    [count("closed"), "closed"],
    [byRepo.size, byRepo.size === 1 ? "project" : "projects"],
    [new Set(prs.map((p) => p.owner)).size, "maintainers"],
  ]
  const med = median(mergedDays)
  if (med !== null) cards.push([med < 1 ? "same day" : `${Math.round(med)}d`, "median merge"])
  if (prs.some((p) => p.answered !== undefined)) cards.push([prs.filter((p) => p.answered || p.mergedBy).length, "answered"])
  totals.replaceChildren(...cards.map(([n, label]) => FILTERS[label] && n
    ? el("button", { type: "button", class: active === label ? "on" : "", "aria-pressed": String(active === label), title: active === label ? "Show them all" : `Show only the ${label} ones`, onclick: () => { only = active === label ? null : label; history.replaceState(null, "", address(user)); render(user, prs, issues) } }, el("b", { text: String(n) }), el("small", { text: label }))
    : el("div", {}, el("b", { text: String(n) }), el("small", { text: label }))))
  totals.hidden = false

  // Projects in the order of their newest pull request, and each project's list newest first.
  const repos = [...byRepo.entries()].sort((a, b) => b[1][0].sent - a[1][0].sent)
    .map(([repo, items]) => [repo, items, active ? items.filter(FILTERS[active]) : items]).filter(([, , shown]) => shown.length)
  list.replaceChildren(...repos.map(([repo, items, shown]) => {
    const merged = items.filter((p) => p.state === "merged").length
    const summary = `${items.length} sent, ${merged} merged`
    const head = el("h2", {}, el("a", { href: `https://github.com/${repo}`, target: "_blank", rel: "noopener", text: repo }), el("small", { text: summary }))
    const rows = shown.map((p) => el("div", { class: p.turn ? "pr turn" : p.stale ? "pr stale" : "pr" },
      el("span", { class: `state ${p.state}`, text: p.state }),
      el("a", { class: "title", href: p.url, target: "_blank", rel: "noopener", text: `#${p.number} ${p.title}` }),
      el("span", { class: "when", text: localDay(p.sent) }),
      el("span", { class: "note", text: fullNote(p) }),
    ))
    return el("section", { class: "repo" }, head, ...rows)
  }))
  if (issues.length && !active) {
    const open = issues.filter((i) => i.state === "open").length
    const head = el("h2", {}, el("span", { text: "Issues opened" }), el("small", { text: `${issues.length} opened, ${open} open` }))
    const rows = issues.map((i) => el("div", { class: "pr issue" },
      el("span", { class: `state ${i.state}`, text: i.state }),
      el("a", { class: "title", href: i.url, target: "_blank", rel: "noopener", text: `${i.repo}#${i.number} ${i.title}` }),
      el("span", { class: "when", text: localDay(i.sent) }),
      el("span", { class: "note", text: i.note }),
    ))
    list.append(el("section", { class: "repo issues" }, head, ...rows))
  }
  ledger = markdown(user, prs, issues)
  copy.hidden = !prs.length && !issues.length
  const opened = issues.length ? ` and opened ${plural(issues.length, "issue")}` : ""
  say(prs.length ? `${user} has sent ${plural(prs.length, "pull request")} to ${plural(byRepo.size, "project")} they do not own${opened}.${cut}` : `${user} has not sent any pull requests to other people's projects${opened}.`)
}

async function lookup(user, narrow = null) {
  user = user.trim().replace(/^@/, "")
  if (!user) return
  go.disabled = true
  only = FILTERS[narrow] ? narrow : null
  totals.hidden = true
  copy.hidden = true
  list.replaceChildren()
  say("asking GitHub")
  try {
    const token = tokenBox.value.trim()
    const found = await fetchAll(user, token)
    cut = found.total > found.length ? ` GitHub only returns the newest ${found.length} of ${found.total}, so older ones are missing.` : ""
    const prs = found.map(describe)
    const issueList = await fetchAll(user, token, "issue")
    if (issueList.total > issueList.length) cut += ` GitHub only returns the newest ${issueList.length} of ${issueList.total} issues, so older ones are missing.`
    const issues = issueList.map(describeIssue)
    render(user, prs, issues)
    history.replaceState(null, "", address(user))
    document.title = `Upstream: ${user}`
    if (token && prs.length) {
      const summary = status.textContent
      await enrich(prs, token, user)
      render(user, prs, issues)
      say(summary)
    }
  } catch (err) {
    say(err.message, true)
  } finally {
    go.disabled = false
  }
}

// Copied when the browser allows it, otherwise saved as a file.
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(ledger)
    copy.textContent = "Copied"
  } catch {
    const a = el("a", { href: URL.createObjectURL(new Blob([ledger], { type: "text/markdown" })), download: "upstream.md" })
    a.click()
    copy.textContent = "Saved upstream.md"
  }
  setTimeout(() => { copy.textContent = "Copy as Markdown" }, 2000)
})

form.addEventListener("submit", (event) => {
  event.preventDefault()
  lookup(userBox.value)
})

const params = new URLSearchParams(location.search), asked = params.get("user")
if (asked) {
  userBox.value = asked
  lookup(asked, params.get("only"))
}
