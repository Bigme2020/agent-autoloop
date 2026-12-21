import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readMessage, resultFrom } from "../../../worker/contract.ts";
import { workspaceStateDir } from "./workspace.ts";
import { lockWorkspace } from "./workspace-lock.ts";
import { withStopFence } from "./stop-fence.ts";
import { hasAuthorizedInstallTransition } from "./local-install-proof.ts";

const key = process.argv[2];
if (!key || !/^[a-f0-9]{64}$/.test(key) || process.argv.length !== 3) throw new Error("Invalid intent key");
const stateDir = workspaceStateDir(process.cwd());
const path = join(stateDir, "commit-intents", `${key}.json`);
const initial = JSON.parse(readFileSync(path, "utf8"));
if (typeof initial.itemId !== "string" || !initial.itemId) throw new Error("Invalid commit intent");
const unlock = lockWorkspace(stateDir, `alignment:${initial.itemId}`);
try {
  withStopFence(
    stateDir,
    initial.itemId,
    () => {
      const intent = JSON.parse(readFileSync(path, "utf8"));
      const digest = createHash("sha256").update(initial.itemId).digest("hex");
      const saved = JSON.parse(readFileSync(join(stateDir, `${digest}.alignment.json`), "utf8"));
      let expectedPath = saved.path;
      let expectedCommon = resolve(stateDir, "..");
      let screenshotDigest = digest;
      if (intent.project !== undefined || intent.path !== saved.path) {
        if (
          (intent.project !== undefined && typeof intent.project !== "string") ||
          typeof intent.agreement !== "string" ||
          !/^[a-f0-9]{64}$/.test(intent.agreement)
        )
          throw new Error("Invalid project intent");
        const agreement = JSON.parse(
          readFileSync(join(stateDir, "agreements", `${digest}.${intent.agreement}.json`), "utf8"),
        );
        if (
          createHash("sha256").update(JSON.stringify(agreement)).digest("hex") !== intent.agreement ||
          !Array.isArray(agreement.workPlan?.targets)
        )
          throw new Error("Invalid project agreement");
        const targets = agreement.workPlan.targets;
        if (intent.project === undefined && targets.length !== 1) throw new Error("Missing project identity");
        const matches = targets.filter(
          (target: unknown) =>
            Array.isArray(target) &&
            target.length === 2 &&
            typeof target[0] === "string" &&
            (intent.project === undefined || target[0] === intent.project) &&
            typeof target[1] === "string",
        );
        if (matches.length !== 1) throw new Error("Invalid project target");
        const repo = matches[0][1];
        const projectState = workspaceStateDir(repo);
        const identity = JSON.parse(readFileSync(join(projectState, `${digest}.json`), "utf8"));
        if (
          identity.id !== initial.itemId ||
          typeof identity.key !== "string" ||
          !/^[A-Za-z0-9_-]+$/.test(identity.key) ||
          typeof identity.slug !== "string" ||
          !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(identity.slug)
        )
          throw new Error("Invalid workspace identity");
        const suffix = `${identity.key}-${identity.slug}`;
        if (
          readFileSync(join(projectState, `owner-${createHash("sha256").update(suffix).digest("hex")}`), "utf8") !==
            digest ||
          intent.ref !== `refs/heads/feature/jy/${suffix}`
        )
          throw new Error("Invalid workspace ownership");
        expectedPath = join(dirname(resolve(repo)), `${basename(resolve(repo))}-worktree-${suffix}`);
        expectedCommon = dirname(projectState);
        if (intent.project !== undefined) {
          screenshotDigest = createHash("sha256")
            .update(JSON.stringify([initial.itemId, intent.project]))
            .digest("hex");
        }
      }
      if (
        intent.itemId !== initial.itemId ||
        typeof intent.reference !== "string" ||
        !/^issue-tracker-dispatch:[a-f0-9]{64}$/.test(intent.reference) ||
        !Array.isArray(intent.answers) ||
        typeof intent.path !== "string" ||
        intent.path !== expectedPath ||
        typeof intent.ref !== "string" ||
        !intent.ref.startsWith("refs/heads/feature/jy/") ||
        ![intent.head, intent.commit, intent.tree, intent.agreement].every(
          (value) => typeof value === "string" && /^[a-f0-9]{40,64}$/.test(value),
        ) ||
        intent.installState !== "attempted" ||
        intent.installed !== undefined ||
        typeof intent.receipt !== "string" ||
        !intent.screenshot
      )
        throw new Error("Invalid commit intent");
      const message = readMessage(intent.receipt);
      if (
        resultFrom(message, {}).problem ||
        message.outcome !== "done" ||
        (Array.isArray(message.receipt?.ask) && message.receipt.ask.length > 0)
      )
        throw new Error("Invalid commit receipt");
      const env = {
        PATH: process.env.PATH,
        HOME: "/",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_OPTIONAL_LOCKS: "0",
      };
      const command = (...args: string[]) =>
        spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
          cwd: intent.path,
          env,
          encoding: "utf8",
        });
      const git = (...args: string[]) => {
        const result = command(...args);
        if (result.error || result.status !== 0) throw new Error("Git verification failed");
        return result.stdout.trim();
      };
      const common = git("rev-parse", "--git-common-dir");
      if (
        realpathSync(resolve(intent.path, common)) !== realpathSync(expectedCommon) ||
        realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(intent.path) ||
        command("check-ref-format", intent.ref).status !== 0
      )
        throw new Error("Wrong worktree");
      const direct = command("symbolic-ref", "-q", intent.ref);
      if (
        direct.error ||
        direct.status !== 1 ||
        git("symbolic-ref", "--no-recurse", "HEAD") !== intent.ref ||
        git("rev-parse", "--verify", intent.ref) !== intent.head
      )
        throw new Error("Restore the direct expected-old ref first");
      const indexMatches = () =>
        !git("ls-files", "--unmerged") &&
        command(
          "diff-index",
          "--cached",
          "--quiet",
          "--ita-visible-in-index",
          "--ignore-submodules=none",
          intent.head,
          "--",
        ).status === 0;
      if (!indexMatches()) throw new Error("Restore the expected index first");
      const receiptHash = createHash("sha256").update(intent.receipt).digest("hex");
      if (
        git("show", "-s", "--format=%P%n%T%n%B", intent.commit) !==
        `${intent.head}\n${intent.tree}\nComplete ${intent.itemId}\n\nReceipt-SHA256: ${receiptHash}`
      )
        throw new Error("Invalid commit proof");
      if (intent.transactionId === undefined) {
        if (!git("reflog", "show", "--format=%H", intent.ref).split(/\s+/).includes(intent.commit))
          throw new Error("Missing partial installation evidence");
      } else {
        const reflogPath = resolve(intent.path, git("rev-parse", "--git-path", `logs/${intent.ref}`));
        const transitions = readFileSync(reflogPath, "utf8").trimEnd().split("\n");
        if (!hasAuthorizedInstallTransition(transitions, intent))
          throw new Error("Missing partial installation evidence");
      }
      if (readFileSync(join(stateDir, `${digest}.agreement-current.json`), "utf8") !== intent.agreement)
        throw new Error("Agreement changed");
      const screenshot = join(stateDir, `${screenshotDigest}.screenshot-current.json`);
      const archive = join(stateDir, "commit-intents-invalidated");
      mkdirSync(archive, { recursive: true, mode: 0o700 });
      const archived = join(archive, `${key}.json`);
      const revoked = join(archive, `${key}.screenshot.json`);
      if (existsSync(archived)) throw new Error("Intent evidence already exists");
      if (existsSync(revoked)) {
        if (existsSync(screenshot) || readFileSync(revoked, "utf8") !== JSON.stringify(intent.screenshot))
          throw new Error("Screenshot approval changed");
      } else if (readFileSync(screenshot, "utf8") !== JSON.stringify(intent.screenshot)) {
        throw new Error("Screenshot approval changed");
      }
      if (
        command("symbolic-ref", "-q", intent.ref).status !== 1 ||
        git("symbolic-ref", "--no-recurse", "HEAD") !== intent.ref ||
        git("rev-parse", "--verify", intent.ref) !== intent.head ||
        !indexMatches()
      )
        throw new Error("Git state changed");
      if (!existsSync(revoked)) renameSync(screenshot, revoked);
      renameSync(path, archived);
      process.stdout.write("已保留原提交记录，请回答恢复卡片并重新确认需求和截图。\n");
    },
    true,
  );
} finally {
  unlock();
}
