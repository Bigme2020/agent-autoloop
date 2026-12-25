import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export function localInstallBlock(
  stateDirectory: string,
  itemId: string,
  recoveringKey?: string,
  target?: { project: string; agreement: string },
  revisionBase?: { project?: string; path: string; ref: string },
): Error | undefined {
  const directory = join(stateDirectory, "commit-intents");
  if (!existsSync(directory)) return;
  let confirmed = false;
  let attempted = false;
  for (const name of readdirSync(directory)) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const intent = JSON.parse(readFileSync(join(directory, name), "utf8"));
    if (intent.itemId !== itemId || !/^[a-f0-9]{40,64}$/.test(intent.commit)) continue;
    if (
      target &&
      intent.agreement === target.agreement &&
      typeof intent.project === "string" &&
      intent.project !== target.project
    )
      continue;
    if (intent.installed === intent.commit) {
      if (
        revisionBase &&
        revisionBase.project === intent.project &&
        revisionBase.path === intent.path &&
        revisionBase.ref === intent.ref
      )
        continue;
      confirmed = true;
    } else if (intent.installState === "attempted") attempted = true;
    else continue;
    // Only the original intent can reconcile an interrupted install.
    if (name.slice(0, -5) === recoveringKey) return;
  }
  if (confirmed) return new LocalInstallBlockedError("工作项已本地交付，新增范围请另开工作项。");
  if (attempted) return new LocalInstallBlockedError("本地交付结果待核实，请先恢复原交付流程。");
}

export class LocalInstallBlockedError extends Error {}

type CommitIntent = {
  itemId: string;
  path: string;
  ref: string;
  head: string;
  commit: string;
  tree: string;
  receipt: string;
  transactionId?: string;
};

export function installReflogMessage(transactionId: string): string {
  if (!/^[a-f0-9]{64}$/.test(transactionId)) throw new Error("Invalid install transaction ID");
  return `issue-tracker install ${transactionId}`;
}

export function readReflogTransitions(cwd: string, ref: string, gitOutput: (...args: string[]) => string): string[] {
  const path = resolve(cwd, gitOutput("rev-parse", "--git-path", `logs/${ref}`));
  return readFileSync(path, "utf8").trimEnd().split("\n");
}

export function hasAuthorizedInstallTransition(
  transitions: string[],
  intent: { head: string; commit: string; transactionId: string },
): boolean {
  const message = installReflogMessage(intent.transactionId);
  const matching = transitions.filter((line) => line.includes("\t") && line.slice(line.indexOf("\t") + 1) === message);
  if (matching.length !== 1) return false;
  const [oldRef, newRef] = matching[0].split(" ", 3);
  return oldRef === intent.head && newRef === intent.commit;
}

export type LocalInstallProof = { kind: "installed" | "repairable" | "none" };

export type CommitInstallOperation = "installed-writeback" | "install";

export function classifyCommitInstallOperation(input: {
  markerlessIntentJournal?: string;
  currentIntentJournal?: string;
  current: string;
  commit: string;
  journalInstalled: boolean;
  latestProof?: LocalInstallProof;
}): CommitInstallOperation {
  const markerlessInstalled = input.markerlessIntentJournal !== undefined;
  if (
    markerlessInstalled &&
    (input.markerlessIntentJournal !== input.currentIntentJournal ||
      input.current !== input.commit ||
      input.latestProof?.kind !== "installed")
  )
    throw new Error("Commit installation is ambiguous");
  if (input.journalInstalled || input.latestProof?.kind === "installed") return "installed-writeback";
  if (input.current === input.commit && input.latestProof?.kind !== "repairable")
    throw new Error("Workspace index changed");
  return "install";
}

export function proveLocalCommitInstall(input: {
  cwd: string;
  stateDirectory: string;
  gitCommonDirectory?: string;
  intent: CommitIntent;
}): LocalInstallProof {
  try {
    const { cwd, stateDirectory, intent } = input;
    if (
      !intent ||
      typeof intent.itemId !== "string" ||
      !intent.itemId ||
      typeof intent.receipt !== "string" ||
      realpathSync(cwd) !== realpathSync(intent.path) ||
      !/^refs\/heads\/feature\/jy\/[A-Za-z0-9._/-]+$/.test(intent.ref) ||
      ![intent.head, intent.commit, intent.tree].every((value) => /^[a-f0-9]{40,64}$/.test(value))
    )
      return { kind: "none" };
    const env = {
      PATH: process.env.PATH,
      HOME: "/",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_COMMON_DIR: undefined,
      GIT_OBJECT_DIRECTORY: undefined,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
      GIT_CEILING_DIRECTORIES: undefined,
      GIT_DISCOVERY_ACROSS_FILESYSTEM: undefined,
      GIT_NAMESPACE: undefined,
      GIT_SHALLOW_FILE: undefined,
      GIT_GRAFT_FILE: undefined,
      GIT_REPLACE_REF_BASE: undefined,
      GIT_CONFIG: undefined,
      GIT_CONFIG_COUNT: undefined,
      GIT_CONFIG_PARAMETERS: undefined,
      GIT_CONFIG_KEY_0: undefined,
      GIT_CONFIG_VALUE_0: undefined,
    };
    const command = (...args: string[]) =>
      spawnSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
        cwd,
        env,
        encoding: "utf8",
      });
    const output = (...args: string[]) => {
      const result = command(...args);
      if (result.error || result.status !== 0) throw new Error("Git proof failed");
      return result.stdout.trim();
    };
    if (
      realpathSync(resolve(cwd, output("rev-parse", "--git-common-dir"))) !==
      realpathSync(input.gitCommonDirectory ?? resolve(stateDirectory, ".."))
    )
      return { kind: "none" };
    const validRef = command("check-ref-format", intent.ref);
    const refSymbolic = command("symbolic-ref", "-q", intent.ref);
    if (
      validRef.error ||
      validRef.status !== 0 ||
      refSymbolic.error ||
      refSymbolic.status !== 1 ||
      output("symbolic-ref", "--no-recurse", "HEAD") !== intent.ref ||
      output("rev-parse", "--verify", intent.ref) !== intent.commit ||
      output("rev-parse", "--verify", `${intent.commit}^{tree}`) !== intent.tree ||
      output("rev-list", "--parents", "-n", "1", intent.commit) !== `${intent.commit} ${intent.head}`
    )
      return { kind: "none" };
    const receiptHash = hashReceipt(intent.receipt);
    if (
      output("show", "-s", "--format=%B", intent.commit) !==
      `Complete ${intent.itemId}\n\nReceipt-SHA256: ${receiptHash}`
    )
      return { kind: "none" };
    const transitions = readReflogTransitions(cwd, intent.ref, output);
    const matchesTransition = (line: string) => {
      const [oldRef, newRef] = line.split(" ", 3);
      return oldRef === intent.head && newRef === intent.commit;
    };
    if (intent.transactionId === undefined) {
      if (!matchesTransition(transitions.at(-1) ?? "")) return { kind: "none" };
    } else {
      if (!hasAuthorizedInstallTransition(transitions, { ...intent, transactionId: intent.transactionId }))
        return { kind: "none" };
    }
    const unmerged = command("ls-files", "--unmerged");
    if (unmerged.error || unmerged.status !== 0 || unmerged.stdout.trim()) return { kind: "none" };
    const matchesTree = (tree: string) => {
      const result = command(
        "diff-index",
        "--cached",
        "--quiet",
        "--ita-visible-in-index",
        "--ignore-submodules=none",
        tree,
        "--",
      );
      if (result.error || ![0, 1].includes(result.status ?? -1)) throw new Error("Index proof failed");
      return result.status === 0;
    };
    if (matchesTree(intent.commit)) return { kind: "installed" };
    if (matchesTree(intent.head)) return { kind: "repairable" };
  } catch {
    // Missing or ambiguous local evidence is not proof.
  }
  return { kind: "none" };
}

const hashReceipt = (value: string) => createHash("sha256").update(value).digest("hex");
