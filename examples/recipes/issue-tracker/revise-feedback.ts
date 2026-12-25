import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseFeedback, verifiedFeedbackDelivery } from "./discuss-feedback.ts";
import { proveLocalCommitInstall } from "./local-install-proof.ts";
import { durableMarker } from "./stop-fence.ts";
import { workspaceStateDir } from "./workspace.ts";

export const feedbackKey = (event: { source: string; id: string }) =>
  createHash("sha256")
    .update(JSON.stringify([event.source, event.id]))
    .digest("hex");

type Revision = {
  key: string;
  firstTurn: string;
  requestHash: string;
  itemId: string;
  id: string;
  commit: string;
  text: string;
  baseKey: string;
  reference: string;
  project?: string;
  session: string;
  sessionPath: string;
  path: string;
  ref: string;
  projectRepo?: string;
};

export function readRevision(stateDir: string, key: string): Revision {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid revision key");
  const revision = JSON.parse(readFileSync(join(stateDir, "revisions", `${key}.json`), "utf8"));
  if (revision.key !== key || feedbackKey({ source: "issue-tracker", id: revision.id }) !== key)
    throw new Error("Invalid revision binding");
  return revision;
}

export function bindRevision(
  stateDir: string,
  configPath: string,
  event: Parameters<typeof parseFeedback>[0],
  firstTurn: string,
) {
  const request = parseFeedback(event);
  if (request.kind !== "revise") throw new Error("Invalid revision request");
  const { itemId, commit, id, text } = request;
  const key = feedbackKey(event);
  const requestHash = createHash("sha256").update(event.detail).digest("hex");
  const path = join(stateDir, "revisions", `${key}.json`);
  if (existsSync(path)) {
    const revision = readRevision(stateDir, key);
    if (revision.requestHash !== requestHash) throw new Error("反馈记录不匹配。");
    return revision;
  }
  const {
    key: baseKey,
    intent,
    entry,
    sessionPath,
    projectRepo,
  } = verifiedFeedbackDelivery(stateDir, configPath, itemId, commit);
  if (!/^issue-tracker-dispatch:[a-f0-9]{64}$/.test(intent.reference) || !Array.isArray(intent.answers))
    throw new Error("原交付缺少确认记录，请检查后重试。");
  if (intent.revision !== undefined) {
    if (intent.revision !== baseKey) throw new Error("原交付记录不匹配，请检查后重试。");
    const status = revisionStatusPath(stateDir, baseKey);
    if (!existsSync(status) || JSON.parse(readFileSync(status, "utf8")).deliveredCommit !== commit)
      throw new Error("原修改还在核对交付回执，请稍后再提交反馈。");
  }
  const revision: Revision = {
    key,
    firstTurn,
    requestHash,
    itemId,
    id,
    commit,
    text,
    baseKey,
    reference: intent.reference,
    project: intent.project,
    session: entry.session,
    sessionPath,
    path: intent.path,
    ref: intent.ref,
    projectRepo,
  };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  durableMarker(path, revision);
  return revision;
}

export function revisionBase(stateDir: string, revision: Revision) {
  const base = JSON.parse(readFileSync(join(stateDir, "commit-intents", `${revision.baseKey}.json`), "utf8"));
  if (
    base.itemId !== revision.itemId ||
    base.commit !== revision.commit ||
    base.installed !== revision.commit ||
    base.reference !== revision.reference ||
    base.ref !== revision.ref ||
    base.path !== revision.path ||
    base.project !== revision.project ||
    !Array.isArray(base.answers)
  )
    throw new Error("原交付记录已变化，请重新核对。");
  return base;
}

export function verifyRevisionBase(stateDir: string, revision: Revision, base: ReturnType<typeof revisionBase>) {
  if (
    proveLocalCommitInstall({
      cwd: revision.path,
      stateDirectory: stateDir,
      intent: base,
      gitCommonDirectory: revision.projectRepo ? dirname(workspaceStateDir(revision.projectRepo)) : undefined,
    }).kind !== "installed"
  )
    throw new Error("原工作树或提交无法核实，请检查原交付记录。");
}

export function revisionStatusPath(stateDir: string, key: string) {
  return join(stateDir, "feedback", `${key}.status.json`);
}
