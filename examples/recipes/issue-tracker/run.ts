import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMessage } from "../../../worker/contract.ts";
import { lockState } from "./lock.ts";
import { publishPending } from "./publish.ts";
import { hubClient } from "../../../protocol/client.ts";
import { resumeEventId, resumeSubject, validChallenge } from "./stopped-resume.ts";

const keyFile = process.env.ISSUE_TRACKER_SOURCE_KEY_FILE;
const url = process.env.ISSUE_TRACKER_HUB_URL;
const adapter = process.env.ISSUE_TRACKER_ADAPTER_EXTENSION;
if (!keyFile || !url) throw new Error("Missing trusted issue tracker source configuration");
const key = readFileSync(keyFile, "utf8").trim();
if (!key) throw new Error("Missing issue tracker source key");
if (process.argv.length > 2) {
  const [command, id, challenge] = process.argv.slice(2);
  if (process.argv.length !== 5 || command !== "--resume" || !id || !validChallenge(challenge))
    throw new Error("用法：node run.ts --resume 工作项编号 恢复码");
  const response = await hubClient(url, key).event({
    id: resumeEventId(id, challenge),
    type: "issue.resume",
    subject: resumeSubject(id),
    summary: "开发者请求恢复已停止的工作项",
    detail: JSON.stringify({ id, challenge }),
  });
  if (!Array.isArray(response.routed) || !response.routed.length)
    throw new Error("恢复请求没有匹配接收规则，请检查中台规则。");
  process.stdout.write("恢复请求已登记。\n");
  process.exit(0);
}
if (!adapter) throw new Error("Missing trusted issue tracker adapter configuration");
const environment = { ...process.env };
delete environment.ISSUE_TRACKER_SOURCE_KEY_FILE;
const unlock = lockState("issue-tracker-state.json");
let receiptDir: string | undefined;
try {
  receiptDir = mkdtempSync(join(tmpdir(), "issue-tracker-receipt-"));
  const receiptPath = join(receiptDir, "receipt.txt");
  environment.ISSUE_TRACKER_RECEIPT_FILE = receiptPath;
  const run = spawnSync(
    process.env.ISSUE_TRACKER_PI ?? "pi",
    [
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-session",
      "--no-tools",
      "-e",
      adapter,
      "-e",
      fileURLToPath(new URL("extension.ts", import.meta.url)),
      "--mode",
      "rpc",
    ],
    { encoding: "utf8", env: environment, timeout: 300_000, maxBuffer: 1024 * 1024 },
  );
  if (run.error || run.status !== 0) throw new Error("Issue tracker collection failed");
  let receipt = readFileSync(receiptPath, "utf8");
  const message = readMessage(receipt);
  if (message.problem || message.outcome === "failed") throw new Error("Invalid issue tracker collection receipt");
  const asks = message.receipt?.ask;
  const materialOnly =
    Array.isArray(asks) && asks.every((ask) => ask && typeof ask === "object" && ask.key === "issue-material");
  if (message.outcome !== "nothing" && (!asks || materialOnly) && existsSync("issue-tracker-state.json")) {
    const unrouted = await publishPending(url, key, "issue-tracker-state.json");
    if (unrouted) {
      const statePath = "issue-tracker-state.json";
      const state = JSON.parse(readFileSync(statePath, "utf8"));
      const context = process.env.AGENT_AUTOLOOP_CONTEXT
        ? JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT, "utf8"))
        : { answers: [] };
      const answer = context.answers
        ?.filter((entry: { title: string }) => entry.title === "请检查工作项派单规则")
        .at(-1);
      const handled = state.routeAnswersSeen ?? [];
      if (
        (answer?.choice === 0 || answer?.choice === 1) &&
        Number.isSafeInteger(answer.card) &&
        !handled.includes(answer.card)
      ) {
        if (answer.choice === 0)
          state.routeAcknowledged = [...new Set([...(state.routeAcknowledged ?? []), ...(state.routeAsked ?? [])])];
        state.routeAnswersSeen = [...handled, answer.card];
      }
      const hasOpen = context.open?.some((entry: { title: string }) => entry.title === "请检查工作项派单规则") === true;
      const needsQuestion =
        hasOpen && !answer
          ? []
          : (state.unrouted ?? []).filter((id: string) => !(state.routeAcknowledged ?? []).includes(id));
      if (!hasOpen || answer) state.routeAsked = needsQuestion;
      writeFileSync(`${statePath}.tmp`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${statePath}.tmp`, statePath);
      if (needsQuestion.length) {
        const routeQuestion = {
          key: "issue-route",
          title: "请检查工作项派单规则",
          text: "有工作项已记录，但没有匹配的接收规则。请检查规则并人工处理这条记录。",
          options: ["已处理", "稍后处理"],
          recommend: 0,
          about: "先核对中台事件和规则；已记录的事件不会因重发而重新派单。",
        };
        receipt = `待你处理：请检查工作项派单规则\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ...message.receipt, ask: [...(Array.isArray(asks) ? asks : []), routeQuestion] })}\n\`\`\`\n`;
      }
    }
  }
  process.stdout.write(receipt);
} finally {
  if (receiptDir) rmSync(receiptDir, { recursive: true, force: true });
  unlock();
}
