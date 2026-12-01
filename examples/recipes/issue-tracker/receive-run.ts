import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "issue-receiver-"));
try {
  const output = join(dir, "result.json");
  const adapter = process.env.ISSUE_TRACKER_ADAPTER_EXTENSION;
  if (!adapter || !process.env.ISSUE_TRACKER_RECEIVER_CONFIG || !process.env.AGENT_AUTOLOOP_CONTEXT)
    throw new Error("Missing receiver configuration");
  const env: NodeJS.ProcessEnv = { ...process.env, ISSUE_TRACKER_RECEIVER_OUTPUT: output };
  delete env.ISSUE_TRACKER_SOURCE_KEY_FILE;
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
      fileURLToPath(new URL("receive-extension.ts", import.meta.url)),
      "--mode",
      "rpc",
    ],
    { env, encoding: "utf8", timeout: 600_000, maxBuffer: 1024 * 1024 },
  );
  if (run.error || run.status !== 0) throw new Error("Receiver verification failed");
  const result: unknown = JSON.parse(readFileSync(output, "utf8"));
  if (!result || typeof result !== "object" || !("path" in result) || typeof result.path !== "string")
    throw new Error("Receiver verification failed");
  process.stdout.write("已核对工作项并准备工作区\n");
} catch {
  process.stdout.write(
    `待你处理：请核对工作项和访问权限\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-receiver", title: "请核对工作项和访问权限", text: "暂时无法核对工作项或准备工作区，请检查连接、权限和本地仓库。", options: ["已恢复，继续"], recommend: 0, about: "重新核对工作项后继续准备工作区。" }] })}\n\`\`\`\n`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
