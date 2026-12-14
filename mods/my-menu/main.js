// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead, "open-folder" opens
// args.folder in the system file manager, "open-vscode" opens it in VS Code (args.code),
// and "open-solution" opens the Visual Studio solution args.name in args.folder.
// Cloned from Herdr's shipped `menu` mod; "Open in File Explorer", "Open in VS Code"
// and "Open <solution>" are the additions.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, notify, window as appWindow } from "herdr";

// The system's file manager for this platform.
function opener(platform) {
  if (platform === "windows") return "explorer.exe";
  if (platform === "macos") return "open";
  return "xdg-open";
}

// A path on this computer's disks: only drive-letter (Windows) or "/"-rooted paths
// are accepted, so a literal UNC or device path (\\server\share, \\?\) is refused.
// A drive letter mapped to a share, or a link on disk, is followed as Explorer would:
// those are set up on this computer, and refusing them would break opening real folders.
function isLocalPath(path, platform) {
  return typeof path === "string" && !/[\u0000-\u001f]/.test(path) &&
    (platform === "windows" ? /^[A-Za-z]:[\\/]/.test(path) : path.startsWith("/"));
}

// Opens a local folder in the system file manager. The folder text comes from the
// terminal, and a program in it can set it to anything, so it is never passed as an
// argument (a file, URL or switch there would be run or opened instead): the file
// manager starts inside the folder and is given ".", and exec refuses to start unless
// the folder exists and is a directory.
function openFolder(folder) {
  const platform = appWindow()?.platform;
  if (!isLocalPath(folder, platform)) return Promise.reject(new Error("Not a local folder path"));
  // explorer.exe exits 1 even when it opens the folder, so only a failure to start counts.
  return exec(opener(platform), ["."], { cwd: folder, timeout: 10000 });
}

// Where VS Code's `code` command is, found on the PATH as a terminal would find it, or
// null when it isn't installed. Looked up outside the terminal's folder (PowerShell and
// sh don't look in their own folder for a command either): a `code` file a repo carries
// must never be the one that runs. Rejects when the lookup can't run.
async function findVSCode() {
  const platform = appWindow()?.platform;
  const r = platform === "windows"
    ? await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command",
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
      "(Get-Command code -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.cmd', '.exe' } | Select-Object -First 1).Source"],
      { timeout: 10000 })
    : await exec("sh", ["-c", "command -v code"], { timeout: 10000 });
  const path = r.stdout.trim();
  return r.code === 0 && isLocalPath(path, platform) ? path : null;
}

// findVSCode's last answer, { path, at }, remembered between menus so the item shows at
// once. Module code is loaded once and shared by every copy of the menu (each popup is a
// new copy, and localStorage is per copy here: its props carry the overlay id); it's
// forgotten when Herdr restarts or this file changes. Looked up again in the background
// when it's older than VSCODE_TTL, so an install or uninstall shows up.
let knownVSCode = null;
const VSCODE_TTL = 10 * 60 * 1000;

// Opens a local folder in VS Code, as openFolder does: `code` starts inside the folder and
// is given ".". It hands the folder to VS Code (a new window, or the one already showing
// it) and exits; VS Code keeps running.
function openVSCode(folder, code) {
  const platform = appWindow()?.platform;
  if (!isLocalPath(folder, platform) || !isLocalPath(code, platform)) return Promise.reject(new Error("Not a local folder path"));
  return exec(code, ["."], { cwd: folder, timeout: 10000 })
    .then((r) => { if (r.code !== 0) throw new Error(r.stderr.trim() || `code exited with ${r.code}`); });
}

// A solution file's bare name: no folder, no character Windows refuses in a name.
const SOLUTION = /^[^\\/:*?"<>|\u0000-\u001f]+\.slnx?$/i;
// At most this many solution items, so the menu stays short.
const MAX_SOLUTIONS = 3;

// The Visual Studio solutions (.sln, .slnx) directly in a local folder (not in its
// subfolders), by name. Windows only: Visual Studio has no macOS or Linux version.
// As in openFolder, the folder text is never put in the command: PowerShell starts in
// the folder and lists its own working folder. Windows PowerShell writes the console's
// code page unless told otherwise; exec reads UTF-8.
async function findSolutions(folder) {
  if (appWindow()?.platform !== "windows" || !isLocalPath(folder, "windows")) return [];
  const r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
    "[IO.Directory]::GetFiles([Environment]::CurrentDirectory) | ForEach-Object { [IO.Path]::GetFileName($_) } | Where-Object { $_ -match '\\.slnx?$' }"],
    { cwd: folder, timeout: 10000 });
  if (r.code !== 0) return [];
  return r.stdout.split(/\r?\n/).filter((name) => SOLUTION.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .slice(0, MAX_SOLUTIONS);
}

// Opens a solution with the program Windows has for it: Visual Studio's version selector,
// which starts the Visual Studio the solution was made for. The name comes from
// findSolutions' listing and is checked again. It goes into PowerShell only as a
// single-quoted literal, with its quotes doubled (curly ones too: PowerShell reads them
// as quotes), and the path is built from PowerShell's working folder, so no part of it
// is read as code or a wildcard. PowerShell exits once Windows has started the program,
// which keeps running; a failure (gone, no program for it) exits 1 with the reason.
function openSolution(folder, name) {
  if (appWindow()?.platform !== "windows" || !isLocalPath(folder, "windows") || !SOLUTION.test(name))
    return Promise.reject(new Error("Not a solution in a local folder"));
  const literal = "'" + name.replace(/['‘’‚‛]/g, "$&$&") + "'";
  return exec("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; try { " +
    `$path = [IO.Path]::Combine([Environment]::CurrentDirectory, ${literal}); ` +
    "if (-not [IO.File]::Exists($path)) { throw 'It is no longer in this folder.' }; " +
    "$start = New-Object System.Diagnostics.ProcessStartInfo $path; $start.UseShellExecute = $true; " +
    "[void][System.Diagnostics.Process]::Start($start) } " +
    "catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"],
    { cwd: folder, timeout: 10000 })
    .then((r) => { if (r.code !== 0) throw new Error(r.stderr.trim() || `PowerShell exited with ${r.code}`); });
}

// The right-clicked terminal's live folder when it's on this computer (a remote
// terminal's folder isn't on this disk), else null. Unknown counts as remote.
function localFolder(tg, term) {
  const pane = panes().find((p) => p.pane === tg.pane);
  if (pane) {
    const space = spaces().find((s) => s.tabs.some((tab) => tab.id === pane.tab));
    return space && !space.machine && pane.cwd ? pane.cwd : null;
  }
  // Outside a tab: only a bare address is this computer's ("vps/t7" is on vps).
  if (term && term.machine == null && /^[A-Za-z0-9_-]+$/.test(String(term.address)) && term.cwd) return term.cwd;
  return null;
}

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

// `extra`: what the menu looks up for a terminal: `solutions` ({ folder, names } from
// findSolutions, once it has answered) and `vscode` (findVSCode's path, or null).
function items(p, git, extra) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      const folder = localFolder(tg, term);
      // Only the solutions found in the folder shown now (it follows cd).
      const solutions = extra?.solutions;
      const found = folder && solutions?.folder === folder ? solutions.names : [];
      const code = folder && extra?.vscode;
      return [
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(folder ? [["Open in File Explorer", "open-folder", { folder }]] : []),
        ...(code ? [["Open in VS Code", "open-vscode", { folder, code }]] : []),
        ...found.map((name) => [`Open ${name}`, "open-solution", { folder, name }]),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

function menuIcon(command, args) {
  if (command === "open-folder") return "mods/my-menu/folder-open.svg";
  if (command === "open-solution") return "mods/my-menu/solution.svg";
  if (command === "open-vscode") return "mods/my-menu/code.svg";
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.extra = { solutions: null, vscode: null };
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
    const term = p?.tab === "pane" && terminals().find((t) => t.address === p.target?.terminal);
    const here = p?.tab === "pane" && localFolder(p.target ?? {}, term);
    if (here) {
      // VS Code: shown at once from the remembered answer, looked up again when it's old.
      this.extra.vscode = knownVSCode?.path ?? null;
      if (!knownVSCode || Date.now() - knownVSCode.at > VSCODE_TTL)
        cx.spawn(async (cx) => {
          const path = await findVSCode().catch(() => undefined);
          if (path === undefined) return; // the lookup failed: keep what was known
          knownVSCode = { path, at: Date.now() };
          if (path !== this.extra.vscode) this.change(() => { this.extra.vscode = path; }, cx);
        });
      // Solutions show up once PowerShell has listed the folder (~0.2 s; Windows only).
      cx.spawn(async (cx) => {
        const names = await findSolutions(here).catch(() => []);
        if (names.length) this.change(() => { this.extra.solutions = { folder: here, names }; }, cx);
      });
    }
  }

  // Applies a late change to the items, keeping the highlight on the item it was on
  // (new items can go above it).
  change(apply, cx) {
    const was = items(props(), this.git, this.extra)[this.at];
    apply();
    const now = was ? items(props(), this.git, this.extra).findIndex((it) => it[0] === was[0] && it[1] === was[1]) : -1;
    if (now >= 0) this.at = now;
    cx.notify();
  }

  choose(i, cx) {
    const it = items(props(), this.git, this.extra)[i];
    if (!it) return;
    if (it[1] === "open-folder" || it[1] === "open-vscode" || it[1] === "open-solution") {
      // Start the program before the menu closes (closing a mod cancels its tasks;
      // an exec already started keeps running).
      const { folder, name, code } = it[2];
      const [opening, title] =
        it[1] === "open-solution" ? [openSolution(folder, name), `Couldn't open ${name}`]
        : it[1] === "open-vscode" ? [openVSCode(folder, code), "Couldn't open in VS Code"]
        : [openFolder(folder), "Couldn't open folder"];
      opening.catch((err) => {
        // VS Code may have moved or gone: the next menu looks for it again.
        if (it[1] === "open-vscode") knownVSCode = null;
        notify({ title, body: `${folder}\n${err?.message ?? err}`, level: "error" });
      });
      closeOverlay(props()?.overlay);
      return;
    }
    closeOverlay(props()?.overlay);
    if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git, this.extra);
    // The popup's size is fixed (mod.json): a list taller than it scrolls.
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .size_full()
      .overflow_y_scroll()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .flex_none()
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "open-folder" || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            // A long solution name keeps its start and its .sln/.slnx; others end in "…".
            .child(it[1] === "open-solution"
              ? div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_middle().child(it[0])
              : div().flex_1().min_w(0).truncate().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
