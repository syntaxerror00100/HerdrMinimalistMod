// The Changes panel's Git reading, against throwaway repositories with a bare remote.
// Run: node --test "tests/*.test.mjs"
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as G from "../mods/my-changes/git.js";

const base = mkdtempSync(join(tmpdir(), "my-changes-"));
const emptyConfig = join(base, "gitconfig");
let clock = 1767225600; // 2026-01-01, a minute per commit: the order is certain
const env = (extra = {}) => ({ ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1", ...extra });
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env: env(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function commit(cwd, message, { file = `${message.split(" ")[0]}.txt`, author = "Ana" } = {}) {
  clock += 60;
  writeFileSync(join(cwd, file), message);
  sh(cwd, "add", "-A");
  execFileSync("git", ["commit", "-qm", message], { cwd, stdio: "ignore", env: env({
    GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: `${author}@x`, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: `${author}@x`,
    GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` }) });
}
// Herdr's exec: (program, args, { cwd, on, timeout }).
const calls = [];
const exec = async (cmd, args, { cwd }) => {
  calls.push(args);
  const r = spawnSync(cmd, args, { cwd, env: env(), encoding: "utf8" });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
const readText = async (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
const read = (cwd, opts = { limit: 300 }) => G.readRepository(exec, cwd, null, opts);
const subjects = (commits) => commits.map((c) => c.subject);
const make = (name) => { const dir = join(base, name); sh(base, "init", "-q", "-b", "main", dir); return dir; };
const snapshot = (dir) => readdirSync(dir, { recursive: true }).sort().map((f) => {
  const s = statSync(join(dir, f)); return s.isFile() ? `${f} ${s.size} ${s.mtimeMs}` : f;
}).join("\n");

let repo, remote;
before(() => {
  writeFileSync(emptyConfig, "");
  remote = join(base, "remote.git");
  sh(base, "init", "-q", "--bare", "-b", "main", remote);
  repo = make("repo");
  commit(repo, "one"); commit(repo, "two");
  sh(repo, "checkout", "-qb", "side"); commit(repo, "side work", { author: "Bo" });
  sh(repo, "checkout", "-q", "main"); commit(repo, "three");
  execFileSync("git", ["merge", "-q", "--no-ff", "side", "-m", "merge side"], { cwd: repo, stdio: "ignore", env: env({
    GIT_AUTHOR_NAME: "Ana", GIT_AUTHOR_EMAIL: "a@x", GIT_COMMITTER_NAME: "Ana", GIT_COMMITTER_EMAIL: "a@x",
    GIT_AUTHOR_DATE: `${clock += 60} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` }) });
  sh(repo, "tag", "v1");
  sh(repo, "remote", "add", "origin", remote);
  sh(repo, "push", "-q", "-u", "origin", "main");
  // Someone else pushes one commit; here, two new ones stay local.
  const other = join(base, "other");
  sh(base, "clone", "-q", remote, other); commit(other, "theirs", { author: "Cy" }); sh(other, "push", "-q");
  sh(repo, "fetch", "-q");
  commit(repo, "local-a"); commit(repo, "local-b");
});
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

test("history, outgoing and incoming of a branch with an upstream", async () => {
  const r = await read(repo);
  assert.equal(r.current, "main");
  assert.equal(r.upstream, "origin/main");
  assert.deepEqual(r.remotes, ["origin"]);
  assert.deepEqual(subjects(r.base), ["local-b", "local-a", "merge side", "three", "side work", "two", "one"]);
  assert.deepEqual(subjects(r.incoming), ["theirs"]);
  assert.deepEqual([...r.outgoing], r.base.slice(0, 2).map((c) => c.hash));
  assert.equal(r.base[0].head, true);
  assert.equal(r.base[2].parents.length, 2);
  assert.deepEqual(r.base[2].refs, [{ kind: "tag", name: "v1" }]);
  assert.equal(r.base[4].author, "Bo");
  assert.equal(r.hasMore, false);
  assert.deepEqual(r.files, []);
});

test("a page at a time", async () => {
  const r = await read(repo, { limit: 3 });
  assert.equal(r.base.length, 3);
  assert.equal(r.hasMore, true);
});

test("the root and everything else read the same from a subfolder", async () => {
  mkdirSync(join(repo, "sub"), { recursive: true });
  const r = await read(join(repo, "sub"));
  assert.equal(r.root.replace(/\\/g, "/").toLowerCase().endsWith("/repo"), true);
  assert.equal(r.base.length, 7);
});

test("a linked worktree's refs are in the main checkout", async () => {
  const dir = join(base, "linked"); sh(repo, "worktree", "add", "-q", "-b", "linked", dir);
  const [main, linked] = [await read(repo), await read(dir)];
  assert.equal(linked.current, "linked");
  assert.equal(linked.gitDir, main.gitDir);
  assert.equal(main.gitDir, `${main.root}/.git`);
  assert.notEqual(linked.root, main.root);
  sh(repo, "worktree", "remove", dir); sh(repo, "branch", "-qD", "linked");
});

test("without an upstream, outgoing is what's on no remote", async () => {
  const dir = join(base, "noup");
  sh(base, "clone", "-q", remote, dir);
  sh(dir, "checkout", "-qb", "work", "--no-track"); commit(dir, "w1"); commit(dir, "w2"); commit(dir, "w3");
  const r = await read(dir);
  assert.equal(r.upstream, null);
  assert.deepEqual(r.incoming, []);
  assert.deepEqual([...r.outgoing], r.base.slice(0, 3).map((c) => c.hash));

  // The upstream branch was deleted (merged and cleaned up): the same count.
  sh(dir, "push", "-q", "-u", "origin", "work"); commit(dir, "w4");
  assert.equal((await read(dir)).upstream, "origin/work");
  sh(dir, "push", "-q", "origin", "--delete", "work"); sh(dir, "fetch", "-q", "--prune");
  const gone = await read(dir);
  assert.equal(gone.upstream, null);
  assert.equal(gone.outgoing.size, 4);

  // Detached, as in the middle of a rebase.
  sh(dir, "checkout", "-q", "--detach");
  const detached = await read(dir);
  assert.equal(detached.current, null);
  assert.equal(detached.outgoing.size, 4);
  assert.equal(detached.base[0].refs[0].kind, "detached");
});

test("without remotes nothing is outgoing", async () => {
  const dir = make("alone"); commit(dir, "only");
  const r = await read(dir);
  assert.deepEqual(r.remotes, []);
  assert.equal(r.outgoing, null);
});

test("a repository with no commits shows its files and their diffs", async () => {
  const dir = make("fresh");
  writeFileSync(join(dir, "staged.txt"), "a\nb\n"); sh(dir, "add", "staged.txt");
  writeFileSync(join(dir, "new.txt"), "c\n");
  const r = await read(dir);
  assert.deepEqual(r.base, []);
  assert.equal(r.head, null);
  assert.deepEqual(r.files.map((f) => [f.path, f.status, f.untracked]), [["staged.txt", "A", false], ["new.txt", "A", true]]);
  const d = await G.readDetails(exec, dir, null, { uncommitted: true }, r);
  assert.deepEqual(d.files.map((f) => [f.path, f.add]), [["staged.txt", 2], ["new.txt", 0]]);
  for (const [file, lines] of [[d.files[0], ["a", "b"]], [d.files[1], ["c"]]]) {
    const rows = await G.readDiff(exec, readText, dir, null, { uncommitted: true }, file, r.head);
    assert.deepEqual(rows.filter((x) => x.kind === "+").map((x) => x.text), lines);
  }
});

test("odd file names keep their name and open their diff", async () => {
  const dir = make("names"), name = "caf\u00e9 [1].txt", other = "caf\u00e9 1.txt";
  commit(dir, "first", { file: name }); commit(dir, "decoy", { file: other });
  // As a pattern, "[1]" would match the other file, which changes in the same commit.
  writeFileSync(join(dir, other), "decoy too");
  commit(dir, "second", { file: name });
  const r = await read(dir), d = await G.readDetails(exec, dir, null, r.base[0], r);
  assert.deepEqual(d.files.find((f) => f.path === name), { path: name, status: "M", add: 1, del: 1, binary: false });
  assert.equal(d.files.length, 2);
  assert.equal(d.message, "second");
  const rows = await G.readDiff(exec, readText, dir, null, r.base[0], d.files.find((f) => f.path === name), r.head);
  assert.deepEqual(rows.filter((x) => x.kind === "+" || x.kind === "-").map((x) => x.kind + x.text), ["-first", "+second"]);
  // The first commit has no parent to compare with.
  const root = r.base[2], rd = await G.readDetails(exec, dir, null, root, r);
  assert.deepEqual(rd.files.map((f) => [f.path, f.status]), [[name, "A"]]);
  assert.equal((await G.readDiff(exec, readText, dir, null, root, rd.files[0], r.head)).some((x) => x.text === "first"), true);
  // And uncommitted.
  writeFileSync(join(dir, name), "third");
  const files = await G.readStatus(exec, dir, null);
  assert.deepEqual(files, [{ path: name, status: "M", untracked: false }]);
  const u = await G.readDetails(exec, dir, null, { uncommitted: true }, { files, head: r.head });
  assert.deepEqual([u.files[0].add, u.files[0].del], [1, 1]);
});

test("a merge shows what it brought in", async () => {
  const r = await read(repo), merge = r.base.find((c) => c.subject === "merge side");
  assert.deepEqual((await G.readDetails(exec, repo, null, merge, r)).files.map((f) => f.path), ["side.txt"]);
});

test("the filter searches message, author and ID over the whole history", async () => {
  const find = async (text) => subjects(await G.searchHistory(exec, repo, null, text));
  assert.deepEqual(await find("LOCAL"), ["local-b", "local-a"]);
  assert.deepEqual(await find("bo"), ["side work"]);
  const all = (await read(repo)).base, one = all[all.length - 1];
  assert.deepEqual(await find(one.hash.slice(0, 8).toUpperCase()), ["one"]);
  assert.deepEqual(await find("no such thing"), []);
  // Plain text, not a pattern, and never an option.
  assert.deepEqual(await find("l.cal"), []);
  assert.deepEqual(await find("--all"), []);
  // A commit of another branch isn't in this one's history.
  const theirs = (await read(repo)).incoming[0];
  assert.deepEqual(await find(theirs.hash.slice(0, 10)), []);
});

test("a person's Git config doesn't change what's read", async () => {
  const plain = await read(repo);
  writeFileSync(emptyConfig, "[log]\n\tshowSignature = true\n\tdate = relative\n[color]\n\tui = always\n[core]\n\tquotePath = true\n[status]\n\tshowUntrackedFiles = no\n[diff]\n\tnoprefix = true\n");
  try {
    writeFileSync(join(repo, "extra.txt"), "x");
    const r = await read(repo);
    assert.deepEqual(subjects(r.base), subjects(plain.base));
    assert.deepEqual(r.files, [{ path: "extra.txt", status: "A", untracked: true }]);
    assert.deepEqual((await G.readDetails(exec, repo, null, r.base[0], r)).files.map((f) => f.path), ["local-b.txt"]);
  } finally { writeFileSync(emptyConfig, ""); rmSync(join(repo, "extra.txt")); }
});

test("reading leaves .git as it was, and only reads", async () => {
  writeFileSync(join(repo, "one.txt"), "edited");
  const was = snapshot(join(repo, ".git"));
  calls.length = 0;
  const r = await read(repo);
  await G.searchHistory(exec, repo, null, "local");
  const d = await G.readDetails(exec, repo, null, { uncommitted: true }, r);
  await G.readDiff(exec, readText, repo, null, { uncommitted: true }, d.files[0], r.head);
  await G.readDetails(exec, repo, null, r.base[0], r);
  assert.equal(snapshot(join(repo, ".git")), was);
  const reads = new Set(["rev-parse", "symbolic-ref", "log", "remote", "status", "rev-list", "merge-base", "diff", "diff-tree", "show"]);
  for (const args of calls) {
    assert.equal(args[0], "--no-optional-locks");
    assert.ok(reads.has(args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-c")), args.join(" "));
  }
  sh(repo, "checkout", "-q", "--", "one.txt");
});

test("what isn't a repository says so, and other failures give Git's words", async () => {
  const dir = join(base, "plain"); mkdirSync(dir);
  assert.deepEqual(await read(dir), { state: "norepo" });
  const refuse = async (cmd, args) => ({ code: 128, stdout: "", stderr: "fatal: detected dubious ownership in repository\nhint: x\n" });
  await assert.rejects(G.readRepository(refuse, dir, null, { limit: 300 }), /dubious ownership/);
});

test("fetch is the only command that isn't a read", () => {
  assert.deepEqual(G.fetchArgs, ["fetch", "--all"]);
});
