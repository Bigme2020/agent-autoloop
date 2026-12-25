function orderGroups(orders) {
  return {
    orders,
    attention: orders.filter((order) => order.open.length),
    processing: orders.filter((order) => order.active.length),
    done: orders.filter((order) => order.commit || ["已本地提交", "已停止"].includes(order.status)),
  };
}

function productView(card) {
  if (
    card?.rule !== "issue-tracker-receive" ||
    !["有设计稿", "确认逻辑开发", "确认前端设计开发"].includes(
      card.options?.[0],
    )
  )
    return null;
  const full = card.text ?? "";
  const match =
    /^范围[：:]([^\n]+)\n验收项[：:]([^\n]+)\n待验项[：:]([^\n]+)(?:\n产品方案：([^\n]+)\n产品验收：([^\n]+)\n交付内容：([^\n]+))?(?:\n设计资料：[^\n]+\n设计版本：[^\n]+)?$/.exec(
      full,
    );
  if (!match) return null;
  const [, scope, checks, , proposal, criteria, output] = match;
  if (proposal)
    return { summary: proposal, acceptance: criteria, delivery: output, full };
  const summary = scope
    .replace(/^可先做：[^·；]+ · /, "")
    .replace(/。+前端分工依据：.*$/, "。");
  const delivery = /(?:^|。)交付([^。]+。?)/.exec(checks)?.[1];
  return { summary, acceptance: checks.split("。")[0] + "。", delivery, full };
}

function renderProduct(card, view) {
  const section = el("section", null, "product-view");
  section.append(el("h2", "产品方案"), el("p", view.summary));
  for (const [label, value] of [
    ["怎么验收", view.acceptance],
    ["交付内容", view.delivery],
  ]) {
    if (!value) continue;
    const row = el("div", null, "product-row");
    row.append(el("strong", label), el("span", value));
    section.append(row);
  }
  const details = el("details", null, "execution-terms");
  details.dataset.section = `terms-${card.id}-${card.version}`;
  details.open = !!document.querySelector(
    `.execution-terms[data-section="${details.dataset.section}"][open]`,
  );
  details.append(el("summary", "执行约定与完整验收标准"), el("p", view.full));
  section.append(details);
  return section;
}

const verificationSteps = new Map([
  ["开发结果待验证", "待验证"],
  ["未配置开发检查", "检查未配置"],
  ["本轮没有可提交的改动", "无可提交改动"],
  ["开发检查失败", "检查失败"],
]);
const isVerification = (card) => verificationSteps.has(card.title);

// Receipts can contain shell commands and credentials. Only describe recognized failures.
function developmentBlocker(summary) {
  if (!/停在[^。\n]*开发前检查|开发前检查(?:受阻|失败|未通过)/.test(summary)) return "";
  const permission = /Permission denied|EACCES|权限不足|无权读取/i.test(summary);
  const tools = /无法执行|不可执行/.test(summary);
  if (!permission && !tools) return "";
  const reasons = [];
  if (permission)
    reasons.push(
      /\.git\b|git status/i.test(summary)
        ? "当前账户无权读取任务工作区的 Git 信息"
        : "当前账户权限不足",
    );
  if (tools) reasons.push("无法运行配置的开发工具");
  return `开发前检查受阻。${reasons.join("，")}。`;
}

async function loadEvidenceText(node, url) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error();
    node.textContent = await response.text();
  } catch {
    node.textContent = "文字读取失败，请重新打开工单。";
  }
}

function evidenceFigure(order, file) {
  const url = `/api/product-evidence/${encodeURIComponent(order.id)}/${order.commit}/${encodeURIComponent(file.name)}`;
  const figure = el("figure", null, `evidence-${file.kind}`);
  const caption = el("figcaption", file.name);
  figure.append(caption);
  if (file.kind === "text") {
    const text = el("pre", "正在读取…");
    text.tabIndex = 0;
    text.setAttribute("role", "region");
    text.setAttribute("aria-label", file.name);
    figure.append(text);
    loadEvidenceText(text, url);
    return figure;
  }
  const video = file.kind === "video";
  const media = el(video ? "video" : "img");
  media.width = 480;
  media.height = 360;
  media.setAttribute("loading", "lazy");
  media.addEventListener("error", () => {
    figure.replaceChildren(caption, el("p", "无法显示这份证据，请检查文件和格式。", "muted"));
  });
  if (video) {
    media.controls = true;
    media.playsInline = true;
    media.preload = "metadata";
    media.setAttribute("aria-label", file.name);
    figure.append(media);
  } else {
    media.alt = file.name;
    const zoom = el("button", null, "evidence-zoom");
    zoom.type = "button";
    zoom.setAttribute("aria-label", `放大查看 ${file.name}`);
    zoom.append(media, el("span", "放大查看"));
    zoom.addEventListener("click", () => {
      const dialog = get("evidence-dialog");
      get("evidence-title").textContent = file.name;
      const image = dialog.querySelector("img");
      image.src = url;
      image.alt = file.name;
      dialog.showModal();
    });
    figure.append(zoom);
  }
  media.src = url;
  return figure;
}

function closeEvidenceDialog() {
  const dialog = get("evidence-dialog");
  if (dialog.open) dialog.close();
  const image = dialog.querySelector("img");
  image.removeAttribute("src");
  image.alt = "";
  get("evidence-title").textContent = "";
}

function renderProductEvidence(order, existing) {
  const section = existing || el("section", null, "product-evidence");
  section.dataset.commit = order.commit;
  const files = order.productEvidence ?? [];
  if (!files.length) {
    section.replaceChildren(el("h2", "产品证据"), el("p", "本次提交还没有产品证据。", "muted"));
    return section;
  }
  let grid = section.querySelector(".evidence-grid");
  if (!grid) {
    grid = el("div", null, "evidence-grid");
    section.replaceChildren(el("h2", "产品证据"), grid);
  }
  const previous = new Map([...grid.children].map(node => [node.dataset.file, node]));
  for (const file of files) {
    const key = JSON.stringify([file.name, file.modified]);
    if (!previous.delete(key)) {
      const figure = evidenceFigure(order, file);
      figure.dataset.file = key;
      grid.append(figure);
    }
  }
  for (const obsolete of previous.values()) obsolete.remove();
  return section;
}

function renderOperation(order, disclosure) {
  const section = el("section", null, "order-next");
  section.append(el("h2", "测试环境"));
  const operation = order.operation;
  const status = el("p", null, "muted");
  status.setAttribute("role", "status");
  const labels = { push: "推送", build: "打包", deploy: "部署" };
  if (operation?.stages?.length) section.append(el("p", operation.stages.map(stage => labels[stage]).join(" → "), "muted"));
  if (operation?.status === "running") status.textContent = `正在${labels[operation.stage]} · ${order.commit}`;
  else if (operation?.status === "failed") status.textContent = `${labels[operation.stage] || "操作"}失败：${operation.reason}`;
  else if (["pushed", "already-pushed"].includes(operation?.status)) status.textContent = "分支已提交";
  else if (operation?.status === "released") {
    status.textContent = `发布成功 · ${operation.project} · 版本 ${operation.buildNo}`;
    const link = el("a", "打开试用入口");
    link.href = operation.url;
    status.append(link);
  }
  const start = (kind) => {
    if (operation?.status === "running") return;
    release.disabled = true;
    push.disabled = true;
    status.textContent = "正在提交操作…";
    fetch('/api/operations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, itemId: order.id, commit: order.commit }) })
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.message); await refresh(); return refresh(); })
      .catch(error => { status.textContent = error.message || "操作提交失败"; release.disabled = false; push.disabled = false; });
  };
  const release = el("button", "一键发布到测试环境", "primary");
  release.type = "button";
  release.disabled = operation?.status === "running";
  release.addEventListener("click", () => start("release"));
  const more = disclosure("branch-operation", "更多选项");
  const push = el("button", "提交分支");
  push.type = "button";
  push.disabled = release.disabled;
  push.addEventListener("click", () => start("push"));
  more.append(push);
  if (order.status === "已本地提交") section.append(release, more);
  section.append(status);
  return section;
}

function feedbackForm(order) {
  const section = el("section", null, "order-next feedback-section");
  section.append(el("h2", "继续讨论"));
  const form = el("form", null, "card-text feedback-form");
  const label = el("label", "问题或修改意见");
  label.htmlFor = "feedback-text";
  const text = el("textarea");
  text.id = "feedback-text";
  text.name = "text";
  text.required = true;
  text.maxLength = 10000;
  const key = `issue-feedback:${order.id}`;
  let draft = {};
  try { draft = JSON.parse(sessionStorage.getItem(key) || "{}"); } catch {}
  text.value = typeof draft.text === "string" ? draft.text : "";
  const save = () => { try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch {} };
  text.addEventListener("input", () => { draft = { text: text.value, commit: draft.commit || order.commit }; save(); });
  const status = el("p", typeof draft.message === "string" ? draft.message : "", "answer-feedback");
  status.setAttribute("role", "status");
  if (draft.text && draft.commit && draft.commit !== order.commit) {
    status.textContent = `这段反馈原本针对提交 ${draft.commit}。请核对当前提交后再关联。`;
    const rebind = el("button", "改为针对当前提交");
    rebind.type = "button";
    rebind.addEventListener("click", () => { draft = { text: text.value, commit: order.commit }; save(); status.textContent = "反馈已关联当前提交。"; rebind.remove(); });
    form.append(rebind);
  }
  const discuss = el("button", "继续讨论", "primary");
  const revise = el("button", "要求修改");
  for (const [button, kind] of [[discuss, "discuss"], [revise, "revise"]]) {
    button.type = "submit";
    button.value = kind;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!text.value.trim()) { text.focus(); status.textContent = "请先填写反馈内容。"; return; }
    if (draft.commit && draft.commit !== order.commit) { status.textContent = "请先确认这段反馈要关联当前提交。"; return; }
    const kind = event.submitter?.value || "discuss";
    if (!draft.id || draft.commit !== order.commit || draft.kind !== kind || draft.text !== text.value)
      draft = { id: crypto.randomUUID(), commit: order.commit, kind, text: text.value };
    const submitted = { id: draft.id, itemId: order.id, commit: draft.commit, kind: draft.kind, text: draft.text };
    save();
    discuss.disabled = revise.disabled = true;
    status.textContent = "正在提交…";
    try {
      const response = await fetch("/api/feedback", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submitted) });
      const result = await response.json();
      status.textContent = result.message || "无法确认提交结果，请重试。";
      let stored;
      try { stored = JSON.parse(sessionStorage.getItem(key) || '{}'); } catch { stored = draft; }
      if (stored.id === submitted.id && stored.text === submitted.text && stored.commit === submitted.commit && stored.kind === submitted.kind) {
        if (response.ok) { text.value = ""; draft = {}; }
        if (result.code === "unrouted") delete draft.id;
        draft.message = status.textContent;
        save();
      }
      if (response.ok && typeof refresh === "function") await refresh();
    } catch { status.textContent = "暂时无法确认反馈结果，请保留内容并重试。"; }
    finally { discuss.disabled = revise.disabled = false; }
  });
  form.append(label, text, discuss, revise, status);
  section.append(form);
  return section;
}

function renderOrder(content, order) {
  const latestRun = order.runs[0];
  const verificationRuns = new Map(
    order.cards.filter(isVerification).map((card) => [card.runId, card.title]),
  );
  const verificationTitle = verificationRuns.get(latestRun.id);
  const blocker = verificationTitle && developmentBlocker(latestRun.summary);
  const blocked = order.status === "核对中断";
  const approved = order.approval?.choice === 0;
  const inDevelopment = !!verificationTitle || order.development || !!order.commit;
  const wasOpen = new Set(
    [...content.querySelectorAll("details[open]")].map(
      (d) => d.dataset.section,
    ),
  );
  const same = content.dataset.order === order.id;
  const sameCommit = same && content.dataset.commit === (order.commit || "");
  if (content.dataset.order && !sameCommit) closeEvidenceDialog();
  content.dataset.commit = order.commit || "";
  const reader = get("reader");
  const scroll = same ? reader.scrollTop : 0;
  content.dataset.order = order.id;
  const disclosure = (name, label) => {
    const box = el("details", null, "order-disclosure");
    box.dataset.section = name;
    box.open = same && wasOpen.has(name);
    box.append(el("summary", label));
    return box;
  };
  get("detail-id").textContent =
    `${order.runs.length} 轮 · ${order.cards.length} 张卡片`;
  const header = get("detail-title");
  const phase = inDevelopment
    ? "开发与验证"
    : approved
      ? "准备开发"
      : order.design === "没有设计稿" || order.design === "有设计稿"
        ? "确认开发方案"
        : "核对需求";
  header.replaceChildren(
    badge(
      order.status + (order.commit || order.status === "已停止" ? "" : ` · ${phase}`),
      blocked ? "blocked" : "current",
    ),
  );
  const nodes = [el("h1", order.title), timestamp(latestRun.finishedAt ?? latestRun.createdAt)];
  if (order.scope && !order.open.some(productView))
    nodes.push(el("p", order.scope, "order-scope"));
  const steps = el("ol", null, "order-steps");
  const step = (label, value, done, current = false) => {
    const li = el("li", null, done ? "complete" : current ? "here" : "");
    li.append(el("span", label), el("strong", value));
    steps.append(li);
  };
  step("接单分工", order.role?.replace(/^我负责/, "") ?? "已接单", true);
  step(
    "需求对齐",
    order.design ?? (approved ? "已确认" : "未确认"),
    !!order.design || approved,
    !order.design && !inDevelopment,
  );
  step(
    "开发确认",
    approved ? "已确认" : inDevelopment ? "已进入开发" : "尚未确认",
    approved || inDevelopment,
    !!order.design && !approved && !inDevelopment,
  );
  step(
    "开发",
    order.commit
      ? "已提交"
      : blocker
        ? "检查受阻"
        : verificationTitle
          ? verificationSteps.get(verificationTitle)
          : order.development
            ? "已启动"
            : approved
              ? "待启动"
              : "未开始",
    !!order.commit,
    inDevelopment && !order.commit,
  );
  step(
    "检查与交付",
    order.commit ? "本地检查通过" : "未记录交付",
    !!order.commit,
  );
  nodes.push(steps);
  if (order.terminalWarning) {
    const note = el("p", order.terminalWarning, "order-warning");
    note.setAttribute("role", "status");
    nodes.push(note);
  }
  if (order.commit)
    nodes.push(el("p", `本地提交 ${order.commit}`, "order-scope"));
  let retained;
  if (/^[0-9a-f]{40}$/.test(order.commit)) {
    const existing = same && content.querySelector(".product-evidence");
    if (existing && existing.dataset.commit === order.commit) retained = existing;
    nodes.push(renderProductEvidence(order, retained));
    if (order.status === "已本地提交" || order.operation) nodes.push(renderOperation(order, disclosure));
  }
  let retainedFeedback;
  if (order.commit && !["已停止", "本轮已停止"].includes(order.status)) {
    retainedFeedback = sameCommit && content.querySelector(".feedback-section");
    nodes.push(retainedFeedback || feedbackForm(order));
  }
  for (const card of order.open) {
    const retry = card.retry;
    const run = order.runs.find((r) => r.id === card.runId);
    const block = el("section", null, "order-next");
    const text = (card.text ?? "").split("打开会话：")[0].trim();
    const title = retry ? "为什么停了" : card.title;
    if (card.id === order.approval?.id && order.terminalWarning)
      block.setAttribute("aria-label", "启动开发前请先恢复终端连接");
    const product = productView(card);
    if (product) block.append(renderProduct(card, product));
    else {
      block.append(el("h2", title));
      const summary = isVerification(card) && developmentBlocker(run?.summary);
      if (summary) block.append(el("p", `本轮摘要：${summary}`));
      const generic =
        retry &&
        card.title === "请核对工作项和访问权限" &&
        (!text ||
          text === "暂时无法核对资料或继续会话，请检查连接和权限。" ||
          text === "暂时无法核对工作项或准备会话，请检查连接、权限和本地环境。");
      const message = generic
        ? run?.reason || "上次核对没有完成，未记录具体原因。"
        : text;
      block.append(el("p", message));
    }
    if (retry)
      block.append(
        el(
          "p",
          `重新读取工单，保留已提交的回答。${order.design && !approved && !inDevelopment ? "资料未变时，下一步由你确认开发方案。" : ""}`,
          "muted",
        ),
      );
    const existing = [...content.querySelectorAll(".card-answer")].find(
      (node) => node.dataset.card === `${card.id}:${card.version}`,
    );
    let panel = existing;
    if (!panel && retry) {
      panel = el("section", null, "card-answer retry");
      panel.dataset.card = `${card.id}:${card.version}`;
      const feedback = el("span", answerErrors.get(card.id), "answer-feedback");
      feedback.setAttribute("role", "status");
      const button = el("button", "重新核对并继续", "primary");
      button.type = "button";
      button.disabled = answering.has(card.id);
      button.addEventListener("click", () => {
        if (!answering.has(card.id))
          submitAnswer(card, `/api/cards/${card.id}/answer`, { choice: 0 });
      });
      panel.append(button, el("span", "稍后处理可直接离开", "muted"), feedback);
    }
    block.append(panel ?? answerPanel(card));
    nodes.push(block);
  }
  for (const run of order.active) {
    const section = el("section", null, "order-next");
    section.append(
      el("h2", `第 ${run.id} 轮 · ${runState(run)}`),
      el(
        "p",
        run.error ||
          (run.state === "unknown"
            ? "执行结果尚未确认，请先核实原会话。"
            : "接单程序正在处理，页面会自动更新。"),
      ),
    );
    if (!run.stopping && ["claimed", "queued"].includes(run.state))
      section.append(cancelButton({ run }));
    nodes.push(section);
  }
  if (!order.open.length && !order.active.length && !order.commit)
    nodes.push(
      el(
        "p",
        order.status === "卡片已关闭"
          ? "这张卡片已关闭。没有运行中的任务，也没有交付记录。"
          : verificationTitle
            ? blocker || `${verificationTitle}。`
            : latestRun.error || latestRun.summary || "当前没有运行中的任务。",
        "order-scope",
      ),
    );
  const history = el("section", null, "order-history");
  history.append(el("h2", "工单记录"));
  const list = el("ol", null, "timeline");
  const kinds = {
    started: "启动",
    completed: "本轮处理完毕",
    exited: "退出",
    failed: "执行失败",
    interrupted: "中断",
    "waiting-confirmation": "等待确认",
    paused: "暂停",
  };
  for (const run of order.runs) {
    const events = [];
    const cards = order.cards.filter((c) => c.runId === run.id);
    const hasVerification = verificationRuns.has(run.id);
    for (const c of cards) {
      const answer = c.answer ?? c.options?.[c.choice];
      if (answer) events.push([`已回答 · ${answer}`, c.decidedAt]);
      if (c.state === "closed") events.push(["卡片已关闭", c.closedAt]);
      events.push([c.title, c.createdAt]);
    }
    for (const feedback of run.feedback ?? [])
      events.push([`${feedback.kind === "revise" ? "要求修改" : "继续讨论"} · ${feedback.text}`, run.createdAt]);
    if (run.feedback?.length && (run.summary || run.error))
      events.push([run.error || run.summary, run.finishedAt ?? run.createdAt]);
    if (!events.length)
      events.push([
        run.error || run.summary || runState(run),
        run.finishedAt ?? run.createdAt,
      ]);
    const answer = events.find(([text]) => text.startsWith("讨论回复：")) ?? events[0];
    const item = timelineEntry(`第 ${run.id} 轮 · ${answer[0]}`, answer[1]);
    if (run.reason && answer[0] !== run.reason)
      item.append(el("p", run.reason, "muted"));
    const detail = disclosure(`run-${run.id}`, "查看本轮详情");
    for (const feedback of run.feedback ?? [])
      detail.append(el("p", `${feedback.kind === "revise" ? "要求修改" : "继续讨论"} · ${feedback.text}`));
    if (run.feedback?.length && (run.summary || run.error)) detail.append(el("p", run.error || run.summary));
    const summary = hasVerification && developmentBlocker(run.summary);
    if (summary) detail.append(el("p", `本轮摘要：${summary}`));
    for (const e of run.steps ?? [])
      detail.append(
        el(
          "p",
          `${time(e.at)} · ${e.stage === "development" ? "开发" : "需求对齐"}会话${kinds[e.kind] ?? e.kind}`,
        ),
      );
    for (const c of cards)
      detail.append(
        el(
          "p",
          `卡片 #${c.id} · ${c.title}\n${productView(c)?.full ?? (c.text ?? "").split("打开会话：")[0]}`,
        ),
      );
    if (run.reason) detail.append(el("p", run.reason));
    const log = disclosure(`log-${run.id}`, "查看执行日志");
    const body = el("div");
    log.append(body);
    log.addEventListener("toggle", () => {
      if (log.open && !body.childElementCount)
        renderRunLog(body, run, hasVerification);
    });
    detail.append(log);
    item.append(detail);
    list.append(item);
  }
  history.append(list);
  nodes.push(history);
  const technical = disclosure("technical", "工单与会话信息");
  const identity = el("div", null, "order-identity");
  const copy = el("button", "复制编号");
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(order.id);
      copy.textContent = "已复制";
      setTimeout(() => { copy.textContent = "复制编号"; }, 1500);
    } catch {
      copy.textContent = "请手动复制";
    }
  };
  identity.append(el("span", "工单编号"), el("code", order.id), copy);
  technical.append(identity);
  const command = order.open
    .map((c) => c.text?.split("打开会话：")[1])
    .find(Boolean);
  if (command)
    technical.append(
      el("p", "需要查看原会话时，在本机终端核对并执行以下命令。"),
      el("pre", command),
    );
  for (const card of order.open)
    if (card.kind === "ask") {
      const row = el("div", null, "card-management");
      row.append(el("p", `卡片 #${card.id} · ${card.title}`), cancelButton({ card }));
      technical.append(row);
    }
  nodes.push(technical);
  const anchors = [retained, retainedFeedback].filter(Boolean);
  if (anchors.length) {
    // Leave evidence and the feedback form connected to preserve playback and focus.
    for (const node of [...content.children]) if (!anchors.includes(node)) node.remove();
    let previous = 0;
    for (const anchor of anchors) {
      const index = nodes.indexOf(anchor);
      anchor.before(...nodes.slice(previous, index));
      previous = index + 1;
    }
    anchors.at(-1).after(...nodes.slice(previous));
  } else {
    content.replaceChildren(...nodes);
  }
  reader.scrollTop = scroll;
}
