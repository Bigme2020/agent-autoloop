import { readFile, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

export function terminalWarning(error) {
  if (!error) return "";
  if (error.stderr?.includes("Authentication required"))
    return "cmux 认证未通过，开发终端暂时无法启动。请在 cmux 设置的「自动化」里核对 Socket 密码，保存后刷新本页。";
  return "连接不上 cmux，开发终端暂时无法启动。请打开 cmux 后刷新本页。";
}
const execute = promisify(execFile);
async function checkTerminal() {
  try {
    await execute(
      process.env.ISSUE_TRACKER_CMUX ||
        (process.platform === "darwin"
          ? "/Applications/cmux.app/Contents/Resources/bin/cmux"
          : "cmux"),
      ["ping"],
      { timeout: 2000 },
    );
    return "";
  } catch (error) {
    return terminalWarning(error);
  }
}

const tracker = "issue-tracker";
const rule = "issue-tracker-receive";
const active = (run) => ["queued", "claimed", "unknown"].includes(run.state);
const parse = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

export function explainFailure(log) {
  if (/ENOENT: .*\/result\.json/.test(log))
    return "核对程序未返回核对结果，具体原因尚未记录。";
  if (log.includes("issue receiver: database is locked"))
    return "工作区被占用，暂时无法继续。";
  if (log.includes("issue receiver: cmux unavailable"))
    return "无法连接终端工作区。";
  if (log.includes("Selected development skill is not configured"))
    return "无设计稿开发所需的技能还没有配置。";
  if (log.includes("Receiver verification failed"))
    return "工单核对程序执行失败。";
  return "";
}

export function buildOrders(state, facts) {
  const groups = new Map();
  const cards = new Map();
  const current = new Map(
    [...state.recentCards, ...state.cards].map((c) => [c.id, c]),
  );
  for (const run of state.runs) {
    if (run.rule !== rule) continue;
    const subjects = new Set(
      run.events
        .filter((e) => e.source === tracker && e.subject)
        .map((e) => e.subject),
    );
    if (subjects.size !== 1) continue;
    const [id] = subjects;
    if (!groups.has(id)) groups.set(id, { id, title: id, runs: [], cards: [] });
    groups.get(id).runs.push(run);
  }
  for (const fact of facts)
    for (const { table, row } of fact.changes) {
      if (row?.source !== tracker) continue;
      if (
        table === "events" &&
        row.type === "issue.ready" &&
        groups.has(row.subject)
      ) {
        const item = parse(row.detail);
        if (
          item?.id === row.subject &&
          typeof item.title === "string" &&
          item.title.trim()
        )
          groups.get(row.subject).title = item.title;
      }
      if (
        table === "cards" &&
        row.rule === rule &&
        groups.has(row.lane) &&
        (cards.get(row.id)?.version ?? 0) <= (row.version ?? 1)
      )
        cards.set(row.id, row);
    }
  for (const row of cards.values()) {
    const c = current.get(row.id);
    const order = groups.get(row.lane);
    if (!order.runs.some((run) => run.id === row.run_id)) continue;
    const options = parse(row.options);
    const card = {
      id: row.id,
      title: row.title,
      text: row.text,
      options: Array.isArray(options) ? options : [],
      choice: row.choice,
      answer: row.answer,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
      closedAt: row.closed_at,
      state: row.state,
      ...c,
      runId: row.run_id,
    };
    if (!c && card.state === "open") card.state = "unknown";
    order.cards.push(card);
  }
  for (const order of groups.values()) {
    order.runs.sort((a, b) => b.id - a.id);
    order.cards.sort((a, b) => b.id - a.id);
    const latest = order.runs[0];
    order.open = order.cards.filter((c) => c.state === "open");
    const design = order.cards.find(
      (c) => c.options[0] === "有设计稿" && c.options[1] === "没有设计稿",
    );
    order.design = design?.options[design.choice];
    const role = order.cards.find(
      (c) => c.title === "请确认工作项分工" && c.choice != null,
    );
    order.role = role?.options[role.choice];
    for (const card of order.open) {
      card.retry =
        card.kind !== "notice" &&
        ((card.title === "请核对工作项和访问权限" &&
          card.options[0] === "已恢复，继续") ||
          (card.title?.startsWith("核对中断 · ") &&
            card.options[0] === "重新核对并继续")) &&
        card.options[1] === "稍后再说";
    }
    order.scope = design?.text
      ?.split("\n")[0]
      ?.replace(/^范围：(?:可先做：)?/, "")
      .replace(/。+前端分工依据：.*$/, "。");
    order.approval = order.cards.find((c) =>
      ["确认逻辑开发", "确认前端设计开发"].includes(c.options[0]),
    );
    const pending = order.open[0];
    order.active = order.runs.filter(active);
    const delivery = run => run.state === "done"
      ? /^检查通过，本地提交 ((?:[0-9a-f]{40}|[0-9a-f]{64}))；(.*)/s.exec(run.summary ?? "") : null;
    order.commit = order.runs.map(run => delivery(run)?.[1]).find(Boolean);
    const latestDeliveries = new Map();
    for (const run of order.runs) {
      const match = delivery(run);
      if (match && !latestDeliveries.has(match[1])) latestDeliveries.set(match[1], run.id);
    }
    const versions = new Map();
    order.history = [];
    for (const run of [...order.runs].reverse()) {
      const match = delivery(run);
      if (match && latestDeliveries.get(match[1]) === run.id) {
        const entry = { kind: "commit", commit: match[1], runId: run.id,
          at: run.finishedAt ?? run.createdAt, summary: match[2], feedback: [] };
        versions.set(match[1], entry);
        order.history.push(entry);
      }
      if (!match || latestDeliveries.get(match[1]) !== run.id || run.feedback?.length || order.cards.some(card => card.runId === run.id))
        order.history.push({ kind: "run", run });
    }
    order.history.sort((a, b) => {
      const time = entry => Date.parse(entry.kind === "commit" ? entry.at : entry.run.finishedAt ?? entry.run.createdAt);
      const left = time(a), right = time(b);
      return Number.isFinite(left) && Number.isFinite(right) ? left - right : 0;
    });
    for (const run of order.runs) for (const feedback of run.feedback ?? []) {
      if (feedback.itemId === order.id) versions.get(feedback.commit)?.feedback.push(feedback);
    }
    order.status = pending
      ? pending.retry
        ? "核对中断"
        : pending.title?.includes("已暂停")
          ? "已暂停"
          : "等你确认"
      : order.active.length
        ? order.active[0].state === "unknown"
          ? "状态待核实"
          : order.active[0].state === "queued"
            ? "排队中"
            : "处理中"
        : latest.state === "cancelled"
          ? "本轮已停止"
          : latest.summary?.startsWith("工作项已停止，")
            ? "已停止"
            : order.commit
              ? "已本地提交"
              : order.cards[0]?.state === "closed" &&
                  order.cards[0].runId === latest.id
                ? "卡片已关闭"
                : order.cards[0]?.state === "decided"
                  ? "等待接单"
                  : "待核实";
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(!!b.open.length) - Number(!!a.open.length) ||
      b.runs[0].id - a.runs[0].id,
  );
}

// Only project fields needed by the workbench. Raw worker output stays on the machine.
async function evidence(home, workspace, run, id) {
  const info = { id: run.id };
  const dir = join(home, "worker", "runs", `${run.id}-${run.attempts + 1}`);
  const logs = (await readdir(dir).catch(() => []))
    .filter((name) => /^stderr-\d+\.log$/.test(name))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  if (logs.length)
    info.reason = explainFailure(
      await readFile(join(dir, logs[0]), "utf8").catch(() => ""),
    );
  if (!workspace) return info;
  const key = parse(
    await readFile(join(workspace, "turns", `${run.id}.json`), "utf8").catch(
      () => "",
    ),
  )?.key;
  if (!/^[a-f0-9]{64}$/.test(key)) return info;
  info.steps = [];
  for (const stage of ["alignment", "development"]) {
    const data = await readFile(
      join(workspace, `${key}.${stage}-launch.json.history`),
      "utf8",
    ).catch(() => "");
    for (const line of data.split("\n")) {
      const e = parse(line);
      if (
        e?.itemId === id &&
        e.round === key &&
        e.stage === stage &&
        Number.isFinite(Date.parse(e.at))
      )
        info.steps.push({ stage, kind: e.kind, at: e.at });
    }
  }
  return info;
}

export function orderReader(home) {
  const cache = new Map();
  return async (state, get, { includeLocal = true } = {}) => {
    const runs = [...state.runs];
    let cursor = state.nextBefore;
    while (cursor) {
      const page = await get(`/v1/state?before=${cursor}`);
      runs.push(...page.runs);
      if (!(page.nextBefore < cursor)) break;
      cursor = page.nextBefore;
    }
    const config = includeLocal ? parse(
      await readFile(join(home, "receiver.draft.json"), "utf8").catch(() => ""),
    ) : null;
    let workspace = null;
    if (typeof config?.repo === "string") {
      try {
        const { stdout } = await execute("git", ["rev-parse", "--git-common-dir"], { cwd: config.repo, timeout: 2000 });
        workspace = join(resolve(config.repo, stdout.trim()), "issue-tracker-workspaces");
      } catch { /* Receiver records are unavailable. */ }
    }
    const facts = new Map();
    for (const run of runs) {
      if (run.rule !== rule) continue;
      let rows = cache.get(`${run.id}:${run.createdAt}`);
      if (!rows || active(run)) {
        rows = (await get(`/v1/runs/${run.id}/why`))
          .map(({ seq, changes }) => ({
            seq,
            changes: changes.filter(
              (c) => c.table === "cards" || c.table === "events" || c.table === "run_events",
            ),
          }))
          .filter((f) => f.changes.length);
        if (!active(run)) cache.set(`${run.id}:${run.createdAt}`, rows);
      }
      const links = new Set();
      for (const { changes } of rows) for (const change of changes) {
        if (change.table !== "run_events") continue;
        const [runId, eventId] = String(change.key).split(":").map(Number);
        if (runId !== run.id || !Number.isSafeInteger(eventId)) continue;
        if (change.row) links.add(eventId); else links.delete(eventId);
      }
      run.feedback = [];
      for (const { changes } of rows) for (const { table, row } of changes) {
        if (table !== "events" || !links.has(row?.id) || row.source !== tracker || row.type !== "issue.feedback") continue;
        const detail = parse(row.detail);
        if (detail?.id !== row.key || detail.itemId !== row.subject ||
            !["discuss", "revise"].includes(detail.kind) || typeof detail.text !== "string") continue;
        const entry = { id: detail.id, itemId: detail.itemId, commit: detail.commit, kind: detail.kind, text: detail.text, at: row.received_at };
        if (workspace) {
          const key = createHash("sha256").update(JSON.stringify([tracker, detail.id])).digest("hex");
          const status = parse(await readFile(join(workspace, "feedback", `${key}.status.json`), "utf8").catch(() => ""));
          const requestHash = createHash("sha256").update(row.detail).digest("hex");
          if (status?.requestHash === requestHash && status.id === detail.id && status.itemId === detail.itemId &&
              status.commit === detail.commit && status.kind === detail.kind) {
            if (typeof status.text === "string") entry.reply = status.text;
            else if (typeof status.summary === "string") entry.reply = status.summary;
          }
        }
        run.feedback.push(entry);
      }
      for (const fact of rows) facts.set(fact.seq, fact);
    }
    const orders = buildOrders(
      { ...state, runs },
      [...facts.values()].sort((a, b) => a.seq - b.seq),
    );
    if (!includeLocal) return orders;
    for (const order of orders) {
      for (const run of order.runs)
        Object.assign(run, await evidence(home, workspace, run, order.id));
      order.development = order.runs.some((r) =>
        r.steps?.some((e) => e.stage === "development" && e.kind === "started"),
      );
    }
    const needsTerminal = orders.filter((o) => o.approval?.state === "open");
    if (needsTerminal.length && workspace) {
      const warning = await checkTerminal();
      for (const order of needsTerminal) order.terminalWarning = warning;
    }
    return orders;
  };
}
