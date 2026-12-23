// The Changes panel: the focused terminal's repository as Visual Studio's Git window shows
// it. Uncommitted changes, what isn't pulled (↓) or pushed (↑), and the branch's history with
// its graph. Click a row for its files, a file for its diff. It only looks: nothing here
// changes files, commits or branches, and its one button that asks the network is Fetch.
// The layout's `changes` node shows it, so Herdr's own Changes button opens it.
// Adapted from Git Graph (MIT, LICENSE-git-graph.txt): https://github.com/rabeeh-ta/herdr-git-graph

import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, layout, exec, home, watchFolder, readTextFile, theme, settings, props, shared, setShared, notify, window as appWindow } from "herdr";
import { fetchArgs, gitError, readRepository, readStatus, readDetails, readDiff, searchHistory } from "./git.js";
import { UNCOMMITTED, CHIP, buildItems, labelsOf, fitLabels, columnsFor, formatDate, shownIn, isLocalPath } from "./model.js";

const MOD = "my-changes";
const icon = (name) => svg(`mods/${MOD}/icons/${name}.svg`);

const PAGE = 300, ROW = 24, LANE = 12, PAD = 6, GAP = 6, DIFF_ROW = 20;
// The header, the column headings and the border: what the list and the details share the rest with.
const CHROME_H = 42 + 24 + 2;
const DETAIL_DEFAULT = 320, DETAIL_MIN = 120, DETAIL_ROWS = 3;
// side: which way a drag widens it. The first two have their handle on the right, the others on the left.
const COLUMNS = { labels: { width: 136, min: 50, max: 400, side: 1 }, graph: { width: null, min: 24, side: 1 },
  author: { width: 92, min: 40, max: 400, side: -1 }, date: { width: 100, min: 40, max: 240, side: -1 }, hash: { width: 62, min: 40, max: 200, side: -1 } };
const withDefaults = (saved) => ({ ...Object.fromEntries(Object.entries(COLUMNS).map(([k, c]) => [k, c.width])), ...saved });
// Visual Studio's order: blue, purple, orange.
const laneColors = (t) => [t.ansi4, t.ansi5, t.ansi3, t.ansi2, t.ansi6, t.ansi1, t.ansi12, t.ansi13, t.ansi11, t.ansi10, t.ansi14, t.ansi9];

// A folder keeps what was last read while others show, so coming back is instant; a commit's
// details never change.
const SEEN = 24, DETAILS = 200;
const keep = (map, key, value, max) => { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); };
const blank = () => ({ state: "loading", error: null, repo: null, items: [], index: new Map(), labels: new Map(), lanes: 1,
  limit: PAGE, moreAsked: null, folded: {}, selected: null, details: null, diff: null });

const slashes = (path) => path.replace(/\\/g, "/");
const inGitDir = (path) => /\/\.git(\/|$)/.test(path);
const isRefChange = (path) => /\/(HEAD|packed-refs)$|\/refs\//.test(path);
const sameFiles = (a, b) => a.length === b.length && a.every((f, i) => f.path === b[i].path && f.status === b[i].status);
const message = (e) => String(e?.message ?? e);
const platform = () => appWindow()?.platform ?? (/^[A-Za-z]:/.test(home()) ? "windows" : "linux");

// The focused terminal's folder and machine, or props.folder when the layout gives one.
function location() {
  const folder = props()?.folder;
  if (folder) return { cwd: folder, on: null };
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}

export default class Changes extends View {
  init(_props, cx) {
    // A scrollbar finds its list by name: each copy needs its own.
    this.listId = `changes-rows-${Math.random().toString(36).slice(2)}`;
    this.diffId = `${this.listId}-diff`;
    Object.assign(this, blank(), { context: null, on: null, filter: "", matches: null, searchId: 0 });
    this.seen = new Map(); this.known = new Map(); this.fetching = new Set();
    this.watching = null; this.watches = null;
    this.lastRead = 0; this.lastFull = 0; this.readMs = 0;
    this.cols = withDefaults(); this.detail = 0; this.drag = null;
    this.width = 0; this.height = 0;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter history" });
    this.input.on("change", (_e, cx) => this.setFilter(this.input.value(), cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    // Folders on other machines can't be watched: they're polled. A watched one is read again
    // each minute in case a change was missed, and an error is retried: it may have passed.
    cx.timer.every(15000, (cx) => {
      if (this.idle()) this.due = true;
      else if (!this.watching || this.state === "error" || Date.now() - this.lastFull > 60000) this.refresh(cx);
    });
  }

  // ---- reading

  // Not on screen: no Git runs, and showing it catches up (render).
  idle() { return appWindow()?.visible === false || shownIn(layout(), MOD) === false; }

  enter(context) {
    if (this.context && this.state === "ready") keep(this.seen, this.context, { ...Object.fromEntries(Object.keys(blank()).map((k) => [k, this[k]])), on: this.on }, SEEN);
    this.unwatch();
    this.context = context; this.loading = null; this.again = null;
    Object.assign(this, blank(), this.seen.get(context));
    // A filter belongs to the visit: it's gone here, and when coming back.
    if (this.filter) { this.filter = ""; this.input.set_value(""); }
    this.matches = null; this.searchId++;
    if (this.repo) this.build();
  }

  // full: history and files; otherwise the files only. A read belongs to its folder: a slower
  // one for a folder left meanwhile finds itself stale and drops its result.
  refresh(cx, full = true) {
    const { cwd, on } = location(), context = JSON.stringify([cwd, on]);
    this.due = false;
    if (context !== this.context) { this.enter(context); full = true; }
    this.on = on;
    if (!cwd) { this.state = "nofolder"; return; }
    if (!on && !isLocalPath(cwd, platform())) { this.state = "notlocal"; return; }
    if (this.loading) { this.again = this.again === "full" || full ? "full" : "files"; return; }
    const id = this.loading = {}, stale = () => this.loading !== id;
    cx.spawn(async (cx) => {
      const began = Date.now();
      let changed = true;
      try {
        if (full || !this.repo) {
          const read = await readRepository(exec, cwd, on, { limit: this.limit });
          if (stale()) return;
          this.lastFull = Date.now();
          if (read.state === "norepo") { this.unwatch(); Object.assign(this, blank(), { state: "norepo" }); return; }
          if (!on) this.watch(read, cx);
          const history = this.repo?.signature !== read.signature;
          changed = history || this.state !== "ready" || !sameFiles(read.files, this.repo.files);
          this.repo = read;
          if (history && this.filter) this.search(cx);
        } else {
          const files = await readStatus(exec, this.repo.root, on);
          if (stale()) return;
          changed = this.state !== "ready" || !sameFiles(files, this.repo.files);
          this.repo.files = files;
        }
        this.state = "ready"; this.error = null;
        if (changed) this.build();
        // The same files can have new contents.
        if (this.selected === UNCOMMITTED) {
          this.loadDetails(cx);
          if (this.diff) this.loadDiff(cx);
        }
      } catch (e) {
        if (!stale()) { this.state = "error"; this.error = message(e); }
      } finally {
        if (!stale()) {
          const again = this.again;
          this.loading = null; this.again = null;
          this.lastRead = Date.now(); this.readMs = this.lastRead - began;
          if (changed) cx.notify();
          if (again) this.soon(cx, again === "full");
        }
      }
    });
  }

  // Changes come in bursts (a build, a checkout): one read for each, spaced by how long reads take here.
  soon(cx, full) {
    this.soonFull = this.soonFull || full;
    if (this.waiting) return;
    this.waiting = true;
    cx.timer.after(Math.max(200, Math.max(1500, 5 * this.readMs) - (Date.now() - this.lastRead)), (cx) => {
      const full = this.soonFull;
      this.waiting = false; this.soonFull = false;
      if (this.idle()) this.due = true; else this.refresh(cx, full);
    });
  }

  // Ref moves (a commit, checkout or fetch from any terminal) read the history again, other edits the files.
  watch({ root, gitDir }, cx) {
    if (this.watching === root) return;
    this.unwatch();
    this.watching = root;
    const mine = this.watches = [];
    const loop = (dir, refsOnly, at) => cx.spawn(async (cx) => {
      try {
        while (this.watches === mine) {
          mine[at] = watchFolder(dir);
          const paths = (await mine[at]).map(slashes);
          if (this.watches !== mine) return;
          // The folder itself in a batch means too much changed to list.
          if (paths.some((p) => p === slashes(dir) || ((refsOnly || inGitDir(p)) && isRefChange(p)))) this.soon(cx, true);
          else if (!refsOnly && paths.some((p) => !inGitDir(p))) this.soon(cx, false);
        }
      } catch { if (this.watches === mine) this.watching = null; } // the timer polls instead
    });
    loop(root, false, 0);
    if (gitDir && !gitDir.startsWith(`${root}/`)) loop(gitDir, true, 1);
  }

  unwatch() {
    const old = this.watches;
    this.watches = null; this.watching = null;
    for (const w of old ?? []) w?.cancel();
  }

  build() {
    if (this.selected === UNCOMMITTED && !this.repo.files.length) this.close();
    const { items, lanes } = buildItems(this.repo, { folded: this.folded, matches: this.matches });
    this.items = items; this.lanes = lanes;
    this.index = new Map(items.map((it) => [it.key, it]));
    this.labels = new Map(items.filter((it) => it.commit?.refs.length).map((it) => [it.key, labelsOf(it.commit)]));
    if (this.selected && !this.index.has(this.selected)) this.close();
  }

  close() { this.selected = null; this.details = null; this.diff = null; }

  setFilter(text, cx) {
    text = text.trim();
    if (text === this.filter) return;
    this.filter = text;
    const id = ++this.searchId;
    if (text) cx.timer.after(250, (cx) => { if (id === this.searchId) this.search(cx); });
    else if (this.matches) { this.matches = null; this.build(); }
    cx.notify();
  }

  search(cx) {
    const { repo, on, context, filter } = this;
    if (!repo || !filter) return;
    cx.spawn(async (cx) => {
      const found = repo.head ? await searchHistory(exec, repo.root, on, filter).catch((e) => {
        notify({ title: "Couldn't search the history", body: message(e), level: "error" });
        return [];
      }) : [];
      if (context !== this.context || filter !== this.filter) return;
      this.matches = found; this.build();
      cx.notify();
    });
  }

  fetch(cx) {
    const { repo, on } = this, key = `${on}\0${repo?.root}`;
    if (!repo || this.fetching.has(key)) return;
    this.fetching.add(key);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", fetchArgs, { cwd: repo.root, on, timeout: 300000 });
        if (r.code !== 0) throw new Error(gitError(r));
        notify({ title: "Fetched", level: "success", timeout: 3000 });
      } catch (e) { notify({ title: "Couldn't fetch", body: message(e), level: "error" }); }
      this.fetching.delete(key);
      this.refresh(cx);
      cx.notify();
    });
    cx.notify();
  }

  // ---- clicks

  clicked(key, cx) {
    const it = this.index.get(key);
    if (it?.kind === "more") this.loadMore(cx);
    else if (it?.kind === "section" && key !== "s:matches") {
      const name = key.slice(2);
      this.folded = { ...this.folded, [name]: !this.folded[name] };
      this.build();
    } else if (it?.kind === "commit" || (it?.kind === "uncommitted" && this.repo.files.length)) {
      if (this.selected === key) this.close();
      else { this.close(); this.selected = key; this.loadDetails(cx); }
      this.handle.focus();
    }
    cx.notify();
  }

  loadMore(cx) { this.limit += PAGE; this.refresh(cx); cx.notify(); }

  // The commit the details are for; uncommitted changes stand in for one.
  target() { return this.selected === UNCOMMITTED ? { hash: UNCOMMITTED, uncommitted: true } : this.index.get(this.selected)?.commit; }

  loadDetails(cx) {
    const { repo, on, context, selected } = this, commit = this.target(), key = `${on}\0${repo.root}\0${selected}`;
    if (this.known.has(key)) { this.details = this.known.get(key); return; }
    cx.spawn(async (cx) => {
      let details;
      try {
        details = await readDetails(exec, repo.root, on, commit, repo);
        if (!commit.uncommitted) keep(this.known, key, details, DETAILS);
      } catch (e) { details = { error: message(e) }; }
      if (context !== this.context || selected !== this.selected) return;
      this.details = details;
      cx.notify();
    });
  }

  openDiff(file, cx) {
    this.diff = { file, rows: null, width: 300 };
    this.loadDiff(cx);
    cx.notify();
  }

  loadDiff(cx) {
    const { repo, on, context, selected } = this, commit = this.target(), file = this.diff.file;
    cx.spawn(async (cx) => {
      const readText = (path) => readTextFile(path, { on }).catch(() => null);
      const rows = await readDiff(exec, readText, repo.root, on, commit, file, repo.head).catch((e) => [{ kind: "", text: `Can't show this diff: ${message(e)}` }]);
      if (context !== this.context || selected !== this.selected || this.diff?.file.path !== file.path) return;
      this.diff = { file, rows, width: Math.max(300, rows.reduce((n, r) => Math.max(n, r.text.length), 0) * 6.7 + 60) };
      cx.notify();
    });
  }

  // ---- sizes

  // A row is a whole number of screen pixels (21.6 would leave hairline gaps in the graph's
  // lines), given in the units h() takes: the zoom scales it back.
  rowH() { const zoom = settings().zoom ?? 1; return Math.max(1, Math.round(ROW * zoom)) / zoom; }

  // Few lanes keep room for the heading; many are cut at about eight, for the message's sake (drag to see more).
  graphWidth() {
    if (this.cols.graph) return this.clampColumn("graph", this.cols.graph);
    return Math.min(Math.max(48, PAD * 2 + this.lanes * LANE), Math.max(60, Math.min(108, Math.round(this.width * 0.14))));
  }

  clampColumn(key, w) {
    const { min, max = (this.width || Infinity) * 0.7 } = COLUMNS[key];
    return Math.round(Math.max(min, Math.min(max, w)));
  }

  clampDetail(h) {
    const room = Math.max(DETAIL_MIN, (this.height || 900) - CHROME_H - DETAIL_ROWS * this.rowH());
    return Math.round(Math.max(DETAIL_MIN, Math.min(room, h)));
  }

  // A height the person dragged to, else what a short list leaves, at least DETAIL_DEFAULT.
  detailHeight() {
    return this.clampDetail(this.detail > 0 ? this.detail : Math.max(DETAIL_DEFAULT, (this.height || 900) - CHROME_H - this.items.length * this.rowH()));
  }

  // key: a column, or "detail" for the details' top edge. A double-click goes back to the automatic size.
  startDrag(key, e, cx) {
    cx.stop_propagation();
    if (e.click_count >= 2) {
      if (key === "detail") this.detail = 0; else this.cols = { ...this.cols, [key]: COLUMNS[key].width };
      this.saveSizes(); cx.notify();
    } else this.drag = { key, x: e.position.x, y: e.position.y, from: key === "detail" ? this.detailHeight() : key === "graph" ? this.graphWidth() : this.cols[key] };
  }

  // Pointer positions are window pixels, sizes are those divided by the zoom.
  moveDrag(e, cx) {
    const d = this.drag, zoom = settings().zoom ?? 1;
    if (!d) return;
    if (d.key === "detail") this.detail = this.clampDetail(d.from - (e.position.y - d.y) / zoom);
    else this.cols = { ...this.cols, [d.key]: this.clampColumn(d.key, d.from + COLUMNS[d.key].side * (e.position.x - d.x) / zoom) };
    d.moved = true;
    cx.notify();
  }

  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.moved) this.saveSizes();
    cx.notify();
  }

  saveSizes() {
    const sizes = { cols: this.cols, detail: this.detail };
    this.seenSizes = JSON.stringify(sizes);
    setShared(`${MOD}.sizes`, sizes);
  }

  readSizes() {
    const saved = shared(`${MOD}.sizes`), text = JSON.stringify(saved ?? null);
    if (this.drag || text === this.seenSizes) return;
    this.seenSizes = text;
    this.cols = withDefaults(saved?.cols); this.detail = Number(saved?.detail) || 0;
  }

  // ---- drawing

  // Merges are filled dots, other commits hollow ones, and the checked-out commit a bigger filled one.
  graphCell({ row, commit }, colors, width, t) {
    const h = this.rowH(), x = (lane) => PAD + lane * LANE + LANE / 2, paths = new Map();
    // One stroked path per color: a row is a handful of paints, however many lanes cross it.
    for (const [a, ya, b, yb, c] of row.segments) {
      const color = colors[c % colors.length], from = ya * h, to = yb * h, mid = (from + to) / 2;
      const p = (paths.get(color) ?? PathBuilder.stroke(1.5)).move_to(x(a), from);
      paths.set(color, a === b ? p.line_to(x(b), to) : p.cubic_bezier_to(x(b), to, x(a), mid, x(b), mid));
    }
    const color = colors[row.lane % colors.length], size = commit.head ? 10 : 8;
    const dot = div().absolute().left(x(row.lane) - size / 2).top(h / 2 - size / 2).size(size).rounded(size / 2);
    return div().relative().flex_none().w(width).h(h).overflow_hidden()
      .children([...paths].map(([color, p]) => globalThis.window.paint_path(p.build(), color).absolute().top(0).left(0).size_full()))
      .child(commit.head || commit.parents.length > 1 ? dot.bg(color) : dot.bg(t.background).border(1.5).border_color(color));
  }

  chip({ label, text, width }, t, mono) {
    const fg = label.current ? t.accent_foreground : label.kind === "tag" ? t.muted : t.foreground;
    return h_flex().w(width).h(18).flex_none().px(CHIP.PAD).gap(3).items_center().rounded(4).overflow_hidden()
      .bg(label.current ? t.accent : t.raised).border_1().border_color(label.current ? t.accent : t.border)
      .child(icon({ branch: "branch", head: "commit", remote: "cloud", tag: "tag" }[label.kind]).size(10).flex_none().text_color(fg))
      .when(Boolean(text), (e) => e.child(div().flex_none().font_family(mono).text_size(11).text_color(fg).child(text)));
  }

  row(it, look) {
    const { t, mono, colors, shown, graph } = look, h = this.rowH();
    const line = h_flex().id(`r-${it.key}`).w_full().h(h).flex_none().pl(8).pr(10).gap(GAP).items_center().overflow_hidden();
    if (it.kind === "section") {
      return line.font_medium().bg(t.raised + "80").when(it.key !== "s:matches", (e) => e.hover((s) => s.bg(t.hover))
        .child(icon(it.folded ? "chevron-right" : "chevron-down").size(13).flex_none().text_color(t.muted))).child(div().truncate().child(it.text));
    }
    if (it.kind === "note") return line.pl(28).text_color(t.dim).child(it.text);
    if (it.kind === "more") return line.pl(28).text_color(t.accent).hover((s) => s.bg(t.hover)).child(this.loading ? "Loading more commits…" : `Load ${PAGE} more commits`);
    const picked = line.when(this.selected === it.key, (e) => e.bg(t.selected));
    if (it.kind === "uncommitted") {
      const some = this.repo.files.length > 0;
      return picked.when(some, (e) => e.hover((s) => s.bg(t.hover)))
        .child(div().size(8).ml(5).flex_none().rounded(4).border(1.5).border_color(some ? t.ansi3 : t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(some ? t.foreground : t.dim).when(some, (e) => e.font_medium()).child(it.text));
    }
    const { commit } = it, labels = this.labels.get(it.key) ?? [], chips = (width) => fitLabels(labels, width).map((c) => this.chip(c, t, mono));
    return picked.hover((s) => s.bg(t.hover))
      .when(shown.labels, (e) => e.child(h_flex().w(this.cols.labels).flex_none().gap(CHIP.GAP).items_center().overflow_hidden().children(chips(this.cols.labels))))
      .child(this.graphCell(it, colors, graph, t))
      .child(div().w(10).flex_none().text_center().text_color(it.mark === "↓" ? t.ansi4 : t.ansi2).child(it.mark ?? ""))
      .child(h_flex().flex_1().min_w(0).gap(GAP).items_center().overflow_hidden()
        .when(!shown.labels && labels.length > 0, (e) => e.children(chips(150)))
        .child(div().flex_1().min_w(0).truncate().child(commit.subject)))
      .when(shown.author, (e) => e.child(div().w(this.cols.author).flex_none().truncate().text_color(t.muted).child(commit.author)))
      .when(shown.date, (e) => e.child(div().w(this.cols.date).flex_none().truncate().text_color(t.muted).child(formatDate(commit.time))))
      .when(shown.hash, (e) => e.child(div().w(this.cols.hash).flex_none().truncate().font_family(mono).text_size(11).text_color(t.dim).child(commit.hash.slice(0, 8))));
  }

  list(look) {
    return div().flex_1().min_h(0).relative()
      .child(v_virtual_list(this.listId, this.items.length, this.rowH(), (i) => this.items[i]?.key ?? String(i), (range, cx) => {
        const items = this.items.slice(range.start, range.end);
        // Scrolling to the end loads the next page; its row also takes a click.
        if (items.some((it) => it.kind === "more") && !this.loading && this.moreAsked !== this.limit) {
          this.moreAsked = this.limit;
          cx.spawn(async (cx) => this.loadMore(cx));
        }
        return items.map((it) => this.row(it, look));
      })
        // Rows of a virtual list can't hold their own handlers: the list reports the row's key.
        .on_item_click((key, cx) => this.clicked(key, cx)).size_full())
      .child(Scrollbar.vertical(this.listId).viewport_from_layout().absolute().inset_0());
  }

  columns({ t, shown, graph }) {
    const head = (text, w) => div().w(w).flex_none().truncate().child(text);
    // Handles stand in for the rows' gaps, 1 px wider on each side.
    const handle = (key) => div().id(`changes-col-${key}`).w(GAP + 2).mx(-1).h_full().flex_none().flex().justify_center().cursor_col_resize()
      .on_mouse_down("left", (e, cx) => this.startDrag(key, e, cx)).hover((s) => s.bg(t.border))
      .child(div().w(1).h_full().bg(this.drag?.key === key ? t.accent : t.border));
    const titles = { author: "Author", date: "Date", hash: "ID" };
    return h_flex().h(24).flex_none().pl(8).pr(10).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.muted)
      .when(shown.labels, (e) => e.child(head("Branch / Tag", this.cols.labels)).child(handle("labels")))
      .child(head("Graph", graph)).child(handle("graph")).child(div().flex_1().min_w(0).pl(10 + GAP).truncate().child("Message"))
      .children(["author", "date", "hash"].filter((k) => shown[k]).flatMap((k) => [handle(k), head(titles[k], this.cols[k])]));
  }

  button(id, glyph, tip, text, t, action) {
    return h_flex().id(id).tooltip(tip).h(26).px(7).gap(5).flex_none().items_center().rounded(6).text_size(12).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(action)
      .child(icon(glyph).size(13).flex_none()).when(Boolean(text), (e) => e.child(text));
  }

  header(t) {
    const { repo } = this, ready = this.state === "ready", busy = this.fetching.has(`${this.on}\0${repo?.root}`);
    const where = repo?.current ?? (repo?.head ? `detached at ${repo.head.slice(0, 8)}` : null);
    return h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(13).font_semibold().child("Changes"))
      .when(ready && Boolean(where), (e) => e.child(h_flex().h(22).px(7).gap(5).min_w(0).items_center().rounded(6).bg(t.accent + "26").text_color(t.accent)
        .child(icon(repo.current ? "branch" : "commit").size(12).flex_none()).child(div().min_w(0).truncate().text_size(11.5).font_medium().child(where))))
      .child(div().flex_1())
      .when(ready && Boolean(repo.head), (e) => e.child(h_flex().id("changes-filter").w(190).min_w(90).h(26).px(8).gap(6).items_center().rounded(6).cursor_text()
        .border_1().border_color(this.typing ? t.accent : t.border).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(icon("search").size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
        .when(Boolean(this.filter), (e) => e.child(div().id("changes-filter-clear").flex_none().px(3).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.clearFilter(cx)).child("×")))))
      .when(ready && repo.remotes.length > 0, (e) => e.child(this.button("changes-fetch", "fetch", "Get news of the remote's branches; changes none of yours", busy ? "Fetching…" : "Fetch", t, (_e, cx) => this.fetch(cx))))
      .child(this.button("changes-refresh", "refresh", "Refresh", null, t, (_e, cx) => { this.refresh(cx); cx.notify(); }));
  }

  clearFilter(cx) { this.input.set_value(""); this.setFilter("", cx); this.handle.focus(); cx.notify(); }

  detailsPane(t, mono) {
    const commit = this.target(), d = this.details;
    if (!commit) return div();
    const link = (id, text, action) => div().id(id).flex_none().px(6).py(1).rounded(4).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(text);
    const strip = (title, content) => v_flex().flex_none().h(this.detailHeight())
      // The top edge drags to set the height.
      .child(div().id("changes-details-edge").h(6).w_full().flex_none().border_t(1).border_color(t.border).cursor_row_resize()
        .on_mouse_down("left", (e, cx) => this.startDrag("detail", e, cx)).hover((s) => s.bg(t.accent)))
      .child(h_flex().h(30).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).text_size(11.5).children(title)
        .child(link("changes-details-close", "×", (_e, cx) => { this.close(); cx.notify(); })))
      .child(content);
    if (this.diff) {
      const { rows, file, width } = this.diff;
      return strip([link("changes-diff-back", "← Files", (_e, cx) => { this.diff = null; cx.notify(); }), div().flex_1().min_w(0).truncate().font_family(mono).child(file.path)],
        div().flex_1().min_h(0).relative().font_family(mono).text_size(11)
          .when(!rows, (e) => e.child(div().p(12).text_color(t.dim).child("Loading diff…")))
          .when(Boolean(rows), (e) => e.child(div().id(`${this.diffId}-x`).size_full().overflow_x_scrollbar()
              .child(div().w_full().min_w(width).h_full().child(v_virtual_list(this.diffId, rows.length, DIFF_ROW, (i) => String(i),
                (range) => rows.slice(range.start, range.end).map((r) => this.diffRow(r, t))).size_full())))
            .child(Scrollbar.vertical(this.diffId).viewport_from_layout().absolute().inset_0())));
    }
    let body = v_flex().id("changes-details").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(4);
    const show = (content) => strip([div().flex_1().text_color(t.muted).child(commit.uncommitted ? "Uncommitted changes" : `Commit ${commit.hash.slice(0, 8)}`)], content);
    if (d?.error) return show(body.child(div().text_color(t.ansi1).child(d.error)));
    const fact = (name, value) => h_flex().gap(8).text_size(11.5).child(div().w(64).flex_none().text_color(t.dim).child(name)).child(value.min_w(0).text_color(t.muted));
    if (!commit.uncommitted) {
      // The table already has most of this: it shows at once. A long message scrolls, so the files stay in view.
      const labels = labelsOf(commit), when = new Date(commit.time * 1000);
      const text = (d?.message ?? "").split("\n").slice(1).join("\n").trim();
      body = body.child(div().font_semibold().child(commit.subject))
        .when(Boolean(text), (e) => e.child(v_flex().id("changes-message").max_h(116).flex_none().mb(4).overflow_y_scrollbar().text_color(t.muted).children(text.split("\n").map((l) => div().child(l || " ")))))
        .child(fact("ID", div().truncate().font_family(mono).child(commit.hash)))
        .child(fact("Author", div().truncate().child(`${commit.author} <${commit.email}>`)))
        .child(fact("Date", div().child(`${when.toDateString()} ${formatDate(commit.time, when).replace(/^\S+ /, "")}`)))
        .when(commit.parents.length > 0, (e) => e.child(fact(commit.parents.length > 1 ? "Parents" : "Parent", div().truncate().font_family(mono).child(commit.parents.map((p) => p.slice(0, 8)).join(", ")))))
        .when(labels.length > 0, (e) => e.child(fact("Labels", h_flex().flex_wrap().gap(CHIP.GAP).children(labels.map((l) => this.chip(fitLabels([l], 1000)[0], t, mono))))));
    }
    if (!d) return show(body.child(div().pt(6).text_size(11.5).text_color(t.dim).child("Loading files…")));
    const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0), total = d.files.length + d.more;
    const counts = (e, a, r) => e.when(a > 0, (e) => e.child(div().flex_none().text_color(t.ansi2).child(`+${a}`))).when(r > 0, (e) => e.child(div().flex_none().text_color(t.ansi1).child(`−${r}`)));
    return show(body
      .child(counts(h_flex().pt(6).pb(2).gap(8).items_center().text_size(11.5).child(div().text_color(t.muted).child(`${total} ${total === 1 ? "file" : "files"}`)), add, del))
      .children(d.files.map((f, i) => {
        const parts = f.path.split("/"), name = parts.pop();
        return counts(h_flex().id(`changes-file-${i}`).h(24).flex_none().px(6).gap(8).items_center().rounded(6).cursor_pointer().text_size(12).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.openDiff(f, cx))
          .child(div().w(12).flex_none().text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" || f.status === "U" ? t.ansi1 : t.ansi3).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().min_w(0).truncate().text_color(t.dim).child(parts.length ? `${parts.join("/")}/` : "")).child(div().min_w(0).truncate().child(name))), f.add, f.del);
      }))
      .when(d.more > 0, (e) => e.child(div().px(6).text_size(11.5).text_color(t.dim).child(`and ${d.more} more`))));
  }

  diffRow({ kind, number, text }, t) {
    if (kind === "@") return div().w_full().px(12).h(DIFF_ROW).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(DIFF_ROW).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(40).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  // Why there's no table.
  empty(t) {
    const { cwd } = location();
    const [glyph, title, text] = {
      loading: ["graph", "Loading history…", ""],
      nofolder: ["folder", "No folder", "Focus a terminal to see its repository."],
      notlocal: ["folder", "Not a folder on this computer", `${cwd} isn't on a drive of this computer.`],
      norepo: ["folder", "Not a Git repository", `${cwd} isn't in one.`],
      error: ["graph", "Can't read the repository", this.error],
    }[this.state];
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(8).px(28).pb(40)
      .child(icon(glyph).size(22).text_color(this.state === "error" ? t.ansi1 : t.dim))
      .child(div().text_size(13.5).font_semibold().child(title))
      .when(Boolean(text), (e) => e.child(div().max_w(320).text_center().text_size(12).text_color(t.muted).child(text)));
  }

  render(cx) {
    const { cwd, on } = location();
    if (!this.idle() && (this.due || JSON.stringify([cwd, on]) !== this.context)) this.refresh(cx);
    this.readSizes();
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono", ready = this.state === "ready";
    const look = { t, mono, colors: laneColors(t), shown: columnsFor(this.width), graph: this.graphWidth() };
    return v_flex().id("my-changes").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(12.5).track_focus(this.handle)
      .on_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .on_hover((hovered, cx) => { if (!hovered) this.endDrag(cx); })
      .on_key_down((e, cx) => {
        // Esc clears the filter being typed, else closes the diff, then the details, then clears a filter left on.
        if (e.key !== "escape" || !(this.typing || this.selected || this.filter)) return;
        if (this.typing || !this.selected) this.clearFilter(cx); else if (this.diff) this.diff = null; else this.close();
        cx.stop_propagation(); cx.notify();
      })
      .on_size_change((size, cx) => {
        const zoom = settings().zoom ?? 1, width = Math.round(size.width / zoom), height = Math.round(size.height / zoom);
        if (width === this.width && height === this.height) return;
        this.width = width; this.height = height;
        cx.notify();
      })
      .child(this.header(t))
      .when(!ready, (e) => e.child(this.empty(t)))
      .when(ready, (e) => e.child(this.columns(look)).child(this.list(look)).when(Boolean(this.selected), (e) => e.child(this.detailsPane(t, mono))));
  }
}
