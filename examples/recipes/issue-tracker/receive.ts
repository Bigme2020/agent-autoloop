import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import type { Tracker } from "./poll.ts";
import type { WorkItem } from "./eligibility.ts";
import { assessRequirements } from "./requirements.ts";
import { classifier, documentReader } from "./materials.ts";
import { childScope, documentUrls } from "./material-comparison.ts";
import { lockWorkspace } from "./workspace-lock.ts";
import { prepareWorkspace, workspaceStateDir } from "./workspace.ts";

type Context = { events: { source: string; type: string; detail: string }[]; answers: unknown[] };
type Config = { repo: string; categoryId: string; memberId: string; classifierModel?: string; workspaceSetup?: string };
export class IneligibleItem extends Error {
  readonly item: WorkItem;
  constructor(item: WorkItem) {
    super("Work item no longer eligible");
    this.item = item;
  }
}
export async function inspectWorkItem(
  context: Context,
  config: Config,
  tracker: Tracker,
  dependencies?: Parameters<typeof assessRequirements>[2],
) {
  const event = context.events.filter((entry) => entry.source === "issue-tracker" && entry.type === "issue.ready");
  if (event.length !== 1) throw new Error("Missing claimed work item");
  const data: unknown = JSON.parse(event[0].detail);
  if (
    !data ||
    typeof data !== "object" ||
    !("id" in data) ||
    typeof data.id !== "string" ||
    !("excluded" in data) ||
    !Array.isArray(data.excluded) ||
    !data.excluded.every((id) => typeof id === "string") ||
    !("unassigned" in data) ||
    !Array.isArray(data.unassigned) ||
    !data.unassigned.every((id) => typeof id === "string")
  )
    throw new Error("Invalid claimed work item");
  const first = (await tracker.detail(data.id)).data;
  if (first.id !== data.id || !first.rootId) throw new Error("Invalid tracker item");
  const rootDetail = (await tracker.detail(first.rootId)).data;
  if (rootDetail.id !== first.rootId || !("treeVersion" in rootDetail) || !Number.isSafeInteger(rootDetail.treeVersion))
    throw new Error("Missing tracker tree version");
  const treeVersion = rootDetail.treeVersion;
  const rows = new Map<string, WorkItem>();
  let offset = 0;
  let total: number | undefined;
  for (;;) {
    const page = await tracker.search(offset);
    const p = page.metadata.page;
    if (
      p.offset !== offset ||
      !Number.isSafeInteger(p.total) ||
      p.total < 0 ||
      (total !== undefined && total !== p.total) ||
      page.data.items.length !== Math.min(1, p.total - offset) ||
      (p.nextOffset === null
        ? offset + page.data.items.length !== p.total
        : p.nextOffset !== offset + page.data.items.length)
    )
      throw new Error("Incomplete tracker tree");
    total = p.total;
    for (const item of [...page.data.items, ...page.data.treeItems]) rows.set(item.id, item);
    if (p.nextOffset === null) break;
    if (p.nextOffset <= offset) throw new Error("Invalid tracker page");
    offset = p.nextOffset;
  }
  const initial = rows.get(data.id);
  if (!initial || initial.rootId !== first.rootId || initial.parentId !== first.parentId)
    throw new Error("Tracker tree changed");
  const rootBefore = rows.get(initial.rootId);
  if (!rootBefore || !("treeVersion" in rootBefore) || rootBefore.treeVersion !== treeVersion)
    throw new Error("Tracker tree changed");
  for (const old of [...rows.values()].filter((item) => item.rootId === initial.rootId)) {
    const fresh = (await tracker.detail(old.id)).data;
    if (fresh.id !== old.id || fresh.rootId !== old.rootId || fresh.parentId !== old.parentId)
      throw new Error("Tracker tree changed");
    rows.set(fresh.id, fresh);
  }
  const item = rows.get(data.id)!;
  const parents = (entry: WorkItem) => {
    const chain: WorkItem[] = [];
    const seen = new Set([entry.id]);
    let id = entry.parentId;
    while (id) {
      if (seen.has(id) || !rows.has(id)) throw new Error("Invalid tracker ancestry");
      seen.add(id);
      const parent = rows.get(id)!;
      chain.push(parent);
      id = parent.parentId;
    }
    if ((chain.at(-1)?.id ?? entry.id) !== entry.rootId) throw new Error("Invalid tracker root");
    return chain;
  };
  const eligible = (entry: WorkItem) => {
    const root = rows.get(entry.rootId);
    return (
      root?.type === "ITEM" &&
      root.deletedAt === null &&
      root.categoryId === config.categoryId &&
      entry.deletedAt === null &&
      (entry.status === "TODO" || entry.status === "IN_PROGRESS") &&
      entry.ownerId === config.memberId
    );
  };
  if (
    !eligible(item) ||
    parents(item).some((parent) => parent.deletedAt !== null || !["TODO", "IN_PROGRESS"].includes(parent.status))
  ) {
    const rootNow = (await tracker.detail(initial.rootId)).data;
    if (!("treeVersion" in rootNow) || rootNow.treeVersion !== treeVersion) throw new Error("Tracker tree changed");
    throw new IneligibleItem(item);
  }
  const deps = dependencies ?? { read: documentReader(), classify: classifier("pi", config.classifierModel ?? "") };
  const documents: { url: string; text: string }[] = [];
  for (const source of [item, ...parents(item)]) {
    const url = source.titleDocumentUrl?.trim();
    if (url && !documents.some((document) => document.url === url)) documents.push({ url, text: await deps.read(url) });
  }
  const snapshotDeps = {
    ...deps,
    read: async (url: string) => {
      const document = documents.find((entry) => entry.url === url);
      return document ? document.text : deps.read(url);
    },
  };
  if ((await assessRequirements(item, parents(item), snapshotDeps)) !== "yes")
    throw new Error("Work item requirements unavailable");
  const descendants = [...rows.values()].filter(
    (entry) =>
      entry.id !== item.id && entry.rootId === item.rootId && parents(entry).some((parent) => parent.id === item.id),
  );
  const stateDir = workspaceStateDir(config.repo);
  const digest = createHash("sha256").update(item.id).digest("hex");
  const currentPath = join(stateDir, `${digest}.agreement-current.json`);
  const established = existsSync(currentPath);
  let agreementText: string | undefined;
  if (established) {
    const hash = readFileSync(currentPath, "utf8");
    if (/^[a-f0-9]{64}$/.test(hash)) {
      const path = join(stateDir, "agreements", `${digest}.${hash}.json`);
      if (existsSync(path)) {
        const raw = readFileSync(path, "utf8");
        if (createHash("sha256").update(raw).digest("hex") === hash) {
          const agreement: unknown = JSON.parse(raw);
          if (agreement && typeof agreement === "object" && "text" in agreement && typeof agreement.text === "string")
            agreementText = agreement.text;
        }
      }
    }
  }
  const { outside } = childScope(agreementText);
  const eligibleChildren: string[] = [];
  for (const child of descendants) {
    if (outside.has(child.id) || !eligible(child)) continue;
    const qualification = await assessRequirements(child, parents(child), deps);
    if (qualification === "unknown") throw new Error("Work item requirements unavailable");
    if (qualification === "yes") eligibleChildren.push(child.id);
  }
  if (!established && eligibleChildren.length) throw new Error("Work item scope changed");
  const excluded = descendants
    .filter((entry) => entry.ownerId && entry.ownerId !== config.memberId)
    .map((entry) => entry.id)
    .sort();
  const unassigned = descendants
    .filter((entry) => entry.ownerId === null && !parents(entry).some((parent) => excluded.includes(parent.id)))
    .map((entry) => entry.id)
    .sort();
  const originalUnassigned: string[] = data.unassigned;
  const scopeExpansion = [...new Set([...unassigned, ...eligibleChildren])]
    .filter((id) => {
      const child = rows.get(id);
      return (
        !originalUnassigned.includes(id) &&
        child?.deletedAt === null &&
        (child.status === "TODO" || child.status === "IN_PROGRESS")
      );
    })
    .sort();
  const children = descendants
    .filter(
      (entry) =>
        unassigned.includes(entry.id) ||
        eligibleChildren.includes(entry.id) ||
        (originalUnassigned.includes(entry.id) &&
          eligible(entry) &&
          !parents(entry).some((parent) => excluded.includes(parent.id))),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const url of documentUrls(children)) {
    if (documents.some((document) => document.url === url)) continue;
    if (
      !children.some((child) => child.titleDocumentUrl?.trim() === url && !outside.has(child.id)) &&
      !agreementText?.includes(`〔文档范围：${url} | `)
    )
      continue;
    documents.push({ url, text: await deps.read(url) });
  }
  eligibleChildren.sort();
  const equal = (a: string[], b: string[]) => a.length === b.length && b.every((id) => a.includes(id));
  if (!established && (!equal(data.excluded, excluded) || !equal(data.unassigned, unassigned)))
    throw new Error("Work item scope changed");
  const rootAfter = (await tracker.detail(initial.rootId)).data;
  const freshRoot = rows.get(initial.rootId);
  if (
    !("treeVersion" in rootAfter) ||
    rootAfter.treeVersion !== treeVersion ||
    !freshRoot ||
    !("treeVersion" in freshRoot) ||
    freshRoot.treeVersion !== treeVersion
  )
    throw new Error("Tracker tree changed");
  return {
    item,
    scopeExpansion,
    materials: {
      item,
      parents: parents(item),
      excluded,
      unassigned,
      eligibleChildren,
      children,
      documents,
      reservedChildren: originalUnassigned,
      childAllocations: descendants
        .map(({ id, ownerId, parentId, deletedAt, status }) => ({
          id,
          ownerId,
          parentId,
          active: deletedAt === null && (status === "TODO" || status === "IN_PROGRESS"),
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    },
  };
}

export async function receive(
  context: Context,
  config: Config,
  tracker: Tracker,
  dependencies?: Parameters<typeof assessRequirements>[2],
  existingOnly = false,
) {
  const inspected = await inspectWorkItem(context, config, tracker, dependencies);
  return { path: prepareReceivedWorkspace(config, inspected.item, existingOnly), ...inspected };
}

export function prepareReceivedWorkspace(
  config: Pick<Config, "repo" | "workspaceSetup">,
  item: Pick<WorkItem, "id" | "title">,
  existingOnly = false,
): string {
  const stateDir = workspaceStateDir(config.repo);
  const digest = createHash("sha256").update(item.id).digest("hex");
  const unlock = lockWorkspace(stateDir, item.id);
  try {
    const path = prepareWorkspace(config.repo, item.id, item.title, existingOnly);
    const install = existsSync(join(path, "pnpm-lock.yaml"))
      ? ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"]
      : existsSync(join(path, "yarn.lock"))
        ? ["yarn", "install", "--immutable", "--ignore-scripts"]
        : existsSync(join(path, "package-lock.json")) || existsSync(join(path, "npm-shrinkwrap.json"))
          ? ["npm", "ci", "--ignore-scripts"]
          : null;
    const restored = join(stateDir, `${createHash("sha256").update(item.id).digest("hex")}.restored`);
    if (!existingOnly && install && !existsSync(restored)) {
      if (
        execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: path, encoding: "utf8" }).trim()
      )
        throw new Error("Workspace changed before dependency restore");
      const result = spawnSync(install[0], install.slice(1), { cwd: path, stdio: "ignore", timeout: 600_000 });
      if (result.error || result.status !== 0) throw new Error("Dependency restore failed");
      writeFileSync(restored, "done\n", { mode: 0o600 });
    }
    if (config.workspaceSetup !== undefined) {
      const setup = config.workspaceSetup;
      if (typeof setup !== "string" || !isAbsolute(setup)) throw new Error("Untrusted workspace setup");
      const tool = lstatSync(setup);
      if (!tool.isFile() || (tool.uid !== 0 && tool.uid !== process.getuid?.()) || tool.mode & 0o022)
        throw new Error("Untrusted workspace setup");
      const { dev, ino } = statSync(path);
      const identity = JSON.stringify({ setup, path, dev, ino });
      const marker = join(stateDir, `${digest}.workspace-setup`);
      if (!existsSync(marker) || readFileSync(marker, "utf8") !== identity) {
        if (existingOnly) throw new Error("Workspace setup is missing");
        const result = spawnSync(setup, [], {
          cwd: path,
          env: { PATH: "/usr/bin:/bin", SHELL: "/bin/sh" },
          stdio: "ignore",
          timeout: 60_000,
        });
        if (result.error || result.status !== 0) throw new Error("Workspace setup failed");
        writeFileSync(marker, identity, { mode: 0o600 });
      }
    }
    return path;
  } finally {
    unlock();
  }
}
