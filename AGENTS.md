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

Open a PR when someone else must review it before it goes live, or for a risky change
(data migration, auth, push notifications, a release build). Batch all of the repo's finished
issue fixes for the day into that PR.

### Batch PRs and the Greptile budget

Greptile gives 100 reviews a month, and one PR costs one review. Never open one PR per issue;
one batch PR covers the repo's finished issue fixes from today or the current work block.

1. Work each issue on its own branch from `origin/main`. Run its own checks and local review,
   then commit with `Refs #N` or `Fixes #N`.
2. When the batch is ready, merge the finished issue branches into one branch from fresh
   `origin/main` named `batch/<YYYY-MM-DD>` (add `-2`, `-3` if today's already merged). Run the
   repo's full checks on the merged tree and resolve conflicts there.
3. Open ONE PR for the batch: the title summarizes the batch, and the body lists one `Fixes #N`
   line per issue plus a one-line summary of each. If the repo already has an open batch PR,
   push the new commits to its branch and update its body instead of opening another PR. Do
   not hold the batch for unfinished or failing work.
4. Rely on the PR's automatic initial Greptile review only. Fix its findings locally and push.
   Never comment `@greptileai` or use the retrigger link. A second Greptile review is allowed
   only when the first score is 2/5 or lower, once, after all findings are fixed and local
   checks pass; never a third.
5. After the batch PR opens, `track move <repo> <num> Review` for each issue in it; after merge,
   `track done <repo> <num> "<PR, checks, review>"` for each. Delete the batch and issue
   branches.
6. Outage or security hotfixes skip batching and land immediately.

### Tracked work

1. Before you start, look for existing work: `track list`, `gh issue list` AND `gh pr list`
   in the repo (a PR is a task too; people often open a PR without an issue). Read the latest
   comments of the parent issue. Open a new issue only when neither exists, then `track add`.
   If the item is `In progress` or is in an open PR (including a batch PR), someone else has it:
   stop and say so.
2. Claim it: `track claim <repo> <num> "<agent> in <thread link>"`. This sets `In progress`,
   assigns it and comments.
3. A new problem found during the work gets its own issue (`gh issue create` + `track add`),
   not a fix folded into the current task.
4. Commits say `Refs #N` or `Fixes #N`; the batch PR body lists one `Fixes #N` line per issue.
5. A batch PR waiting for review: `track move <repo> <num> Review` for each issue in it. After
   the batch PR merges: `track done <repo> <num> "<PR, tests, review>"` for each issue.
   Blocked: `track block <repo> <num> <by-repo> <by-num>`, or `track move ... Blocked` plus a
   comment that names the person.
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
reply as a Markdown image with the absolute path (T3 plays it inline), one line on what it shows. Add the branch preview link too (`https://<branch>.athens-transit-map.pages.dev`, preview.yml).
Merge to `main` only after Harold's OK. Fixes and small UI tweaks need no film and go straight to `main`
as above.
