import {
  existsSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { HubError } from "../../../protocol/client.ts";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { resumeGeneration } from "./stopped-resume.ts";
import { conflictGenerationAt } from "./conflict-freshness.ts";
import { readScreenshot, readScreenshotSource } from "./screenshot.ts";
import { verifyDesign } from "./design-evidence.ts";
import {
  continuationAbout,
  continuationScope,
  developmentPausedOptions,
  pausedOptions,
  pauseStage,
} from "./continuation-card.ts";

const reviewAbout = /^(issue-tracker-dispatch:[a-f0-9]{64})\nissue-route:([a-f0-9]{64})$/;

export function ownerCardCurrent(state: string, item: string, about: string): boolean {
  try {
    const match = reviewAbout.exec(about);
    if (!match) return false;
    const digest = createHash("sha256").update(item).digest("hex");
    if (existsSync(join(state, `${digest}.stopped.json`))) return false;
    const route = JSON.parse(readFileSync(join(state, "agreement-routes", `${match[2]}.json`), "utf8"));
    const currentPath = join(state, `${digest}.agreement-current.json`);
    const current = existsSync(currentPath) ? readFileSync(currentPath, "utf8") : null;
    return (
      route.itemId === item &&
      route.reference === match[1] &&
      route.kind === "agreement" &&
      typeof route.hash === "string" &&
      /^[a-f0-9]{64}$/.test(route.hash) &&
      (route.baseAgreement === null ||
        (typeof route.baseAgreement === "string" && /^[a-f0-9]{64}$/.test(route.baseAgreement))) &&
      current === route.baseAgreement
    );
  } catch {
    return false;
  }
}

export function publishSavedOwnerCard(state: string, itemId: string, run: number, ask: unknown): boolean {
  try {
    if (!ask || typeof ask !== "object" || !("about" in ask) || typeof ask.about !== "string") return false;
    const match = reviewAbout.exec(ask.about);
    if (!match) return false;
    const route = JSON.parse(readFileSync(join(state, "agreement-routes", `${match[2]}.json`), "utf8"));
    if (
      !["agreement", "screenshot"].includes(route.kind) ||
      route.itemId !== itemId ||
      route.reference !== match[1] ||
      !("title" in ask) ||
      route.title !== ask.title ||
      !("options" in ask) ||
      JSON.stringify(route.options) !== JSON.stringify(ask.options)
    )
      return false;
    const stage = route.kind === "screenshot" ? "development" : "alignment";
    const origin = stage === "development" ? route.developmentOrigin : route.alignmentOrigin;
    if (
      !origin ||
      (stage === "development" && (!Number.isSafeInteger(origin.run) || origin.run <= 0 || origin.run !== run)) ||
      typeof origin.round !== "string" ||
      !/^[a-f0-9]{64}$/.test(origin.round) ||
      typeof origin.session !== "string" ||
      typeof origin.surface?.window !== "string" ||
      typeof origin.surface?.workspace !== "string" ||
      typeof origin.surface?.id !== "string"
    )
      return false;
    return publishOwnerCard(
      join(state, `${origin.round}.${stage}-launch.json`),
      { itemId, stage, round: origin.round, session: origin.session },
      origin.surface,
      stage === "development" ? origin.run : run,
      ask.about,
    );
  } catch {
    return false;
  }
}

export function publishOwnerCard(
  path: string,
  identity: { itemId: string; stage: string; round: string; session: string },
  surface: { window: string; workspace: string; id: string },
  run: number,
  about: string,
): boolean {
  if (!Number.isSafeInteger(run) || run <= 0 || !about) return false;
  let launch;
  try {
    launch = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
  if (
    !["alignment", "development"].includes(identity.stage) ||
    launch.ownerHandoff !== true ||
    Object.entries(identity).some(([key, value]) => launch.identity?.[key] !== value) ||
    Object.entries(surface).some(([key, value]) => launch.surface?.[key] !== value)
  )
    return false;
  const temporary = `${path}.owner-card.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ run, about }), { mode: 0o600, flag: "wx" });
    linkSync(temporary, `${path}.owner-card`);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      try {
        return readFileSync(`${path}.owner-card`, "utf8") === JSON.stringify({ run, about });
      } catch {
        return false;
      }
    }
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function ownerAgreementText(state: string, item: string, about: string, cardText: string): string | undefined {
  try {
    if (!ownerCardCurrent(state, item, about)) return;
    const match = /\nissue-route:([a-f0-9]{64})$/.exec(about);
    if (!match) return;
    const route = JSON.parse(readFileSync(join(state, "agreement-routes", `${match[1]}.json`), "utf8"));
    const digest = createHash("sha256").update(item).digest("hex");
    const base = join(state, "agreements", `${digest}.${route.hash}`);
    const agreement = JSON.parse(readFileSync(`${base}.json`, "utf8"));
    if (
      createHash("sha256").update(JSON.stringify(agreement)).digest("hex") !== route.hash ||
      typeof agreement.text !== "string"
    )
      return;
    if (
      agreement.design &&
      (typeof agreement.design.reference !== "string" || typeof agreement.design.revision !== "string")
    )
      return;
    const text = `${agreement.text}${agreement.design ? `\n设计资料：${agreement.design.reference}\n设计版本：${agreement.design.revision}` : ""}`;
    if ([...text].length <= 4000) return cardText === text ? text : undefined;
    const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
    if (
      cardText !==
        `请在接单机上读完整份约定，再回答本卡。\n完整约定文件：${base}.txt\n查看命令：less -- ${quote(`${base}.txt`)}` ||
      !readFileSync(`${base}.txt`).equals(Buffer.from(`${text}\n`, "utf8")) ||
      /[^\P{C}\n]/u.test(text)
    )
      return;
    return text;
  } catch {
    return;
  }
}

export function ownerScreenshotText(
  state: string,
  item: string,
  about: string,
  cardText: string,
  reader?: unknown,
): string | undefined {
  try {
    const match = reviewAbout.exec(about);
    if (!match) return;
    const digest = createHash("sha256").update(item).digest("hex");
    if (existsSync(join(state, `${digest}.stopped.json`))) return;
    const route = JSON.parse(readFileSync(join(state, "agreement-routes", `${match[2]}.json`), "utf8"));
    const proof = route.screenshot;
    if (
      route.kind !== "screenshot" ||
      route.itemId !== item ||
      route.reference !== match[1] ||
      route.title !== "验收截图" ||
      JSON.stringify(route.options) !== JSON.stringify(["通过", "修改"]) ||
      route.binding?.mode !== "frontend" ||
      route.generation !== resumeGeneration(state, item) ||
      (route.conflictGeneration ?? 0) !== conflictGenerationAt(join(state, `${digest}.conflict-generation`)) ||
      !/^[a-f0-9]{64}$/.test(route.hash) ||
      typeof proof?.image !== "string" ||
      !/^[a-f0-9]{64}$/.test(proof.image) ||
      readFileSync(join(state, `${digest}.agreement-current.json`), "utf8") !== route.hash ||
      readFileSync(join(state, `${digest}.screenshot-current.json`), "utf8") !== JSON.stringify(proof)
    )
      return;
    const imagePath = join(state, "screenshots", `${proof.image}.png`);
    if (cardText !== `请查看截图：${imagePath}`) return;
    const savedImage = readScreenshot(imagePath);
    if (createHash("sha256").update(savedImage).digest("hex") !== proof.image) return;
    const design = route.binding.design;
    if (
      !design ||
      typeof design.reference !== "string" ||
      typeof design.revision !== "string" ||
      /\p{C}/u.test(design.reference + design.revision)
    )
      return;
    const agreement = JSON.parse(readFileSync(join(state, "agreements", `${digest}.${route.hash}.json`), "utf8"));
    if (
      createHash("sha256").update(JSON.stringify(agreement)).digest("hex") !== route.hash ||
      JSON.stringify(agreement.design) !== JSON.stringify(design)
    )
      return;
    const origin = route.developmentOrigin;
    if (!origin || typeof origin.round !== "string" || !/^[a-f0-9]{64}$/.test(origin.round)) return;
    const launch = JSON.parse(readFileSync(join(state, `${origin.round}.development-launch.json`), "utf8"));
    if (
      launch.ownerHandoff !== true ||
      launch.identity?.itemId !== item ||
      launch.identity?.stage !== "development" ||
      launch.identity?.round !== origin.round ||
      launch.identity?.session !== origin.session ||
      JSON.stringify(launch.surface) !== JSON.stringify(origin.surface) ||
      typeof launch.cwd !== "string" ||
      typeof proof.source !== "string" ||
      isAbsolute(proof.source) ||
      !/^[a-f0-9]{40,64}$/.test(proof.head) ||
      !/^[a-f0-9]{40,64}$/.test(proof.tree)
    )
      return;
    const root = realpathSync(launch.cwd);
    if (!readScreenshotSource(reader, root, proof.source).equals(savedImage)) return;
    const temp = mkdtempSync(join(state, "screenshot-check-"));
    try {
      const env = { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
      const run = (args: string[], index?: string) =>
        spawnSync("git", args, {
          cwd: root,
          env: { ...env, ...(index ? { GIT_INDEX_FILE: index } : {}) },
          encoding: "utf8",
          timeout: 600_000,
        });
      const filters = run(["config", "--get-regexp", "^filter\\."]);
      if (filters.error || filters.status !== 1) return;
      const git = (...args: string[]) => {
        const result = run(
          [
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.attributesFile=/dev/null",
            ...args,
          ],
          join(temp, "index"),
        );
        if (result.error || result.status !== 0) throw new Error("Screenshot workspace verification failed");
        return result.stdout.trim();
      };
      if (git("rev-parse", "HEAD") !== proof.head) return;
      git("read-tree", proof.head);
      git("add", "-A");
      if (git("write-tree") !== proof.tree) return;
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    return `${cardText}\n截图版本：${proof.image}\n设计资料：${design.reference}\n设计版本：${design.revision}`;
  } catch {
    return;
  }
}

type OwnerTarget = { run: number; about: string };

function ownerClient() {
  const configPath = process.env.ISSUE_TRACKER_OWNER_CONFIRM_CONFIG;
  if (!configPath || !process.stdin.isTTY || !process.stdout.isTTY || !process.getuid) return;
  const uid = process.getuid();
  const privateFile = (path: string) => {
    if (!isAbsolute(path) || realpathSync(path) !== path) throw new Error("Invalid owner configuration path");
    const file = lstatSync(path);
    if (!file.isFile() || file.uid !== uid || (file.mode & 0o077) !== 0) throw new Error("Unprotected owner file");
    let parent = dirname(path);
    while (true) {
      const dir = lstatSync(parent);
      if (!dir.isDirectory() || (dir.uid !== uid && dir.uid !== 0) || (dir.mode & 0o022) !== 0)
        throw new Error("Unprotected owner directory");
      const next = dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    return readFileSync(path, "utf8");
  };
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("Unsafe TLS configuration");
  const config = JSON.parse(privateFile(configPath));
  const url = new URL(config.hubUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.href !== `${url.origin}/`)
    throw new Error("Invalid owner hub");
  if (typeof config.ownerKeyFile !== "string") throw new Error("Missing owner key");
  const key = privateFile(config.ownerKeyFile).trim();
  if (!key) throw new Error("Missing owner key");
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`${url.origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${key}`, ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new HubError(response.status, `Hub returned ${response.status}`);
    return response.json();
  };
  const current = async (target: OwnerTarget) => {
    let facts;
    try {
      facts = await call(`/v1/runs/${target.run}/why`);
    } catch (error) {
      if (error instanceof HubError && error.status === 404) return undefined;
      throw error;
    }
    if (!Array.isArray(facts)) throw new Error("Invalid owner facts");
    const cards = new Map<string, Record<string, unknown>>();
    for (const fact of facts) {
      if (!Array.isArray(fact?.changes)) throw new Error("Invalid owner facts");
      for (const change of fact.changes) {
        if (change.table === "cards" && typeof change.key === "string" && change.row && typeof change.row === "object")
          cards.set(change.key, change.row);
      }
    }
    const matches = [...cards.values()].filter((card) => card.run_id === target.run && card.about === target.about);
    if (matches.length > 1) throw new Error("Ambiguous owner card");
    return matches[0];
  };
  return {
    config,
    current,
    answer: (id: number, body: { choice: number; text?: string }) => call(`/v1/cards/${id}/answer`, body),
  };
}

async function waitForPublication(
  current: () => Promise<Record<string, unknown> | undefined>,
  stopped: () => boolean,
  deadline: number,
) {
  while (!stopped() && Date.now() < deadline) {
    const card = await current();
    if (card) return card;
    await delay(200);
  }
}

function reviewOptions(card: Record<string, unknown>, mode: "screenshot" | "agreement") {
  const options = typeof card.options === "string" ? JSON.parse(card.options) : card.options;
  if (
    !Array.isArray(options) ||
    options.length !== 2 ||
    (mode === "screenshot"
      ? card.title !== "验收截图" || options[0] !== "通过" || options[1] !== "修改"
      : !["确认前端设计开发", "确认逻辑开发"].includes(options[0]) || options[1] !== "继续讨论")
  )
    return;
  return options;
}

function sameOpenCard(card: Record<string, unknown>, latest?: Record<string, unknown>) {
  return (
    latest?.state === "open" &&
    latest.id === card.id &&
    latest.version === card.version &&
    latest.title === card.title &&
    latest.text === card.text &&
    latest.options === card.options
  );
}

function screenshotFence(about: string, screenshot?: { state: string; item: string }) {
  if (!screenshot) return undefined;
  try {
    const match = /\nissue-route:([a-f0-9]{64})$/.exec(about);
    if (!match) return undefined;
    const digest = createHash("sha256").update(screenshot.item).digest("hex");
    if (existsSync(join(screenshot.state, `${digest}.stopped.json`))) return undefined;
    return JSON.stringify([
      readFileSync(join(screenshot.state, "agreement-routes", `${match[1]}.json`), "utf8"),
      resumeGeneration(screenshot.state, screenshot.item),
      conflictGenerationAt(join(screenshot.state, `${digest}.conflict-generation`)),
      readFileSync(join(screenshot.state, `${digest}.agreement-current.json`), "utf8"),
      readFileSync(join(screenshot.state, `${digest}.screenshot-current.json`), "utf8"),
    ]);
  } catch {
    return undefined;
  }
}

function verifyCurrentDesign(item: string, design: { reference: string; revision: string }, designVerifier: unknown) {
  verifyDesign({ designReferences: { [item]: design?.reference }, designVerifier }, item, design, {
    PATH: "/usr/bin:/bin",
  });
}

export async function confirmOwnerCard(
  target: OwnerTarget,
  stopped: () => boolean,
  fullText?: (cardText: string, screenshotReader: unknown) => string | undefined,
  mode: "agreement" | "screenshot" = "agreement",
  screenshot?: { state: string; item: string },
) {
  const owner = ownerClient();
  if (!owner) return;
  const { config } = owner;
  const current = () => owner.current(target);
  const deadline = Date.now() + 15 * 60_000;
  const card = await waitForPublication(current, stopped, deadline);
  if (!card || card.state !== "open" || typeof card.id !== "number" || typeof card.text !== "string") return;
  const displayText =
    mode === "screenshot" || card.text.startsWith("请在接单机上读完整份约定，再回答本卡。\n完整约定文件：")
      ? fullText?.(card.text, config.screenshotReader)
      : card.text;
  if (displayText === undefined) {
    process.stdout.write(
      mode === "screenshot" ? "截图资料无法核对，请使用截图验收卡。\n" : "完整约定需要另行查看，请使用需求确认卡。\n",
    );
    return;
  }
  if (!reviewOptions(card, mode)) return;
  const safe = (text: string) => text.replace(/\p{C}/gu, (char) => (char === "\n" ? char : ""));
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`\n${safe(String(card?.title ?? ""))}\n${safe(displayText)}\n`, (error) =>
      error ? reject(error) : resolve(),
    );
  });
  const flush = spawnSync(
    "/usr/bin/perl",
    [
      "-MPOSIX",
      "-e",
      "exit 1 unless POSIX::tcgetpgrp(0) == getpgrp(0); exit(POSIX::tcflush(0, POSIX::TCIFLUSH()) ? 0 : 1)",
    ],
    { stdio: [0, "ignore", "ignore"] },
  );
  if (flush.status !== 0) return;
  const reader = createInterface({ input: process.stdin, terminal: false });
  const lines = reader[Symbol.asyncIterator]();
  const poll = setInterval(() => {
    if (stopped() || Date.now() >= deadline) return reader.close();
    void current()
      .then((latest) => {
        if (!latest || latest.id !== card?.id || latest.state !== "open") reader.close();
      })
      .catch(() => reader.close());
  }, 1000);
  try {
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(
        mode === "screenshot"
          ? "输入 /approve 检查终端确认是否可用，或输入 /redo 要求修改。\n"
          : "输入 /confirm 确认，或输入 /realign 继续讨论。\n",
        (error) => (error ? reject(error) : resolve()),
      );
    });
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      if (mode === "screenshot" ? line !== "/approve" && line !== "/redo" : line !== "/confirm" && line !== "/realign")
        continue;
      const latest = await current();
      const fence = mode === "screenshot" ? screenshotFence(target.about, screenshot) : undefined;
      if (
        stopped() ||
        Date.now() >= deadline ||
        !sameOpenCard(card, latest) ||
        (displayText !== card.text && fullText?.(card.text, config.screenshotReader) !== displayText)
      )
        return;
      if (mode === "screenshot" && line === "/approve") {
        try {
          const match = /\nissue-route:([a-f0-9]{64})$/.exec(target.about);
          if (!screenshot || !match) throw new Error("Missing screenshot route");
          const route = JSON.parse(
            readFileSync(join(screenshot.state, "agreement-routes", `${match[1]}.json`), "utf8"),
          );
          verifyCurrentDesign(screenshot.item, route.binding?.design, config.designVerifier);
        } catch {
          process.stdout.write("终端无法核对实时设计版本，请使用截图验收卡。\n");
          return;
        }
        const verified = await current();
        if (
          stopped() ||
          Date.now() >= deadline ||
          !sameOpenCard(card, verified) ||
          fullText?.(card.text, config.screenshotReader) !== displayText
        ) {
          process.stdout.write("截图状态已变化，请使用截图验收卡。\n");
          return;
        }
      }
      if (
        stopped() ||
        Date.now() >= deadline ||
        (mode === "screenshot" && (!fence || screenshotFence(target.about, screenshot) !== fence))
      )
        return;
      await owner.answer(card.id, { choice: line === "/realign" || line === "/redo" ? 1 : 0 });
      return;
    }
  } finally {
    clearInterval(poll);
    reader.close();
  }
}

function readOwnerTarget(pending: string) {
  const card: unknown = JSON.parse(readFileSync(pending, "utf8"));
  if (
    card &&
    typeof card === "object" &&
    "run" in card &&
    typeof card.run === "number" &&
    Number.isSafeInteger(card.run) &&
    card.run > 0 &&
    "about" in card &&
    typeof card.about === "string"
  )
    return { run: card.run, about: card.about };
  return undefined;
}

export async function waitForOwnerCard(path: string, stopped: () => boolean) {
  const ready = `${path}.owner-ready`;
  const pending = `${path}.owner-card`;
  const deadline = Date.now() + 15 * 60_000;
  writeFileSync(ready, "", { mode: 0o600, flag: "wx" });
  try {
    while (!stopped() && Date.now() < deadline) {
      if (existsSync(pending)) {
        return readOwnerTarget(pending);
      }
      await delay(100);
    }
  } finally {
    rmSync(ready, { force: true });
  }
}

// Git and the trusted design verifier run synchronously. The terminal must still handle stops during both.
function nativeScreenshot(
  evidence: Parameters<typeof ownerScreenshotText>,
  approval?: { design: { reference: string; revision: string }; verifier: unknown },
) {
  return new Promise<string | undefined>((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { evidence, approval },
      env: { PATH: process.env.PATH },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => resolve(undefined));
  });
}

if (import.meta.main && parentPort) {
  const evidence: Parameters<typeof ownerScreenshotText> = workerData.evidence;
  const display = ownerScreenshotText(...evidence);
  const approval = workerData.approval;
  if (display && approval) verifyCurrentDesign(evidence[1], approval.design, approval.verifier);
  parentPort.postMessage(display);
}

// A restricted Pi process can forge input frames. Only the owner's separate dialog authorizes an answer.
async function confirmNativeDecision(message: string): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const script = `on run argv
    set response to display dialog (item 1 of argv) with title "确认提交工单回答" buttons {"取消", "确认提交"} default button 1 cancel button 1
    if button returned of response is "确认提交" then return "approved"
  end run`;
  const { stdout } = await promisify(execFile)("/usr/bin/osascript", ["-e", script, "--", message], {
    cwd: "/",
    env: { PATH: "/usr/bin:/bin" },
    timeout: 15 * 60_000,
  });
  return stdout.trim() === "approved";
}

export async function handleNativeInput(
  path: string,
  text: string,
  stopped: () => boolean,
  confirm: (message: string) => Promise<boolean> = confirmNativeDecision,
): Promise<"answered" | "discuss" | "rejected"> {
  try {
    if (stopped() || !text.trim()) return "rejected";
    const state = dirname(path);
    const result = JSON.parse(readFileSync(`${path}.result`, "utf8"));
    const { kind } = JSON.parse(result.transcript);
    const paused = kind === "paused" || kind === "interrupted";
    if (result.status !== 0 || result.hungUp || (!paused && kind !== "completed")) return "rejected";
    const command = text.trim();
    const scopeChange = !paused && command === "/realign" && path.endsWith(".development-launch.json");
    const agreement = command === "/confirm" || (command === "/realign" && !scopeChange);
    const screenshot = scopeChange || command === "/approve" || command === "/redo" || command === "选 1，继续验收";
    if (!paused && !agreement && !screenshot) return "discuss";
    const owner = ownerClient();
    if (!owner) return "rejected";
    const launchText = readFileSync(path, "utf8");
    const launch = JSON.parse(launchText);
    const { itemId, stage, round, session } = launch.identity;
    if (
      launch.ownerHandoff !== true ||
      typeof itemId !== "string" ||
      !itemId ||
      typeof session !== "string" ||
      !session ||
      typeof round !== "string" ||
      !/^[a-f0-9]{64}$/.test(round) ||
      !["alignment", "development"].includes(stage) ||
      path !== join(state, `${round}.${stage}-launch.json`) ||
      (!paused && (agreement ? stage !== "alignment" : stage !== "development"))
    )
      return "rejected";
    const digest = createHash("sha256").update(itemId).digest("hex");
    const cancelled = () =>
      stopped() ||
      !!lstatSync(`${path}.next`, { throwIfNoEntry: false }) ||
      existsSync(join(state, `${digest}.stopped.json`));
    const pending = `${path}.owner-card`;
    const deadline = Date.now() + 15 * 60_000;
    const target = paused && !existsSync(pending) ? await waitForOwnerCard(path, cancelled) : readOwnerTarget(pending);
    if (!target || cancelled()) return "rejected";
    const { about } = target;
    const match = paused ? continuationAbout.exec(about) : reviewAbout.exec(about);
    if (!match) return "rejected";
    const routePath = join(state, paused ? "continuations" : "agreement-routes", `${match[2]}.json`);
    const saved = readFileSync(routePath, "utf8");
    const route = JSON.parse(saved);
    const origin = paused ? route.pauseOrigin : agreement ? route.alignmentOrigin : route.developmentOrigin;
    if (
      route.reference !== match[1] ||
      origin?.round !== round ||
      origin.session !== session ||
      (paused
        ? origin.itemId !== itemId ||
          origin.stage !== stage ||
          route.pauseChallenge !== undefined ||
          route.pauseCwd !== launch.cwd ||
          route.pauseReason !== kind
        : route.itemId !== itemId ||
          route.kind !== (agreement ? "agreement" : "screenshot") ||
          JSON.stringify(origin.surface) !== JSON.stringify(launch.surface) ||
          (screenshot && origin.run !== target.run))
    )
      return "rejected";
    const current = () => owner.current(target);
    const card = paused ? await waitForPublication(current, cancelled, deadline) : await current();
    if (
      !card ||
      cancelled() ||
      card.kind !== "ask" ||
      card.state !== "open" ||
      typeof card.id !== "number" ||
      !Number.isSafeInteger(card.version) ||
      typeof card.title !== "string" ||
      typeof card.text !== "string"
    )
      return "rejected";
    const choice = paused ? 0 : command === "/realign" || command === "/redo" ? 1 : 0;
    const options = paused
      ? stage === "development"
        ? developmentPausedOptions
        : pausedOptions
      : reviewOptions(card, agreement ? "agreement" : "screenshot");
    if (
      !options ||
      (paused
        ? pauseStage(card.title) !== stage || card.options !== JSON.stringify(options)
        : route.title !== card.title || JSON.stringify(route.options) !== JSON.stringify(options))
    )
      return "rejected";
    const version = paused ? match[2] : agreement ? route.hash : route.screenshot?.image;
    if (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) return "rejected";
    const cardText = card.text;
    const localCurrent = () => {
      if (paused) {
        const scope = continuationScope(match[1], undefined, stage, route.project);
        return readFileSync(join(state, "continuations", `${scope}.open`), "utf8") === match[2];
      }
      if (agreement)
        return (
          route.generation === resumeGeneration(state, itemId) &&
          (route.conflictGeneration ?? 0) === conflictGenerationAt(join(state, `${digest}.conflict-generation`)) &&
          ownerAgreementText(state, itemId, about, cardText) !== undefined
        );
      return true;
    };
    const message = [
      `工作项：${JSON.stringify(itemId)}`,
      `阶段：${stage === "alignment" ? "需求对齐" : "开发"}`,
      `卡片 #${card.id}（版本 ${card.version}）：${JSON.stringify(card.title)}`,
      `${paused ? "暂停记录" : agreement ? "约定版本" : "截图版本"}：${version}`,
      `选择 ${choice + 1}：${options[choice]}`,
      ...(scopeChange ? ["回到会话 A 重新确认需求。"] : []),
      ...(paused ? [`补充要求：\n${command}`] : []),
    ].join("\n");
    if (!localCurrent() || cancelled() || (await confirm(message)) !== true) return "rejected";
    if (cancelled() || !sameOpenCard(card, await current()) || cancelled() || !localCurrent()) return "rejected";
    if (!paused && screenshot) {
      const context = { state, item: itemId };
      const fence = screenshotFence(about, context);
      if (!fence) return "rejected";
      const evidence: Parameters<typeof ownerScreenshotText> = [
        state,
        itemId,
        about,
        card.text,
        owner.config.screenshotReader,
      ];
      const display = await nativeScreenshot(
        evidence,
        choice === 0 ? { design: route.binding?.design, verifier: owner.config.designVerifier } : undefined,
      );
      if (
        !display ||
        cancelled() ||
        !sameOpenCard(card, await current()) ||
        cancelled() ||
        (await nativeScreenshot(evidence)) !== display ||
        screenshotFence(about, context) !== fence
      )
        return "rejected";
    }
    if (
      cancelled() ||
      Date.now() >= deadline ||
      readFileSync(path, "utf8") !== launchText ||
      readFileSync(routePath, "utf8") !== saved ||
      readFileSync(pending, "utf8") !== JSON.stringify(target)
    )
      return "rejected";
    const response = await owner.answer(card.id, paused || scopeChange ? { choice, text: command } : { choice });
    return response.changed === true && response.state === "decided" ? "answered" : "rejected";
  } catch {
    return "rejected";
  }
}
