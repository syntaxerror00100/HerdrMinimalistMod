// Reading Git for the Changes panel: the commands, their parsing, and what they
// add up to. No herdr imports, so Node can test it: exec(program, args, { cwd, on })
// is passed in. Commands are argument lists, never a shell line.
// Adapted from Git Graph (MIT, LICENSE-git-graph.txt): https://github.com/rabeeh-ta/herdr-git-graph

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// an agent committing in the same folder never meets a lock of ours, and the folder
// watch never wakes for the panel's own reads.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const STATUS = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"];
// The panel's one command that isn't a read: it moves remote branches (origin/...) only.
export const fetchArgs = ["fetch", "--all"];

// What a repository with no commits is compared with.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const MATCHES = 300, OUTGOING_MAX = 2000;
const INCOMING_MAX = 300, FILES_MAX = 500, DIFF_LINES = 3000, LINE_MAX = 2000;

// Git's fields hold no NUL; -z ends each seven-field record with one.
const FORMAT = "%H%x00%P%x00%an%x00%ae%x00%at%x00%D%x00%s";
const log = (limit, ...what) => ["log", "-z", "--no-show-signature", "--date-order", "--decorate=full", `-n${limit}`, `--format=${FORMAT}`, ...what];
const lines = (text) => text.split("\n").filter(Boolean);
const objectId = (s) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s);

// Git's own words, without its hints.
export function gitError(result) {
  const words = (result.stderr || result.stdout || "").split("\n").map((l) => l.trimEnd()).filter((l) => l && !l.startsWith("hint:"));
  return words.slice(-6).join("\n") || `git exited with ${result.code}`;
}

// The labels on a commit, from %D with full names.
export function parseRefs(text) {
  const refs = [];
  for (let name of text ? text.split(", ") : []) {
    const head = name.startsWith("HEAD -> ");
    if (head) name = name.slice(8);
    if (name === "HEAD") refs.push({ kind: "detached", name });
    else if (name.startsWith("refs/heads/")) refs.push({ kind: "branch", name: name.slice(11), head });
    else if (name.startsWith("tag: refs/tags/")) refs.push({ kind: "tag", name: name.slice(15) });
    else if (name.startsWith("refs/remotes/") && !name.endsWith("/HEAD")) refs.push({ kind: "remote", name: name.slice(13) });
  }
  return refs;
}

export function parseLog(text) {
  if (!text) return [];
  const fields = text.split("\0");
  if (fields.pop() !== "" || fields.length % 7 !== 0) throw new Error("Can't read Git's history output");
  const commits = [];
  for (let i = 0; i < fields.length; i += 7) {
    const [hash, parents, author, email, time, refs, subject] = fields.slice(i, i + 7);
    const commit = { hash, parents: parents ? parents.split(" ") : [], author, email, time: Number(time), refs: parseRefs(refs), subject };
    if (![hash, ...commit.parents].every(objectId)) throw new Error("Can't read Git's history output");
    commit.head = commit.refs.some((r) => r.head || r.kind === "detached");
    commits.push(commit);
  }
  return commits;
}

// One NUL-terminated "XY path" per file.
export function parseStatus(text) {
  return text.split("\0").filter(Boolean).map((entry) => {
    const xy = entry.slice(0, 2), untracked = xy === "??";
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    const status = conflict ? "U" : xy.includes("D") ? "D" : untracked || xy.includes("A") ? "A" : "M";
    return { path: entry.slice(3), status, untracked };
  });
}

// `--name-status -z` ("M\0path\0") with the counts of `--numstat -z` ("1\t2\tpath\0"):
// NUL-ended, so a name with spaces, quotes or accents comes as it is.
function parseCounts(text) {
  const counts = new Map();
  for (const entry of text.split("\0").filter(Boolean)) {
    const [add, del, ...path] = entry.split("\t");
    counts.set(path.join("\t"), { add: Number(add) || 0, del: Number(del) || 0, binary: add === "-" });
  }
  return counts;
}
function parseNames(text) {
  const parts = text.split("\0").filter(Boolean), files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ path: parts[i + 1], status: parts[i][0] });
  return files;
}

const reader = (exec, cwd, on) => (...args) => exec("git", [...READ, ...args], { cwd, on });
async function must(result) {
  const r = await result;
  if (r.code !== 0) throw new Error(gitError(r));
  return r.stdout;
}

export async function readStatus(exec, root, on) {
  return parseStatus(await must(reader(exec, root, on)(...STATUS)));
}

// Everything the table shows for the repository `cwd` is in, or { state: "norepo" }.
//   incoming: commits on the upstream branch that aren't here.
//   outgoing: hashes of commits here that aren't on the upstream; without one (never
//     pushed, deleted there, detached HEAD), those on no remote branch at all. Null in
//     a repository without remotes: there's nowhere to push.
//   gitDir: where its refs are; a linked worktree's are in the main checkout's .git.
//   signature: changes when anything shown but the files does.
export async function readRepository(exec, cwd, on, { limit }) {
  const git = reader(exec, cwd, on);
  // One commit past the page says whether there are more.
  const [top, common, history, head, branch, upstream, remotes, status] = await Promise.all([
    git("rev-parse", "--show-toplevel"), git("rev-parse", "--path-format=absolute", "--git-common-dir"), git(...log(limit + 1, "HEAD")), git("rev-parse", "--verify", "-q", "HEAD"),
    git("symbolic-ref", "-q", "--short", "HEAD"), git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"),
    git("remote"), git(...STATUS)]);
  if (top.code !== 0) {
    if (/not a git repository/i.test(top.stderr)) return { state: "norepo" };
    throw new Error(gitError(top));
  }
  const repo = { root: top.stdout.trim(), gitDir: common.code === 0 ? common.stdout.trim() : null, head: null, current: null, upstream: null, remotes: lines(remotes.stdout),
    base: [], hasMore: false, incoming: [], outgoing: null, files: parseStatus(await must(status)) };
  if (branch.code === 0) repo.current = branch.stdout.trim();
  let ahead = { stdout: "" }, behind = { stdout: "" };
  // Without a HEAD there are no commits yet.
  if (head.code === 0) {
    repo.head = head.stdout.trim();
    const commits = parseLog(await must(history));
    repo.base = commits.slice(0, limit); repo.hasMore = commits.length > limit;
    if (upstream.code === 0) repo.upstream = upstream.stdout.trim();
    if (repo.upstream) {
      [ahead, behind] = await Promise.all([git("rev-list", `-n${OUTGOING_MAX}`, "@{u}..HEAD"), git(...log(INCOMING_MAX, "HEAD..@{u}"))]);
      repo.incoming = parseLog(await must(behind));
    } else if (repo.remotes.length) ahead = await git("rev-list", `-n${OUTGOING_MAX}`, "HEAD", "--not", "--remotes");
    if (repo.upstream || repo.remotes.length) repo.outgoing = new Set(lines(await must(ahead)));
  }
  repo.signature = [history.stdout, head.stdout, branch.stdout, repo.upstream, remotes.stdout, ahead.stdout, behind.stdout].join("\0");
  return repo;
}

// Commits of the branch whose message or author contains the text, or whose ID starts
// with it: Git walks the whole history, not just what's loaded. Newest first.
export async function searchHistory(exec, root, on, text) {
  const git = reader(exec, root, on), plain = ["-i", "--fixed-strings"];
  const byId = async () => {
    if (!/^[0-9a-f]{4,64}$/i.test(text)) return "";
    const id = await git("rev-parse", "--verify", "-q", `${text}^{commit}`);
    if (id.code !== 0) return "";
    const hash = id.stdout.trim();
    return (await git("merge-base", "--is-ancestor", hash, "HEAD")).code === 0 ? must(git(...log(1, hash))) : "";
  };
  const found = await Promise.all([must(git(...log(MATCHES, ...plain, `--grep=${text}`, "HEAD"))), must(git(...log(MATCHES, ...plain, `--author=${text}`, "HEAD"))), byId()]);
  const commits = new Map(found.flatMap(parseLog).map((c) => [c.hash, c]));
  return [...commits.values()].sort((a, b) => b.time - a.time).slice(0, MATCHES);
}

// A commit's message and files (against its first parent), or the uncommitted files.
// `more`: how many files past the first 500 aren't listed.
export async function readDetails(exec, root, on, commit, { files = [], head = null } = {}) {
  const git = reader(exec, root, on), plain = ["--no-renames", "--no-ext-diff", "--no-color"];
  let list = files, counts, about = { message: "", author: "", email: "" };
  if (commit.uncommitted) counts = parseCounts(await must(git("diff", ...plain, "--numstat", "-z", head ?? EMPTY_TREE)));
  else {
    const what = commit.parents.length ? ["diff", ...plain, commit.parents[0], commit.hash] : ["diff-tree", "--root", "--no-commit-id", "-r", ...plain, commit.hash];
    const [body, names, numbers] = await Promise.all([must(git("show", "-s", "--no-show-signature", "--format=%an%x00%ae%x00%B", commit.hash)),
      must(git(...what, "--name-status", "-z")), must(git(...what, "--numstat", "-z"))]);
    const [author, email, message] = body.split("\0");
    about = { message: message.trim(), author, email };
    list = parseNames(names); counts = parseCounts(numbers);
  }
  return { ...about, more: Math.max(0, list.length - FILES_MAX),
    files: list.slice(0, FILES_MAX).map((f) => ({ ...f, ...(counts.get(f.path) ?? { add: 0, del: 0, binary: false }) })) };
}

// Numbers each diff line once, so a frame only draws the rows on screen. Null: no text changes.
export function diffRows(text) {
  const all = text.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
  if (first < 0) return null;
  let old = 0, next = 0;
  const rows = all.slice(first, first + DIFF_LINES).map((raw) => {
    const line = (raw.length > LINE_MAX ? raw.slice(0, LINE_MAX) + "…" : raw).replace(/\r$/, "");
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (at) { old = +at[1]; next = +at[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    // Text draws a tab as nothing.
    const words = line.slice(1).replace(/\t/g, "    ") || " ";
    if (kind === "-") return { kind, number: old++, text: words };
    if (kind === "+") return { kind, number: next++, text: words };
    if (kind === " ") { old++; return { kind, number: next++, text: words }; }
    return { kind: "", text: line };
  });
  if (all.length > first + DIFF_LINES) rows.push({ kind: "@", text: `Only the first ${DIFF_LINES} lines are shown` });
  return rows;
}

export async function readDiff(exec, readText, root, on, commit, file, head) {
  if (commit.uncommitted && file.untracked) {
    const text = await readText(`${root}/${file.path}`);
    if (text === null || text.includes("\0")) return [{ kind: "", text: "Can't preview this file (binary, too large or unreadable)" }];
    if (!text) return [{ kind: "", text: "Empty file" }];
    return diffRows(`@@ -0,0 +1 @@\n${text.replace(/\n$/, "").split("\n").map((l) => `+${l}`).join("\n")}`);
  }
  // A path is a name here, never a pattern: one with [ ] or * would match other files.
  const plain = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const what = commit.uncommitted ? ["diff", ...plain, head ?? EMPTY_TREE] : commit.parents.length ? ["diff", ...plain, commit.parents[0], commit.hash]
    : ["show", "--no-show-signature", ...plain, "--format=", commit.hash];
  const text = await must(reader(exec, root, on)("--literal-pathspecs", ...what, "--", file.path));
  return diffRows(text) ?? [{ kind: "", text: file.binary ? "Binary file changed" : "No text changes" }];
}
