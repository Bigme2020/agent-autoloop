const get = (id) => document.getElementById(id);
const number = (value) => typeof value === 'number' ? value.toLocaleString('zh-CN') : '—';
const asList = (value) => Array.isArray(value) ? value : [];
const labels = { claimed: '在跑', queued: '排队', done: '已完成', nothing: '没事可做', unknown: '不确定', cancelled: '已停止', answered: '已回答', decided: '已回答', closed: '已结案', open: '待处理' };
const factLabels = { rules: '规则版本', event: '事件', claim: '领取任务', started: '开始处理', finish: '提交回执', answer: '回答卡片', resolve: '结案', cancel: '停止任务', tick: '定时检查', recover: '恢复' };
let latest, refreshTask;
const answering = new Set();
const answerErrors = new Map();
const cancelling = new Set();
const staleCancels = new Set();
let cancelTarget;
const categories = [...document.querySelectorAll('[data-category]')];
const categoryTitles = { orders: '全部工单', attention: '待我处理的工单', processing: '运行中的工单', done: '已结束的工单' };
let currentCategory = 'orders', selectedKey;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function time(value) {
  if (value == null) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { timeZone: latest?.timezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}
function badge(text, kind) { return el('span', text, `badge ${kind ?? ''}`); }
function line(title, meta, description) {
  const row = el('div', null, 'row');
  row.append(el('strong', title));
  if (meta) row.append(el('p', meta, 'muted'));
  if (description) row.append(el('p', description));
  return row;
}
function runState(run) {
  if (run.stopping) return '正在停止';
  if (run.state === 'queued' && run.attempts > 0) return '等重派';
  return labels[run.state] ?? run.state;
}
function setupLayout() {
  const workspace = get('overview');
  const sidebar = get('queue');
  const handle = get('splitter');
  const toggle = get('toggle-queue');
  const widthButton = get('toggle-width');
  const compact = matchMedia('(max-width: 52rem), (max-height: 28rem)');
  const minimum = 260, standard = 320;
  let preferred = standard, hidden = false, drag;

  function layout() {
    const maximum = Math.min(480, Math.floor(workspace.clientWidth * .4));
    const width = Math.max(minimum, Math.min(preferred, maximum));
    const collapsed = hidden && !compact.matches;
    workspace.style.setProperty('--queue-width', `${width}px`);
    workspace.classList.toggle('collapsed', collapsed);
    sidebar.inert = collapsed;
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.title = collapsed ? '显示工单列表' : '隐藏工单列表';
    toggle.setAttribute('aria-label', toggle.title);
    handle.setAttribute('aria-valuemin', minimum);
    handle.setAttribute('aria-valuemax', Math.max(minimum, maximum));
    handle.setAttribute('aria-valuenow', width);
  }
  function setHidden(value) {
    workspace.classList.add('animating');
    hidden = value;
    if (!hidden) preferred = standard;
    layout();
    toggle.focus({ preventScroll: true });
  }
  toggle.onclick = () => setHidden(!hidden);
  handle.ondblclick = () => setHidden(false);
  handle.onkeydown = event => {
    if (event.key === 'Enter') return setHidden(true);
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -16 : 16;
    const max = Number(handle.getAttribute('aria-valuemax'));
    preferred = event.key === 'Home' ? minimum : event.key === 'End' ? max :
      Math.min(max, Math.max(minimum, sidebar.offsetWidth + step));
    workspace.classList.remove('animating');
    layout();
  };
  handle.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, offset: event.clientX - sidebar.offsetWidth };
    workspace.classList.remove('animating');
    workspace.classList.add('resizing');
  };
  handle.onlostpointercapture = () => {
    drag = undefined;
    workspace.classList.remove('resizing');
  };
  handle.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    const width = event.clientX - drag.offset;
    if (width <= minimum - 36) {
      handle.releasePointerCapture(event.pointerId);
      workspace.classList.remove('resizing');
      drag = undefined;
      setHidden(true);
      return;
    }
    preferred = Math.min(Number(handle.getAttribute('aria-valuemax')), Math.max(minimum, width));
    layout();
  };
  window.addEventListener('resize', layout);
  layout();

  function setWide(wide) {
    workspace.classList.toggle('wide', wide);
    widthButton.setAttribute('aria-pressed', String(wide));
    widthButton.title = wide ? '切换到默认宽度' : '切换到宽布局';
  }
  try { setWide(localStorage.getItem('autoloop.width') === 'wide'); } catch { setWide(false); }
  function keepReadingPosition() {
    const reader = get('reader');
    if (!reader.scrollTop) return;
    const rect = reader.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + Math.min(80, rect.height / 3);
    const hit = document.caretPositionFromPoint?.(x, y);
    const range = document.createRange();
    if (hit?.offsetNode.nodeType === Node.TEXT_NODE) {
      range.setStart(hit.offsetNode, hit.offset);
      range.collapse(true);
    } else {
      const target = document.elementFromPoint(x, y);
      if (!get('detail-body').contains(target)) return;
      range.selectNode(target);
    }
    const top = range.getBoundingClientRect().top;
    const anchor = range.startContainer;
    function follow() {
      if (!anchor.isConnected) return;
      const shift = range.getBoundingClientRect().top - top;
      if (Math.abs(shift) >= .5) reader.scrollTop += shift;
      if (get('detail-body').getAnimations().length) requestAnimationFrame(follow);
    }
    requestAnimationFrame(follow);
  }
  widthButton.onclick = () => {
    keepReadingPosition();
    const wide = !workspace.classList.contains('wide');
    setWide(wide);
    try { localStorage.setItem('autoloop.width', wide ? 'wide' : 'default'); } catch { /* Storage can be disabled. */ }
  };
}
setupLayout();

let pageAnchor;
function paginate(direction = 0) {
  const list = get('item-list');
  const items = [...list.querySelectorAll('[data-key]')];
  if (!items.length || !list.clientHeight) {
    get('pages').hidden = true;
    return;
  }
  const rowHeight = parseFloat(getComputedStyle(items[0]).blockSize);
  const rowGap = parseFloat(getComputedStyle(list).rowGap);
  // Only the gaps between visible rows take up space.
  const size = Math.max(1, Math.floor((list.clientHeight + rowGap) / (rowHeight + rowGap)));
  const last = Math.ceil(items.length / size) - 1;
  const first = items.findIndex(item => !item.hidden);
  const anchor = items.findIndex(item => item.dataset.key === pageAnchor);
  const selected = items.findIndex(item => item.dataset.key === selectedKey);
  const index = direction ? first : anchor >= 0 ? anchor : selected;
  const page = Math.min(last, Math.max(0, Math.floor(index / size) + direction));
  items.forEach((item, i) => { item.hidden = Math.floor(i / size) !== page; });
  if (direction) pageAnchor = items[page * size].dataset.key;
  get('pages').hidden = !last;
  get('previous').disabled = !page;
  get('next').disabled = page === last;
  get('page-number').textContent = `${page + 1} / ${last + 1}`;
}
get('previous').onclick = () => paginate(-1);
get('next').onclick = () => paginate(1);
new ResizeObserver(() => paginate()).observe(get('item-list'));
get('order-picker').onchange = event => {
  selectedKey = event.target.value;
  pageAnchor = selectedKey;
  render();
};
function renderWorkbench(groups) {
  for (const button of categories) {
    const category = button.dataset.category;
    button.setAttribute('aria-pressed', String(category === currentCategory));
    button.querySelector('.category-count').textContent = number(groups[category].length);
  }
  const entries = groups[currentCategory];
  const selected = entries.find(order => order.id === selectedKey) ?? entries[0];
  selectedKey = selected?.id;
  get('list-title').textContent = `${categoryTitles[currentCategory]} · ${entries.length}`;
  const empty = currentCategory === 'done' ? '还没有已本地提交或已停止的工单。' : '这里暂时没有工单。';
  const picker = get('order-picker');
  picker.disabled = !entries.length;
  picker.replaceChildren(...(entries.length ? entries.map(order =>
    new Option(`${order.status} · ${order.title}`, order.id, false, order === selected)
  ) : [new Option(empty)]));
  const container = get('item-list');
  if (container.dataset.group !== currentCategory) pageAnchor = selectedKey;
  container.dataset.group = currentCategory;
  const focusedKey = container.contains(document.activeElement) && document.activeElement.dataset.key;
  container.replaceChildren(...(entries.length ? entries.map(order => {
    const key = order.id;
    const button = el('button', null, `list-item ${currentCategory}`);
    button.type = 'button';
    button.dataset.key = key;
    button.title = order.title;
    button.setAttribute('aria-pressed', String(key === selectedKey));
    const meta = el('span', null, 'list-meta');
    meta.append(el('span', order.status, order.status==='核对中断'?'blocked':''),el('span',`${order.runs.length} 轮`));
    const run = order.runs[0];
    button.append(meta, el('span', order.title, 'list-title'), timestamp(run.finishedAt ?? run.createdAt));
    button.addEventListener('click', () => {
      selectedKey = key;
      pageAnchor = key;
      picker.value = key;
      for (const item of container.querySelectorAll('[data-key]')) {
        item.setAttribute('aria-pressed', String(item.dataset.key === key));
      }
      renderOrder(get('detail-body'), order);
      if (matchMedia('(max-width: 52rem)').matches) get('detail-title').focus();
    });
    return button;
  }) : [el('p', empty, 'empty')]));
  paginate();
  if (focusedKey) {
    const button = [...container.children].find((item) => item.dataset.key === focusedKey);
    (button ?? get('list-title')).focus({ preventScroll: true });
  }
  const content = get('detail-body');
  if (selected) renderOrder(content, selected);
  else {
    closeRecordDrawer(content);
    closeEvidenceDialog();
    delete content.dataset.order;
    delete content.dataset.commit;
    get('detail-id').textContent = '';
    get('detail-title').textContent = categoryTitles[currentCategory];
    content.replaceChildren(el('p', empty, 'empty'));
  }
}
function render() {
  if (!latest) return;
  const groups = orderGroups(latest.orders);
  const week = latest.spending?.week;
  const cost = week?.rounds > 0 && week.missingCost === week.rounds ? '未上报' : week?.cost;
  const metrics = [['工单总数', groups.orders.length], ['待我处理的工单', groups.attention.length], ['运行中的工单', groups.processing.length], ['近 7 天已上报费用', cost]];
  get('metrics').replaceChildren(...metrics.map(([label, value]) => {
    const node = el('div', null, 'metric');
    const display = el('dd');
    if (typeof value === 'number') display.textContent = number(value);
    else display.append(el('small', value ?? '—'));
    node.append(el('dt', label), display);
    return node;
  }));
  renderWorkbench(groups);
}
async function json(url, options) {
  const result = await fetch(url, { ...options, signal: AbortSignal.timeout(7000) });
  const data = await result.json();
  if (!result.ok) throw Object.assign(new Error(data.message ?? '读取失败'), { status: result.status });
  return data;
}
function refresh() {
  return refreshTask ??= loadState().finally(() => { refreshTask = undefined; });
}
async function loadState() {
  const acceptedAtStart = new Map(acceptedReleases);
  const refreshButton = get('refresh');
  const wasFocused = document.activeElement === refreshButton;
  refreshButton.disabled = true;
  const notice = get('notice');
  const connection = get('connection');
  try {
    const state = await json('/api/state');
    if (!Array.isArray(state.orders)) throw new Error('工单读取失败，请刷新重试。');
    latest = state;
    for (const [key, request] of acceptedAtStart) {
      const order = state.orders.find(item => item.id === request.id);
      const operation = (order?.commit === request.commit && order.operation) ||
        order?.history?.find(entry => entry.kind === 'commit' && entry.commit === request.commit)?.operation;
      if (operation && operation.status !== 'running' && acceptedReleases.get(key) === request) acceptedReleases.delete(key);
    }
    staleCancels.clear();
    render();
    const updated = get('updated');
    const at = new Date(state.now ?? Date.now());
    updated.textContent = `更新于 ${time(at)}`;
    if (Number.isFinite(at.getTime())) updated.dateTime = at.toISOString();
    connection.textContent = '中台在线';
    connection.className = 'badge good';
    notice.textContent = state.orderError ?? '';
    notice.hidden = !state.orderError;
    return true;
  } catch (error) {
    connection.textContent = '读取失败';
    connection.className = 'badge warn';
    notice.textContent = `${error.message}${latest ? '。当前显示上一次成功读取的数据。' : ''}`;
    notice.hidden = false;
    if (!latest) {
      get('item-list').replaceChildren(el('p', '中台暂不可用。', 'empty'));
      get('detail-body').replaceChildren(el('p', '连上中台后，点击「刷新数据」重试。', 'empty'));
    }
    return false;
  } finally {
    refreshButton.disabled = false;
    if (wasFocused && document.activeElement === document.body) refreshButton.focus({ preventScroll: true });
  }
}
function timestamp(value) {
  const node = el('time', time(value));
  const date = new Date(value ?? NaN);
  if (!Number.isNaN(date.getTime())) node.dateTime = date.toISOString();
  return node;
}
function timelineEntry(title, at, fact) {
  const item = el('li');
  if (!fact || fact.type === 'rules' || fact.changes == null) item.append(el('strong', title));
  else {
    const details = el('details');
    const content = el('pre');
    content.append(el('code', JSON.stringify(fact.changes, null, 2)));
    details.append(el('summary', title), content);
    item.append(details);
  }
  if (at != null) item.append(timestamp(at));
  return item;
}
async function renderTimeline(container, id, hideReceipt) {
  container.textContent = '正在读取活动记录…';
  try {
    const facts = asList(await json(`/api/runs/${id}/why`));
    if (!container.isConnected) return;
    const list = el('ol', null, 'timeline');
    // The receipt may also be embedded in a card result or a run change.
    for (const fact of facts) list.append(timelineEntry(`${factLabels[fact.type] ?? fact.type} · #${fact.seq}`, fact.at, hideReceipt ? undefined : fact));
    container.replaceChildren(facts.length ? list : el('p', '这轮没有活动记录。', 'muted'));
  } catch (error) {
    if (container.isConnected) container.textContent = `活动记录读取失败：${error.message}`;
  }
}
function answerPanel(card) {
  const panel = el('section', null, 'card-answer');
  panel.dataset.card = `${card.id}:${card.version}`;
  const path = `/api/cards/${card.id}/answer`;
  const addForm = (fields, payload, label, container = panel) => {
    const form = el('form');
    form.method = 'post';
    form.action = path;
    if (fields) form.append(fields);
    const submit = el('button', label, container === panel ? 'primary' : '');
    submit.type = 'submit';
    submit.disabled = answering.has(card.id);
    form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!answering.has(card.id)) submitAnswer(card, path, payload());
    });
    container.append(form);
    return submit;
  };
  const feedback = el('p', answering.has(card.id) ? '正在提交…' : answerErrors.get(card.id), 'answer-feedback');
  feedback.setAttribute('role', 'status');
  panel.append(feedback);
  if (card.kind === 'notice') {
    addForm(null, () => ({ choice: 0 }), '标为已处理');
    return panel;
  }
  const options = asList(card.options);
  if (productView(card) && ['确认逻辑开发','确认前端设计开发'].includes(options[0]) && options[1] === '继续讨论' && options.length === 2) {
    const actions = el('div', null, 'plan-actions');
    const approve = el('button', '确认并开始开发', 'primary');
    const discuss = el('button', '继续讨论');
    approve.disabled = discuss.disabled = answering.has(card.id);
    approve.onclick = () => submitAnswer(card, path, { choice: 0 });
    actions.append(approve, discuss);
    const editor = el('div', null, 'discussion');
    const field = el('div', null, 'card-text');
    const text = el('textarea');
    text.id = `discussion-${card.id}`;
    text.rows = 3;
    text.placeholder = '写下希望调整的地方，或留空直接继续讨论';
    const label = el('label', '还有哪些地方需要调整？');
    label.htmlFor = text.id;
    field.append(label, text);
    const send = addForm(field, () => {
      const value = text.value.trim();
      return value ? { text: value } : { choice: 1 };
    }, '继续讨论', editor);
    send.className = 'primary';
    const back = el('button', '取消');
    back.type = 'button';
    send.before(back);
    text.oninput = () => { send.textContent = text.value.trim() ? '发送并继续讨论' : '继续讨论'; };
    editor.inert = true;
    const reveal = () => {
      if (!editor.inert && document.activeElement === text) editor.scrollIntoView({ block: 'nearest' });
    };
    editor.addEventListener('transitionend', event => {
      if (event.propertyName === 'grid-template-rows') reveal();
    });
    discuss.onclick = () => {
      actions.hidden = true;
      editor.inert = false;
      text.focus({ preventScroll: true });
      requestAnimationFrame(reveal);
    };
    back.onclick = () => {
      editor.inert = true;
      actions.hidden = false;
      discuss.focus();
    };
    panel.append(actions, editor);
    return panel;
  } else if (options.length) {
    const choices = el('fieldset');
    choices.append(el('legend', '请选择一项'));
    options.forEach((option, index) => {
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'choice';
      radio.value = String(index);
      radio.required = true;
      const label = el('label', null, 'card-choice');
      label.append(radio, el('span', option));
      if (index === card.recommend) label.append(el('span', '推荐', 'badge'));
      choices.append(label);
    });
    addForm(choices, () => ({ choice: Number(choices.querySelector(':checked').value) }), '确认选项');
  }
  const textField = el('div', null, 'card-text');
  const text = el('textarea');
  text.id = `answer-text-${card.id}`;
  text.name = 'text';
  text.rows = 3;
  text.required = true;
  text.addEventListener('input', () => text.setCustomValidity(''));
  const label = el('label', '填写回答');
  label.htmlFor = text.id;
  textField.append(label, text);
  const textContainer = options.length ? el('details', null, 'written-answer') : panel;
  if (options.length) {
    textContainer.append(el('summary', '改用文字回答'));
    panel.append(textContainer);
  }
  addForm(textField, () => {
    if (text.value.trim()) return { text: text.value.trim() };
    text.setCustomValidity('请填写回答');
    text.reportValidity();
    return null;
  }, '提交文字回答', textContainer);
  return panel;
}
async function submitAnswer(card, path, payload) {
  if (!payload) return;
  const { id } = card;
  answering.add(id);
  answerErrors.delete(id);
  const status = get('answer-status');
  status.textContent = '';
  const currentPanel = () => document.querySelector(`.card-answer[data-card^="${id}:"]`);
  const showFeedback = (message, disabled) => {
    const panel = currentPanel();
    if (!panel) return;
    panel.querySelector('.answer-feedback').textContent = message;
    for (const button of panel.querySelectorAll('button')) button.disabled = disabled;
  };
  showFeedback('正在提交…', true);
  try {
    const reply = await post(path, payload);
    const panel = currentPanel();
    if (panel && currentCategory === 'attention') currentCategory = 'orders';
    await refreshAfterCardChange(id);
    status.textContent = reply.changed ? `卡片 #${id} 已提交。` : `卡片 #${id} 已经处理过。`;
    if (panel && !panel.isConnected && document.activeElement === document.body) status.focus({ preventScroll: true });
  } catch (error) {
    const message = error instanceof TypeError || error.name === 'TimeoutError' ? '请刷新数据确认提交结果。' : error.message;
    answerErrors.set(id, message);
  } finally {
    answering.delete(id);
    showFeedback(answerErrors.get(id) ?? '', false);
  }
}
function post(path, payload) {
  return json(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
}
async function refreshAfterCardChange(id) {
  await refreshTask;
  if (!(await refresh()) && latest) {
    for (const order of latest.orders) {
      if (!order.open.some(card => card.id === id)) continue;
      order.open = order.open.filter(card => card.id !== id);
      if (!order.open.length) order.status = '待核实';
    }
    render();
  }
}
async function refreshAfterRunChange() {
  await refreshTask;
  await refresh();
}
function cancelButton({ card, run }) {
  const key = card ? `card-${card.id}` : `run-${run.id}`;
  const button = el('button', card ? '关闭这张卡片' : '停止本轮', 'cancel-work');
  button.type = 'button';
  button.dataset.cancelKey = key;
  button.disabled = cancelling.has(key) || staleCancels.has(key);
  button.addEventListener('click', () => {
    const dialog = get('cancel-dialog');
    cancelTarget = { key, card, run };
    const title = card?.title ?? (asList(run?.events)[0]?.summary || run?.rule);
    get('cancel-title').textContent = card ? '确认关闭这张卡片？' : '确认停止本轮？';
    dialog.querySelector('.confirm-cancel').textContent = card ? '确认关闭' : '确认停止';
    get('cancel-description').textContent = card
      ? `卡片 #${card.id} · ${title}\n\n关闭后无法再回答这张卡片。工单仍会保留。`
      : `停止「${title}」的第 ${run.id} 轮。`;
    dialog.returnValue = '';
    dialog.showModal();
  });
  return button;
}
async function cancelWork({ key, card, run }) {
  if (cancelling.has(key)) return;
  const status = get('answer-status');
  const actionButton = () => document.querySelector(`[data-cancel-key="${key}"]`);
  const label = card ? `卡片 #${card.id}` : `第 ${run.id} 轮`;
  cancelling.add(key);
  if (actionButton()) actionButton().disabled = true;
  status.textContent = `正在取消${label}…`;
  try {
    if (card) {
      const reply = await post(`/api/cards/${card.id}/resolve`, {});
      await refreshAfterCardChange(card.id);
      status.textContent = reply.changed ? `${label}已关闭。` : `${label}已处理，请核对最新进展。`;
    } else {
      const payload = run.cancelCondition ? { condition: run.cancelCondition } : {};
      await post(`/api/runs/${run.id}/cancel`, payload);
      staleCancels.add(key);
      await refreshAfterRunChange();
      status.textContent = `${label}的停止请求已提交。`;
    }
    if (document.activeElement === document.body) status.focus({ preventScroll: true });
  } catch (error) {
    if (run && [400, 409].includes(error.status)) {
      staleCancels.add(key);
      await refreshAfterRunChange();
    }
    const message = error instanceof TypeError || error.name === 'TimeoutError' ? '请刷新数据确认结果。' : error.message;
    status.textContent = `${label}取消未确认。${message}`;
  } finally {
    cancelling.delete(key);
    const button = actionButton();
    if (button) button.disabled = staleCancels.has(key);
  }
}
function renderRunLog(body, run, hideReceipt) {
  const event = asList(run.events)[0];
  if (!hideReceipt && (run.summary || run.error)) body.append(el('p', [run.summary, run.error].filter(Boolean).join('\n')));
  const grid = el('div', null, 'detail-grid');
  const activity = el('section');
  const timeline = el('div', null, 'muted');
  activity.append(el('h3', '活动记录'), timeline);
  const facts = el('section', null, 'facts-block');
  facts.append(el('h3', '执行信息'));
  const data = el('dl', null, 'facts');
  const rows = [
    ['触发来源', [event?.source, event?.type].filter(Boolean).join(' / ')], ['命中规则', run.rule],
    ['执行 Agent', run.agent], ['本轮状态', `第 ${run.id} 轮 · ${runState(run)}`],
    ['领取时间', run.claimedAt && time(run.claimedAt)], ['结束时间', run.finishedAt && time(run.finishedAt)],
    ['重试次数', run.attempts || null], ['会话', run.link || run.session], ['本轮用量', run.usage && JSON.stringify(run.usage)],
  ];
  for (const [label, value] of rows) {
    const row = el('div');
    row.append(el('dt', label), el('dd', value || '—'));
    data.append(row);
  }
  facts.append(data);
  grid.append(activity, facts);
  body.append(grid);
  for (const event of asList(run.events)) {
    if (event.summary) activity.append(line(event.subject || event.type || '触发事件', null, event.summary));
  }
  renderTimeline(timeline, run.id, hideReceipt);
}
get('cancel-dialog').addEventListener('close', (event) => {
  const target = cancelTarget;
  cancelTarget = undefined;
  if (target && event.currentTarget.returnValue === 'confirm') cancelWork(target);
});
get('refresh').addEventListener('click', refresh);
for (const button of categories) button.addEventListener('click', () => {
  currentCategory = button.dataset.category;
  render();
});
refresh();
setInterval(() => {
  if (!document.hidden && !document.activeElement?.closest('main') && !document.querySelector('#detail-body details[open]')) refresh();
}, 30_000);
setInterval(() => {
  const tracking = latest?.orders.some(order => order.id === selectedKey && (order.active.length || order.status === '等待接单'));
  const operating = acceptedReleases.size > 0 || latest?.orders.some(order => order.id === selectedKey && (
    order.operation?.status === 'running' || order.history?.some(entry => entry.kind === 'commit' && entry.operation?.status === 'running')
  ));
  if (!document.hidden && !document.querySelector('.card-answer:focus-within') && (operating || (tracking && !document.querySelector('#detail-body details[open]')))) refresh();
}, 3000);
