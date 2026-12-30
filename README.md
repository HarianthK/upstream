# Upstream

Every pull request a GitHub user has sent to somebody else's project, and what
became of it. Type a username and you get the list grouped by project, with
each one marked merged, open or closed, how long it took, and the totals at
the top: sent, merged, open, closed, how many projects and maintainers, and
the median time to a merge.

Live at [upstream-prs.vercel.app](https://upstream-prs.vercel.app). The address
bar carries the username, so `?user=HarianthK` is a link you can send.

## Why

GitHub's own profile counts contributions, but it counts everything: commits
to your own repositories, issues, comments. It does not answer the question
that matters when you are trying to work on other people's projects: which
of my pull requests did a maintainer actually take? I kept that record by hand
in a markdown file for a week and wanted it as a page anybody could open.

## How it works

One request type, GitHub's issue search, asked from your browser:

    author:USER type:pr -user:USER

That is every pull request written by the user in a repository the user does
not own. The search says when each was sent, whether it is open, and when it
was merged or closed, which is all the page needs. Nothing is stored anywhere;
there is no server of mine in between.

Two limits come with that. GitHub allows ten unsigned searches a minute and
stops any search at a thousand results, so a very busy account is cut off at
its newest thousand, and the status line says so when that happens, for the pull requests and for the issues. A fine-grained token with no permissions at all lifts the
rate limit; the box for it is on the page, and the token is only ever sent to
`api.github.com`.

## With a token

Without a token the page uses only the search, because anything more is a
request per pull request and the unsigned budget is sixty an hour. With a
token in the box it does a second pass, five requests per pull request, and
each row gains its size, who merged it, or who has replied (people only;
bots and the CLA assistant do not count), with "no reply yet" on the open
ones nobody has touched. The totals gain an "answered" count: pull requests
a person other than the author has written on or merged. The list is shown
from the search first and updated when the pass finishes.

An open pull request where somebody else wrote after the author last did is
marked "your turn", with who it was and when, and counted at the top. That is
the one that needs you: a maintainer asking a question or a reviewer asking for
a change. It is never also marked stale, since the wait is on you, not them.
Comments left on lines of code count as replies, and a commit you push after
them counts as your answer, so a review you fixed without writing back is not
left marked as your turn.

## Stale

An open pull request that nobody has moved for two weeks is marked stale, in
amber, and counted in the totals. Without a token the clock is GitHub's last
activity date, which an author's own comment resets, so a nudge makes a pull
request look fresh. With a token the clock is the last time anyone other than
the author wrote on it, which is the question that matters: is it waiting on
them?

## Narrowing the list

The merged, open, stale, your-turn and closed totals can be clicked: the list
then shows only those pull requests, and a second click shows them all again.
"Your turn" is the useful one, the pull requests waiting on you, without
scrolling past every merged one to find them. The address keeps the choice,
`?user=HarianthK&only=stale`, so a narrowed view can be bookmarked or sent.

## Issues

Under the projects, the issues the user has opened in repositories they do not
own, from a second search of the same kind, `type:issue` instead of `type:pr`.
Each says whether it is still open or how it was closed, as completed, as not
planned or as a duplicate, and after how many days. Many projects want an issue
before a pull request, so the issue is half of the record.

## As markdown

"Copy as Markdown", under the totals, puts the whole result on the clipboard as
the markdown file this page replaced: a line of totals with the date, then a
table per project with each pull request's date, state, link and the same note
the page shows, then the issues. Paste it into a repository and the record is
kept with no page needed. Where the browser will not allow the clipboard, it
saves `upstream.md` instead.

## What it does not know

The comment count in the search includes the author's own comments, which is
why the token pass reads who actually replied. Pull requests to repositories inside an
organisation the user belongs to still count as upstream, since the search
only excludes repositories the user owns outright.

## Running it

Static files, no build. Open `index.html` from any local web server; the
GitHub API refuses `file://` pages.

    npx serve .

`node scripts/check.mjs <user>` renders the page in headless Chrome and prints
what it showed; with `UPSTREAM_TOKEN` set it exercises the detail pass too.
`--fixture` answers from `scripts/fixtures/api.js` instead of GitHub, and
`--expect` and `--reject` make it fail unless a row does, or does not, say
something, `--markdown LINE` fails unless the copied markdown has that exact
line (`{d:N}` stands for the date N days ago), so the detail pass can be checked without a token or a network.
`--only LABEL` clicks that total and fails unless the list shows exactly those
pull requests, and all of them again after a second click, with the address
following. `--start-only LABEL`, with `--fixture`, opens the page at
`?only=LABEL` and fails unless it comes up already narrowed.
`node scripts/deploy.mjs` deploys to Vercel and then checks that the live site
is serving exactly the files in this folder.

## Notes

See [DOCS.md](DOCS.md) for the reasoning behind the choices above.

## Clicking a total

With twenty pull requests across a dozen projects, the two marked "your turn" are somewhere in the scroll. The totals that name a kind of pull request (merged, open, stale, your turn, closed) are now buttons. One click keeps only those rows, drops the projects left with none, and hides the issues, which are not pull requests. A second click, or a new lookup, shows everything again. The totals themselves and the markdown copy always cover the whole record, so narrowing the view never changes what is counted or copied.

A total of 0 stays plain text, since clicking it could only empty the page. The pressed button says so with `aria-pressed`, and its title says what the next click does. `el` gained one branch so an `on...` attribute becomes a listener; before, it would have been written into the markup as text.

`scripts/check.mjs --fixture --only "your turn"` clicks the total, checks that the rows shown are exactly that many and all of that kind, with no issues section and that one button pressed, then clicks again and checks that every pull request is back. The old page fails it with no button to click, and a page that marks the button pressed but does not filter fails on the count.
