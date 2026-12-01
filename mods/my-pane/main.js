// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "my-pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons open the folder in the
// system file manager, split, zoom and close this pane. Props from the app: { pane, terminal }.
// Click: focus the pane.
// Cloned from Herdr's shipped `pane` mod; the folder button is the addition.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, spaces, exec, notify, window as appWindow } from "herdr";

// The system's file manager for this platform.
function opener(platform) {
  if (platform === "windows") return "explorer.exe";
  if (platform === "macos") return "open";
  return "xdg-open";
}

// Opens a local folder in the system file manager. The folder text comes from the
// terminal, and a program in it can set it to anything, so it is never passed as an
// argument (a file, URL or switch there would be run or opened instead): the file
// manager starts inside the folder and is given ".", and exec refuses to start unless
// the folder exists and is a directory. Only drive-letter (Windows) or "/"-rooted
// paths are accepted, so a literal UNC or device path (\\server\share, \\?\) is refused.
// A drive letter mapped to a share, or a link on disk, is followed as Explorer would:
// those are set up on this computer, and refusing them would break opening real folders.
function openFolder(folder) {
  const platform = appWindow()?.platform;
  const local = typeof folder === "string" && !/[\u0000-\u001f]/.test(folder) &&
    (platform === "windows" ? /^[A-Za-z]:[\\/]/.test(folder) : folder.startsWith("/"));
  if (!local) return Promise.reject(new Error("Not a local folder path"));
  // explorer.exe exits 1 even when it opens the folder, so only a failure to start counts.
  return exec(opener(platform), ["."], { cwd: folder, timeout: 10000 });
}

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init() { this.hovered = false; }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/my-pane/${icon}.svg`).size(14));
  }

  // Open the pane's live folder in the file manager. Only for panes on this computer:
  // a remote pane's folder isn't on this disk.
  folderButton(t, pane, cwd) {
    return div()
      .id(`ph-f-${pane}`)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openFolder(cwd).catch((err) =>
          notify({ title: "Couldn't open folder", body: `${cwd}\n${err?.message ?? err}`, level: "error" }));
      })
      .child(svg("mods/my-pane/folder-open.svg").size(14));
  }

  // On this computer: its space is known and has no machine. Unknown counts as remote.
  isLocal(p) {
    const space = spaces().find((s) => s.tabs.some((tab) => tab.id === p.tab));
    return Boolean(space) && !space.machine;
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered && Boolean(p.cwd) && this.isLocal(p), el => el
        .child(this.folderButton(t, pane, p.cwd)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
