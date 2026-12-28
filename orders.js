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
  if (file.kind === "text") {
    const details = el("details", null, "evidence-text record-disclosure");
    const text = el("pre", "正在读取…");
    text.tabIndex = 0;
    text.setAttribute("role", "region");
    text.setAttribute("aria-label", file.name);
    details.append(el("summary", file.name), text);
    loadEvidenceText(text, url);
    return details;
  }
  const figure = el("figure", null, `evidence-${file.kind}`);
  const caption = el("figcaption", file.name);
  figure.append(caption);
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
  const identity = JSON.stringify([order.id, order.commit]);
  if (section.dataset.identity !== identity) section.replaceChildren();
  section.dataset.identity = identity;
  section.dataset.commit = order.commit;
  const files = order.productEvidence ?? [];
  if (!files.length) {
    section.replaceChildren(el("h3", "产品证据"), el("p", "暂无产品证据", "commit-empty"));
    return section;
  }
  let grid = section.querySelector(".evidence-grid");
  let notes = section.querySelector(".evidence-notes");
  if (!grid || !notes) {
    grid = el("div", null, "evidence-grid");
    notes = el("div", null, "evidence-notes");
    section.replaceChildren(el("h3", "产品证据"), grid, notes);
  }
  const previous = new Map([...grid.children, ...notes.children].map(node => [node.dataset.file, node]));
  for (const file of files) {
    const key = JSON.stringify([file.name, file.modified]);
    if (!previous.delete(key)) {
      const figure = evidenceFigure(order, file);
      figure.dataset.file = key;
      const group = file.kind === "text" ? notes : grid;
      group.append(figure);
    }
  }
  for (const obsolete of previous.values()) obsolete.remove();
  return section;
}

const releaseStages = { push: "推送", build: "打包", deploy: "部署" };
const releaseRequests = new Map();
const acceptedReleases = new Map();

async function requestRelease({ id, commit }) {
  const response = await fetch("/api/operations", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "release", itemId: id, commit }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message);
  acceptedReleases.set(JSON.stringify([id, commit]), { id, commit });
  await refresh();
  await refresh();
}

function renderOperation(order, { canPublish, releases = [] }) {
  const section = el("section", null, "commit-section commit-release");
  section.append(el("h3", "测试发布"));
  const operation = order.operation;
  const status = el("p", null, "release-status");
  status.setAttribute("role", "status");
  const stage = releaseStages[operation?.stage];
  if (operation?.status === "running") status.textContent = `正在${stage || "发布"}…`;
  if (operation?.status === "failed") status.textContent = `${stage || "发布"}失败：${operation.reason || "未记录具体原因。"}`;
  if (operation?.status === "unknown") status.textContent = "结果待核实 · 请先核对测试环境的部署结果。";
  if (status.textContent) status.setAttribute("data-state", operation.status);
  if (operation?.status === "running") {
    const steps = el("ol", null, "release-steps");
    for (const [key, label] of Object.entries(releaseStages)) {
      const step = el("li", label);
      if (key === operation.stage) step.setAttribute("aria-current", "step");
      steps.append(step);
    }
    section.append(steps);
  }
  const published = releases.length ? releases : operation?.status === "released" ? [operation] : [];
  for (const result of published) {
    const row = el("div", null, "release-success");
    row.append(el("strong", `已发布到测试环境 ${result.environment}`));
    if (result.url) {
      const link = el("a", "打开试用入口");
      link.href = result.url;
      row.append(link);
    }
    section.append(row);
  }
  section.append(status);
  if (canPublish) {
    const release = el("button", operation?.status === "failed" ? "重试发布" : "发布测试环境", "primary");
    release.type = "button";
    release.disabled = ["running", "unknown"].includes(operation?.status);
    const key = JSON.stringify([order.id, order.commit]);
    const trackRequest = async request => {
      release.disabled = true;
      status.setAttribute("data-state", "running");
      status.textContent = "正在提交发布请求…";
      try {
        await request;
        status.textContent = "发布请求已接收，等待进度更新。";
      } catch (error) {
        status.setAttribute("data-state", "failed");
        status.textContent = error.message || "操作提交失败";
        release.disabled = false;
      }
    };
    release.addEventListener("click", () => {
      if (release.disabled || releaseRequests.has(key)) return;
      const request = requestRelease(order).finally(() => releaseRequests.delete(key));
      releaseRequests.set(key, request);
      return trackRequest(request);
    });
    const pending = releaseRequests.get(key);
    if (pending && !release.disabled) trackRequest(pending);
    section.append(release);
  }
  if (!canPublish && !published.length && !status.textContent)
    status.textContent = "暂无测试发布记录";
  return section;
}

function feedbackForm(order) {
  const section = el("section", null, "feedback-section");
  section.append(el("h3", "写反馈"));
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
  text.rows = 3;
  text.placeholder = "写下你想问的问题，或希望修改的地方";
  const modify = el("input");
  modify.type = "checkbox";
  modify.checked = draft.kind === "revise";
  const choice = el("label", null, "feedback-choice");
  choice.append(modify, el("span", "要求修改"));
  const selectedKind = () => modify.checked ? "revise" : "discuss";
  const save = () => { try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch {} };
  const remember = () => {
    const kind = selectedKind();
    if (!text.value && kind === "discuss" && !awaitingConfirmation) { draft = {}; save(); return; }
    if (draft.text !== text.value || draft.kind !== kind) delete draft.id;
    draft = { ...draft, text: text.value, commit: draft.commit || order.commit, kind };
    save();
  };
  text.addEventListener("input", remember);
  modify.addEventListener("change", remember);
  const status = el("p", typeof draft.message === "string" ? draft.message : "", "answer-feedback");
  status.setAttribute("role", "status");
  const submit = el("button", "提交反馈", "primary");
  submit.type = "submit";
  let awaitingConfirmation = Boolean(draft.commit && draft.commit !== order.commit && (draft.text || draft.kind === "revise"));
  submit.disabled = awaitingConfirmation;
  let confirmation;
  if (awaitingConfirmation) {
    confirmation = el("div", null, "feedback-confirmation");
    const ids = el("p");
    ids.append("原提交 ", el("code", draft.commit), el("br"), "当前提交 ", el("code", order.commit));
    const rebind = el("button", "确认关联当前提交");
    rebind.type = "button";
    rebind.addEventListener("click", () => {
      draft = { text: text.value, commit: order.commit, kind: selectedKind() };
      awaitingConfirmation = submit.disabled = false;
      save();
      status.textContent = "草稿已关联当前提交。";
      confirmation.hidden = true;
      submit.focus();
    });
    confirmation.append(el("strong", "提交已更新，草稿已保留"),
      el("p", "请先核对当前提交的内容，再确认是否将草稿关联到当前提交。"), ids, rebind);
  }
  let sending = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (sending || awaitingConfirmation) return;
    if (!text.value.trim()) { text.focus(); status.textContent = "请先填写反馈内容。"; return; }
    const kind = selectedKind();
    if (!draft.id || draft.commit !== order.commit || draft.kind !== kind || draft.text !== text.value)
      draft = { id: crypto.randomUUID(), commit: order.commit, kind, text: text.value };
    const submitted = { id: draft.id, itemId: order.id, commit: draft.commit, kind: draft.kind, text: draft.text };
    save();
    sending = submit.disabled = true;
    status.textContent = "正在提交…";
    try {
      const response = await fetch("/api/feedback", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submitted) });
      const result = await response.json();
      status.textContent = result.message || "无法确认提交结果，请重试。";
      let stored;
      try { stored = JSON.parse(sessionStorage.getItem(key) || '{}'); } catch { stored = draft; }
      if (stored.id === submitted.id && stored.text === submitted.text && stored.commit === submitted.commit && stored.kind === submitted.kind) {
        if (response.ok) { text.value = ""; modify.checked = false; draft = {}; }
        if (result.code === "unrouted") delete draft.id;
        draft.message = status.textContent;
        save();
      }
      if (response.ok && typeof refresh === "function") await refresh();
    } catch { status.textContent = "暂时无法确认反馈结果，请保留内容并重试。"; }
    finally { sending = submit.disabled = false; }
  });
  form.append(label, text, choice);
  if (confirmation) form.append(confirmation);
  form.append(submit, status);
  section.append(form);
  return section;
}

function renderOrderIdentity(id) {
  const row = el("div", null, "order-identity");
  const copy = el("button", "复制编号");
  copy.type = "button";
  const status = el("span", "", "history-visually-hidden");
  status.setAttribute("role", "status");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(id);
      status.textContent = "已复制工单编号";
      copy.textContent = "已复制";
      setTimeout(() => { copy.textContent = "复制编号"; status.textContent = ""; }, 1600);
    } catch {
      status.textContent = "复制失败，请手动选择并复制编号";
      copy.textContent = "请手动复制";
    }
  });
  row.append(el("span", "工单编号"), el("code", id), copy, status);
  return row;
}

const fullCommit = /^[0-9a-f]{40,64}$/;

// The projection may supply ordered, version-owned records. Keep the existing read model usable until it does.
function detailHistory(order) {
  if (order.history) return order.history.map(entry => entry.kind === "commit" && entry.commit === order.commit
    ? { ...entry, productEvidence: order.productEvidence ?? entry.productEvidence, operation: order.operation ?? entry.operation } : entry);
  const records = [...order.runs].reverse().map(run => ({ kind: "run", run }));
  if (!fullCommit.test(order.commit)) return records;
  const index = records.findLastIndex(({ run }) =>
    run.state === "done" && run.summary?.startsWith(`检查通过，本地提交 ${order.commit}；`));
  const entry = { kind: "commit", commit: order.commit, productEvidence: order.productEvidence, operation: order.operation };
  if (index < 0) records.push(entry);
  else {
    const run = records[index].run;
    Object.assign(entry, { runId: run.id, at: run.finishedAt ?? run.createdAt,
      summary: run.summary.split("；").slice(1).join("；") });
    if (run.feedback?.length || order.cards.some(card => card.runId === run.id)) records.splice(index + 1, 0, entry);
    else records[index] = entry;
  }
  return records;
}

const sessionKinds = {
  started: "启动", completed: "本轮处理完毕", exited: "退出", failed: "执行失败",
  interrupted: "中断", "waiting-confirmation": "等待确认", paused: "暂停",
};
const feedbackLabel = kind => kind === "revise" ? "要求修改" : "提问";

function recordState(run) {
  if (run.state === "cancelled" || run.steps?.some(step => step.kind === "interrupted")) return "已中断";
  if (run.state === "failed" || run.error || run.steps?.some(step => step.kind === "failed")) return "执行失败";
  return runState(run);
}

function recordSummary(text) {
  const section = el("section", null, "record-summary");
  section.append(el("h3", "本轮摘要"));
  const characters = Array.from(text);
  if (characters.length <= 120 && !text.includes("\n")) {
    section.append(el("p", text, "run-summary"));
    return section;
  }
  const start = Array.from(text.trimStart().split("\n")[0]).slice(0, 120).join("").trimEnd();
  const end = start.lastIndexOf("。");
  const preview = end >= 30 ? start.slice(0, end + 1) : start;
  const details = el("details", null, "record-disclosure");
  details.append(el("summary", "完整摘要"), el("p", text, "run-summary"));
  section.append(el("p", preview, "run-summary record-summary-preview"), details);
  return section;
}

function renderRunRecord(run, cards, { hasVerification, disclosure }) {
  const fragment = el("div", null, "run-record");
  const state = recordState(run);
  const problem = state === "执行失败" || state === "已中断" || !!run.reason;
  const header = el("div", null, "history-card-meta");
  header.append(badge(state, problem ? "blocked" : ""), timestamp(run.finishedAt ?? run.createdAt));
  fragment.append(header);
  const verification = hasVerification && developmentBlocker(run.summary);
  const summary = hasVerification ? verification || cards[0]?.title : run.summary || cards[0]?.title;
  if (summary) fragment.append(recordSummary(summary));
  if (problem) {
    const note = el("div", null, "run-problem");
    note.append(el("p", `原因：${run.reason || (!hasVerification && run.error) || "未记录具体原因。"}`),
      el("p", `下一步：${run.nextStep || (cards.some(card => card.state === "open") ? "查看待处理卡片。" : "核对原会话或查看后续记录。")}`));
    fragment.append(note);
  }
  const detail = disclosure(`run-${run.id}`, "查看本轮详情");
  if (verification) detail.append(el("p", `本轮摘要：${verification}`));
  for (const feedback of run.feedback ?? []) {
    detail.append(el("p", `${feedbackLabel(feedback.kind)} · ${feedback.text}`));
    if (feedback.reply) detail.append(el("p", `回复：${feedback.reply}`));
  }
  for (const step of run.steps ?? [])
    detail.append(el("p", `${time(step.at)} · ${step.stage === "development" ? "开发" : "需求对齐"}会话${sessionKinds[step.kind] ?? step.kind}`));
  for (const card of cards) {
    const answer = card.answer ?? card.options?.[card.choice];
    detail.append(el("p", `卡片 #${card.id} · ${card.title}\n${productView(card)?.full ?? (card.text ?? "").split("打开会话：")[0]}`));
    if (answer) detail.append(el("p", `已回答 · ${answer}`));
    if (card.state === "closed") detail.append(el("p", "卡片已关闭"));
  }
  if (detail.children.length > 1) fragment.append(detail);
  return fragment;
}

function renderCommitFeedback(entries) {
  const section = el("section", null, "commit-section commit-feedback");
  section.append(el("h3", "反馈记录"));
  if (!entries?.length) section.append(el("p", "暂无反馈", "commit-empty"));
  for (const entry of entries ?? []) {
    const item = el("div", null, "commit-feedback-item");
    const meta = el("div", null, "history-card-meta");
    meta.append(badge(feedbackLabel(entry.kind)));
    if (entry.at) meta.append(timestamp(entry.at));
    item.append(meta, el("p", entry.text));
    if (entry.reply) item.append(el("p", `回复：${entry.reply}`, "commit-reply"));
    section.append(item);
  }
  return section;
}

function createCommitDetail(card) {
  const header = el("div", null, "commit-header");
  const actions = el("div", null, "commit-actions");
  const feedback = el("div", null, "commit-feedback-block");
  const evidence = el("section", null, "product-evidence");
  const metadata = el("details", null, "commit-metadata record-disclosure");
  const hash = el("code");
  metadata.append(el("summary", "完整提交号"), hash);
  card.append(header, evidence, actions, feedback, metadata);
  let infoKey, operationKey, feedbackKey, editor;
  const release = el("div");
  const records = el("div");
  feedback.append(records);
  actions.append(release);
  return (order, entry) => {
    const current = entry.commit === order.commit;
    const canPublish = current && order.status === "已本地提交" && entry.canPublish !== false;
    const canFeedback = current && !["已停止", "本轮已停止"].includes(order.status) && entry.canFeedback !== false;
    const version = { id: order.id, ...entry };
    const nextInfo = JSON.stringify([entry.runId, entry.at, entry.summary]);
    if (infoKey !== nextInfo) {
      header.replaceChildren();
      hash.textContent = entry.commit;
      const meta = el("div", null, "history-card-meta");
      if (entry.runId) meta.append(el("span", `第 ${entry.runId} 轮`));
      if (entry.at) meta.append(timestamp(entry.at));
      if (meta.children.length) header.append(meta);
      if (entry.summary) header.append(recordSummary(entry.summary));
      infoKey = nextInfo;
    }
    renderProductEvidence(version, evidence);
    const nextOperation = JSON.stringify([canPublish, entry.operation, entry.releases]);
    if (operationKey !== nextOperation) {
      release.replaceChildren(renderOperation(version, { canPublish, releases: entry.releases }));
      operationKey = nextOperation;
    }
    const nextFeedback = JSON.stringify(entry.feedback ?? []);
    if (feedbackKey !== nextFeedback) {
      records.replaceChildren(renderCommitFeedback(entry.feedback));
      feedbackKey = nextFeedback;
    }
    if (!canFeedback && editor) { editor.remove(); editor = undefined; }
    if (canFeedback && !editor) { editor = feedbackForm(version); feedback.append(editor); }
  };
}

function createRecordDrawer() {
  const drawer = el("dialog", null, "record-drawer");
  drawer.id = "record-drawer";
  drawer.setAttribute("closedby", "any");
  drawer.setAttribute("aria-labelledby", "record-drawer-title");
  const head = el("header", null, "record-drawer-head");
  const label = el("p", "工单记录", "record-drawer-label");
  const title = el("h2");
  title.id = "record-drawer-title";
  title.tabIndex = -1;
  title.setAttribute("autofocus", "");
  const headings = el("div");
  headings.append(label, title);
  const close = el("button", "关闭", "record-close");
  close.type = "button";
  close.setAttribute("aria-label", "关闭记录详情");
  head.append(headings, close);
  const body = el("div", null, "record-drawer-body");
  drawer.append(head, body);
  let reader, active, renderCommit, turnKey, savedScroll, pendingExit;

  function update(view, order) {
    if (view !== active) return;
    const { entry } = view;
    if (entry.kind === "commit") {
      title.textContent = `提交 ${entry.commit.slice(0, 8)}`;
      label.textContent = entry.commit === order.commit ? "当前提交" : "历史提交";
      renderCommit(order, entry);
    } else if (turnKey !== view.turnKey) {
      title.textContent = `第 ${entry.run.id} 轮`;
      label.textContent = "执行记录";
      body.replaceChildren(renderRunRecord(entry.run, view.runCards, view.runContext));
      turnKey = view.turnKey;
    }
  }

  function dismiss(restoreFocus = true) {
    if (!active) return;
    const { button } = active;
    active = null;
    closeEvidenceDialog();
    if (drawer.open) drawer.close();
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      reader.scrollTop = savedScroll;
      button.focus({ preventScroll: true });
    }
    const transitions = restoreFocus ? drawer.getAnimations?.() ?? [] : [];
    const remove = () => {
      pendingExit = undefined;
      drawer.remove();
      body.replaceChildren();
    };
    if (transitions.length) {
      const exit = Promise.allSettled(transitions.map(transition => transition.finished));
      pendingExit = exit;
      exit.then(() => {
        if (pendingExit === exit) remove();
      });
    } else remove();
  }

  function open(view, order) {
    if (view === active) { close.focus({ preventScroll: true }); return; }
    if (active) {
      active.button.setAttribute("aria-expanded", "false");
      closeEvidenceDialog();
    } else savedScroll = reader.scrollTop;
    const exiting = pendingExit !== undefined;
    pendingExit = undefined;
    active = view;
    view.button.setAttribute("aria-expanded", "true");
    body.replaceChildren();
    turnKey = undefined;
    if (view.entry.kind === "commit") renderCommit = createCommitDetail(body);
    update(view, order);
    if (!drawer.open) {
      if (!exiting) reader.after(drawer);
      drawer.showModal();
    }
    body.scrollTop = 0;
  }

  drawer.addEventListener("close", () => {
    if (!drawer.open) dismiss();
  });
  if (!("closedBy" in drawer)) drawer.addEventListener("click", event => {
    if (event.target !== drawer) return;
    const { top, right, bottom, left } = drawer.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom)
      dismiss();
  });
  close.addEventListener("click", () => dismiss());
  return { open, update, dismiss, setReader: node => { reader = node; }, isActive: view => view === active };
}

const historyViews = new WeakMap();

function closeRecordDrawer(content) {
  historyViews.get(content.querySelector(".order-history"))?.drawer.dismiss(false);
}

function createOrderHistory() {
  const section = el("section", null, "order-history");
  section.setAttribute("aria-labelledby", "history-title");
  section.setAttribute("aria-roledescription", "时间线");
  const head = el("div", null, "history-head");
  const title = el("h2", "工单记录");
  title.id = "history-title";
  const controls = el("div", null, "history-controls");
  const previous = el("button", "← 上一条");
  const next = el("button", "下一条 →");
  const count = el("span", "", "history-count");
  for (const button of [previous, next]) { button.type = "button"; button.setAttribute("aria-controls", "history-track"); }
  controls.append(previous, count, next);
  head.append(title, controls);
  const track = el("ol", null, "history-track");
  track.id = "history-track";
  track.tabIndex = 0;
  track.setAttribute("role", "list");
  track.setAttribute("aria-label", "从左到右由新到旧排列，使用左右方向键浏览");
  const status = el("p", "", "history-visually-hidden");
  status.setAttribute("role", "status");
  section.append(head, track, status);
  const views = new Map();
  const drawer = createRecordDrawer();
  let order, cards = [], selected = 0, announced = 0, timer, frame;
  const offset = node => node.getBoundingClientRect().left - track.getBoundingClientRect().left;
  const position = () => cards.reduce((best, card, i) =>
    Math.abs(offset(card)) < Math.abs(offset(cards[best])) ? i : best, 0);
  function reflect(index) {
    selected = index;
    previous.setAttribute("aria-disabled", String(track.scrollLeft <= 1));
    next.setAttribute("aria-disabled", String(track.scrollLeft + track.clientWidth >= track.scrollWidth - 1));
    count.textContent = `${cards.length} 条`;
  }
  function jump(index) {
    if (!cards[index]) return;
    track.scrollBy({ left: offset(cards[index]), behavior: "instant" });
    reflect(index);
  }
  previous.addEventListener("click", () => jump(position() - 1));
  next.addEventListener("click", () => jump(position() + 1));
  track.addEventListener("keydown", event => {
    if (event.target !== track || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = position();
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: cards.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    jump(target);
  });
  function settle() {
    if (!cards.length) return;
    const index = position();
    reflect(index);
    if (announced === index) return;
    announced = index;
    status.textContent = `第 ${index + 1} 条，共 ${cards.length} 条。${cards[index].dataset.label}`;
  }
  const nativeScrollEnd = "onscrollend" in track;
  track.addEventListener("scroll", () => {
    if (frame === undefined) frame = requestAnimationFrame(() => {
      frame = undefined;
      if (cards.length) reflect(position());
    });
    if (!nativeScrollEnd) { clearTimeout(timer); timer = setTimeout(settle, 130); }
  }, { passive: true });
  if (nativeScrollEnd) track.addEventListener("scrollend", settle);

  function update(nextOrder, { verificationRuns, disclosure, sameCommit, reader }) {
    order = nextOrder;
    drawer.setReader(reader);
    const entries = detailHistory(order).reverse();
    const previousCard = cards[selected];
    const nextCards = [];
    const used = new Set();
    for (const entry of entries) {
      const commit = entry.kind === "commit";
      const key = commit ? `commit-${entry.commit}` : `run-${entry.run.id}`;
      if (used.has(key)) continue;
      used.add(key);
      let view = views.get(key);
      if (!view) {
        const node = el("li", null, "history-card");
        const button = el("button", null, "history-record");
        button.type = "button";
        button.setAttribute("aria-controls", "record-drawer");
        button.setAttribute("aria-expanded", "false");
        view = { node, button };
        const record = view;
        button.addEventListener("click", () => drawer.open(record, order));
        node.append(button);
        views.set(key, view);
      }
      const { node, button } = view;
      const current = commit && entry.commit === order.commit;
      const label = commit ? `提交 ${entry.commit.slice(0, 8)}` : `第 ${entry.run.id} 轮`;
      node.dataset.label = current ? `${label}，当前提交` : label;
      node.dataset.currentCommit = String(current);
      view.entry = entry;
      const run = entry.run;
      const runCards = commit ? [] : order.cards.filter(card => card.runId === run.id);
      const hasVerification = !commit && verificationRuns.has(run.id);
      const verification = hasVerification && developmentBlocker(run.summary);
      const summary = commit ? entry.summary : hasVerification
        ? verification || runCards[0]?.title : run.summary || runCards[0]?.title;
      const when = commit ? entry.at : run.finishedAt ?? run.createdAt;
      const status = commit ? current ? "当前提交" : "已提交" : recordState(run);
      const previewKey = JSON.stringify([label, current, status, summary, when]);
      if (view.previewKey !== previewKey) {
        const meta = el("span", null, "history-record-meta");
        meta.append(el("span", commit ? "提交" : "执行"),
          el("span", status, current ? "history-current" : ""));
        const heading = el("span", null, "history-record-title");
        heading.append(el(commit ? "code" : "span", commit ? entry.commit.slice(0, 8) : label));
        const arrow = el("span", "›", "history-record-arrow");
        arrow.setAttribute("aria-hidden", "true");
        heading.append(arrow);
        const date = when ? timestamp(when) : el("span");
        if (when && typeof date.textContent === "string")
          date.textContent = date.textContent.replace(/(\d{2}:\d{2}):\d{2}$/, "$1");
        button.replaceChildren(meta, heading,
          el("span", summary || (commit ? "本地交付" : status), "history-record-summary"), date);
        view.previewKey = previewKey;
      }
      view.turnKey = JSON.stringify([run, runCards, hasVerification]);
      view.runCards = runCards;
      view.runContext = { hasVerification, disclosure };
      drawer.update(view, order);
      nextCards.push(node);
    }
    for (const [key, view] of views) if (!used.has(key)) {
      if (drawer.isActive(view)) drawer.dismiss(false);
      view.node.remove();
      views.delete(key);
    }
    const structureChanged = cards.length !== nextCards.length || cards.some((card, i) => card !== nextCards[i]);
    if (structureChanged) {
      for (const [i, card] of nextCards.entries()) {
        const occupant = track.children[i];
        if (!occupant) track.append(card);
        else if (occupant !== card) track.insertBefore(card, occupant);
      }
      cards = nextCards;
    }
    if (structureChanged || !sameCommit) {
      controls.hidden = cards.length < 2;
      const preserved = sameCommit && previousCard ? cards.indexOf(previousCard) : -1;
      if (cards.length) {
        const target = Math.max(0, preserved);
        announced = target;
        jump(target);
      }
    }
  }
  const view = { section, update, drawer };
  historyViews.set(section, view);
  return view;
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
  if (content.dataset.order && !same) closeRecordDrawer(content);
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
  const nodes = [el("h1", order.title), renderOrderIdentity(order.id), timestamp(latestRun.finishedAt ?? latestRun.createdAt)];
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
  const priorHistory = same && content.querySelector(".order-history");
  const history = priorHistory ? historyViews.get(priorHistory) : createOrderHistory();
  nodes.push(history.section);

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
    const command = card.text?.split("打开会话：")[1];
    if (command || card.kind === "ask") {
      const tools = disclosure(`tools-${card.id}`, `卡片 #${card.id} 的会话与管理`);
      if (command) tools.append(el("p", "在本机终端核对并执行以下命令。"), el("pre", command));
      if (card.kind === "ask") tools.append(cancelButton({ card }));
      nodes.push(tools);
    }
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
  if (priorHistory) {
    // Keep the track and unchanged cards connected during automatic refreshes.
    for (const node of [...content.children]) if (node !== priorHistory) node.remove();
    const at = nodes.indexOf(priorHistory);
    priorHistory.before(...nodes.slice(0, at));
    priorHistory.after(...nodes.slice(at + 1));
  } else content.replaceChildren(...nodes);
  history.update(order, { verificationRuns, disclosure, sameCommit, reader });
  reader.scrollTop = scroll;
}
