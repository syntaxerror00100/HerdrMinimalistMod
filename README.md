# Herdr Minimalist Mod

My personal mods and layout for [Herdr](https://herdr.dev), kept here so every device gets the same setup.

## What it adds

- **Open in File Explorer from a pane header.** Hover a pane's header: a folder button appears before split / zoom / close. It opens the terminal's current folder (it follows `cd`) in File Explorer (Finder on macOS, `xdg-open` on Linux).
- **Open in File Explorer from the terminal right-click menu.** Same action, after *Zoom*. It acts on the terminal you right-clicked, even when another pane has focus.

Both are hidden for terminals on other machines (their folders aren't on this disk). If the file manager can't start, Herdr shows an error notification.

- **Agent detail panel.** A panel on the right of the work area shows the agents in the tab you're looking at, and follows you as you switch tabs. For a Claude Code session it shows the model and effort (in the colors of the Claude Code status line: the model cyan, the effort gray, green, yellow, magenta or red by level), how long the session has been up and its context use. Below that are the sub-agents Claude Code's own agent list (under its prompt) shows, nested under the one that started it; one leaves the panel when it leaves that list (a sub-agent when it ends, a teammate when it shuts down or a little while after it goes idle), with its name, type (Explore, Plan, ...), status, time running, model, effort, tokens and what it's doing. Click a sub-agent to show its transcript in that Claude Code terminal, as picking it in Claude Code's own agent list does (your next message there goes to that agent). The panel marks it *Showing* and opens its details: full task, input and output tokens, start and end times, and id. Click it again, or the session's card, to go back to the main conversation; the card also focuses the pane. Other agents show Herdr's own status only. Toggle the panel with the **Agents** button in the title bar (next to *Files* and *Changes*), `ctrl-shift-a` (see Keys) or the command palette: *Toggle agent detail panel*. It opens and closes on its own, so it can sit beside Files or Changes.

Herdr itself doesn't know about Claude Code's sub-agents, so a small Claude Code plugin, `herdr-agent-feed`, reports them. While a Claude Code session runs in a Herdr terminal, it writes that session's agents to `~/.claude/herdr-agents/<terminal>.json`: when something changes, and at least every 15 seconds. The file goes when the session ends; the panel calls a session that hasn't written for 45 seconds stale. The file stays on this computer and holds no prompt text: only whether the prompt box has a half-typed message, so the panel can wait instead of typing after it.

To switch what the terminal shows, the plugin adds a hidden command, `/herdr-view <agent id | main>`, and the panel types it into that terminal with `hc send`. The command goes in no request to the model, so it costs no tokens. If the prompt holds a half-typed message, the panel waits for you to send or clear it. If the command still lands after one in the main conversation, the plugin keeps that line out and puts your text back in the prompt; in an agent's view a message goes straight to that agent, so there only the panel's check protects you.

## What's inside

| Path | What it is |
|---|---|
| `mods/my-pane/` | Pane header: a copy of Herdr's shipped `pane` mod plus the folder button |
| `mods/my-menu/` | Terminal right-click menu: a copy of Herdr's shipped `menu` mod plus the menu item |
| `mods/agent-detail/` | The Agent detail panel (Herdr mod) |
| `mods/my-tabs/` | Title bar: a copy of Herdr's shipped `tabs` mod plus the *Agents* button |
| `layouts/minimalist.json` | A copy of Herdr's `main` layout that uses all four: `"terminal_menu": "my-menu"`, the pane header `"mod": "my-pane"`, the title bar `"mod": "my-tabs"`, and the `agent-detail` block at the right of `work-body` |
| `claude-mods/herdr-agent-feed/` | The Claude Code plugin that feeds the panel |
| `.claude-plugin/marketplace.json` | Makes this folder a Claude Code plugin marketplace (`herdr-minimalist`), so the plugin installs from here |
| `install.ps1` | Puts the mods and layouts into Herdr on this device, and installs the Claude Code plugin |
| `save.ps1` | Copies this device's own mods and layouts back into the repo |

Herdr replaces its own shipped mods and layouts on every start, which is why these are copies with their own names.

## Install on a device

### Requirements

- [Herdr](https://herdr.dev), installed and started once (so `~/.config/herdr-app` exists).
- [Claude Code](https://claude.com/claude-code), with `claude` on PATH, for the Agent detail panel. The install puts a Claude Code plugin in place (`herdr-agent-feed`, see below) that reports each session's agents to the panel. Everything else works without Claude Code; without the plugin the panel shows only Herdr's own status for each agent.
- Git, to clone and pull this repo.

### Windows

```powershell
git clone https://github.com/syntaxerror00100/HerdrMinimalistMod.git
cd HerdrMinimalistMod
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

It copies `mods/` and `layouts/` into `~/.config/herdr-app`, installs the Claude Code plugin `herdr-agent-feed` for your user (when `claude` is on PATH), checks each mod with `herdr-app check` and switches the open window to `minimalist`. Any file it replaces is backed up first to `~/.herdr-mod-backups/<time>/`. Running it again only updates what changed. Claude Code sessions that were already open pick the plugin up after `/reload-plugins`.

The plugin is installed from this folder (a marketplace named `herdr-minimalist`), and Claude Code reads it from here rather than from a copy. So keep the clone where it is: moving or deleting it breaks the plugin until you run `install.ps1` again from the new place.

If `claude` wasn't on PATH when you ran `install.ps1`, it warns and skips the plugin. Install Claude Code and run `install.ps1` again, or install the plugin by hand from the clone's folder:

```powershell
claude plugin install herdr-agent-feed --marketplace "$PWD" --scope user
```

`claude plugin list` shows `herdr-agent-feed@herdr-minimalist` once it's installed. Then run `/reload-plugins` in any Claude Code session that's already open.

Options: `-Layout <name>` picks the layout to switch to, `-NoSwitch` leaves the window's layout alone, `-HerdrHome <folder>` targets another Herdr home.

### macOS / Linux

```sh
git clone https://github.com/syntaxerror00100/HerdrMinimalistMod.git
cd HerdrMinimalistMod
cp -R mods/. ~/.config/herdr-app/mods/
cp layouts/*.json ~/.config/herdr-app/layouts/
claude plugin install herdr-agent-feed --marketplace "$PWD" --scope user
for m in my-pane my-menu my-tabs agent-detail; do herdr-app check ~/.config/herdr-app/mods/$m; done
herdr-app do layout.switch --name minimalist
```

### Keys

`ctrl-shift-a` toggles the Agent detail panel. `keys.json` isn't part of the repo (it's all your other keys too), so add this section to `~/.config/herdr-app/keys.json` on each device:

```json
"layout:minimalist": {
  "ctrl-shift-a": "layout.toggle:agent-detail"
}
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

The Claude Code plugin is different: its only copy is `claude-mods/herdr-agent-feed/` in this repo, so edit it here. `/reload-plugins` in a Claude Code session loads the edit.

On the other devices:

```powershell
git pull
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

Then run `/reload-plugins` in any Claude Code session that was open during the pull.

## Undo

- Switch back to Herdr's own layout with `ctrl-shift-l`, or `herdr-app do layout.switch --name main`.
- To remove it completely, delete `mods/my-pane`, `mods/my-menu`, `mods/my-tabs`, `mods/agent-detail` and `layouts/minimalist.json` from `~/.config/herdr-app`, then remove the Claude Code plugin and its marketplace: `claude plugin uninstall herdr-agent-feed@herdr-minimalist` and `claude plugin marketplace remove herdr-minimalist`.
- If a layout ever leaves the window unusable, `ctrl-alt-shift-escape` resets to Herdr's default layout.

## Notes

- Built from the `pane`, `menu` and `tabs` mods and the `main` layout that ship with Herdr 0.1.18 (`cloned_from` in each `mod.json` and in the layout). Changes Herdr later makes to those shipped files don't reach these copies. To pick them up, clone them again (`herdr-app do mod.clone --name pane --as my-pane`, after moving the old copy aside) and re-apply the folder button (or, for `my-tabs`, the Agents button).
- The terminal's folder comes from the terminal itself, so a program running in it (an ssh session, a file you `cat`) can set it to anything. The mods therefore accept only a drive-letter path on Windows or a `/`-rooted one elsewhere, and refuse literal `\\server\share` and `\\?\` paths. A drive letter you mapped to a network share, or a link on disk, is followed as Explorer would follow it: those are set up on your computer, and refusing them would stop the button from opening real folders there and never pass the folder as an argument: the file manager starts *inside* the folder and is given `.`, so a file, URL or switch can't be run or opened in its place, and it won't start at all unless the folder exists and is a directory. Terminals on other machines, or ones whose machine is unknown, get no button. The mods make no network calls.
- The Agent detail panel reads only `~/.claude/herdr-agents/` and makes no network calls; the one program it runs is `hc send <terminal> /herdr-view <agent id>`, when you click an agent, and only for an id made of letters, digits and `@._-`. The `herdr-agent-feed` plugin writes only there, finds its terminal from `HC_TERMINAL_ID` (herdr-core sets it in every Herdr terminal), and does nothing in a session outside Herdr or in a `claude -p` run. Terminals on other machines show Herdr's status without the detail. Costs are Claude Code's own local estimate, not a bill.
