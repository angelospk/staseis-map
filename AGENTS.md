# Agent rules

## Package manager

Use `bun` for every command in this repo (`bun run test`, `bun run check`, `bun run build`, `bun run e2e`, `bun run e2e:video`, `bunx …`), never `npm` or `npx`.

## Quality of service

Before you show service quality (line, vehicle or segment colours; headways, OTP, frequency), read
`docs/QUALITY.md` in the backend repo (https://github.com/angelospk/staseis-rt/blob/main/docs/QUALITY.md,
locally `~/athens-transit-rt/docs/QUALITY.md` (the folder keeps its old name)). It holds the agreed design and the status per city.
Update it when the display changes.

## Web ↔ app parity

The app (`angelospk/athens-transit-app`) and the web (`angelospk/staseis-map`, this
repo, local `~/athens-transit-map`) are two clients of the same backend and must stay
in parity. When a change affects what users see or do (UI flow, copy, shared data
tables such as `assets/accents.json`, search, routing, alerts, favourites, city
support) or fixes a bug in one client, check the other client in the same task and
port the change there too. Do not call the work done until both clients are checked.
If the port cannot be done in the same task, open an issue in the other repo labeled
`web-parity` (app missing a web change) or `app-parity` (web missing an app change)
and add it to the board with `track add`.

## Task board

All work on Staseis (backend `staseis-rt`, app `athens-transit-app`, web
`staseis-map`) is tracked on one GitHub board:
https://github.com/users/angelospk/projects/3. Issues live in the repo they change. Use
`track` (`~/.local/bin/track` on the mini PC) or `gh` directly. Repo keys: `rt`, `app`, `web`.

### When work needs an issue or a PR

Backend (`athens-transit-rt`): every change goes through an issue and a PR; issue fixes join
the repo's batch PR below, never one PR per issue. It is the data source for the app and the
web. A merge to `main` runs CI; `promote.yml` publishes the current `main` image around 03:00
Athens time. Ask Harold before a merge. Raise the load on OASA in small steps only.

App and web (`athens-transit-app`, `staseis-map`): small fixes, UI tweaks and iterations go
straight to `main` after the tests, the typecheck and the build pass, with no issue, PR or
board item. In the web, a push to `main` deploys `staseis.gr`. Issue-driven work and changes
that need review use the repo's batch PR below, never one PR per issue. Open an issue only
when:

- the work will not be finished in this session (a bug or an idea to keep);
- a person must act (a deploy, a test on a phone, a decision);
- it depends on, or blocks, work in another repo;
- it is large enough that two agents could collide on it (several sessions).

Open a PR for issue fixes, when someone else must review it before it goes live, or for a risky
change (data migration, auth, push notifications, a release build); batch the repo's finished
issue fixes for the work block into that PR, never one PR per issue.

### Batch PRs and the Greptile budget

Use one batch PR per repo and work block. Never open one PR per issue. Tiny, unissue'd app and
web tweaks may go straight to `main`; issue-driven work uses the batch, even when the first
batch has one issue.

1. Work each issue on its own branch from fresh `origin/main`. Run its targeted checks,
   relevant E2E tests and local review, then commit with `Refs #N` or `Fixes #N`.
2. Before assembling, fetch `origin` and check open PRs and remote `batch/<YYYY-MM-DD>` branches.
   Reuse an open batch branch/PR; never create a second batch PR for the same repo and work
   block. The first push claims the batch branch. Never force-push, rebase or squash a shared
   batch branch; if a push is rejected, merge the remote branch and push again. Merge finished
   issue branches with `git merge --no-ff <issue-branch>` and resolve conflicts on the batch.
3. The batch is ready when every included issue passed its targeted checks and local review,
   conflicts are resolved, parity work is checked or linked, and the repo's full checks pass on
   the final batch tree. Do not wait for a second issue to open a ready one-issue batch.
4. Open ONE PR for the batch: the title summarizes it; the body has one line per issue
   `Fixes #N — short summary`, plus verification, review status and final batch SHA. Move
   included issues to `Review` with `track move` only when the PR is ready and checks pass.
   Run `track done` for each issue after merge and any required deployment evidence. Delete
   merged issue and batch branches.
5. Greptile runs only by reservation. Check the source branch has the manual-only
   Base configuration before opening. Check for automatic reviews first.
   For a ready, substantive batch with green checks and no review, run
   `~/.local/bin/greptile-budget reserve web <PR-number> <full-head-SHA>`.
   Only exit 0 with a fresh `RESERVED` allows one immediate request on the same
   head. For a single retry after fixes and green checks on a new head, append
   `--retry-score <0|1|2>` using the verified initial score. Never reuse a grant.
   If denied or unavailable, use Astra and Gemini Helium instead.
   Report the SHA actually reviewed and address all findings.
6. If an issue fails before merge, fix it on the batch branch or drop its changes with a revert
   commit there and leave the issue `In progress` or `Blocked`; if it fails after merge, open a
   follow-up issue and revert only that issue in a new batch PR.
7. Outage or security hotfixes skip batching and land immediately.

### Tracked work

1. Before you start, look for existing work: `track list`, `gh issue list` AND `gh pr list`
   in the repo (a PR is a task too; people often open a PR without an issue). Read the latest
   comments of the parent issue. Open a new issue only when neither exists, then `track add`.
   If this item is `In progress` or is already in a PR (including a batch PR), someone else has
   it: stop and say so. A different issue may join an open batch PR.
2. Claim it: `track claim <repo> <num> "<agent> in <thread link>"`. This sets `In progress`,
   assigns it and comments.
3. A new problem found during the work gets its own issue (`gh issue create` + `track add`),
   not a fix folded into the current task.
4. Commits say `Refs #N` or `Fixes #N`; the batch PR body lists one `Fixes #N` line per issue.
5. When a ready batch PR opens: `track move <repo> <num> Review` for each issue in it. After
   merge and required deployment evidence: `track done <repo> <num> "<PR, tests, review>"` for
   each issue. Blocked: `track block <repo> <num> <by-repo> <by-num>`, or `track move ...
   Blocked` plus a comment that names the person.
6. Work for a person (deploy, test on a phone, a decision) gets the `human` label and an
   assignee: `angelospk` (Harold — app, web, backend and hosting),
   `imertz` (Yiannis, contributor).
7. Scheduled jobs and new threads put the issue number in their brief.
8. Classify every new issue on the board: `track add <repo> <num> [status] [priority]
   [estimate_h]` sets Status, Priority and Estimate (Area comes from the repo). Do not leave
   open items without Priority and Estimate; mark work ready to pick as `Ready`.
9. Keep Status honest: `In progress` when claimed, `Blocked` with the dependency
   (`track block`), `Review` when a batch PR waits, `Done` with evidence (`track done`).
   Comment on the issue for scope changes, blockers, or decisions needed from a person.
10. Groom the backlog: before claiming a parity issue, verify its premise still holds on
    `origin/main`; close obsolete issues with one-line evidence instead of leaving them in
    `Backlog`. Do not create duplicate issues or PRs. Pick unowned `Ready`/`Backlog` work in
    Priority order.
11. A parity-check-only scheduled thread updates the board and issues only; it does not edit
    code.

## Deploy windows

Restart the bot (`oasa-bus-bot`) around 03:00 Athens time (Europe/Athens), when traffic is lowest.
Do not deploy a bot change in the daytime. Web static deploys need no window. Fix an outage or a
security problem immediately, whatever the time.

## Releases («Τι νέο»)

The ⓘ sheet shows the web's GitHub Releases as «Τι νέο». After a push that users will notice (a
new feature, a visible fix), bump `version` in `package.json` and publish a release whose tag is
that version: title and 2-5 bullets in plain Greek for users, not commit text
(`gh release create v<version> --target <full sha> --title "…" --notes-file …`). UI tweaks and
internal changes need no release; they go into the next one.


## End-to-end tests (`bun run e2e`)

The agent tests what a user does, not Harold. `tests/e2e/*.spec.ts` run the production build in
Chromium at phone size (Playwright), with the backend replayed from `tests/e2e/recorded/<name>.json`
and the page clock set to the recording time (`tests/e2e/net.ts`). CI runs them before every
deploy; a failure stops the deploy.

- A change to the UI or to what the site does adds or extends a scenario, then `bun run e2e`
  passes before the work is done. Check that the new test fails without the change.
- Stage a case on top of a recording: `net.answer` (a JSON answer, e.g. 503 `warming_up`),
  `net.edit` (change a recorded answer, e.g. `trip_guess: false`), `net.fail` (no network).
- A scenario that needs new answers gets its own recording: `E2E_RECORD=1 bunx playwright test
  -g "<test>"` after `bun run build` (one test per recording name; the last test to record a name
  wins). Check that `net.missing` is empty. Never record a URL that carries a token.
- Ask Harold for a phone test only for what a browser cannot show: push, the installed PWA,
  real GPS on the move.

### Films of new features

Harold decides on a new feature from a short film of it, not from a phone test. A new feature users will
see (a new screen, card, flow or control) goes on a branch `feat/<name>` or the day's batch branch, with its E2E scenario. Film
the scenario (`bun run e2e:video -- -g "<test title>"` → `e2e-video/<test>.mp4`) and look at frames of it yourself before you show it
(`ffmpeg -ss <s> -i <mp4> -frames:v 1 <png>`). Then show it in the
reply as a Markdown image with the absolute path (T3 plays it inline), one line on what it shows. Add the branch preview link too (`https://<branch>.athens-transit-map.pages.dev`, preview.yml). Before asking Harold's OK, verify the preview comment SHA matches the batch PR head and use synthetic data. Merge to `main` only after Harold's OK. Fixes and small UI tweaks need no film and go straight to `main`
as above.

## Stitch loop feedback

Google Stitch Loop reads this file and PR feedback. Treat reviewer comments on Stitch PRs as durable rules for this repo (Stitch's own cross-loop memory is periodic and not guaranteed; this file is the reliable record).

- Do not re-propose a change that a PR comment already rejected. Do not add refactors or ornaments that do not help riders or fit the existing web/design system.
- **Map credits/attribution**: never hide or remove the MapLibre attribution control (`.maplibregl-ctrl-bottom-right`), even behind open sheets; credits must stay visible/reachable above any mobile sheet, including its fully expanded state (reserve the top strip; rejected on #195, full-sheet case caught in review).
- **Feed line badge text colour**: keep a feed's `text_color` when its contrast against the line colour is at least 4.5:1; fall back to pure black or white only when it fails.


- **Bot concurrency & persistence**: every bot state mutation, including Telegram `stop:` / `all` cancellations in `onCallback`, must run through the `mutate()` queue. JSON persistence must snapshot synchronously at `save()` call time, and graceful shutdown must await active broadcast ticks and queue flushes before draining and exiting.
- **Push broadcasts**: revalidate that a queued subscription is still active immediately before each APNs send. A completed DELETE must never receive a late notification; if a concurrent POST rotated the device token/env before send, release the reservation so the new target still gets the notice.
- **Shared request cancellation**: never attach one caller's `AbortSignal` to a shared/deduped in-flight cache request; signal-bearing callers must use a private fetch while non-signal callers keep the shared cache.
