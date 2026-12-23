# Changes: a Git history panel for the minimalist layout

Approved 2026-12-23.

## Why

Herdr's own Changes panel lists only uncommitted files, so it is empty whenever the agents have committed their work, and it never shows commits. The new panel answers "what did my agents commit, and what isn't pushed yet?" without opening Visual Studio. The model is Visual Studio's *Git Repository* window.

## Goals

- The title bar's **Changes** button opens our panel instead of Herdr's.
- History of the current branch: branch / tag labels, colored graph, message, author, date, ID.
- Unpushed commits carry ↑. *Incoming (n)* and *Local History (n outgoing)* are sections, as in Visual Studio.
- Uncommitted work is always the top row, and says so when there is none.
- Click a row for its files, a file for its diff.
- A filter box searches message, author and ID over the branch's whole history.
- Fetch button. The panel follows the focused terminal and updates itself.

## Non-goals

- No action that changes the repository's branches, commits, index or files: no commit, pull, push, checkout, merge, rebase, reset, stash. Agents work in these folders.
- No update check, no multi-repository browser.
- Herdr's own layouts keep Herdr's Changes panel (Herdr rewrites them on every start).

## Approaches considered

1. **Adapt a copy of [Git Graph](https://github.com/rabeeh-ta/herdr-git-graph) (MIT). Picked.** Its graph drawing, history reading and zoom fixes already work. Costs: its later updates don't reach the copy.
2. Install Git Graph as is. Quickest, but no unpushed marks, sections or filter, and it has repository-changing actions.
3. Write it from scratch. Closest fit, but solves again what Git Graph has solved.

## Design

**Where it lives.** `mods/my-changes/`, shown by the layout's existing `changes` node. Herdr's title bar button selects that node by id, so the button needs no copy of the title bar mod. The side panel (shared with Files) starts at 860 px instead of 368 and can be dragged up to 1600.

**Rows, top to bottom.**
1. *Uncommitted changes (n files)*, or *No uncommitted changes*.
2. *Incoming (n)*: commits on the upstream branch that aren't here. Only when the branch has an upstream.
3. *Local History (n outgoing)*: HEAD's history, 300 commits at a time, more on scroll.

Section rows fold on click.

**What counts as outgoing.** With an upstream: commits not on it. Without one (or on a detached HEAD): commits not on any remote branch, and the heading says *n not on any remote*. In a repository with no remotes nothing is marked.

**Columns.** Branch / Tag, Graph, Message, Author, Date, ID; draggable widths. As the panel narrows, ID goes first, then Date, then Author, and last the Branch / Tag column, whose labels then sit before the message. A row shows its first label in full or cut at the start (as Visual Studio does) and the others as icons; the details list them all.

**Graph.** Merge commits are filled dots, others hollow, HEAD larger and filled.

**Filter.** Runs in Git over the whole branch, so it finds commits that aren't loaded. Matches show without graph lines, since their neighbors are missing. At most 300.

**Updating.** Folder watches on this computer, a 15 s poll for other machines. While the panel or window is hidden it does no Git work and catches up when shown.

**Safety.** Reads take no Git locks and write nothing under `.git`. Git gets argument lists, never a shell line. Local folders must be drive-letter paths (Windows) or `/`-rooted, as in the other mods. The only network use is `git fetch --all`, on click.

## Left to the builder

Exact sizes, colors within the theme, and wording of empty and error states.
