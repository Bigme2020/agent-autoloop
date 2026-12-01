import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { WorkItem } from "./eligibility.ts";

export type Tracker = {
  search(offset: number): Promise<{
    metadata: { page: { offset: number; total: number; nextOffset: number } };
    data: { items: WorkItem[]; treeItems: WorkItem[] };
  }>;
  detail(id: string): Promise<{ data: WorkItem }>;
};
type Event = { id: string; type: string; subject: string; summary: string; detail: string };
type State = {
  baseline: string[];
  pending: string[];
  accepted: string[];
  ancestry: Record<string, string[]>;
  coverage: Record<string, string[]>;
  events: Event[];
};
type Qualification = "yes" | "no" | "unknown";
type Assess = (item: WorkItem, parents: WorkItem[]) => Promise<Qualification>;

export async function poll(
  tracker: Tracker,
  pilot: { categoryId: string; memberId: string },
  path: string,
  assess: Assess = async (item) => (item.description.trim() ? "yes" : item.titleDocumentUrl?.trim() ? "unknown" : "no"),
): Promise<{ events: Event[]; blocked: boolean }> {
  const rows = new Map<string, WorkItem>();
  let offset = 0;
  let total: number | undefined;
  for (;;) {
    const page = await tracker.search(offset);
    if (
      page.metadata.page.offset !== offset ||
      !Number.isSafeInteger(page.metadata.page.total) ||
      !Number.isSafeInteger(page.metadata.page.nextOffset)
    )
      throw new Error("Invalid tracker pagination");
    const pageTotal = page.metadata.page.total;
    const next = page.metadata.page.nextOffset;
    if (
      pageTotal < 0 ||
      offset > pageTotal ||
      (total !== undefined && total !== pageTotal) ||
      page.data.items.length !== Math.min(1, pageTotal - offset) ||
      next !== offset + page.data.items.length
    )
      throw new Error("Incomplete tracker pagination");
    total = pageTotal;
    for (const item of [...page.data.items, ...page.data.treeItems]) rows.set(item.id, item);
    if (page.metadata.page.nextOffset >= page.metadata.page.total) break;
    if (page.metadata.page.nextOffset <= offset) throw new Error("Incomplete tracker pagination");
    offset = page.metadata.page.nextOffset;
  }
  const items = [...rows.values()];
  const qualifies = (item: WorkItem) => {
    const root = rows.get(item.rootId);
    return (
      root?.type === "ITEM" &&
      root.deletedAt === null &&
      root.categoryId === pilot.categoryId &&
      item.deletedAt === null &&
      (item.status === "TODO" || item.status === "IN_PROGRESS") &&
      item.ownerId === pilot.memberId
    );
  };
  const parentsOf = (item: WorkItem): WorkItem[] => {
    const parents: WorkItem[] = [];
    const seen = new Set([item.id]);
    let id = item.parentId;
    while (id) {
      if (seen.has(id) || !rows.has(id)) throw new Error("Incomplete tracker tree");
      seen.add(id);
      const parent = rows.get(id)!;
      parents.push(parent);
      id = parent.parentId;
    }
    if ((parents.at(-1)?.id ?? item.id) !== item.rootId) throw new Error("Invalid tracker root");
    return parents;
  };
  for (const item of items) {
    const parents = parentsOf(item);
    const root = parents.at(-1) ?? item;
    if (root.type !== "ITEM") throw new Error("Invalid tracker root");
  }
  const qualifications = new Map<string, Qualification>();
  for (const item of items) if (qualifies(item)) qualifications.set(item.id, await assess(item, parentsOf(item)));
  let blocked = [...qualifications.values()].includes("unknown");
  const initial = !existsSync(path);
  const state: State = initial
    ? {
        baseline: items.filter((item) => qualifications.get(item.id) === "yes").map((item) => item.id),
        pending: items.filter((item) => qualifications.get(item.id) === "unknown").map((item) => item.id),
        accepted: [],
        ancestry: {},
        coverage: {},
        events: [],
      }
    : JSON.parse(readFileSync(path, "utf8"));
  state.ancestry = Object.assign(Object.create(null), state.ancestry);
  state.coverage = Object.assign(Object.create(null), state.coverage);
  if (!initial) {
    for (const id of [...state.pending]) {
      const result = qualifications.get(id);
      if (result === "yes") state.baseline.push(id);
      if (result === "yes" || result === "no") state.pending = state.pending.filter((pending) => pending !== id);
    }
    const blockedParents = new Set<string>();
    for (const item of items) {
      if (qualifications.get(item.id) !== "yes" && qualifications.get(item.id) !== "unknown") continue;
      let parentId = item.parentId;
      const seen = new Set<string>();
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        blockedParents.add(parentId);
        parentId = rows.get(parentId)?.parentId ?? null;
      }
    }
    for (const item of items) {
      const id = item.id;
      if (qualifications.get(id) !== "yes" || blockedParents.has(id)) continue;
      if (
        state.baseline.includes(id) ||
        Object.hasOwn(state.ancestry, id) ||
        Object.values(state.ancestry).some((ancestors) => ancestors.includes(id))
      )
        continue;
      let parentId = item.parentId;
      let covered = false;
      const chain: WorkItem[] = [item];
      const seen = new Set([id]);
      while (parentId) {
        if (seen.has(parentId) || !rows.has(parentId)) throw new Error("Incomplete tracker tree");
        seen.add(parentId);
        if (
          Object.hasOwn(state.ancestry, parentId) &&
          !(state.coverage[parentId] ?? []).some((excluded) => seen.has(excluded))
        )
          covered = true;
        const parent = rows.get(parentId)!;
        chain.push(parent);
        parentId = parent.parentId;
      }
      if (covered) continue;
      for (const current of chain) {
        const fresh = (await tracker.detail(current.id)).data;
        if (fresh.id !== current.id || fresh.parentId !== current.parentId || fresh.rootId !== current.rootId)
          throw new Error("Tracker tree changed");
        rows.set(fresh.id, fresh);
      }
      if (!qualifies(rows.get(id)!)) continue;
      const freshQualification = await assess(rows.get(id)!, parentsOf(rows.get(id)!));
      if (freshQualification === "unknown") blocked = true;
      if (freshQualification !== "yes") continue;
      const descendants = items.filter(
        (candidate) =>
          candidate.id !== id &&
          candidate.rootId === item.rootId &&
          parentsOf(candidate).some((parent) => parent.id === id),
      );
      for (const candidate of descendants) {
        const fresh = (await tracker.detail(candidate.id)).data;
        if (fresh.id !== candidate.id || fresh.parentId !== candidate.parentId || fresh.rootId !== candidate.rootId)
          throw new Error("Tracker tree changed");
        rows.set(fresh.id, fresh);
      }
      const freshDescendants = descendants.map((candidate) => rows.get(candidate.id)!);
      const excluded = freshDescendants
        .filter((candidate) => candidate.ownerId && candidate.ownerId !== pilot.memberId)
        .map((candidate) => candidate.id);
      const unassigned = freshDescendants
        .filter(
          (candidate) =>
            candidate.ownerId === null && !parentsOf(candidate).some((parent) => excluded.includes(parent.id)),
        )
        .map((candidate) => candidate.id);
      const detail = JSON.stringify({ id, title: rows.get(id)!.title, excluded, unassigned });
      if ([...detail].length > 4000) throw new Error("Work item range is too large");
      const eventId = createHash("sha256").update(`issue-tracker:${id}`).digest("hex");
      state.ancestry[id] = chain.slice(1).map((parent) => parent.id);
      state.coverage[id] = excluded;
      state.events.push({
        id: eventId,
        type: "issue.ready",
        subject: id.length <= 100 && /^[A-Za-z0-9_.:/@#-]+$/.test(id) ? id : eventId,
        summary: "工作项首次符合接单条件",
        detail,
      });
    }
  }
  writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  return { events: state.events, blocked };
}
