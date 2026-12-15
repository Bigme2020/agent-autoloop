import { execFile } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hubClient } from "../../../protocol/client.ts";
import { parseWorkItem } from "./adapter.ts";
import { renameStoppedWorkspace } from "./cmux.ts";
import { stopActiveRuns, type StopActiveDependencies } from "./stop-active.ts";

const execute = promisify(execFile);
const servicePath = "/usr/bin:/bin";

async function main(configPath: string, recovery?: { item: string; attempt: string }) {
  const config: unknown = JSON.parse(readFileSync(configPath, "utf8"));
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid stop configuration");
  const fields: Record<string, unknown> = Object.fromEntries(Object.entries(config));
  const required = (name: string) => {
    const value = fields[name];
    if (typeof value !== "string" || !value) throw new Error(`Missing stop configuration: ${name}`);
    return value;
  };
  const path = (name: string) => {
    const value = required(name);
    if (!isAbsolute(value)) throw new Error(`Stop configuration requires an absolute path: ${name}`);
    return realpathSync(value);
  };
  const hub = new URL(required("hubUrl"));
  if (hub.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(hub.hostname) || hub.href !== `${hub.origin}/`)
    throw new Error("Stop controller requires a loopback hub URL");
  const verifier = path("verifier");
  const verifierHome = path("verifierHome");
  const quiescenceVerifier =
    recovery && fields.quiescenceVerifier !== undefined ? path("quiescenceVerifier") : undefined;
  const ownerKeyFile = path("ownerKeyFile");
  const collectorKeyFile = required("collectorKeyFile");
  if (!isAbsolute(collectorKeyFile) || collectorKeyFile === ownerKeyFile)
    throw new Error("Stop configuration requires a separate absolute collector key path");
  const detailRunner = fileURLToPath(new URL("stop-detail.ts", import.meta.url));
  const stateDirectory = path("stateDirectory");
  for (const privatePath of [ownerKeyFile, stateDirectory, realpathSync(configPath)]) {
    const inside = relative(verifierHome, privatePath);
    if (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
      throw new Error("Verifier home must be separate from controller files");
  }
  const notify = fields.notify === undefined ? "/usr/bin/osascript" : path("notify");
  const cmux = fields.cmux === undefined ? "cmux" : path("cmux");
  const ownerKey = readFileSync(ownerKeyFile, "utf8").trim();
  if (!ownerKey) throw new Error("Missing owner key");
  const owner = hubClient(hub.origin, ownerKey);
  const dependencies: StopActiveDependencies = {
    state: owner.state,
    why: owner.why,
    cancel: owner.cancel,
    ...(quiescenceVerifier && {
      async verifyQuiescence(target) {
        const { stdout } = await execute(verifier, [quiescenceVerifier, JSON.stringify(target)], {
          cwd: verifierHome,
          env: { HOME: verifierHome, PATH: servicePath },
          timeout: 15_000,
          maxBuffer: 4096,
        });
        return JSON.parse(stdout);
      },
    }),
    async detail(id) {
      const { stdout } = await execute(verifier, [process.execPath, detailRunner, id, ownerKeyFile, collectorKeyFile], {
        cwd: verifierHome,
        env: { HOME: verifierHome, PATH: servicePath },
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      });
      return parseWorkItem(JSON.parse(stdout));
    },
    async notify(id, title) {
      try {
        renameStoppedWorkspace(cmux, stateDirectory, id, title);
      } catch {
        process.stderr.write("工作项已停止，但更新 cmux 标签失败。\n");
      }
      await execute(
        notify,
        [
          "-e",
          'on run argv\ndisplay notification (item 1 of argv) with title "工作项已停止"\nend run',
          "--",
          `${id} · ${title}。已有改动和会话已保留。`,
        ],
        { env: { PATH: servicePath }, timeout: 15_000 },
      );
    },
    stateDirectory,
    rule: "issue-tracker-receive",
    categoryId: required("categoryId"),
    memberId: required("memberId"),
  };
  return stopActiveRuns(dependencies, recovery);
}

try {
  const [config, mode, item, attempt, ...extra] = process.argv.slice(2);
  if (!config || (mode !== undefined && (mode !== "--recover-resume" || !item || !attempt || extra.length)))
    throw new Error("Invalid stop controller arguments");
  const result = await main(config, item && attempt ? { item, attempt } : undefined);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (mode && result.paused.length) {
    process.stderr.write("未更新恢复码。请核对工作项、尝试编号和中台轮次记录。\n");
    process.exitCode = 1;
  }
} catch {
  process.stderr.write("停止检查未完成，请核对本机配置和中台连接。\n");
  process.exitCode = 1;
}
