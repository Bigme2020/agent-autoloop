import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { proveLocalCommitInstall } from "./local-install-proof.ts";
import { withStopFence } from "./stop-fence.ts";

export type WorkItemPushRequest = { itemId: string; commit: string; kind: "push" };
export type TrustedPushConfig = { stateDirectory: string; gitCommonDirectory: string; project: string; remote: string };
export type VerifiedPushTarget = { itemId: string; project: string; commit: string; remote: string; branch: string };
export type PushResult =
  | { itemId: string; commit: string; status: "pushed" | "already-pushed"; target: VerifiedPushTarget }
  | { itemId: string; commit: string; status: "failed"; reason: string };

function validRemote(remote: string): boolean {
  if (isAbsolute(remote)) return !remote.includes("\n") && !remote.includes("\0");
  if (/^(?:[a-z0-9._-]+@)?[a-z0-9][a-z0-9.-]*:[a-z0-9._/][a-z0-9._/-]*$/i.test(remote)) return true;
  try {
    const url = new URL(remote);
    return (
      (url.protocol === "https:" || url.protocol === "ssh:") &&
      /^[a-z0-9][a-z0-9.-]*$/i.test(url.hostname) &&
      !url.password &&
      (url.protocol === "ssh:" ? !url.username || /^[a-z0-9._-]+$/i.test(url.username) : !url.username) &&
      !url.search &&
      !url.hash &&
      url.pathname.length > 1 &&
      !/[\s\x00-\x1f]/.test(remote)
    );
  } catch {
    return false;
  }
}

function projectMatches(
  intent: { itemId: string; project?: string; agreement?: string },
  trusted: TrustedPushConfig,
): boolean {
  if (intent.project !== undefined) return intent.project === trusted.project;
  if (typeof intent.agreement !== "string" || !/^[a-f0-9]{64}$/.test(intent.agreement)) return false;
  const digest = createHash("sha256").update(intent.itemId).digest("hex");
  const raw = readFileSync(join(trusted.stateDirectory, "agreements", `${digest}.${intent.agreement}.json`), "utf8");
  if (createHash("sha256").update(raw).digest("hex") !== intent.agreement) return false;
  const agreement = JSON.parse(raw);
  const targets = agreement?.workPlan?.targets;
  if (
    !Array.isArray(targets) ||
    targets.length !== 1 ||
    !Array.isArray(targets[0]) ||
    targets[0].length !== 2 ||
    targets[0][0] !== trusted.project ||
    typeof targets[0][1] !== "string"
  )
    return false;
  const repo = targets[0][1];
  if (!isAbsolute(repo)) return false;
  const result = spawnSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "--git-common-dir"], {
    cwd: repo,
    env: { PATH: process.env.PATH, HOME: "/", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
    timeout: 30_000,
  });
  return (
    result.status === 0 &&
    realpathSync(resolve(repo, result.stdout.trim())) === realpathSync(trusted.gitCommonDirectory)
  );
}

function originMatches(trusted: TrustedPushConfig): boolean {
  const configPath = join(trusted.gitCommonDirectory, "config");
  const read = (key: string) =>
    spawnSync("git", ["config", "--null", "--no-includes", "--file", configPath, "--get-all", key], {
      env: { PATH: process.env.PATH, HOME: "/", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      encoding: "utf8",
      timeout: 30_000,
    });
  const fetch = read("remote.origin.url");
  const push = read("remote.origin.pushurl");
  return (
    fetch.status === 0 &&
    fetch.stdout === `${trusted.remote}\0` &&
    ((push.status === 1 && !push.error) || (push.status === 0 && push.stdout === `${trusted.remote}\0`))
  );
}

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
      !validRemote(trusted.remote)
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
            intent.commit === request.commit &&
            intent.installed === intent.commit &&
            projectMatches(intent, trusted),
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
      if (!originMatches(trusted)) throw new Error("项目远端与可信配置不一致");
      const target: VerifiedPushTarget = {
        ...identity,
        project: trusted.project,
        remote: trusted.remote,
        branch: intent.ref,
      };
      const isolated = mkdtempSync(join(tmpdir(), "item-push-git-"));
      try {
        const env = {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "file:https:ssh",
          GIT_SSH_COMMAND: "ssh -F /dev/null -o BatchMode=yes -o ClearAllForwardings=yes",
          GIT_ALTERNATE_OBJECT_DIRECTORIES: join(realpathSync(trusted.gitCommonDirectory), "objects"),
        };
        const git = (...args: string[]) => {
          const result = spawnSync(
            "git",
            [
              "-c",
              "core.hooksPath=/dev/null",
              "-c",
              "core.fsmonitor=false",
              "-c",
              "http.followRedirects=false",
              ...args,
            ],
            {
              cwd: isolated,
              env,
              encoding: "utf8",
              timeout: 30_000,
            },
          );
          if (result.error || result.status !== 0) throw new Error("读取远端或推送失败");
          return result.stdout.trim();
        };
        git(
          "init",
          "--bare",
          "--template=",
          `--object-format=${request.commit.length === 64 ? "sha256" : "sha1"}`,
          isolated,
        );
        const current = git("ls-remote", "--refs", trusted.remote, intent.ref);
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
        if (!originMatches(trusted)) throw new Error("项目远端与可信配置不一致");
        git(
          "push",
          "--no-verify",
          "--no-follow-tags",
          "--no-signed",
          "--no-mirror",
          "--recurse-submodules=no",
          "--",
          trusted.remote,
          `${request.commit}:${intent.ref}`,
        );
        return { ...identity, status: "pushed", target };
      } finally {
        rmSync(isolated, { recursive: true, force: true });
      }
    });
  } catch (error) {
    return { ...identity, status: "failed", reason: error instanceof Error ? error.message : "无法核对或推送任务分支" };
  }
}
