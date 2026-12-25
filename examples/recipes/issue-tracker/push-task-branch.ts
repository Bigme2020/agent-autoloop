import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { proveLocalCommitInstall } from "./local-install-proof.ts";
import { withStopFence } from "./stop-fence.ts";

export type WorkItemPushRequest = { itemId: string; commit: string; kind: "push" };
export type TrustedPushConfig = { stateDirectory: string; gitCommonDirectory: string; project: string; remote: string };
export type VerifiedPushTarget = { itemId: string; project: string; commit: string; remote: string; branch: string };
export type PushResult =
  | { itemId: string; commit: string; status: "pushed" | "already-pushed"; target: VerifiedPushTarget }
  | { itemId: string; commit: string; status: "failed"; reason: string };

export function executeWorkItemOperation(request: WorkItemPushRequest, trusted: TrustedPushConfig): PushResult {
  const identity = { itemId: request.itemId, commit: request.commit };
  try {
    if (
      request.kind !== "push" ||
      !request.itemId ||
      request.itemId.length > 512 ||
      !/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(request.commit) ||
      !trusted.project ||
      !trusted.remote ||
      trusted.remote.startsWith("-") ||
      /^https?:\/\/[^/]*@/i.test(trusted.remote)
    )
      throw new Error("操作参数无效");
    return withStopFence(trusted.stateDirectory, request.itemId, () => {
      const directory = join(trusted.stateDirectory, "commit-intents");
      const intents = readdirSync(directory)
        .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
        .map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")))
        .filter(
          (intent) =>
            intent.itemId === request.itemId &&
            intent.project === trusted.project &&
            intent.commit === request.commit &&
            intent.installed === intent.commit,
        );
      if (intents.length !== 1) throw new Error("无法唯一核对本地交付记录");
      const intent = intents[0];
      if (
        proveLocalCommitInstall({
          cwd: intent.path,
          stateDirectory: trusted.stateDirectory,
          gitCommonDirectory: trusted.gitCommonDirectory,
          intent,
        }).kind !== "installed"
      )
        throw new Error("任务分支或本地交付已变化");
      const target: VerifiedPushTarget = {
        ...identity,
        project: trusted.project,
        remote: trusted.remote,
        branch: intent.ref,
      };
      const git = (...args: string[]) => {
        const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
          cwd: intent.path,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
            GIT_NO_REPLACE_OBJECTS: "1",
            GIT_NO_LAZY_FETCH: "1",
          },
          encoding: "utf8",
          timeout: 30_000,
        });
        if (result.error || result.status !== 0) throw new Error("读取远端或推送失败");
        return result.stdout.trim();
      };
      if (
        git("remote", "get-url", "--all", "origin") !== trusted.remote ||
        git("remote", "get-url", "--push", "--all", "origin") !== trusted.remote
      )
        throw new Error("项目远端与可信配置不一致");
      const current = git("ls-remote", "--refs", "origin", intent.ref);
      if (current === `${request.commit}\t${intent.ref}`) return { ...identity, status: "already-pushed", target };
      if (
        proveLocalCommitInstall({
          cwd: intent.path,
          stateDirectory: trusted.stateDirectory,
          gitCommonDirectory: trusted.gitCommonDirectory,
          intent,
        }).kind !== "installed"
      )
        throw new Error("任务分支或本地交付已变化");
      git(
        "push",
        "--no-verify",
        "--no-follow-tags",
        "--no-signed",
        "--no-mirror",
        "--recurse-submodules=no",
        "--",
        "origin",
        `${request.commit}:${intent.ref}`,
      );
      return { ...identity, status: "pushed", target };
    });
  } catch (error) {
    return { ...identity, status: "failed", reason: error instanceof Error ? error.message : "无法核对或推送任务分支" };
  }
}
