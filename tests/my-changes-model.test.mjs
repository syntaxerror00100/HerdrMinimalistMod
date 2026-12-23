// What the Changes panel's table shows: rows, labels, columns, dates.
// Run: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../mods/my-changes/model.js";

const id = (n) => String(n).padStart(40, "0");
const commit = (n, parents, more = {}) => ({ hash: id(n), parents: parents.map(id), subject: `c${n}`, author: "Ana", time: 1000 - n, refs: [], head: false, ...more });
// 1 and 2 aren't pushed; 3 merges 5 into 4; 9 is on the remote only.
const repo = (more = {}) => ({ root: "C:/r", head: id(1), current: "main", upstream: "origin/main", remotes: ["origin"], hasMore: false,
  base: [commit(1, [2], { head: true }), commit(2, [3]), commit(3, [4, 5]), commit(4, [6]), commit(5, [6]), commit(6, [])],
  incoming: [commit(9, [3])], outgoing: new Set([id(1), id(2)]), files: [{ path: "a" }, { path: "b" }, { path: "c" }], ...more });
const text = (items) => items.filter((i) => i.text).map((i) => i.text);

test("uncommitted first, then Incoming, then Local History", () => {
  const { items, lanes } = M.buildItems(repo());
  assert.deepEqual(text(items), ["Uncommitted changes (3 files)", "Incoming (1)", "Local History (2 outgoing)"]);
  assert.deepEqual(items.map((i) => i.key), ["*", "s:incoming", id(9), "s:local", ...[1, 2, 3, 4, 5, 6].map(id)]);
  assert.deepEqual(items.filter((i) => i.mark).map((i) => [i.commit.subject, i.mark]), [["c9", "↓"], ["c1", "↑"], ["c2", "↑"]]);
  assert.equal(lanes, 2);
  assert.ok(items.filter((i) => i.kind === "commit").every((i) => i.row.segments.length || !i.commit.parents.length));
});

test("the headings say what the numbers mean", () => {
  const headings = (more) => text(M.buildItems(repo(more)).items);
  assert.deepEqual(headings({ files: [], incoming: [], outgoing: new Set() }), ["No uncommitted changes", "Incoming (0)", "Local History (0 outgoing)"]);
  assert.deepEqual(headings({ files: [{ path: "a" }] })[0], "Uncommitted changes (1 file)");
  assert.deepEqual(headings({ upstream: null, incoming: [], outgoing: new Set([id(1), id(2), id(3)]) }).slice(1), ["Local History (3 not on any remote)"]);
  assert.deepEqual(headings({ upstream: null, incoming: [], outgoing: new Set() }).slice(1), ["Local History (0 outgoing)"]);
  assert.deepEqual(headings({ upstream: null, incoming: [], remotes: [], outgoing: null }).slice(1), ["Local History (no remote)"]);
  assert.equal(headings({ outgoing: new Set(Array.from({ length: 2000 }, (_x, i) => id(i))) })[2], "Local History (2000+ outgoing)");
  assert.equal(headings({ incoming: Array.from({ length: 300 }, (_x, i) => commit(i + 50, [])) })[1], "Incoming (300+)");
});

test("a repository with no commits", () => {
  const { items } = M.buildItems(repo({ base: [], head: null, incoming: [], upstream: null, remotes: [], outgoing: null }));
  assert.deepEqual(items.map((i) => [i.kind, i.text]), [["uncommitted", "Uncommitted changes (3 files)"], ["section", "Local History (no remote)"], ["note", "No commits yet"]]);
});

test("a folded section keeps its heading only", () => {
  const { items } = M.buildItems(repo({ hasMore: true }), { folded: { local: true } });
  assert.deepEqual(items.map((i) => i.key), ["*", "s:incoming", id(9), "s:local"]);
  assert.equal(items[3].folded, true);
  assert.equal(M.buildItems(repo({ hasMore: true })).items.at(-1).kind, "more");
});

test("filter matches replace the sections, without lines", () => {
  const r = repo(), { items } = M.buildItems(r, { matches: [r.base[1], r.base[3]] });
  assert.deepEqual(items.map((i) => i.key), ["*", "s:matches", id(2), id(4)]);
  assert.deepEqual(items[1].text, "Matches (2)");
  assert.deepEqual(items[2].row, { lane: 0, segments: [] });
  assert.equal(items[2].mark, "↑");
  assert.equal(items[3].mark, undefined);
  assert.deepEqual(M.buildItems(r, { matches: [] }).items.map((i) => i.text), ["Uncommitted changes (3 files)", "Matches (0)", "Nothing in this branch's history matches"]);
  assert.equal(M.buildItems(r, { matches: Array.from({ length: 300 }, (_x, i) => commit(i + 50, [])) }).items[1].text, "Matches (first 300)");
});

test("labels: checked out first, then branches, remotes, tags", () => {
  const refs = [{ kind: "tag", name: "v1" }, { kind: "remote", name: "origin/main" }, { kind: "branch", name: "old" }, { kind: "branch", name: "main", head: true }];
  assert.deepEqual(M.labelsOf({ refs }).map((l) => [l.kind, l.name, l.current]), [["branch", "main", true], ["branch", "old", false], ["remote", "origin/main", false], ["tag", "v1", false]]);
  assert.deepEqual(M.labelsOf({ refs: [{ kind: "detached", name: "HEAD" }] }), [{ kind: "head", name: "HEAD", current: true }]);
});

test("labels fit their column: the first with text, the others as icons", () => {
  const labels = [{ kind: "tag", name: "release-7.417572120261203" }, { kind: "tag", name: "b" }, { kind: "branch", name: "c" }];
  const chips = M.fitLabels(labels, 130);
  assert.equal(chips.length, 3);
  assert.ok(chips[0].text.startsWith("…") && labels[0].name.endsWith(chips[0].text.slice(1)), chips[0].text);
  assert.deepEqual(chips.slice(1).map((c) => c.text), ["", ""]);
  assert.ok(chips.reduce((n, c) => n + c.width, M.CHIP.GAP * 2) <= 130);
  assert.equal(M.fitLabels([labels[1]], 130)[0].text, "b");
  assert.deepEqual(M.fitLabels([], 130), []);
  // Many labels leave room for the first one's text.
  const many = M.fitLabels(Array.from({ length: 12 }, (_x, i) => ({ kind: "tag", name: `some-long-tag-name-${i}` })), 130);
  assert.ok(many[0].text.length >= 5 && many.reduce((n, c) => n + c.width + M.CHIP.GAP, 0) <= 130 + M.CHIP.GAP);
});

test("columns go as the panel narrows: ID, Date, Author, then labels", () => {
  const shown = (w) => Object.entries(M.columnsFor(w)).filter(([, on]) => on).map(([k]) => k);
  const steps = [1200, 760, 680, 600, 520, 368].map(shown);
  assert.deepEqual(steps[0], ["labels", "author", "date", "hash"]);
  assert.deepEqual(steps[1], ["labels", "author", "date", "hash"]);
  assert.deepEqual(steps[2], ["labels", "author", "date"]);
  assert.deepEqual(steps[3], ["labels", "author"]);
  assert.deepEqual(steps[4], ["labels"]);
  assert.deepEqual(steps[5], []);
});

test("dates: the time this year, the year before it", () => {
  const at = (...a) => new Date(...a).getTime() / 1000, now = new Date(2026, 11, 23);
  assert.equal(M.formatDate(at(2026, 11, 12, 10, 32), now), "12/12 10:32 AM");
  assert.equal(M.formatDate(at(2026, 0, 3, 0, 5), now), "1/3 12:05 AM");
  assert.equal(M.formatDate(at(2026, 0, 3, 12, 5), now), "1/3 12:05 PM");
  assert.equal(M.formatDate(at(2025, 10, 27, 15, 13), now), "11/27/2025");
});

test("whether the panel shows, from the layout", () => {
  const layout = (panel, active, files = {}) => ({ type: "row", children: [{ id: "main", content: { tab: "active" } },
    { id: "panel", ...panel, children: [{ type: "stack", active, children: [{ id: "files", content: { mod: "files" }, ...files }, { id: "changes", content: { mod: "my-changes" } }] }] }] });
  assert.equal(M.shownIn(layout({}, "changes"), "my-changes"), true);
  assert.equal(M.shownIn(layout({ hidden: true }, "changes"), "my-changes"), false);
  assert.equal(M.shownIn(layout({}, "files"), "my-changes"), false);
  assert.equal(M.shownIn(layout({}, "gone", { hidden: true }), "my-changes"), true);
  assert.equal(M.shownIn({ type: "row", children: [] }, "my-changes"), null);
  assert.equal(M.shownIn(null, "my-changes"), null);
});

test("only folders on this computer's disks", () => {
  assert.equal(M.isLocalPath("C:\\work", "windows"), true);
  assert.equal(M.isLocalPath("d:/work", "windows"), true);
  for (const p of ["\\\\server\\share", "\\\\?\\C:\\x", "//server/share", "/c/work", "C:\\a\nb", "", null, undefined]) assert.equal(M.isLocalPath(p, "windows"), false, String(p));
  assert.equal(M.isLocalPath("/home/x", "linux"), true);
  assert.equal(M.isLocalPath("C:\\work", "macos"), false);
});
