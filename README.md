# Herdr Minimalist Mod

My personal mods and layout for [Herdr](https://herdr.dev), kept here so every device gets the same setup.

## What it adds

- **Open in File Explorer from a pane header.** Hover a pane's header: a folder button appears before split / zoom / close. It opens the terminal's current folder (it follows `cd`) in File Explorer (Finder on macOS, `xdg-open` on Linux).
- **Open in File Explorer from the terminal right-click menu.** Same action, after *Zoom*. It acts on the terminal you right-clicked, even when another pane has focus.
- **Open in VS Code from the terminal right-click menu.** Below *Open in File Explorer*: runs `code .` in the terminal's current folder (a new VS Code window, or the one already showing that folder). It shows only when VS Code's `code` command is on your PATH (the VS Code installer adds it on Windows; on macOS run *Shell Command: Install 'code' command in PATH* in VS Code). The menu remembers where `code` is and checks again every 10 minutes, so the item shows at once except on the first menu after Herdr starts.
- **Open a Visual Studio solution from the terminal right-click menu** (Windows). When the terminal's current folder has `.sln` or `.slnx` files directly in it (not in subfolders), the menu shows *Open &lt;name&gt;.sln* below *Open in VS Code*, one item per solution (at most 3). It opens with the program Windows has for the file: normally the Visual Studio Version Selector, which starts the Visual Studio the solution was made for. The items appear about 0.2 s after the menu opens, once PowerShell has listed the folder.

- **Open a folder as a new space.** In the sidebar's *Spaces* header, a folder button before `+` opens the system's folder picker; the folder you choose becomes a new space on this computer, named by Herdr as usual (its repo, else its folder). `+` still makes a space in the focused terminal's folder. The button is hidden when the sidebar is narrowed to its rail.
- **A Changes panel with the branch's history**, like Visual Studio's *Git Repository* window. The title bar's *Changes* button opens it in place of Herdr's own panel, which lists only uncommitted files, so it's empty when everything is committed. It follows the focused terminal's repository and shows:
  - *Uncommitted changes*, then *Incoming* (`↓`, on the upstream branch but not here, as of the last fetch), then *Local History* with a graph, branch and tag labels, author, date and ID. `↑` marks commits you haven't pushed; when the branch has no upstream, those that are on no remote.
  - Click a row for its message and files, a file for its diff. `Esc` goes back.
  - *Filter history* searches the branch's whole history by message, author or ID.
  - It only looks: it never commits, checks out, pulls or pushes. *Fetch* runs `git fetch --all` to get news of the remotes' branches.
  - Drag a column's edge or the details' top edge to resize it, double-click it for the automatic size. Narrow panels drop the ID, date, author and label columns in that order.

The terminal and pane items are hidden for terminals on other machines (their folders aren't on this disk). If the folder, VS Code or the solution can't be opened, Herdr shows an error notification.

## Recommended: claude-code-mods

If you run Claude Code in Herdr's terminals, also install [syntaxerror00100/claude-code-mods](https://github.com/syntaxerror00100/claude-code-mods). It works on its own, in any terminal:

- **Status line:** model and effort, context use, session time and rate limits with their reset countdown, below Claude Code's prompt. Install it with that repo's `install.ps1` (see its [README](https://github.com/syntaxerror00100/claude-code-mods#install)).
- **`agent-list-model`:** adds each sub-agent's model and effort to Claude Code's own agent list under the prompt, in the status line's colors:

```powershell
claude plugin install agent-list-model --marketplace syntaxerror00100/claude-code-mods --scope user
```

Then run `/reload-plugins` in any Claude Code session that's already open.

## What's inside

| Path | What it is |
|---|---|
| `mods/my-pane/` | Pane header: a copy of Herdr's shipped `pane` mod plus the folder button |
| `mods/my-menu/` | Terminal right-click menu: a copy of Herdr's shipped `menu` mod plus the File Explorer, VS Code and solution items. Its `mod.json` sets the popup to 260×312 px (Herdr's default is 220×260) so all three fit with one solution; a longer list scrolls |
| `mods/my-spaces/` | Sidebar *Spaces* list: a copy of Herdr's shipped `spaces` mod plus the open-folder button |
| `mods/my-changes/` | The *Changes* panel, adapted from [Git Graph](https://github.com/rabeeh-ta/herdr-git-graph) (MIT, see `LICENSE-git-graph.txt`; icons from Lucide). `git.js` runs and reads Git, `model.js` works out the rows, `lanes.js` the graph, `main.js` draws |
| `layouts/minimalist.json` | A copy of Herdr's `main` layout that uses all four: `"terminal_menu": "my-menu"`, the pane header `"mod": "my-pane"`, the Spaces block `"mod": "my-spaces"` and the `changes` block `"mod": "my-changes"`. The side panel, which *Files* shares, starts at 860 px (Herdr's: 368) |
| `tests/` | Tests for `my-changes`, run with `node --test "tests/*.test.mjs"` (Node and Git, no packages) |
| `install.ps1` | Puts the mods and layouts into Herdr on this device |
| `save.ps1` | Copies this device's own mods and layouts back into the repo |

Herdr replaces its own shipped mods and layouts on every start, which is why these are copies with their own names.

## Install on a device

### Requirements

- [Herdr](https://herdr.dev), installed and started once (so `~/.config/herdr-app` exists).
- Git, to clone and pull this repo and for the Changes panel.

### Windows

```powershell
git clone https://github.com/syntaxerror00100/HerdrMinimalistMod.git
cd HerdrMinimalistMod
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

It copies `mods/` and `layouts/` into `~/.config/herdr-app`, checks each mod with `herdr-app check` and switches the open window to `minimalist`. Any file it replaces is backed up first to `~/.herdr-mod-backups/<time>/`. Running it again only updates what changed.

Options: `-Layout <name>` picks the layout to switch to, `-NoSwitch` leaves the window's layout alone, `-HerdrHome <folder>` targets another Herdr home.

### macOS / Linux

```sh
git clone https://github.com/syntaxerror00100/HerdrMinimalistMod.git
cd HerdrMinimalistMod
cp -R mods/. ~/.config/herdr-app/mods/
cp layouts/*.json ~/.config/herdr-app/layouts/
for m in my-pane my-menu my-spaces my-changes; do herdr-app check ~/.config/herdr-app/mods/$m; done
herdr-app do layout.switch --name minimalist
```

## Keep devices in sync

On the device where you changed or added a mod:

```powershell
.\save.ps1
git add -A
git commit -m "Update mods"
git push
```

`save.ps1` takes every mod and layout Herdr didn't ship (it reads Herdr's `installed.json` to tell them apart), so new mods are picked up without editing the script. It skips files Herdr writes itself (`*.d.ts`, `jsconfig.json`). A mod deleted from Herdr stays in the repo until you delete it here.

On the other devices:

```powershell
git pull
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

### Devices that had the Agent detail panel

The Agent detail panel, its *Agents* title bar button and its Claude Code plugin were removed. Claude Code's own agent list now shows each sub-agent's model and effort, with the `agent-list-model` plugin (see [Recommended](#recommended-claude-code-mods)). `install.ps1` updates the layout, but it doesn't delete what the old version installed. On a device that had it:

1. Delete `mods/agent-detail` and `mods/my-tabs` from `~/.config/herdr-app`.
2. In `~/.config/herdr-app/keys.json`, delete the `"layout:minimalist"` section (its only key was `ctrl-shift-a`).
3. Remove the Claude Code plugin and its marketplace, and the files it wrote:

```powershell
claude plugin uninstall herdr-agent-feed@herdr-minimalist
claude plugin marketplace remove herdr-minimalist
Remove-Item -Recurse -Force ~/.claude/herdr-agents
```

Then run `/reload-plugins` in any Claude Code session that's open.

## Undo

- Switch back to Herdr's own layout with `ctrl-shift-l`, or `herdr-app do layout.switch --name main`.
- To remove it completely, delete `mods/my-pane`, `mods/my-menu`, `mods/my-spaces`, `mods/my-changes` and `layouts/minimalist.json` from `~/.config/herdr-app`.
- If a layout ever leaves the window unusable, `ctrl-alt-shift-escape` resets to Herdr's default layout.

## Notes

- Built from the `pane` and `menu` mods and the `main` layout that ship with Herdr 0.1.18, and the `spaces` mod from Herdr 0.1.21 (`cloned_from` in each `mod.json` and in the layout). Changes Herdr later makes to those shipped files don't reach these copies. To pick them up, clone them again (`herdr-app do mod.clone --name pane --as my-pane`, after moving the old copy aside) and re-apply the additions.
- The terminal's folder comes from the terminal itself, so a program running in it (an ssh session, a file you `cat`) can set it to anything. The mods therefore accept only a drive-letter path on Windows or a `/`-rooted one elsewhere, and refuse literal `\\server\share` and `\\?\` paths. A drive letter you mapped to a network share, or a link on disk, is followed as Explorer would follow it: those are set up on your computer, and refusing them would stop the button from opening real folders there and never pass the folder as an argument: the file manager starts *inside* the folder and is given `.`, so a file, URL or switch can't be run or opened in its place, and it won't start at all unless the folder exists and is a directory. Terminals on other machines, or ones whose machine is unknown, get no button. The mods make no network calls, except `git fetch --all` when you click *Fetch* in the Changes panel.
