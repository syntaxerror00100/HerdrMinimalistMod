# Changes History Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The minimalist layout's Changes button opens our own Git history panel, adapted from Git Graph.

**Architecture:** `mods/my-changes/` splits into `git.js` (commands and parsing, `exec` passed in), `model.js` (what the table shows, pure), `lanes.js` (Git Graph's, unchanged) and `main.js` (the Herdr view). The first three import nothing from Herdr, so Node tests them against throwaway repositories.

**Tech Stack:** Herdr mod JavaScript (gpui-kit, Herdr 0.1.21), Git, Node 24 for tests (`node --test`, no packages).

**Spec:** `docs/superpowers/specs/2026-12-23-changes-history-design.md`

## Global Constraints

- The only Git command that isn't a read is `fetch --all`, on click.
- Reads use `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`.
- Page size 300 commits; filter shows at most 300; outgoing counted up to 2000 (then `2000+`).
- Local folders: drive-letter paths on Windows, `/`-rooted elsewhere.
- Panel: 860 px, min 280, max 1600. The layout node keeps the id `changes`.
- Git Graph's MIT notice and Lucide's ISC notice ship in the mod folder.
- Tests live in `tests/`, outside `mods/`, because `save.ps1` replaces mod folders.

## Review Focus

1. File names with spaces, accents or `[ ]`: listed by their real name, and their diff opens.
2. A branch whose upstream was deleted, or a detached HEAD mid-rebase: history still shows, counted against all remotes.
3. A new repository with no commits: uncommitted files show and their diffs open.
4. Switching terminals during a slow read: the old folder's result never lands in the new one.
5. A user Git config that changes output (`log.showSignature`, `color.ui=always`): history still parses.

---

### Task 1: Reading Git

**Files:** Create `mods/my-changes/git.js`, `mods/my-changes/lanes.js` (copied); Test `tests/my-changes.test.mjs`

**Interfaces — Produces** (`exec(cmd, args, {cwd, on, timeout}) -> Promise<{code, stdout, stderr}>`):
- `readRepository(exec, cwd, on, {limit}) -> {state: "norepo"} | {root, head, current, upstream, remotes, base, hasMore, incoming, outgoing: Set|null, files, signature}`; throws Git's message on other failures
- `readStatus(exec, root, on) -> files[]`, each `{path, status, untracked}`
- `searchHistory(exec, root, on, text) -> commit[]` (newest first)
- `readDetails(exec, root, on, commit, {files, head}) -> {message, author, email, files, more}`
- `readDiff(exec, readText, root, on, commit, file, head) -> row[]`, each `{kind, number, text}`
- `fetchArgs`, `gitError(result)`
- commit: `{hash, parents, author, email, time, refs, subject, head}`

- [ ] **Step 1:** Write failing tests against a throwaway repo with a bare remote: 2 outgoing and 1 incoming commit found; no upstream → outgoing counts commits on no remote; deleted upstream and detached HEAD behave the same; no remotes → `outgoing === null`; no commits → `base` empty, files listed, diff opens; `é [1].txt` listed and diffed; search finds by message, author and ID prefix, ignoring case, including commits past `limit`; `log.showSignature`/`color.ui=always` set → same result; every read leaves `.git` byte-for-byte unchanged; non-repo → `norepo`.
- [ ] **Step 2:** Run `node --test "tests/*.test.mjs"` → fails, module missing.
- [ ] **Step 3:** Implement. File lists use `-z`; diffs use `--literal-pathspecs`; no HEAD → diff against the empty tree `4b825dc642cb6eb9a060e54bf8d69288fbee4904`.
- [ ] **Step 4:** Run `node --test "tests/*.test.mjs"` → passes.

### Task 2: What the table shows

**Files:** Create `mods/my-changes/model.js`; Test `tests/my-changes.test.mjs`

**Interfaces — Produces:**
- `buildItems(repo, {folded, matches}) -> {items, lanes}`; item `{key, kind: "uncommitted"|"section"|"commit"|"note"|"more", text?, commit?, row?, mark?: "↑"|"↓"}`
- `labelsOf(commit) -> {kind: "branch"|"head"|"remote"|"tag", name, current}[]`, checked-out first
- `fitLabels(labels, width) -> {label, text, width}[]` (`text` empty = icon only)
- `columnsFor(width) -> {labels, author, date, hash}` booleans; `formatDate(seconds, now)`
- `shownIn(layout, mod) -> boolean|null`; `isLocalPath(path, platform)`

- [ ] **Step 1:** Write failing tests: order is uncommitted, Incoming, Local History; exact texts `Uncommitted changes (3 files)`, `No uncommitted changes`, `Incoming (1)`, `Local History (2 outgoing)`, `Local History (3 not on any remote)`, `Local History (no remote)`; folding hides a section's commits; matches replace the sections and have no line segments; ID, Date, Author, then labels drop as width shrinks; a cut label ends with the name's end; `shownIn` is false for a hidden panel and an inactive stack child; `\\server\share` refused.
- [ ] **Step 2–4:** Fail, implement, pass.

### Task 3: The panel, the layout and the README

**Files:** Create `mods/my-changes/main.js`, `mod.json`, `icons/`, `LICENSE-git-graph.txt`; Modify `layouts/minimalist.json`, `README.md`

**Interfaces — Consumes:** everything above.

- [ ] **Step 1:** Build the view from Git Graph's `graph.js`: header (branch, filter, Fetch, refresh), column headings with drag handles, virtual list, details and diff strip. Drop Manygit, actions, menus, dialogs, settings, update check. Results are dropped when the folder has changed since they were asked for. No Git work while hidden.
- [ ] **Step 2:** Point the layout's `changes` node at `my-changes`; set the panel's size.
- [ ] **Step 3:** `herdr-app check` on the mod → `check passed`.
- [ ] **Step 4:** Look at it in a separate test Herdr (own `HERDR_APP_HOME`, a layout with only this block, so no terminal is resized) with `herdr-app shot`: wide, narrow, a merge-heavy repo, a dirty repo, details, diff, filter.
- [ ] **Step 5:** README: feature, table row, layout row, macOS check list, undo list, the Fetch exception to "no network calls", credit to Git Graph.
- [ ] **Step 6:** `install.ps1` → all checks pass, `herdr-app status` shows no errors.
