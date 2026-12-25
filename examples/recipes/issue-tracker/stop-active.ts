import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { parseFeedback } from "./discuss-feedback.ts";
import type { WorkItem } from "./eligibility.ts";
import { HubError } from "../../../protocol/client.ts";
import {
  beginStopAttempt,
  finishReceiptedStopAttempt,
  finishStopAttempt,
  stopFencePath,
  StopFencePausedError,
  durableMarker,
  withStopFence,
  withStopFenceAsync,
} from "./stop-fence.ts";
import { resumeEventId, resumeGeneration, resumeSubject, stoppedResume, validChallenge } from "./stopped-resume.ts";
import { lockStopNotification } from "./stop-notification.ts";
import { resumeDispatch } from "./resume.ts";
import {
  recoveryOptions,
  continuationAbout,
  developmentPausedOptions,
  developmentPausedTitle,
} from "./continuation-card.ts";

type RunEvent = { source: string; type: string };
type CancelCondition = { issued: number; events: number[] };
type ActiveRun = {
  id: number;
  state: string;
  rule: string;
  events: RunEvent[];
  stopping?: boolean;
  cancelCondition?: unknown;
};
type Fact = { seq?: number; type?: string; meta?: unknown; changes: { table: string; key: string; row: unknown }[] };
export type QuiescenceTarget = { worker: string; run: number; issued: number };
export type StopActiveDependencies = {
  state(): Promise<{ runs: ActiveRun[] }>;
  why(run: number): Promise<Fact[]>;
  verifyQuiescence?(target: QuiescenceTarget): Promise<unknown>;
  detail(id: string): Promise<unknown>;
  cancel(run: number, condition: CancelCondition, attempt: string): Promise<unknown>;
  // This callback sends the notification itself; it must not call stopWorkspace.
  notify(id: string, title: string): void | Promise<void>;
  stateDirectory: string;
  rule: string;
  categoryId: string;
  memberId: string;
};

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
function trackerEvent(event: RunEvent): boolean {
  return event.source === "issue-tracker" && ["issue.ready", "issue.resume", "issue.feedback"].includes(event.type);
}
function projectRoute(stateDirectory: string, answer: Record<string, unknown>, expectedReference?: string) {
  if (typeof answer.about !== "string") return;
  const match = /^(issue-tracker-dispatch:[a-f0-9]{64})\nissue-route:([a-f0-9]{64})$/.exec(answer.about);
  if (!match || (expectedReference !== undefined && expectedReference !== match[1])) return;
  try {
    const route = object(
      JSON.parse(readFileSync(join(stateDirectory, "agreement-routes", `${match[2]}.json`), "utf8")),
    );
    if (
      !route ||
      !(
        (route.kind === "agreement" && answer.choice === 0) ||
        route.kind === "development" ||
        (route.kind === "screenshot" && (answer.choice === 0 || answer.choice === 1))
      ) ||
      route.reference !== match[1] ||
      typeof route.hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(route.hash) ||
      typeof route.project !== "string" ||
      !route.project ||
      typeof route.itemId !== "string" ||
      !route.itemId ||
      route.title !== answer.title ||
      JSON.stringify(route.options) !== JSON.stringify(answer.options) ||
      route.generation !== resumeGeneration(stateDirectory, route.itemId)
    )
      return;
    return { id: route.itemId, project: route.project };
  } catch {
    // Missing or unreadable receiver state does not prove the identity of this claim.
  }
}
function projectAnswerItem(stateDirectory: string, answer: Record<string, unknown>, expectedReference?: string) {
  if (typeof answer.about !== "string") return;
  const match = continuationAbout.exec(answer.about);
  if (!match) return projectRoute(stateDirectory, answer, expectedReference)?.id;
  if ((expectedReference !== undefined && expectedReference !== match[1]) || answer.choice !== 0) return;
  const options = answer.title === developmentPausedTitle ? developmentPausedOptions : recoveryOptions(answer.title);
  if (!options || JSON.stringify(answer.options) !== JSON.stringify(options)) return;
  try {
    const saved = object(JSON.parse(readFileSync(join(stateDirectory, "continuations", `${match[2]}.json`), "utf8")));
    if (!saved || saved.reference !== match[1] || typeof saved.project !== "string" || !Array.isArray(saved.answers))
      return;
    const routes = saved.answers.flatMap((entry: unknown) => {
      const candidate = object(entry);
      const route = candidate && projectRoute(stateDirectory, candidate, match[1]);
      return route ? [route] : [];
    });
    const first = routes[0];
    if (!first || !routes.every(({ id, project }) => id === first.id && project === saved.project)) return;
    if (saved.pauseChallenge !== undefined) {
      const binding = stoppedResume(stateDirectory, first.id);
      if (
        answer.title !== developmentPausedTitle ||
        !validChallenge(saved.pauseChallenge) ||
        binding?.challenge !== saved.pauseChallenge ||
        binding.reference !== match[1]
      )
        return;
    }
    return first.id;
  } catch {
    // Missing or unreadable receiver state does not prove the identity of this claim.
  }
}
function readyItem(event: Record<string, unknown>) {
  if (event.source !== "issue-tracker" || event.type !== "issue.ready" || typeof event.detail !== "string") return;
  try {
    const detail = object(JSON.parse(event.detail));
    if (
      typeof detail?.id === "string" &&
      detail.id &&
      Array.isArray(detail.excluded) &&
      detail.excluded.every((id: unknown) => typeof id === "string") &&
      Array.isArray(detail.unassigned) &&
      detail.unassigned.every((id: unknown) => typeof id === "string")
    )
      return detail.id;
  } catch {
    return;
  }
}

function feedbackItem(event: Record<string, unknown>) {
  if (typeof event.key !== "string" || typeof event.subject !== "string" || typeof event.detail !== "string") return;
  try {
    return parseFeedback({
      ...event,
      id: event.key,
      source: String(event.source),
      type: String(event.type),
      subject: event.subject,
      detail: event.detail,
    }).itemId;
  } catch {
    return;
  }
}

function claimEventItem(
  stateDirectory: string,
  rule: string,
  event: Record<string, unknown>,
  facts: Fact[],
): { id: string; project?: true } | undefined {
  if (event.type === "issue.feedback") {
    const id = feedbackItem(event);
    return id ? { id } : undefined;
  }
  if (event.type === "issue.ready") {
    const id = readyItem(event);
    return id ? { id } : undefined;
  }
  if (typeof event.key !== "string") return;
  const latest = (table: string, key: string) =>
    object(
      facts.flatMap(({ changes }) => changes).findLast((change) => change.table === table && change.key === key)?.row,
    );
  if (event.type === "card.answered") {
    const cardId = /^card:([1-9][0-9]*)(?::[1-9][0-9]*)?$/.exec(event.key)?.[1];
    if (!cardId) return;
    const card = latest("cards", cardId);
    if (
      !card ||
      String(card.id) !== cardId ||
      card.answer_event !== event.id ||
      card.rule !== rule ||
      card.lane !== event.subject ||
      typeof card.options !== "string"
    )
      return;
    try {
      const id = projectAnswerItem(stateDirectory, { ...card, options: JSON.parse(card.options) });
      if (id) return { id, project: true };
      const reference = typeof card.about === "string" && ordinaryAbout.exec(card.about)?.[1];
      if (!reference) return;
      const saved = resumeDispatch<Parameters<typeof resumeDispatch>[0]>(
        { events: [], answers: [{ about: reference }] },
        join(stateDirectory, "dispatches"),
      );
      const item = readyItem(saved.context.events[0]);
      if (item) return { id: item };
    } catch {
      return;
    }
  }
  if (event.type !== "timer.due") return;
  const timerId = /^timer:([1-9][0-9]*)$/.exec(event.key)?.[1];
  if (!timerId) return;
  const timer = latest("timers", timerId);
  if (
    !timer ||
    String(timer.id) !== timerId ||
    timer.event_id !== event.id ||
    timer.rule !== rule ||
    timer.lane !== event.subject ||
    timer.source !== event.source ||
    typeof timer.about !== "string"
  )
    return;
  const pendingKey = /^issue-pending:([a-f0-9]{64})$/.exec(timer.about)?.[1];
  if (!pendingKey) return;
  try {
    const pending = object(
      JSON.parse(readFileSync(join(stateDirectory, "pending-dispatches", `${pendingKey}.json`), "utf8")),
    );
    const feedback = object(pending?.feedback);
    if (feedback && feedback.subject === timer.lane) {
      const id = feedbackItem({ ...feedback, key: feedback.id });
      if (id) return { id, project: true };
    }
    const answer = object(pending?.answer);
    if (answer && typeof pending?.reference === "string") {
      const id = projectAnswerItem(stateDirectory, answer, pending.reference);
      if (id) return { id, project: true };
    }
  } catch {
    // Missing or unreadable receiver state does not prove the identity of this claim.
  }
}
const ordinaryAbout = /^(issue-tracker-dispatch:[a-f0-9]{64})\n核对资料后继续需求对齐。$/;
const projectWake = (type: unknown) => type === "timer.due" || type === "card.answered";
const claimWake = (type: unknown) => projectWake(type) || type === "issue.ready" || type === "issue.feedback";

function runEventBinding(
  run: { id: number; events?: RunEvent[] },
  facts: Fact[],
  condition: CancelCondition,
  currentChallenge: (id: string) => string | undefined,
  timerBinding?: { stateDirectory: string; rule: string },
): { id: string; challenge?: string } | null {
  const linked = new Set<number>();
  let hasRun = false;
  const events = new Map<number, Record<string, unknown>>();
  for (const fact of facts) {
    for (const change of fact.changes) {
      const row = object(change.row);
      if (change.table === "runs" && change.key === String(run.id) && row?.id === run.id) hasRun = true;
      if (change.table === "run_events" && change.key.startsWith(`${run.id}:`)) {
        const id = Number(change.key.split(":")[1]);
        if (!row) linked.delete(id);
        else if (row.run_id === run.id && row.event_id === id && change.key === `${run.id}:${id}`) linked.add(id);
        else return null;
      }
      if (change.table === "events" && row && typeof row.id === "number" && change.key === String(row.id))
        events.set(row.id, row);
    }
  }
  if (!hasRun || linked.size !== condition.events.length || condition.events.some((id) => !linked.has(id))) return null;
  const members = condition.events.map((id) => events.get(id)).reverse();
  if (members.some((event) => !event)) return null;
  if (
    run.events &&
    (run.events.length !== Math.min(members.length, 20) ||
      run.events.some((event, index) => event.source !== members[index]?.source || event.type !== members[index]?.type))
  )
    return null;
  const resumes = members.flatMap((event) => {
    if (event?.source !== "issue-tracker" || event.type !== "issue.resume") return [];
    let detail: Record<string, unknown> | null;
    try {
      detail = object(JSON.parse(String(event.detail)));
    } catch {
      return [];
    }
    const id = detail?.id;
    const challenge = detail?.challenge;
    return typeof id === "string" &&
      id &&
      validChallenge(challenge) &&
      event.key === resumeEventId(id, challenge) &&
      event.subject === resumeSubject(id) &&
      currentChallenge(id) === challenge
      ? [{ id, challenge }]
      : [];
  });
  if (resumes.length) return resumes.length === 1 ? resumes[0] : null;
  if (
    timerBinding &&
    members.some((event) => event?.type === "issue.feedback") &&
    members.every((event) => claimWake(event?.type))
  ) {
    const items = members.map(
      (event) => event && claimEventItem(timerBinding.stateDirectory, timerBinding.rule, event, facts),
    );
    const id = items.find((item) => item)?.id;
    return id &&
      members.every(
        (event, index) =>
          items[index]?.id === id ||
          (event?.source === "issue-tracker" && event.type === "issue.feedback" && event.subject === id),
      )
      ? { id }
      : null;
  }
  if (
    timerBinding &&
    members.some((event) => projectWake(event?.type)) &&
    members.every((event) => claimWake(event?.type))
  ) {
    const items = members.map(
      (event) => event && claimEventItem(timerBinding.stateDirectory, timerBinding.rule, event, facts),
    );
    const id = items.find((item) => item?.project)?.id;
    return id && items.every((item) => item?.id === id) ? { id } : null;
  }
  const id = members.length === 1 && members[0] && readyItem(members[0]);
  return id ? { id } : null;
}
function cancelCondition(value: unknown): CancelCondition | null {
  const condition = object(value);
  if (
    typeof condition?.issued !== "number" ||
    !Number.isSafeInteger(condition.issued) ||
    condition.issued < 1 ||
    !Array.isArray(condition.events) ||
    !condition.events.length
  )
    return null;
  const events: number[] = [];
  for (const event of condition.events) {
    if (typeof event !== "number" || !Number.isSafeInteger(event) || event <= (events.at(-1) ?? 0)) return null;
    events.push(event);
  }
  return { issued: condition.issued, events };
}
function sameCondition(current: CancelCondition | null, expected: CancelCondition): boolean {
  return (
    current?.issued === expected.issued &&
    current.events.length === expected.events.length &&
    current.events.every((id, index) => id === expected.events[index])
  );
}
function cancellationMatches(facts: Fact[], run: number, attempt: string, condition: CancelCondition): number {
  return facts.filter((fact) => {
    const meta = object(fact.meta);
    return (
      fact.type === "cancel" &&
      meta?.run === run &&
      meta.attempt === attempt &&
      sameCondition(cancelCondition(meta.condition), condition)
    );
  }).length;
}
function latestRun(facts: Fact[], run: number) {
  return object(
    facts.flatMap((fact) => fact.changes).findLast((change) => change.table === "runs" && change.key === String(run))
      ?.row,
  );
}
function terminalRun(facts: Fact[], run: number, rule: string): boolean {
  const row = latestRun(facts, run);
  return (
    row?.id === run &&
    row.rule === rule &&
    (row.state === "done" || row.state === "nothing" || row.state === "cancelled")
  );
}

function unknownTarget(facts: Fact[], run: number, rule: string, issued: number): QuiescenceTarget | undefined {
  const row = latestRun(facts, run);
  if (
    row?.id !== run ||
    row.rule !== rule ||
    row.state !== "unknown" ||
    row.issued !== issued ||
    typeof row.agent !== "string"
  )
    return;
  const config = object(
    facts
      .find((fact) => fact.seq === row.rules_version)
      ?.changes.find((change) => change.table === "config" && change.key === "rules")?.row,
  );
  if (config?.version !== row.rules_version) return;
  const agent = object(object(object(config?.value)?.agents)?.[row.agent]);
  if (typeof agent?.worker === "string" && agent.worker) return { worker: agent.worker, run, issued };
}
function isWorkItem(value: unknown): value is WorkItem {
  const row = object(value);
  return (
    !!row &&
    typeof row.id === "string" &&
    typeof row.rootId === "string" &&
    (row.parentId === null || typeof row.parentId === "string") &&
    typeof row.type === "string" &&
    ["ITEM", "WORKGROUP", "TASK"].includes(row.type) &&
    (row.categoryId === null || typeof row.categoryId === "string") &&
    (row.ownerId === null || typeof row.ownerId === "string") &&
    typeof row.status === "string" &&
    ["TODO", "IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(row.status) &&
    (row.deletedAt === null || (typeof row.deletedAt === "number" && Number.isFinite(row.deletedAt))) &&
    Array.isArray(row.collaborators) &&
    row.collaborators.every((member) => typeof member === "string")
  );
}
async function eligibility(
  deps: StopActiveDependencies,
  id: string,
): Promise<{ status: "eligible" | "ineligible" | "unknown"; item?: WorkItem }> {
  const rows = new Map<string, WorkItem>();
  try {
    const first = await deps.detail(id);
    if (!isWorkItem(first) || first.id !== id) return { status: "unknown" };
    rows.set(first.id, first);
    for (let cursor: WorkItem | undefined = first; cursor?.parentId;) {
      if (rows.has(cursor.parentId)) return { status: "unknown" };
      const parent = await deps.detail(cursor.parentId);
      if (!isWorkItem(parent) || parent.id !== cursor.parentId || parent.rootId !== first.rootId)
        return { status: "unknown" };
      rows.set(parent.id, parent);
      cursor = parent;
    }
    const root = rows.get(first.rootId);
    if (!root || root.type !== "ITEM" || root.parentId !== null || root.rootId !== root.id)
      return { status: "unknown" };
    if (root.deletedAt !== null || root.categoryId !== deps.categoryId) return { status: "ineligible", item: first };
    if (
      first.deletedAt !== null ||
      (first.status !== "TODO" && first.status !== "IN_PROGRESS") ||
      first.ownerId !== deps.memberId ||
      [...rows.values()].some(
        (parent) =>
          parent.id !== first.id &&
          (parent.deletedAt !== null || (parent.status !== "TODO" && parent.status !== "IN_PROGRESS")),
      )
    )
      return { status: "ineligible", item: first };
    return { status: "eligible", item: first };
  } catch {
    return { status: "unknown" };
  }
}
function recordCancellation(directory: string, path: string, contents: string) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readFileSync(path, "utf8") !== contents) throw error;
    }
  } finally {
    unlinkSync(temporary);
  }
  const fdDirectory = openSync(directory, "r");
  try {
    fsyncSync(fdDirectory);
  } finally {
    closeSync(fdDirectory);
  }
}

function rotateResume(path: string, { contents, reference }: { contents: string; reference: string }) {
  durableMarker(`${path}.resume`, { contents, reference, challenge: randomBytes(32).toString("hex") });
}

export async function stopActiveRuns(
  deps: StopActiveDependencies,
  recovery?: { item: string; attempt: string },
): Promise<{ stopped: string[]; paused: string[] }> {
  const state = recovery ? { runs: [] } : await deps.state();
  if (!state || !Array.isArray(state.runs)) throw new Error("Invalid owner state");
  const candidates: { run: ActiveRun; id: string; condition: CancelCondition; challenge?: string }[] = [];
  const paused: string[] = [];
  const stopped: string[] = [];
  const pendingItems = new Set<string>();
  const pendingRuns = new Set<number>();
  const fences = recovery
    ? [basename(stopFencePath(deps.stateDirectory, recovery.item))]
    : existsSync(deps.stateDirectory)
      ? readdirSync(deps.stateDirectory).filter((name) => /^[a-f0-9]{64}\.stopped\.json$/.test(name))
      : [];
  for (const name of fences) {
    const fence = join(deps.stateDirectory, name);
    if (!existsSync(`${fence}.resume`)) continue;
    let id: string;
    try {
      const marker = object(JSON.parse(readFileSync(fence, "utf8")));
      if (typeof marker?.id !== "string" || stopFencePath(deps.stateDirectory, marker.id) !== fence) continue;
      id = marker.id;
      if (stoppedResume(deps.stateDirectory, id, undefined, true)?.cancel === undefined) continue;
    } catch (error) {
      if (object(error)?.code === "ENOENT") continue;
      throw error;
    }
    pendingItems.add(id);
    try {
      const settled = await withStopFenceAsync(
        deps.stateDirectory,
        id,
        async (path) => {
          const binding = stoppedResume(deps.stateDirectory, id, undefined, true);
          const cancel = object(binding?.cancel);
          const condition = cancelCondition(cancel?.condition);
          if (
            !binding ||
            !cancel ||
            !condition ||
            typeof cancel.run !== "number" ||
            !Number.isSafeInteger(cancel.run) ||
            cancel.run < 1 ||
            typeof cancel.attempt !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(cancel.attempt) ||
            (recovery && recovery.attempt !== cancel.attempt)
          )
            return false;
          const { run, attempt } = cancel;
          pendingRuns.add(run);
          const current = recovery ? undefined : (await deps.state()).runs.find((entry) => entry.id === run);
          const facts = await deps.why(run);
          const matches = cancellationMatches(facts, run, attempt, condition);
          const terminal = terminalRun(facts, run, deps.rule);
          if (matches === 1 && terminal) {
            rotateResume(path, binding);
            return true;
          }
          if (recovery) {
            if (matches > 1) return false;
            let quiescence: (QuiescenceTarget & { evidence: string }) | undefined;
            if (!terminal) {
              const check = (facts: Fact[]) => {
                const target = unknownTarget(facts, run, deps.rule, condition.issued);
                const origin = runEventBinding({ id: run }, facts, condition, (candidate) =>
                  candidate === id ? binding.challenge : undefined,
                );
                if (target && origin?.challenge === binding.challenge) return target;
              };
              const target = check(facts);
              if (!target || !deps.verifyQuiescence) return false;
              const proof = object(await deps.verifyQuiescence(target));
              if (
                proof?.worker !== target.worker ||
                proof.run !== run ||
                proof.issued !== target.issued ||
                typeof proof.evidence !== "string" ||
                !proof.evidence.trim()
              )
                return false;
              const refreshed = await deps.why(run);
              if (
                check(refreshed)?.worker !== target.worker ||
                cancellationMatches(refreshed, run, attempt, condition) > 1
              )
                return false;
              quiescence = { ...target, evidence: proof.evidence };
            }
            durableMarker(`${path}.resume-unproven-${attempt}`, { ...binding, cancel, quiescence });
            rotateResume(path, binding);
            return true;
          }
          if (
            matches !== 0 ||
            current?.rule !== deps.rule ||
            current.state !== "claimed" ||
            current.stopping !== false ||
            !Array.isArray(current.events) ||
            !sameCondition(cancelCondition(current.cancelCondition), condition) ||
            runEventBinding(current, facts, condition, (candidate) =>
              candidate === id ? binding.challenge : undefined,
            )?.challenge !== binding.challenge ||
            (await eligibility(deps, id)).status !== "ineligible"
          )
            return false;
          // The hub checks the claim again on send. Only a uniquely matching fact settles this journal.
          try {
            await deps.cancel(run, condition, attempt);
          } catch {
            // A lost response can still leave the fact in the hub log.
          }
          const refreshed = await deps.why(run);
          if (cancellationMatches(refreshed, run, attempt, condition) !== 1 || !terminalRun(refreshed, run, deps.rule))
            return false;
          rotateResume(path, binding);
          return true;
        },
        true,
      );
      (settled ? stopped : paused).push(id);
    } catch {
      paused.push(id);
    }
  }
  if (recovery) return { stopped, paused: stopped.length ? [] : [recovery.item] };
  for (const run of state.runs) {
    if (
      pendingRuns.has(run.id) ||
      run.rule !== deps.rule ||
      run.state !== "claimed" ||
      !Number.isSafeInteger(run.id) ||
      run.id < 1 ||
      !Array.isArray(run.events)
    )
      continue;
    // The state summary can omit a recovery event after the twentieth member.
    const relevant =
      run.events.length === 1
        ? trackerEvent(run.events[0])
        : run.events.some(
            (event) => event.source === "issue-tracker" && ["issue.resume", "issue.feedback"].includes(event.type),
          );
    const canBeProjectTimer =
      run.events.some((event) => projectWake(event.type)) && run.events.every((event) => claimWake(event.type));
    if (!relevant && !canBeProjectTimer && run.events.length < 20) continue;
    const condition = cancelCondition(run.cancelCondition);
    if (!condition) {
      paused.push(String(run.id));
      continue;
    }
    const facts = await deps.why(run.id);
    const item = runEventBinding(
      run,
      facts,
      condition,
      (id) => stoppedResume(deps.stateDirectory, id, undefined, true)?.challenge,
      { stateDirectory: deps.stateDirectory, rule: deps.rule },
    );
    if (!item && !relevant && canBeProjectTimer) continue;
    if (item && pendingItems.has(item.id)) continue;
    if (!item || (item.challenge && stoppedResume(deps.stateDirectory, item.id)?.challenge !== item.challenge)) {
      paused.push(String(run.id));
      continue;
    }
    candidates.push({ run, ...item, condition });
  }
  const counts = new Map<string, number>();
  for (const candidate of candidates) counts.set(candidate.id, (counts.get(candidate.id) ?? 0) + 1);
  for (const candidate of candidates) {
    if (counts.get(candidate.id) !== 1) {
      paused.push(candidate.id);
      continue;
    }
    const current = await eligibility(deps, candidate.id);
    if (current.status === "unknown") {
      paused.push(candidate.id);
      continue;
    }
    if (current.status === "eligible" || !current.item) continue;
    const rechecked = await eligibility(deps, candidate.id);
    if (rechecked.status === "unknown") {
      paused.push(candidate.id);
      continue;
    }
    const item = rechecked.item;
    if (rechecked.status === "eligible" || !item) continue;
    if (candidate.challenge) {
      try {
        const cancelled = await withStopFenceAsync(
          deps.stateDirectory,
          candidate.id,
          async (path) => {
            const binding = stoppedResume(deps.stateDirectory, candidate.id);
            if (!binding || binding.challenge !== candidate.challenge) return false;
            const attempt = randomUUID();
            durableMarker(`${path}.resume`, {
              ...binding,
              cancel: { run: candidate.run.id, condition: candidate.condition, attempt },
            });
            let facts: Fact[];
            try {
              await deps.cancel(candidate.run.id, candidate.condition, attempt);
              facts = await deps.why(candidate.run.id);
            } catch (error) {
              if (error instanceof HubError && error.status === 409) return false;
              facts = await deps.why(candidate.run.id);
              if (cancellationMatches(facts, candidate.run.id, attempt, candidate.condition) !== 1) throw error;
            }
            if (
              cancellationMatches(facts, candidate.run.id, attempt, candidate.condition) !== 1 ||
              !terminalRun(facts, candidate.run.id, deps.rule)
            )
              return false;
            rotateResume(path, binding);
            return true;
          },
          true,
        );
        (cancelled ? stopped : paused).push(candidate.id);
      } catch (error) {
        if (!(error instanceof StopFencePausedError)) throw error;
        paused.push(candidate.id);
      }
      continue;
    }
    let reservation: ReturnType<typeof beginStopAttempt>;
    try {
      reservation = beginStopAttempt(deps.stateDirectory, {
        id: candidate.id,
        title: item.title,
        run: candidate.run.id,
        condition: candidate.condition,
      });
    } catch (error) {
      if (!(error instanceof StopFencePausedError)) throw error;
      paused.push(candidate.id);
      continue;
    }
    if (!reservation) {
      paused.push(candidate.id);
      continue;
    }
    const fence = reservation.path;
    const cancelReceipt = `${fence}.cancelled`;
    const { attempt: reservationAttempt } = reservation;
    if (reservationAttempt) {
      const { attempt } = JSON.parse(reservationAttempt.contents);
      try {
        await deps.cancel(candidate.run.id, candidate.condition, attempt);
      } catch (error) {
        if (error instanceof HubError && error.status === 409) {
          finishStopAttempt(deps.stateDirectory, candidate.id, reservationAttempt, false);
          paused.push(candidate.id);
          continue;
        }
        throw error;
      }
      recordCancellation(deps.stateDirectory, cancelReceipt, `${candidate.run.id}\n${attempt}\n`);
    }
    const finalize = () => {
      if (reservationAttempt) finishStopAttempt(deps.stateDirectory, candidate.id, reservationAttempt, true);
    };
    let unlock: (() => void) | null;
    try {
      unlock = lockStopNotification(deps.stateDirectory, candidate.id);
    } catch (error) {
      finalize();
      throw error;
    }
    if (!unlock) {
      finalize();
      paused.push(candidate.id);
      continue;
    }
    try {
      if (!existsSync(fence)) continue;
      const binding = object(JSON.parse(readFileSync(fence, "utf8")));
      if (binding?.id !== candidate.id || binding.run !== candidate.run.id) continue;
      const notified = `${fence}.notified`;
      if (!existsSync(notified)) {
        await deps.notify(candidate.id, current.item.title);
        writeFileSync(notified, "notified\n", { flag: "wx", mode: 0o600 });
      }
      if (!existsSync(`${fence}.reported`)) {
        writeFileSync(`${fence}.reported`, "reported\n", { flag: "wx", mode: 0o600 });
        stopped.push(candidate.id);
      }
    } finally {
      unlock();
      finalize();
    }
  }
  // A known failed send remains retryable even after the hub stops listing the run.
  // A crash after an external send but before .notified is written can still duplicate it.
  if (existsSync(deps.stateDirectory)) {
    for (const name of readdirSync(deps.stateDirectory)) {
      if (!/^[a-f0-9]{64}\.stopped\.json$/.test(name)) continue;
      const fence = join(deps.stateDirectory, name);
      let marker: Record<string, unknown> | null;
      let contents: string;
      try {
        contents = readFileSync(fence, "utf8");
        marker = object(JSON.parse(contents));
      } catch {
        continue;
      }
      if (
        !marker ||
        typeof marker.id !== "string" ||
        !marker.id ||
        typeof marker.title !== "string" ||
        typeof marker.run !== "number" ||
        !Number.isSafeInteger(marker.run) ||
        marker.run < 1 ||
        stopFencePath(deps.stateDirectory, marker.id) !== fence ||
        state.runs.some((run) => run.id === marker.run && run.state === "claimed")
      )
        continue;
      const { id, run, attempt } = marker;
      const receiptPath = `${fence}.cancelled`;
      if (!existsSync(receiptPath)) {
        const condition = cancelCondition(marker.condition);
        if (typeof attempt !== "string" || !condition) continue;
        try {
          const facts = await deps.why(run);
          if (cancellationMatches(facts, run, attempt, condition) !== 1) {
            paused.push(id);
            continue;
          }
          const persisted = withStopFence(
            deps.stateDirectory,
            id,
            (path) => {
              if (!existsSync(path) || readFileSync(path, "utf8") !== contents) return false;
              recordCancellation(deps.stateDirectory, receiptPath, `${run}\n${attempt}\n`);
              return true;
            },
            true,
          );
          if (!persisted) continue;
        } catch {
          paused.push(id);
          continue;
        }
      }
      const receipt = readFileSync(receiptPath, "utf8");
      const matchingReceipt =
        receipt === `${marker?.run}\n` ||
        (typeof marker?.attempt === "string" && receipt === `${marker.run}\n${marker.attempt}\n`) ||
        (!marker?.attempt && new RegExp(`^${marker?.run}\\n[0-9a-f-]{36}\\n$`).test(receipt));
      if (!matchingReceipt || (attempt && receipt !== `${run}\n${attempt}\n`)) continue;
      if (
        typeof marker.attempt === "string" &&
        !finishReceiptedStopAttempt(deps.stateDirectory, marker.id, contents, receipt)
      )
        continue;
      if (existsSync(`${fence}.reported`)) continue;
      const unlock = lockStopNotification(deps.stateDirectory, marker.id);
      if (!unlock) {
        paused.push(marker.id);
        continue;
      }
      try {
        if (!existsSync(fence)) continue;
        const current = object(JSON.parse(readFileSync(fence, "utf8")));
        if (
          current?.run !== marker.run ||
          current.id !== marker.id ||
          !existsSync(receiptPath) ||
          readFileSync(receiptPath, "utf8") !== receipt
        )
          continue;
        if (!existsSync(`${fence}.notified`)) {
          await deps.notify(marker.id, marker.title);
          writeFileSync(`${fence}.notified`, "notified\n", { flag: "wx", mode: 0o600 });
        }
        if (!existsSync(`${fence}.reported`)) {
          writeFileSync(`${fence}.reported`, "reported\n", { flag: "wx", mode: 0o600 });
          stopped.push(marker.id);
        }
      } finally {
        unlock();
      }
    }
  }
  return { stopped, paused };
}
