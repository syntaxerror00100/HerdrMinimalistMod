// What the Changes panel's table shows, worked out from what git.js read. No herdr
// imports, so Node can test it.
import { layoutLanes } from "./lanes.js";
import { MATCHES, OUTGOING_MAX } from "./git.js";

export const UNCOMMITTED = "*";
const INCOMING_SHOWN = 300;
const NO_LINES = { lane: 0, segments: [] };
const files = (n) => `${n} ${n === 1 ? "file" : "files"}`;
const upTo = (n, max) => (n >= max ? `${max}+` : String(n));

// The table's rows, top to bottom, and how many lanes its graph needs. A row is
//   { key, kind: "uncommitted" | "section" | "commit" | "note" | "more", text, commit, row, mark, folded }
// with row (a commit's place in the graph, see lanes.js) and mark: "↑" not pushed, "↓" not pulled.
// folded: { incoming, local }. matches: the filter's commits, in place of the sections; what's
// between them isn't there, so they get no lines.
export function buildItems(repo, { folded = {}, matches = null } = {}) {
  const items = [{ key: UNCOMMITTED, kind: "uncommitted", text: repo.files.length ? `Uncommitted changes (${files(repo.files.length)})` : "No uncommitted changes" }];
  let lanes = 1;
  const add = (commits, rows, mark) => commits.forEach((commit, i) => items.push({ key: commit.hash, kind: "commit", commit, row: rows[i], mark: mark(commit) }));
  const outgoing = (commit) => (repo.outgoing?.has(commit.hash) ? "↑" : undefined);
  const section = (name, text, commits, mark) => {
    items.push({ key: `s:${name}`, kind: "section", text, folded: Boolean(folded[name]) });
    if (folded[name]) return;
    const { rows, width } = layoutLanes(commits);
    lanes = Math.max(lanes, width);
    add(commits, rows, mark);
  };
  if (matches) {
    items.push({ key: "s:matches", kind: "section", text: `Matches (${matches.length >= MATCHES ? `first ${MATCHES}` : matches.length})` });
    add(matches, matches.map(() => NO_LINES), outgoing);
    if (!matches.length) items.push({ key: "none", kind: "note", text: "Nothing in this branch's history matches" });
    return { items, lanes };
  }
  if (repo.upstream) section("incoming", `Incoming (${upTo(repo.incoming.length, INCOMING_SHOWN)})`, repo.incoming, () => "↓");
  const ahead = repo.outgoing && upTo(repo.outgoing.size, OUTGOING_MAX);
  section("local", `Local History (${!repo.outgoing ? "no remote" : repo.upstream || !repo.outgoing.size ? `${ahead} outgoing` : `${ahead} not on any remote`})`, repo.base, outgoing);
  if (!folded.local && !repo.base.length) items.push({ key: "none", kind: "note", text: "No commits yet" });
  if (!folded.local && repo.hasMore) items.push({ key: "more", kind: "more" });
  return { items, lanes };
}

// A commit's labels: what's checked out, then branches, remote branches, tags.
export function labelsOf(commit) {
  const rank = { head: 1, branch: 1, remote: 2, tag: 3 };
  return commit.refs.map((r) => ({ kind: r.kind === "detached" ? "head" : r.kind, name: r.name, current: r.kind === "detached" || Boolean(r.head) }))
    .sort((a, b) => Number(b.current) - Number(a.current) || rank[a.kind] - rank[b.kind]);
}

// Labels are monospace text in a chip of a known width, so they can be fitted before
// they're drawn. MAX: icons after the first label (the commit's details list every one).
export const CHIP = { CHAR: 6.6, PAD: 5, ICON: 13, GAP: 4, MAX: 2 };
const chipWidth = (chars) => Math.ceil(CHIP.PAD * 2 + CHIP.ICON + chars * CHIP.CHAR) + 2;
const ICON_ONLY = CHIP.PAD * 2 + 12;

// The first label with as much of its name's end as fits (what tells tags apart is
// mostly at the end), the others as icons (text "").
export function fitLabels(labels, width) {
  if (!labels.length) return [];
  const [first, ...others] = labels, icons = others.slice(0, CHIP.MAX).map((label) => ({ label, text: "", width: ICON_ONLY }));
  const room = Math.max(1, Math.floor((width - icons.length * (ICON_ONLY + CHIP.GAP) - chipWidth(0)) / CHIP.CHAR));
  const text = first.name.length <= room ? first.name : `…${room > 1 ? first.name.slice(1 - room) : ""}`;
  return [{ label: first, text, width: chipWidth(text.length) }, ...icons];
}

// Which columns fit: ID goes first, then Date, then Author, then Branch / Tag (its labels
// move into the message).
export const columnsFor = (width) => ({ labels: width >= 460, author: width >= 560, date: width >= 640, hash: width >= 720 });

const pad = (n) => String(n).padStart(2, "0");
export function formatDate(seconds, now = new Date()) {
  const d = new Date(seconds * 1000), day = `${d.getMonth() + 1}/${d.getDate()}`;
  if (d.getFullYear() !== now.getFullYear()) return `${day}/${d.getFullYear()}`;
  return `${day} ${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`;
}

// Whether the layout shows this mod now: false in a hidden panel or behind another child of
// its stack, null when the layout doesn't hold it (it's in a pane).
export function shownIn(node, mod, visible = true) {
  if (!node) return null;
  const here = visible && !node.hidden;
  if (node.content?.mod === mod) return here;
  const children = node.children ?? [], open = children.filter((c) => !c.hidden);
  const front = node.type === "stack" ? open.find((c) => c.id === node.active) ?? open[0] : null;
  for (const child of children) {
    const found = shownIn(child, mod, here && (!front || child === front));
    if (found !== null) return found;
  }
  return null;
}

// A path on this computer's disks: a drive letter (Windows) or "/". The folder comes from the
// terminal, and a program in it can set it to anything: starting Git in \\server\share would
// sign in to that server.
export const isLocalPath = (path, platform) => typeof path === "string" && !/[\u0000-\u001f]/.test(path)
  && (platform === "windows" ? /^[A-Za-z]:[\\/]/.test(path) : path.startsWith("/"));
