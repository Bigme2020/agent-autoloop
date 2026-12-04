import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { WorkItem } from "./eligibility.ts";

export type Tracker = {
  search(offset: number): Promise<{
    metadata: { page: { offset: number; total: number; nextOffset: number | null } };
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
  reservations?: Record<string, string[]>;
  events: Event[];
  quarantined?: string[];
  blockedIds?: string[];
  attempted?: string[];
};
type Qualification = "yes" | "no" | "unknown";
type Assess = (item: WorkItem, parents: WorkItem[]) => Promise<Qualification>;

async function trackerStillContains(tracker: Tracker, id: string): Promise<boolean> {
  let offset = 0;
  let total: number | undefined;
  for (;;) {
    const page = await tracker.search(offset);
    const meta = page.metadata.page;
    const next = meta.nextOffset;
    if (
      meta.offset !== offset ||
      !Number.isSafeInteger(meta.total) ||
      meta.total < 0 ||
      (total !== undefined && meta.total !== total) ||
      page.data.items.length !== Math.min(1, meta.total - offset) ||
      (next === null
        ? offset + page.data.items.length !== meta.total
        : !Number.isSafeInteger(next) || next !== offset + page.data.items.length)
    )
      throw new Error("Incomplete tracker pagination");
    if ([...page.data.items, ...page.data.treeItems].some((item) => item.id === id)) return true;
    total = meta.total;
    if (next === null || next >= meta.total) return false;
    if (next <= offset) throw new Error("Incomplete tracker pagination");
    offset = next;
  }
}

export async function poll(
  tracker: Tracker,
  pilot: { categoryId: string; memberId: string },
  path: string,
  assess: Assess = async (item) => (item.description.trim() ? "yes" : item.titleDocumentUrl?.trim() ? "unknown" : "no"),
  skipBlocked = false,
): Promise<{ events: Event[]; blocked: boolean }> {
  const rows = new Map<string, WorkItem>();
  let offset = 0;
  let total: number | undefined;
  for (;;) {
    const page = await tracker.search(offset);
    if (
      page.metadata.page.offset !== offset ||
      !Number.isSafeInteger(page.metadata.page.total) ||
      !(page.metadata.page.nextOffset === null || Number.isSafeInteger(page.metadata.page.nextOffset))
    )
      throw new Error("Invalid tracker pagination");
    const pageTotal = page.metadata.page.total;
    const next = page.metadata.page.nextOffset;
    if (
      pageTotal < 0 ||
      offset > pageTotal ||
      (total !== undefined && total !== pageTotal) ||
      page.data.items.length !== Math.min(1, pageTotal - offset) ||
      (next === null ? offset + page.data.items.length !== pageTotal : next !== offset + page.data.items.length)
    )
      throw new Error("Incomplete tracker pagination");
    total = pageTotal;
    for (const item of [...page.data.items, ...page.data.treeItems]) rows.set(item.id, item);
    if (next === null || next >= pageTotal) break;
    if (next <= offset) throw new Error("Incomplete tracker pagination");
    offset = next;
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
  const initial = !existsSync(path);
  const previous: State | undefined = initial ? undefined : JSON.parse(readFileSync(path, "utf8"));
  const qualifications = new Map<string, Qualification>();
  for (const item of items) {
    if (!qualifies(item)) continue;
    qualifications.set(
      item.id,
      skipBlocked && previous?.blockedIds?.includes(item.id) ? "unknown" : await assess(item, parentsOf(item)),
    );
  }
  let blocked = [...qualifications.values()].includes("unknown");
  const state: State = previous ?? {
    baseline: items.filter((item) => qualifications.get(item.id) === "yes").map((item) => item.id),
    pending: items.filter((item) => qualifications.get(item.id) === "unknown").map((item) => item.id),
    accepted: [],
    ancestry: {},
    coverage: {},
    events: [],
    attempted: [],
  };
  state.ancestry = Object.assign(Object.create(null), state.ancestry);
  state.coverage = Object.assign(Object.create(null), state.coverage);
  const reservations: Record<string, string[]> = Object.assign(Object.create(null), state.reservations);
  state.reservations = reservations;
  for (const event of state.events) {
    const detail: unknown = JSON.parse(event.detail);
    if (
      detail &&
      typeof detail === "object" &&
      "id" in detail &&
      typeof detail.id === "string" &&
      "unassigned" in detail &&
      Array.isArray(detail.unassigned) &&
      detail.unassigned.every((id) => typeof id === "string") &&
      !Object.hasOwn(reservations, detail.id)
    )
      reservations[detail.id] = detail.unassigned;
  }
  if (state.accepted.some((id) => !Object.hasOwn(reservations, id))) {
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
    return { events: [], blocked: true };
  }
  if (!initial) {
    const quarantined = new Set<string>();
    for (const event of state.events) {
      if (skipBlocked && state.quarantined?.includes(event.id)) {
        quarantined.add(event.id);
        blocked = true;
        continue;
      }
      let checkedId: string | undefined;
      try {
        const detail: unknown = JSON.parse(event.detail);
        if (!detail || typeof detail !== "object" || !("id" in detail) || typeof detail.id !== "string")
          throw new Error("Invalid pending work");
        const pendingId = detail.id;
        if (
          Object.entries(reservations).some(([owner, reserved]) => owner !== pendingId && reserved.includes(pendingId))
        )
          throw new Error("Pending work changed");
        const candidate = rows.get(pendingId);
        if (!candidate) throw new Error("Pending work changed");
        for (const current of [candidate, ...parentsOf(candidate)]) {
          checkedId = current.id;
          const fresh = (await tracker.detail(current.id)).data;
          if (fresh.id !== current.id || fresh.parentId !== current.parentId || fresh.rootId !== current.rootId)
            throw new Error("Pending work changed");
          rows.set(fresh.id, fresh);
        }
        const fresh = rows.get(candidate.id)!;
        if (
          !qualifies(fresh) ||
          (skipBlocked && previous?.blockedIds?.includes(fresh.id)) ||
          (await assess(fresh, parentsOf(fresh))) !== "yes"
        )
          throw new Error("Pending work changed");
        const descendants = items.filter(
          (item) =>
            item.id !== fresh.id &&
            item.rootId === fresh.rootId &&
            parentsOf(item).some((parent) => parent.id === fresh.id),
        );
        for (const current of descendants) {
          checkedId = current.id;
          const updated = (await tracker.detail(current.id)).data;
          if (updated.id !== current.id || updated.parentId !== current.parentId || updated.rootId !== current.rootId)
            throw new Error("Pending work changed");
          rows.set(updated.id, updated);
        }
        const actual = descendants.map((item) => rows.get(item.id)!);
        for (const item of actual) {
          if (
            qualifies(item) &&
            ((skipBlocked && previous?.blockedIds?.includes(item.id)) || (await assess(item, parentsOf(item))) !== "no")
          )
            throw new Error("Pending work changed");
        }
        const excluded = actual
          .filter((item) => item.ownerId && item.ownerId !== pilot.memberId)
          .map((item) => item.id);
        const unassigned = actual
          .filter((item) => item.ownerId === null && !parentsOf(item).some((parent) => excluded.includes(parent.id)))
          .map((item) => item.id);
        const equalSet = (value: unknown, expected: string[]) =>
          Array.isArray(value) && value.length === expected.length && expected.every((id) => value.includes(id));
        if (
          !("excluded" in detail) ||
          !("unassigned" in detail) ||
          !equalSet(detail.excluded, excluded) ||
          !equalSet(detail.unassigned, unassigned)
        )
          throw new Error("Pending work changed");
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (error.message !== "Pending work changed" && !error.message.includes("WORK_ITEM_NOT_FOUND")) {
          if (
            !error.message.includes("MCP tool call failed: tool_error") ||
            !checkedId ||
            (await trackerStillContains(tracker, checkedId))
          )
            throw error;
        }
        if (state.attempted && !state.attempted.includes(event.id)) {
          const detail: unknown = JSON.parse(event.detail);
          if (!detail || typeof detail !== "object" || !("id" in detail) || typeof detail.id !== "string") throw error;
          delete state.ancestry[detail.id];
          delete state.coverage[detail.id];
          delete reservations[detail.id];
          state.events = state.events.filter((pending) => pending.id !== event.id);
          continue;
        }
        quarantined.add(event.id);
        blocked = true;
      }
    }
    state.quarantined = [...quarantined];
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
        Object.values(reservations).some((reserved) => reserved.includes(id)) ||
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
      if (freshQualification === "unknown") {
        blocked = true;
        qualifications.set(id, "unknown");
      }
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
      let childBlocksParent = false;
      for (const candidate of freshDescendants) {
        if (!qualifies(candidate)) continue;
        const result =
          skipBlocked && previous?.blockedIds?.includes(candidate.id)
            ? "unknown"
            : await assess(candidate, parentsOf(candidate));
        if (result === "unknown") {
          blocked = true;
          qualifications.set(candidate.id, "unknown");
        }
        if (result !== "no") childBlocksParent = true;
      }
      if (childBlocksParent) continue;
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
      reservations[id] = unassigned;
      state.events.push({
        id: eventId,
        type: "issue.ready",
        subject: id.length <= 100 && /^[A-Za-z0-9_.:/@#-]+$/.test(id) ? id : eventId,
        summary: "工作项首次符合接单条件",
        detail,
      });
    }
  }
  const newlyBlocked = [...qualifications].filter(([, result]) => result === "unknown").map(([id]) => id);
  state.blockedIds = skipBlocked ? [...new Set([...(previous?.blockedIds ?? []), ...newlyBlocked])] : newlyBlocked;
  writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  return { events: state.events, blocked };
}
