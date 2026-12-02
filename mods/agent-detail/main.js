// Agent detail: what the agents in the shown tab are doing, sub-agents included:
// each one's name, model, effort, tokens, time running and current activity.
//
// Claude Code reports through the Claude Code mod `herdr-agent-feed`, which writes
// ~/.claude/herdr-agents/<terminal>.json while its session runs in a Herdr terminal.
// Other agents (and Claude Code without that mod) show Herdr's own status only.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, home, readTextFile, watchFolder, checking, window, layout, exec } from "herdr";

// The feed rewrites its file at least every 15 s while its session lives.
const STALE_MS = 45000;
const ICONS = "mods/workspace-chrome";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Drops a status glyph or spinner an agent puts before its title ("✳ Fix login").
const cleanTitle = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

function tokens(n) {
  if (n == null) return "–";
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, "")}M`;
}

function duration(ms) {
  if (ms == null || !(ms >= 0)) return "";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

// "claude-opus-5-5" → "Opus 5.5", "claude-haiku-4-5-20251001" → "Haiku 4.5",
// "claude-sonnet-4-6[1m]" → "Sonnet 4.6 1M"; anything else as given.
function modelName(id) {
  if (!id) return null;
  const big = /\[1m\]/i.test(id) ? " 1M" : "";
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/i.exec(id);
  if (!m) return id.replace(/\[1m\]/i, "") + big;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}${big}`;
}

const clock = (ms) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
};

// A theme color with alpha, when it has none of its own.
const tint = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c + a : c);

// The Claude Code status line's colors (~/.claude/statusline.sh): the model in
// cyan, the effort by level. Taken from the theme's terminal colors, so they
// match what the terminal draws.
const EFFORT_ANSI = { low: "ansi8", medium: "ansi2", high: "ansi3", xhigh: "ansi5", max: "ansi1" };
const modelColor = (t) => t.ansi6 ?? t.muted;
const effortColor = (t, level) => t[EFFORT_ANSI[level]] ?? t.muted;

// How long a click's view switch shows before the feed confirms it.
const PENDING_MS = 4000;
const NOTICE_MS = 8000;

// A sub-agent's status as one of the panel's looks.
const LOOK = { running: "working", pending: "working", waiting: "blocked", idle: "idle", completed: "done", failed: "failed", killed: "killed" };
const WORD = { working: "Working", blocked: "Needs you", idle: "Idle", done: "Done", failed: "Failed", killed: "Stopped" };
const isLive = (a) => LOOK[a.status] === "working" || LOOK[a.status] === "blocked";

// The sub-agents Claude Code's own agent list (under its prompt) shows: an
// agent leaves it when it ends or, as a teammate, a while after it goes idle.
// A feed from before `listed` existed shows them all.
const listedAgents = (feed) => (feed?.agents ?? []).filter((a) => a.listed !== false);

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class AgentDetail extends View {
  init(_props, cx) {
    this.dir = `${home().replace(/[\\/]+$/, "")}/.claude/herdr-agents`;
    this.feeds = new Map();
    this.addresses = [];
    this.key = null;
    this.open = new Set();
    this.foldDone = new Set();
    // A view switch asked for by a click ({ address, agentId, at }), and why one failed.
    this.pending = null;
    this.notice = null;
    this.watching = false;
    this.tick = 0;
    this.live = false;
    if (checking()) return;
    // Data comes from the folder watch; this clock only moves the running timers
    // (and retries the watch while the feed folder doesn't exist yet).
    cx.timer.every(1000, (cx) => {
      if (window() && !window().visible) return;
      this.tick++;
      if (!this.watching && this.tick % 5 === 0) {
        this.startWatch(cx);
        cx.spawn(async (cx) => { await this.load(this.addresses); cx.notify(); });
        return;
      }
      if (this.isShown() && (this.live || this.tick % 15 === 0)) cx.notify();
    });
  }

  isShown() {
    return !find(layout(), "agent-detail")?.hidden;
  }

  startWatch(cx) {
    if (this.watching || checking()) return;
    this.watching = true;
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const batch = await watchFolder(this.dir);
          if (batch.length === 0) break;
          const wanted = this.addresses;
          const hit = batch.some((p) => /herdr-agents[\\/]?$/.test(p) || wanted.some((a) => new RegExp(`[\\\\/]${a}\\.json$`).test(p)));
          if (hit) {
            await this.load(wanted);
            cx.notify();
          }
        }
      } catch {
        // No feed folder yet: the clock tries again.
      }
      this.watching = false;
    });
  }

  async load(addresses) {
    const next = new Map();
    await Promise.all(addresses.filter((a) => !a.includes("/")).map(async (a) => {
      try {
        const text = await readTextFile(`${this.dir}/${a}.json`);
        if (text != null) next.set(a, JSON.parse(text));
      } catch {
        if (this.feeds.has(a)) next.set(a, this.feeds.get(a));
      }
    }));
    this.feeds = next;
  }

  // The shown tab's terminals, then the sub-agent terminals they started (hc run).
  sections(tabId) {
    const all = terminals();
    const listed = new Map(agents().map((a) => [a.address, a]));
    const out = [];
    const seen = new Set();
    const add = (address, pane, parent) => {
      if (seen.has(address)) return;
      seen.add(address);
      const term = all.find((x) => x.address === address);
      out.push({ address, pane, parent, term, agent: listed.get(address) });
      for (const kid of all.filter((x) => x.parent === address && x.state === "live")) add(kid.address, null, address);
    };
    for (const p of panes()) if (p.tab === tabId && p.terminal) add(p.terminal, p, null);
    return out;
  }

  render(cx) {
    const t = theme();
    const f = focused();
    const tabId = f?.tab ?? null;
    const tab = spaces().flatMap((s) => s.tabs ?? []).find((x) => x.id === tabId);
    const list = tabId ? this.sections(tabId) : [];
    const addresses = list.map((s) => s.address);
    const key = addresses.join(",");
    if (key !== this.key) {
      this.key = key;
      this.addresses = addresses;
      if (!checking()) {
        this.startWatch(cx);
        cx.spawn(async (cx) => { await this.load(addresses); cx.notify(); });
      }
    }
    const now = Date.now();
    // Agents and other terminals with something to say; a plain shell is left out.
    const shown = list.filter((s) => this.feeds.has(s.address) || s.agent || s.parent);
    this.live = false;
    let running = 0;
    const blocks = shown.map((s) => {
      const feed = this.feeds.get(s.address);
      const fresh = feed && now - (feed.updatedAt ?? 0) < STALE_MS;
      if (fresh) {
        if (feed.main?.state !== "idle") this.live = true;
        const subs = listedAgents(feed);
        running += subs.filter(isLive).length;
        if (subs.some(isLive)) this.live = true;
      }
      return this.section(t, s, feed, fresh, now, f);
    });

    return v_flex().id("agent-detail").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Agents"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(tab ? `tab ${tab.name ?? ""}` : ""))
        .when(running > 0, (el) => el.child(h_flex().flex_none().gap(5).items_center().text_size(11.5).text_color(t.working)
          .child(svg(`${ICONS}/spinner.svg`).size(11).text_color(t.working).spin(900))
          .child(`${running} running`))))
      .child(v_flex().id("ad-list").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(10)
        .when(!tabId, (el) => el.child(this.note(t, "No tab is shown.")))
        .when(Boolean(tabId) && shown.length === 0, (el) => el.child(this.note(t, "No agent in this tab. Start Claude Code here and its sub-agents show up in this panel.")))
        .children(blocks));
  }

  note(t, text) {
    return div().p(8).text_size(12).text_color(t.dim).child(text);
  }

  glyph(t, look) {
    if (look === "working") return svg(`${ICONS}/spinner.svg`).size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (look === "done") return svg(`${ICONS}/circle-check.svg`).size(13).flex_none().text_color(t.done ?? t.muted);
    if (look === "failed") return svg(`${ICONS}/x.svg`).size(13).flex_none().text_color(t.blocked);
    if (look === "killed") return svg(`${ICONS}/x.svg`).size(13).flex_none().text_color(t.dim);
    if (look === "blocked") return div().size(8).mx(2).flex_none().rounded(4).bg(t.blocked);
    return div().size(8).mx(2).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  }

  // "Opus 5.5 · high · 243k tok": items with dots between, each its own color.
  metaRow(t, size, items) {
    const parts = items.filter(Boolean).flatMap((el, i) => (i ? [div().flex_none().text_color(t.dim).child("·"), el] : [el]));
    return h_flex().gap(4).items_center().min_w(0).overflow_hidden().text_size(size).text_color(t.dim).children(parts);
  }

  // The agent whose transcript the session's terminal shows (null: the main
  // one), counting a click that the feed hasn't confirmed yet.
  viewing(s, feed, now) {
    const shown = feed?.main?.viewing ?? null;
    const p = this.pending;
    if (p && p.address === s.address && now - p.at < PENDING_MS && p.agentId !== shown) return p.agentId;
    return shown;
  }

  // Shows an agent's transcript (null: the main conversation) in the session's
  // terminal: types the feed plugin's hidden /herdr-view command into it, as
  // picking the agent in Claude Code's own agent list would. hc waits while a
  // person has a half-typed prompt there, so it gives up after a few seconds.
  show(cx, s, agentId) {
    // The id comes from a file and is typed into a prompt: only plain ids pass.
    if (agentId !== null && !/^[A-Za-z0-9@._-]{1,128}$/.test(String(agentId))) return;
    // Never type after a half-typed message (the feed says whether there is one).
    if (this.feeds.get(s.address)?.main?.draft) {
      this.pending = null;
      this.notice = { address: s.address, text: "That session has a half-typed message in its prompt. Send or clear it, then click again.", at: Date.now() };
      return;
    }
    this.pending = { address: s.address, agentId, at: Date.now() };
    this.notice = null;
    if (s.pane) run("pane.focus", { pane: s.pane.pane });
    cx.spawn(async (cx) => {
      let problem = null;
      try {
        const r = await exec("hc", ["send", s.address, `/herdr-view ${agentId ?? "main"}`], { timeout: 4000 });
        if (r.code !== 0) problem = clip(r.stderr || r.stdout, 200) || "Couldn't type into that terminal.";
      } catch {
        problem = "Couldn't type into that terminal: clear its prompt or answer its question, then click again.";
      }
      if (problem) {
        this.pending = null;
        this.notice = { address: s.address, text: problem, at: Date.now() };
      }
      cx.notify();
    });
  }

  pill(t, look, text) {
    const c = look === "working" ? t.working : look === "blocked" ? t.blocked : look === "done" ? (t.done ?? t.muted) : t.dim;
    return div().flex_none().px(7).h(19).rounded(5).bg(tint(c, "22")).text_size(10.5).font_semibold().text_color(c).flex().items_center().child(text);
  }

  // One terminal: its agent (the session) and, below it, its sub-agents.
  section(t, s, feed, fresh, now, f) {
    const prog = s.agent?.program ?? s.term?.program;
    const pic = icon(prog, 16, t.foreground);
    const title = cleanTitle(s.agent?.title ?? s.term?.title ?? "");
    const name = s.pane?.name || prog?.name || s.term?.name || s.address;
    const isFocused = f?.terminal === s.address;
    const main = fresh ? feed.main : null;
    const look = main
      ? main.state === "busy" ? "working" : main.state === "waiting" ? "blocked" : "idle"
      : s.agent?.status === "working" ? "working" : s.agent?.status === "blocked" ? "blocked" : s.agent?.status === "done" ? "done" : "idle";
    const word = main?.state === "waiting" ? "Needs you" : WORD[look];
    // Clicking the session's card goes back to its main conversation when an
    // agent is shown there, and focuses its pane.
    const header = h_flex().id(`sec-${s.address}`).gap(8).items_center().cursor_pointer()
      .on_click((_e, cx) => {
        if (fresh && feed.main?.canView && this.viewing(s, feed, Date.now()) !== null) {
          this.open.clear();
          this.show(cx, s, null);
        } else if (s.pane) run("pane.focus", { pane: s.pane.pane });
        else run("terminal.peek", { terminal: s.address });
      })
      .when(Boolean(pic), (el) => el.child(pic))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().min_w(0).truncate().font_semibold().child(name))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(s.address)))
        .when(Boolean(title) && title !== name, (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(title))))
      .child(this.pill(t, look, word));

    const card = (rows) => v_flex().p(10).gap(6).rounded(8).bg(isFocused ? t.raised : t.surface).border_1().border_color(isFocused ? t.input : t.border)
      .child(header)
      .when(Boolean(s.parent), (el) => el.child(div().text_size(11).text_color(t.dim).child(`Started by ${s.parent}`)))
      .children(rows.filter(Boolean));

    if (!feed) {
      const isClaude = /claude/i.test(`${s.agent?.app ?? ""} ${prog?.key ?? ""} ${prog?.name ?? ""}`);
      return card([div().text_size(11.5).text_color(t.dim).child(isClaude
        ? "No details yet. Load the herdr-agent-feed mod in this Claude Code session to see its model, tokens and sub-agents."
        : "Only Claude Code sessions report model, tokens and sub-agents.")]);
    }
    if (!fresh) {
      return card([div().text_size(11.5).text_color(t.dim).child(`Not reporting since ${clock(feed.updatedAt ?? 0)}: the Claude Code session may have ended.`)]);
    }

    const m = feed.main;
    const meta = this.metaRow(t, 11.5, [
      m.model ? div().flex_none().text_color(modelColor(t)).child(modelName(m.model)) : null,
      m.effort ? h_flex().flex_none().gap(4).child(div().text_color(t.muted).child("effort")).child(div().text_color(effortColor(t, m.effort)).child(m.effort)) : null,
      m.sessionStartedAt ? div().min_w(0).truncate().text_color(t.muted).child(`up ${duration(now - m.sessionStartedAt)}`) : null,
    ]);
    const pct = m.contextPercent ?? (m.contextTokens && m.contextWindow ? Math.round((m.contextTokens / m.contextWindow) * 100) : null);
    const barColor = pct == null ? t.dim : pct >= 85 ? t.blocked : pct >= 60 ? (t.ansi3 ?? t.working) : t.accent;

    // The session's card: model, effort, uptime and context use only.
    const rows = [
      meta,
      v_flex().gap(3)
        .child(div().h(4).w_full().rounded(2).bg(t.border).child(div().h_full().rounded(2).bg(barColor).w(`${Math.min(100, Math.max(0, pct ?? 0))}%`)))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(`Context ${pct ?? "–"}% · ${tokens(m.contextTokens)} / ${tokens(m.contextWindow)}`)),
    ];

    return v_flex().gap(6).child(card(rows)).child(this.subAgents(t, s, feed, now));
  }

  subAgents(t, s, feed, now) {
    const address = s.address;
    const subs = listedAgents(feed);
    if (subs.length === 0) {
      return div().px(4).text_size(11.5).text_color(t.dim).child((feed.agents ?? []).length ? "No sub-agents open right now." : "No sub-agents in this session yet.");
    }
    const ctx = { s, canView: Boolean(feed.main?.canView), viewing: this.viewing(s, feed, now) };
    const notice = this.notice?.address === address && now - this.notice.at < NOTICE_MS ? this.notice.text : null;
    // Running first (oldest first), then idle (latest first); children under their parent.
    const order = (a, b) => (isLive(b) - isLive(a)) || (isLive(a) ? a.startedAt - b.startedAt : (b.endedAt ?? 0) - (a.endedAt ?? 0));
    const ids = new Set(subs.map((a) => a.id));
    const kids = (pid) => subs.filter((a) => (pid === null ? !a.parentId || !ids.has(a.parentId) : a.parentId === pid)).sort(order);
    const live = subs.filter(isLive).length;
    const done = subs.length - live;
    const folded = this.foldDone.has(address);
    const rows = [];
    const walk = (pid, depth) => {
      for (const a of kids(pid)) {
        if (folded && depth === 0 && !isLive(a)) continue;
        rows.push(this.subRow(t, a, depth, now, ctx));
        walk(a.id, depth + 1);
      }
    };
    walk(null, 0);
    return v_flex().gap(2)
      .child(h_flex().id(`subs-${address}`).px(4).h(22).gap(6).items_center().text_size(11).font_medium().text_color(t.dim)
        .child(div().child("Sub-agents"))
        .child(div().child([live ? `${live} running` : null, done ? `${done} idle` : null].filter(Boolean).join(" · ")))
        .child(div().flex_1())
        .when(done > 0, (el) => el.child(h_flex().id(`fold-${address}`).gap(3).items_center().px(4).rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { folded ? this.foldDone.delete(address) : this.foldDone.add(address); cx.notify(); })
          .child(folded ? "Show idle" : "Hide idle")
          .child(svg(`${ICONS}/chevron-${folded ? "right" : "down"}.svg`).size(10)))))
      .when(Boolean(notice), (el) => el.child(div().px(4).pb(2).text_size(11).text_color(t.blocked).child(notice)))
      .children(rows);
  }

  // One sub-agent. Clicking it shows its transcript in the session's terminal
  // (and its details here); clicking it again goes back to the main one.
  subRow(t, a, depth, now, ctx) {
    const look = LOOK[a.status] ?? "idle";
    const live = isLive(a);
    const viewed = ctx.canView && ctx.viewing === a.id;
    const open = this.open.has(a.id) || viewed;
    const name = a.name || a.description || a.type || a.id;
    const ran = live ? now - a.startedAt : (a.endedAt ?? now) - a.startedAt;
    const meta = this.metaRow(t, 11, [
      a.model ? div().flex_none().text_color(modelColor(t)).child(modelName(a.model)) : null,
      a.effort != null
        ? h_flex().flex_none().gap(4).child(div().text_color(effortColor(t, a.effort)).child(a.effort)).when(Boolean(a.effortInherited), (el) => el.child(div().text_color(t.dim).child("(session)")))
        : null,
      div().min_w(0).truncate().child(`${tokens(a.tokens)} tok`),
    ]);
    const click = (cx) => {
      if (!ctx.canView) {
        open ? this.open.delete(a.id) : this.open.add(a.id);
      } else if (viewed) {
        this.open.delete(a.id);
        this.show(cx, ctx.s, null);
      } else {
        this.open.clear();
        this.open.add(a.id);
        this.show(cx, ctx.s, a.id);
      }
      cx.notify();
    };
    const doing = live
      ? a.activity ? `${a.activity}${a.more ? `  +${a.more} more` : ""}` : a.progress || (look === "blocked" ? "Waiting for permission" : "Thinking…")
      : a.progress || WORD[look];
    const pct = a.contextWindow ? Math.round((a.tokens / a.contextWindow) * 100) : null;
    const details = [
      a.name && a.description && a.description !== a.name ? ["Task", a.description] : null,
      a.progress && live && a.activity ? ["Progress", a.progress] : null,
      ["Tokens", `${tokens(a.tokens)} in context${pct != null ? ` (${pct}% of ${tokens(a.contextWindow)})` : ""} · ${tokens(a.inputTokens)} in · ${tokens(a.outputTokens)} out`],
      ["Effort", a.effort != null ? `${a.effort}${a.effortInherited ? " (from the session)" : ""}` : "default"],
      ["Time", `started ${clock(a.startedAt)}${a.endedAt ? `, ended ${clock(a.endedAt)}` : ""} · ${duration(ran)}`],
      ["Type", `${a.type}${a.kind === "in_process_teammate" ? " (teammate)" : ""} · ${a.id}`],
    ].filter(Boolean);

    return v_flex().id(`sub-${a.id}`).ml(depth * 14).px(8).py(6).gap(2).rounded(7).cursor_pointer()
      .when(depth > 0, (el) => el.border_l(1.5).border_color(t.input))
      .when(open && !viewed, (el) => el.bg(t.raised))
      .when(viewed, (el) => el.bg(tint(t.accent, "26")))
      .hover((s) => s.bg(viewed ? tint(t.accent, "33") : t.hover))
      .on_click((_e, cx) => click(cx))
      .child(h_flex().gap(7).items_center().min_w(0)
        .child(h_flex().w(14).flex_none().justify_center().child(this.glyph(t, look)))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(live || viewed ? t.foreground : t.muted).child(name))
        .when(viewed, (el) => el.child(div().flex_none().px(5).h(16).rounded(4).bg(tint(t.accent, "40")).text_size(10).font_semibold().text_color(t.accent).flex().items_center().child("Showing")))
        .when(!viewed && Boolean(a.type) && a.type !== name, (el) => el.child(div().flex_none().px(5).h(16).rounded(4).bg(t.hover).text_size(10).text_color(t.muted).flex().items_center().child(clip(a.type, 22))))
        .child(div().flex_none().text_size(11).text_color(live ? t.foreground : t.dim).child(duration(ran))))
      .child(div().pl(21).min_w(0).child(meta))
      .child(div().pl(21).text_size(11.5).text_color(look === "failed" || look === "blocked" ? t.blocked : t.muted).child(clip(doing, open ? 400 : 110)))
      .when(open, (el) => el.child(v_flex().pl(21).pt(4).gap(2).children(details.map(([k, v], i) =>
        h_flex().id(`d-${a.id}-${i}`).gap(6).items_start().text_size(11)
          .child(div().w(52).flex_none().text_color(t.dim).child(k))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(clip(v, 400)))))));
  }
}
