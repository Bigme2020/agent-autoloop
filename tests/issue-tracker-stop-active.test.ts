// Failure mode: reassignment leaves a claimed post-delivery feedback discussion running.
// Failure modes: a cancellation request unlocks recovery while the prior claim may still be running; unknown tracker identity or ancestry cancels work; an event-text identity stops a different run; cancellation precedes the durable fence; replay or concurrent cmux sends duplicate notice; a concurrent commit crosses a confirmed stop; rollback removes a marker during receiver classification.
import {
  issueResumeChallenge,
  resumeEventId,
  resumeSubject,
} from "../examples/recipes/issue-tracker/stopped-resume.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { stopActiveRuns, type StopActiveDependencies } from "../examples/recipes/issue-tracker/stop-active.ts";
import { stopWorkspace } from "../examples/recipes/issue-tracker/cmux.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
import { HubError } from "../protocol/client.ts";
import { readStopFencePending, stopFencePath, writeStopFence } from "../examples/recipes/issue-tracker/stop-fence.ts";
import { lockWorkspace } from "../examples/recipes/issue-tracker/workspace-lock.ts";

test("receiver treats only a missing stop marker as pending", () => {
  const missing = Object.assign(new Error("removed during rollback"), { code: "ENOENT" });
  const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
  assert.equal(
    readStopFencePending("marker", () => {
      throw missing;
    }),
    true,
  );
  assert.throws(
    () =>
      readStopFencePending("marker", () => {
        throw denied;
      }),
    (error) => error === denied,
  );
  assert.throws(() => readStopFencePending("marker", () => "{"), SyntaxError);
  assert.equal(
    readStopFencePending("marker", () => '{"attempt":"a"}'),
    true,
  );
  assert.equal(
    readStopFencePending("marker", () => '{"attempt":"a","confirmed":true}'),
    false,
  );
});

test("a lost cancel response only recovers from the matching hub fact", async () => {
  const directory = mkdtempSync(join(tmpdir(), "stop-lost-response-"));
  try {
    const fixture = deps(
      directory,
      async () => ({ ...item, status: "CANCELLED" }),
      async () => {
        throw new Error("response lost");
      },
    );
    await assert.rejects(stopActiveRuns(fixture.dependencies), /response lost/);
    const fence = stopFencePath(directory, item.id);
    const marker = JSON.parse(readFileSync(fence, "utf8"));
    const condition = run.cancelCondition;
    fixture.dependencies.state = async () => ({ runs: [] });
    const fact = { type: "cancel", changes: [], meta: { run: run.id, attempt: marker.attempt, condition } };
    fixture.dependencies.why = async () => [
      { ...fact, meta: { ...fact.meta, condition: { ...condition, issued: 102 } } },
    ];
    assert.deepEqual((await stopActiveRuns(fixture.dependencies)).stopped, []);
    assert.deepEqual(fixture.calls, ["cancel:41"]);
    fixture.dependencies.why = async () => [fact];
    assert.deepEqual((await stopActiveRuns(fixture.dependencies)).stopped, [item.id]);
    assert.deepEqual((await stopActiveRuns(fixture.dependencies)).stopped, []);
    assert.deepEqual(fixture.calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const item: WorkItem = {
  id: "A-13",
  rootId: "A-13",
  parentId: null,
  title: "Avatar",
  type: "ITEM",
  categoryId: "avatar-market",
  ownerId: "me",
  collaborators: [],
  description: "requirements",
  status: "TODO",
  deletedAt: null,
};
const run = {
  id: 41,
  state: "claimed",
  rule: "issue-tracker-receive",
  cancelCondition: { issued: 101, events: [78] },
  events: [
    {
      source: "issue-tracker",
      type: "issue.ready",
    },
  ],
};
function deps(directory: string, detail: (id: string) => Promise<unknown>, cancel = async () => {}) {
  const calls: string[] = [];
  const fence = join(directory, `${createHash("sha256").update(item.id).digest("hex")}.stopped.json`);
  const dependencies: StopActiveDependencies = {
    async state() {
      return { runs: [run] };
    },
    async why(id) {
      assert.equal(id, run.id);
      return [
        {
          changes: [
            {
              table: "events",
              key: "78",
              row: { ...run.events[0], id: 78, detail: JSON.stringify({ id: item.id, excluded: [], unassigned: [] }) },
            },
            { table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } },
            { table: "runs", key: "41", row: { id: 41 } },
          ],
        },
      ];
    },
    detail,
    async cancel(id, condition) {
      assert.deepEqual(condition, { issued: 101, events: [78] });
      assert.doesNotThrow(() => readFileSync(fence), "fence must be durable before cancellation");
      calls.push(`cancel:${id}`);
      await cancel();
    },
    notify(id, title) {
      calls.push(`notice:${id}:${title}`);
    },
    stateDirectory: directory,
    rule: "issue-tracker-receive",
    categoryId: "avatar-market",
    memberId: "me",
  };
  return { dependencies, calls };
}

for (const kind of ["discuss", "revise"]) {
  test(`reassignment cancels a claimed ${kind} feedback round after binding it to the event and item`, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "stop-feedback-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const fixture = deps(directory, async () => ({ ...item, status: "CANCELLED" }));
    const event = {
      source: "issue-tracker",
      type: "issue.feedback",
      subject: item.id,
      key: "feedback-1",
      id: 78,
      detail: JSON.stringify({ itemId: item.id, commit: "a".repeat(40), kind, text: "why", id: "feedback-1" }),
    };
    fixture.dependencies.state = async () => ({ runs: [{ ...run, events: [event] }] });
    fixture.dependencies.why = async () => [
      {
        changes: [
          { table: "events", key: "78", row: event },
          { table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } },
          { table: "runs", key: "41", row: { id: 41 } },
        ],
      },
    ];
    assert.deepEqual((await stopActiveRuns(fixture.dependencies)).stopped, [item.id]);
    assert.deepEqual(fixture.calls, ["cancel:41", "notice:A-13:Avatar"]);
  });
}

test("malformed feedback in the same claim cannot hide a valid feedback round from stopping", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "stop-mixed-feedback-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const fixture = deps(directory, async () => ({ ...item, status: "CANCELLED" }));
  const valid = {
    source: "issue-tracker",
    type: "issue.feedback",
    subject: item.id,
    key: "good",
    id: 78,
    detail: JSON.stringify({ itemId: item.id, commit: "a".repeat(40), kind: "discuss", text: "why", id: "good" }),
  };
  const invalid = { ...valid, key: "bad", id: 79, detail: "{" };
  const condition = { issued: 101, events: [78, 79] };
  fixture.dependencies.state = async () => ({
    runs: [{ ...run, cancelCondition: condition, events: [invalid, valid] }],
  });
  fixture.dependencies.why = async () => [
    {
      changes: [
        { table: "events", key: "78", row: valid },
        { table: "events", key: "79", row: invalid },
        { table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } },
        { table: "run_events", key: "41:79", row: { run_id: 41, event_id: 79 } },
        { table: "runs", key: "41", row: { id: 41 } },
      ],
    },
  ];
  fixture.dependencies.cancel = async (id, actual) => {
    assert.equal(id, 41);
    assert.deepEqual(actual, condition);
  };
  assert.deepEqual((await stopActiveRuns(fixture.dependencies)).stopped, [item.id]);
});

test("a timer driving confirmed development is stopped by its protected project route", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "issue-stop-project-timer-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const { dependencies, calls } = deps(directory, async () => ({ ...item, status: "CANCELLED" }));
  const token = "a".repeat(64);
  const reference = `issue-tracker-dispatch:${"b".repeat(64)}`;
  const wake = `issue-pending:${token}`;
  const event = { source: "issue-tracker", type: "timer.due" };
  const pending = join(directory, "pending-dispatches");
  const routes = join(directory, "agreement-routes");
  mkdirSync(pending);
  mkdirSync(routes);
  const answer = { card: 2, title: "确认需求", options: ["确认", "继续讨论"], choice: 0 };
  writeFileSync(
    join(pending, `${token}.json`),
    JSON.stringify({ reference, answer: { ...answer, about: `${reference}\nissue-route:${token}` } }),
  );
  const route = {
    reference,
    itemId: item.id,
    kind: "agreement",
    project: "preview",
    hash: "c".repeat(64),
    title: answer.title,
    options: answer.options,
  };
  const facts = (eventId: number) => [
    {
      changes: [
        { table: "events", key: "78", row: { ...event, id: 78, key: "timer:12", subject: "preview" } },
        {
          table: "timers",
          key: "12",
          row: {
            id: 12,
            event_id: eventId,
            rule: run.rule,
            lane: "preview",
            source: event.source,
            key: wake,
            about: wake,
          },
        },
        { table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } },
        { table: "runs", key: "41", row: { id: 41 } },
      ],
    },
  ];
  dependencies.state = async () => ({ runs: [{ ...run, events: [event] }] });
  dependencies.why = async () => facts(78);
  await stopActiveRuns(dependencies);
  assert.deepEqual(calls, [], "the timer alone cannot identify an item to stop");
  writeFileSync(join(routes, `${token}.json`), JSON.stringify(route));
  dependencies.why = async () => facts(77);
  await stopActiveRuns(dependencies);
  assert.deepEqual(calls, [], "the route must belong to this exact event");
  dependencies.why = async () => facts(78);
  assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [item.id], paused: [] });
  assert.deepEqual(calls, [`cancel:${run.id}`, `notice:${item.id}:${item.title}`]);
});

for (const wakeKind of ["card", "continuation", "continuation-only", "dispatch", "ordinary"] as const) {
  test(`an authenticated sibling ${wakeKind} can stop project work`, async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "issue-stop-mixed-project-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const { dependencies, calls } = deps(directory, async () => ({ ...item, status: "CANCELLED" }));
    const token = "a".repeat(64);
    const cardToken = "d".repeat(64);
    const dispatchDir = join(directory, "dispatches");
    mkdirSync(dispatchDir);
    const ready = { source: "issue-tracker", type: "issue.ready", id: "new-dispatch" };
    const detail = (id: string) => JSON.stringify({ id, excluded: [], unassigned: [] });
    const remember = (id: string) => {
      const text = JSON.stringify({ ...ready, detail: detail(id) });
      const key = createHash("sha256").update(text).digest("hex");
      writeFileSync(join(dispatchDir, `${key}.json`), text);
      return `issue-tracker-dispatch:${key}`;
    };
    const reference = remember(item.id);
    let extraItem = item.id;
    const wake = `issue-pending:${token}`;
    const pending = join(directory, "pending-dispatches");
    const routes = join(directory, "agreement-routes");
    mkdirSync(pending);
    mkdirSync(routes);
    const paused = { title: "开发已暂停", options: ["继续开发", "保持暂停"] };
    const continuation = join(directory, "continuations");
    mkdirSync(continuation);
    const question = { title: "继续开发", options: ["继续", "稍后"] };
    const route = { ...question, reference, itemId: item.id, kind: "agreement", project: "one", hash: "c".repeat(64) };
    writeFileSync(join(routes, `${token}.json`), JSON.stringify(route));
    writeFileSync(
      join(pending, `${token}.json`),
      JSON.stringify({ reference, answer: { ...question, choice: 0, about: `${reference}\nissue-route:${token}` } }),
    );
    const due = { source: "issue-tracker", type: "timer.due" };
    const answered = { source: "issue-tracker", type: "card.answered" };
    const extraEvent = wakeKind === "dispatch" ? ready : wakeKind === "ordinary" ? answered : due;
    const condition = {
      issued: run.cancelCondition.issued,
      events: wakeKind === "continuation-only" ? [79] : [78, 79],
    };
    dependencies.state = async () => ({
      runs: [
        {
          ...run,
          events: wakeKind === "continuation-only" ? [answered] : [answered, extraEvent],
          cancelCondition: condition,
        },
      ],
    });
    dependencies.why = async () => [
      {
        changes: [
          {
            table: "events",
            key: "78",
            row: {
              ...extraEvent,
              id: 78,
              subject: "preview",
              key: wakeKind === "dispatch" ? ready.id : wakeKind === "ordinary" ? "card:4" : "timer:12",
              ...(wakeKind === "dispatch" ? { detail: detail(extraItem) } : {}),
            },
          },
          ...(wakeKind === "ordinary"
            ? [
                {
                  table: "cards",
                  key: "4",
                  row: {
                    id: 4,
                    rule: run.rule,
                    lane: "preview",
                    answer_event: 78,
                    title: "普通问题",
                    choice: 0,
                    options: '["继续"]',
                    about: `${remember(extraItem)}\n核对资料后继续需求对齐。`,
                  },
                },
              ]
            : []),
          {
            table: "timers",
            key: "12",
            row: { id: 12, event_id: 78, rule: run.rule, lane: "preview", source: due.source, key: wake, about: wake },
          },
          { table: "events", key: "79", row: { ...answered, id: 79, key: "card:5", subject: "preview" } },
          {
            table: "cards",
            key: "5",
            row: {
              ...(wakeKind === "card" ? question : paused),
              options: JSON.stringify(wakeKind === "card" ? question.options : paused.options),
              id: 5,
              rule: run.rule,
              lane: "preview",
              answer_event: 79,
              choice: 0,
              about: `${reference}\nissue-${wakeKind === "card" ? "route" : "continuation"}:${cardToken}`,
            },
          },
          ...(wakeKind === "continuation-only"
            ? []
            : [{ table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } }]),
          { table: "run_events", key: "41:79", row: { run_id: 41, event_id: 79 } },
          { table: "runs", key: "41", row: { id: 41 } },
        ],
      },
    ];
    dependencies.cancel = async (id, actual) => {
      assert.deepEqual(actual, condition);
      assert.ok(existsSync(stopFencePath(directory, item.id)));
      calls.push(`cancel:${id}`);
    };
    const sibling = "e".repeat(64);
    if (wakeKind !== "card") {
      writeFileSync(
        join(continuation, `${cardToken}.json`),
        JSON.stringify({
          reference,
          project: "two",
          answers: [{ ...question, choice: 0, about: `${reference}\nissue-route:${sibling}` }],
        }),
      );
    }
    const routePath = join(routes, `${wakeKind === "card" ? cardToken : sibling}.json`);
    if (wakeKind !== "continuation-only") {
      writeFileSync(routePath, JSON.stringify({ ...route, kind: "development", project: "two", itemId: "another" }));
      await stopActiveRuns(dependencies);
      assert.deepEqual(calls, []);
    }
    writeFileSync(routePath, JSON.stringify({ ...route, kind: "development", project: "two" }));
    if (wakeKind === "dispatch" || wakeKind === "ordinary") {
      extraItem = "another";
      await stopActiveRuns(dependencies);
      assert.deepEqual(calls, [], "a different item in the claim must never be cancelled");
      extraItem = item.id;
    }
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [item.id], paused: [] });
    assert.deepEqual(calls, [`cancel:${run.id}`, `notice:${item.id}:${item.title}`]);
  });
}

test("mid-launch reassignment cancels only the run linked to the current stopped resume event", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-resume-"));
  try {
    const fence = stopFencePath(dir, item.id);
    const marker = JSON.stringify({ id: item.id, title: item.title, run: 19 });
    writeFileSync(fence, marker);
    writeFileSync(`${fence}.cancelled`, "19\n");
    writeFileSync(`${fence}.reported`, "reported\n");
    writeFileSync(`${fence}.notified`, "notified\n");
    const reference = `issue-tracker-dispatch:${"a".repeat(64)}`;
    const challenge = issueResumeChallenge(dir, item.id, reference);
    assert.ok(challenge);
    let reassigned = false;
    let key = "wrong-event-id";
    const event = { source: "issue-tracker", type: "issue.resume" };
    const { dependencies, calls } = deps(dir, async () => ({ ...item, ownerId: reassigned ? "other" : "me" }));
    dependencies.state = async () => ({ runs: [{ ...run, events: [event] }] });
    dependencies.why = async () => [
      {
        changes: [
          {
            table: "events",
            key: "78",
            row: {
              ...event,
              id: 78,
              key,
              subject: resumeSubject(item.id),
              detail: JSON.stringify({ id: item.id, challenge }),
            },
          },
          { table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } },
          { table: "runs", key: "41", row: { id: 41 } },
        ],
      },
    ];
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [String(run.id)] });
    key = resumeEventId(item.id, challenge);
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [] });
    reassigned = true;
    const originalWhy = dependencies.why;
    let cancelFact: Awaited<ReturnType<typeof originalWhy>>[number] | undefined;
    const originalCancel = dependencies.cancel;
    dependencies.cancel = async (id, condition, attempt) => {
      await originalCancel(id, condition, attempt);
      cancelFact = { type: "cancel", meta: { run: id, condition, attempt }, changes: [] };
    };
    dependencies.why = async (id) => [...(await originalWhy(id)), ...(cancelFact ? [cancelFact] : [])];
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [item.id] });
    assert.equal(issueResumeChallenge(dir, item.id, reference), undefined);
    dependencies.why = async (id) => [
      ...(await originalWhy(id)),
      ...(cancelFact ? [cancelFact] : []),
      { changes: [{ table: "runs", key: "41", row: { id: 41, rule: run.rule, state: "cancelled" } }] },
    ];
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [item.id], paused: [] });
    assert.deepEqual(calls, [`cancel:${run.id}`]);
    assert.equal(readFileSync(fence, "utf8"), marker);
    assert.equal(readFileSync(`${fence}.cancelled`, "utf8"), "19\n");
    assert.notEqual(issueResumeChallenge(dir, item.id, reference), challenge);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a coalesced resume claim needs exact cancellation proof after the controller restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-resume-lost-"));
  try {
    const fence = stopFencePath(dir, item.id);
    const marker = JSON.stringify({ id: item.id, title: item.title, run: 19 });
    writeFileSync(fence, marker);
    writeFileSync(`${fence}.cancelled`, "19\n");
    writeFileSync(`${fence}.reported`, "reported\n");
    const reference = `issue-tracker-dispatch:${"b".repeat(64)}`;
    const challenge = issueResumeChallenge(dir, item.id, reference);
    assert.ok(challenge);
    const event = { source: "issue-tracker", type: "issue.resume" };
    const answer = { source: "issue-tracker", type: "card.answered" };
    const staleChallenge = "c".repeat(64);
    const condition = { issued: 101, events: [77, 78, 79] };
    const { dependencies, calls } = deps(dir, async () => ({ ...item, ownerId: "other" }));
    const claim = { ...run, events: [event, event, answer], cancelCondition: condition, stopping: false };
    dependencies.state = async () => ({ runs: [claim] });
    const changes = [
      { table: "runs", key: "41", row: { id: 41 } },
      { table: "run_events", key: "41:77", row: { run_id: 41, event_id: 77 } },
      { table: "run_events", key: "41:78", row: { run_id: 41, event_id: 78 } },
      { table: "run_events", key: "41:79", row: { run_id: 41, event_id: 79 } },
      {
        table: "events",
        key: "79",
        row: {
          ...event,
          id: 79,
          subject: resumeSubject(item.id),
          key: resumeEventId(item.id, staleChallenge),
          detail: JSON.stringify({ id: item.id, challenge: staleChallenge }),
        },
      },
      { table: "events", key: "77", row: { ...answer, id: 77, subject: resumeSubject(item.id), key: "card:3" } },
      {
        table: "events",
        key: "78",
        row: {
          ...event,
          id: 78,
          subject: resumeSubject(item.id),
          key: resumeEventId(item.id, challenge),
          detail: JSON.stringify({ id: item.id, challenge }),
        },
      },
    ];
    dependencies.why = async () => [{ changes: changes.filter((change) => change.key !== "41:77") }];
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [String(run.id)] });
    dependencies.why = async () => [{ changes }];
    let attempt: string | undefined;
    dependencies.cancel = async (id, sent, nonce) => {
      assert.equal(id, run.id);
      assert.deepEqual(sent, condition);
      attempt = nonce;
      dependencies.why = async () => {
        throw new Error("controller offline");
      };
      throw new Error("response lost");
    };
    await assert.rejects(stopActiveRuns(dependencies), /controller offline|response lost/);
    assert.ok(attempt);
    const fact = { type: "cancel", changes: [], meta: { run: run.id, attempt, condition } };
    const terminal = { changes: [{ table: "runs", key: "41", row: { id: 41, rule: run.rule, state: "cancelled" } }] };
    const pending = { stopped: [], paused: [item.id] };
    const recover = { item: item.id, attempt };
    const journalPath = `${fence}.resume`;
    const journal = readFileSync(journalPath, "utf8");
    assert.equal(JSON.parse(journal).cancel.attempt, attempt);
    dependencies.why = async () => [{ changes }];
    let retries = 0;
    dependencies.cancel = async (id, sent, nonce) => {
      assert.equal(id, run.id);
      assert.deepEqual(sent, condition);
      assert.equal(nonce, attempt);
      retries++;
      throw new Error("no response and no fact");
    };
    assert.deepEqual(await stopActiveRuns(dependencies), pending);
    assert.equal(retries, 1, "restart retries the journaled request when the crash preceded the send");
    const ineligible = dependencies.detail;
    dependencies.detail = async () => item;
    assert.deepEqual(await stopActiveRuns(dependencies), pending);
    dependencies.detail = ineligible;
    for (const current of [
      { ...claim, stopping: true },
      { ...claim, cancelCondition: { ...condition, events: [77, 78] } },
      { ...claim, cancelCondition: { ...condition, issued: 102 } },
    ]) {
      dependencies.state = async () => ({ runs: [current] });
      assert.deepEqual(await stopActiveRuns(dependencies), pending);
    }
    assert.deepEqual(await stopActiveRuns(dependencies, recover), pending);
    assert.equal(retries, 1);
    assert.equal(issueResumeChallenge(dir, item.id, reference), undefined);
    dependencies.state = async () => ({ runs: [] });
    assert.deepEqual(await stopActiveRuns(dependencies, recover), pending, "absence from state is not terminal proof");
    for (const facts of [
      [{ ...fact, meta: { ...fact.meta, condition: { ...condition, events: [78] } } }],
      [fact, fact],
    ]) {
      dependencies.why = async () => facts;
      assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [item.id] });
    }
    const unknown = {
      changes: [
        {
          table: "runs",
          key: "41",
          row: { id: 41, rule: run.rule, state: "unknown", issued: 101, agent: "receive", rules_version: 5 },
        },
      ],
    };
    const rules = {
      seq: 5,
      changes: [
        { table: "config", key: "rules", row: { version: 5, value: { agents: { receive: { worker: "receiver" } } } } },
      ],
    };
    for (const history of [[fact], [{ changes }, fact, unknown]]) {
      dependencies.why = async () => history;
      assert.deepEqual(await stopActiveRuns(dependencies), pending);
      assert.deepEqual(await stopActiveRuns(dependencies, recover), pending);
      assert.equal(readFileSync(journalPath, "utf8"), journal);
    }
    dependencies.why = async () => [rules, { changes }, unknown];
    assert.deepEqual(await stopActiveRuns(dependencies, recover), pending, "unknown alone cannot settle the journal");
    dependencies.why = async () => [rules, { changes }, fact, unknown];
    const dependenciesWithVerifier = { ...dependencies, verifyQuiescence: async () => undefined as unknown };
    assert.deepEqual(await stopActiveRuns(dependenciesWithVerifier, recover), pending);
    dependenciesWithVerifier.verifyQuiescence = async () => ({
      worker: "receiver",
      run: 42,
      issued: 101,
      evidence: "reboot confirmed",
    });
    assert.deepEqual(await stopActiveRuns(dependenciesWithVerifier, recover), pending);
    dependenciesWithVerifier.verifyQuiescence = async () => ({
      worker: "receiver",
      run: 41,
      issued: 101,
      evidence: "reboot confirmed",
    });
    assert.deepEqual(await stopActiveRuns(dependenciesWithVerifier, recover), { stopped: [item.id], paused: [] });
    assert.equal(
      JSON.parse(readFileSync(`${fence}.resume-unproven-${attempt}`, "utf8")).quiescence.evidence,
      "reboot confirmed",
    );
    assert.equal(readFileSync(fence, "utf8"), marker);
    assert.notEqual(issueResumeChallenge(dir, item.id, reference), challenge);
    writeFileSync(journalPath, journal);
    dependencies.why = async () => [terminal];
    assert.deepEqual(await stopActiveRuns(dependencies), pending, "terminal proof alone does not resolve the journal");
    assert.deepEqual(await stopActiveRuns(dependencies, { ...recover, attempt: "wrong" }), pending);
    assert.deepEqual(await stopActiveRuns(dependencies, recover), { stopped: [item.id], paused: [] });
    const rotated = issueResumeChallenge(dir, item.id, reference);
    assert.ok(rotated);
    assert.notEqual(rotated, challenge);
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [] });
    assert.equal(issueResumeChallenge(dir, item.id, reference), rotated);
    assert.equal(readFileSync(fence, "utf8"), marker);
    assert.equal(readFileSync(`${fence}.resume-unproven-${attempt}`, "utf8"), journal);
    writeFileSync(journalPath, journal);
    dependencies.why = async () => [fact, terminal];
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [item.id], paused: [] });
    assert.notEqual(issueResumeChallenge(dir, item.id, reference), challenge);
    assert.equal(retries, 1, "matching proof settles the journal without resending");
    assert.deepEqual(calls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unresolved ref transaction pauses the controller before cancellation or notification", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-active-"));
  try {
    const fence = stopFencePath(dir, item.id);
    writeFileSync(`${fence}.ref-transaction`, "invalid");
    const { dependencies, calls } = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [item.id] });
    assert.deepEqual(calls, []);
    assert.equal(existsSync(fence), false);
    assert.equal(readFileSync(`${fence}.ref-transaction`, "utf8"), "invalid");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("confirmed ineligibility fences the exact run before cancellation and sends one notice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-active-"));
  try {
    const { dependencies, calls } = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: ["A-13"], paused: [] });
    const marker = join(dir, `${createHash("sha256").update(item.id).digest("hex")}.stopped.json`);
    assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), { id: "A-13", title: "Avatar", run: 41 });
    assert.deepEqual(calls, ["cancel:41", "notice:A-13:Avatar"]);
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: [], paused: [] });
    assert.deepEqual(calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("409 removes only its own pending fence, preserving independent confirmation", async () => {
  for (const confirm of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "issue-stop-rejected-"));
    try {
      const fence = stopFencePath(dir, item.id);
      const attempt = deps(
        dir,
        async () => ({ ...item, status: "COMPLETED" }),
        async () => {
          if (confirm) writeStopFence(dir, { id: item.id, title: item.title, verified: true });
          throw new HubError(409, "stale");
        },
      );
      assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [], paused: [item.id] });
      assert.equal(existsSync(fence), confirm);
      assert.deepEqual(attempt.calls, ["cancel:41"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("409 preserves a pending marker changed during the request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-changed-"));
  try {
    const fence = stopFencePath(dir, item.id);
    const attempt = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        const marker = JSON.parse(readFileSync(fence, "utf8"));
        writeFileSync(fence, JSON.stringify({ ...marker, title: "changed" }));
        throw new HubError(409, "stale");
      },
    );
    assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [], paused: [item.id] });
    assert.equal(JSON.parse(readFileSync(fence, "utf8")).title, "changed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("409 restores a title-only legacy fence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-legacy-409-"));
  try {
    const fence = stopFencePath(dir, item.id);
    const original = '{ "title": "Avatar" }\n';
    writeFileSync(fence, original);
    const attempt = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        throw new HubError(409, "stale");
      },
    );
    assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [], paused: [item.id] });
    assert.equal(readFileSync(fence, "utf8"), original);
    assert.equal(existsSync(`${fence}.cancelled`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a preexisting confirmed fence survives a 409", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-confirmed-"));
  try {
    const fence = writeStopFence(dir, { id: item.id, title: item.title, run: 41, verified: true });
    const before = readFileSync(fence, "utf8");
    const attempt = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        throw new HubError(409, "stale");
      },
    );
    assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [], paused: [item.id] });
    assert.equal(readFileSync(fence, "utf8"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepted cancellation preserves independent confirmation while binding a legacy fence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-legacy-confirmed-"));
  try {
    const fence = stopFencePath(dir, item.id);
    writeFileSync(fence, JSON.stringify({ title: item.title }));
    const attempt = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        writeStopFence(dir, { id: item.id, title: item.title, run: run.id, verified: true });
      },
    );
    assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [item.id], paused: [] });
    assert.deepEqual(JSON.parse(readFileSync(fence, "utf8")), {
      id: item.id,
      title: item.title,
      run: run.id,
      confirmed: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ambiguous transport retains its fence and a second controller cannot cancel", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-pending-"));
  try {
    const attempt = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        throw new Error("offline");
      },
    );
    await assert.rejects(stopActiveRuns(attempt.dependencies), /offline/);
    const fence = stopFencePath(dir, item.id);
    const before = readFileSync(fence, "utf8");
    const second = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(second.dependencies), { stopped: [], paused: [item.id] });
    assert.equal(readFileSync(fence, "utf8"), before);
    assert.deepEqual(second.calls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("existing confirmed and legacy fences admit only one controller through cancellation and notification", async () => {
  for (const legacy of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), "issue-stop-existing-race-"));
    try {
      const fence = stopFencePath(dir, item.id);
      if (legacy) writeFileSync(fence, JSON.stringify({ title: item.title }));
      else writeStopFence(dir, { id: item.id, title: item.title, run: 41, verified: true });
      let entered!: () => void;
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const response = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = deps(
        dir,
        async () => ({ ...item, status: "COMPLETED" }),
        async () => {
          entered();
          await response;
        },
      );
      const pending = stopActiveRuns(first.dependencies);
      await waiting;
      assert.equal(readStopFencePending(fence), false);
      const second = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
      assert.deepEqual(await stopActiveRuns(second.dependencies), { stopped: [], paused: [item.id] });
      assert.deepEqual(second.calls, []);
      release();
      assert.deepEqual(await pending, { stopped: [item.id], paused: [] });
      assert.deepEqual(first.calls, ["cancel:41", "notice:A-13:Avatar"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("controllers cannot overlap notification after cancellation acceptance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-notice-race-"));
  try {
    writeStopFence(dir, { id: item.id, title: item.title, run: 41, verified: true });
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    first.dependencies.notify = async () => {
      entered();
      await response;
    };
    const pending = stopActiveRuns(first.dependencies);
    await waiting;
    const second = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(second.dependencies), { stopped: [], paused: [item.id] });
    assert.deepEqual(second.calls, []);
    release();
    assert.deepEqual(await pending, { stopped: [item.id], paused: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cmux and the controller do not send overlapping stop notices", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-cross-notice-"));
  try {
    const fence = writeStopFence(dir, { id: item.id, title: item.title, run: 41, verified: true });
    const digest = createHash("sha256").update(item.id).digest("hex");
    writeFileSync(
      join(dir, `${digest}.alignment.json`),
      JSON.stringify({ entry: { window: "w", workspace: "ws", surface: "s" } }),
    );
    const cmux = join(dir, "cmux");
    const log = join(dir, "calls");
    writeFileSync(
      cmux,
      `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(log)}, process.argv[2]+'\\n');`,
      { mode: 0o700 },
    );
    const first = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    let notices = 0;
    first.dependencies.notify = async () => {
      assert.throws(() => stopWorkspace(cmux, dir, item.id, item.title), /notification in progress/);
      notices++;
    };
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [item.id], paused: [] });
    assert.equal(notices, 1);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["rename-workspace"]);
    assert.equal(existsSync(`${fence}.notified`), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a controller callback that calls stopWorkspace cannot claim a notice was sent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-nested-notice-"));
  try {
    const fence = writeStopFence(dir, { id: item.id, title: item.title, run: 41, verified: true });
    const digest = createHash("sha256").update(item.id).digest("hex");
    writeFileSync(
      join(dir, `${digest}.alignment.json`),
      JSON.stringify({ entry: { window: "w", workspace: "ws", surface: "s" } }),
    );
    const cmux = join(dir, "cmux");
    writeFileSync(cmux, `#!${process.execPath}\nprocess.exit(0);`, { mode: 0o700 });
    const attempt = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    attempt.dependencies.notify = () => stopWorkspace(cmux, dir, item.id, item.title);
    await assert.rejects(stopActiveRuns(attempt.dependencies), /notification in progress/);
    assert.equal(existsSync(`${fence}.notified`), false);
    const retry = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(retry.dependencies), { stopped: [item.id], paused: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed controller notice releases its reservation for a clean retry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-notice-retry-"));
  try {
    const first = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    first.dependencies.notify = () => {
      throw new Error("notice failed");
    };
    await assert.rejects(stopActiveRuns(first.dependencies), /notice failed/);
    assert.equal(existsSync(`${stopFencePath(dir, item.id)}.notified`), false);
    const retry = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    retry.dependencies.notify = (id, title) => {
      assert.equal(JSON.parse(readFileSync(stopFencePath(dir, id), "utf8")).attempt, undefined);
      retry.calls.push(`notice:${id}:${title}`);
    };
    assert.deepEqual(await stopActiveRuns(retry.dependencies), { stopped: [item.id], paused: [] });
    assert.deepEqual(retry.calls, ["notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a legacy title-only fence retries a failed notice after the cancelled run ends", async () => {
  for (const runs of [[], [{ ...run, state: "cancelled" }]]) {
    const dir = mkdtempSync(join(tmpdir(), "issue-stop-legacy-retry-"));
    try {
      const fence = stopFencePath(dir, item.id);
      writeFileSync(fence, JSON.stringify({ title: item.title }));
      const first = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
      first.dependencies.notify = () => {
        throw new Error("notice failed");
      };
      await assert.rejects(stopActiveRuns(first.dependencies), /notice failed/);
      assert.deepEqual(JSON.parse(readFileSync(fence, "utf8")), { id: item.id, title: item.title, run: run.id });
      assert.match(readFileSync(`${fence}.cancelled`, "utf8"), /^41\n[0-9a-f-]{36}\n$/);
      first.dependencies.state = async () => ({ runs });
      first.dependencies.notify = (id, title) => {
        first.calls.push(`notice:${id}:${title}`);
      };
      assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [item.id], paused: [] });
      assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [], paused: [] });
      assert.deepEqual(first.calls, ["cancel:41", "notice:A-13:Avatar"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("cmux failure during controller contention is retried after the run disappears", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-cmux-first-"));
  try {
    const fence = writeStopFence(dir, { id: item.id, title: item.title, run: 41, verified: true });
    const hash = createHash("sha256").update(item.id).digest("hex");
    writeFileSync(
      join(dir, `${hash}.alignment.json`),
      JSON.stringify({ entry: { window: "w", workspace: "ws", surface: "s" } }),
    );
    const command = join(dir, "cmux");
    const entered = join(dir, "entered");
    const release = join(dir, "release");
    writeFileSync(
      command,
      `#!${process.execPath}\nconst fs=require('node:fs'); if(process.argv[2]==='notify'){fs.writeFileSync(${JSON.stringify(entered)},''); while(!fs.existsSync(${JSON.stringify(release)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10); process.exit(1)}`,
      { mode: 0o700 },
    );
    const module = new URL("../examples/recipes/issue-tracker/cmux.ts", import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {stopWorkspace} from ${JSON.stringify(module)}; try { stopWorkspace(${JSON.stringify(command)}, ${JSON.stringify(dir)}, ${JSON.stringify(item.id)}, ${JSON.stringify(item.title)}); } catch { process.exitCode=1; }`,
      ],
      { stdio: "ignore" },
    );
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    for (let i = 0; i < 500 && !existsSync(entered); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(existsSync(entered), true);
    const first = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [], paused: [item.id] });
    assert.equal(existsSync(`${fence}.reported`), false);
    writeFileSync(release, "");
    assert.equal(await exited, 1);
    first.dependencies.state = async () => ({ runs: [] });
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [item.id], paused: [] });
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [], paused: [] });
    assert.deepEqual(first.calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("notification lock opening failure releases reservation for terminal retry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-lock-failure-"));
  try {
    const lock = join(dir, `${createHash("sha256").update(`stop-notification:${item.id}`).digest("hex")}.lock.db`);
    mkdirSync(lock);
    const first = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    await assert.rejects(stopActiveRuns(first.dependencies));
    const fence = stopFencePath(dir, item.id);
    assert.equal(existsSync(`${fence}.cancelled`), true);
    assert.equal(existsSync(`${fence}.reported`), false);
    assert.equal(JSON.parse(readFileSync(fence, "utf8")).attempt, undefined);
    rmSync(lock, { recursive: true });
    first.dependencies.state = async () => ({ runs: [{ ...run, state: "cancelled" }] });
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [item.id], paused: [] });
    assert.deepEqual(first.calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("accepted cancellation survives actual stop fence contention and terminal retry", async () => {
  for (const runs of [[], [{ ...run, state: "cancelled" }]]) {
    const dir = mkdtempSync(join(tmpdir(), "issue-stop-busy-"));
    let unlock: (() => void) | undefined;
    try {
      const fence = stopFencePath(dir, item.id);
      writeFileSync(fence, '{ "title": "Avatar" }\n');
      const first = deps(
        dir,
        async () => ({ ...item, status: "COMPLETED" }),
        async () => {
          unlock = lockWorkspace(dir, `stop-fence:${item.id}`);
        },
      );
      first.dependencies.notify = () => {
        throw new Error("notice failed");
      };
      await assert.rejects(stopActiveRuns(first.dependencies), /locked|busy/i);
      assert.equal(existsSync(`${fence}.cancelled`), true);
      assert.equal(typeof JSON.parse(readFileSync(fence, "utf8")).attempt, "string");
      unlock?.();
      unlock = undefined;
      first.dependencies.state = async () => ({ runs });
      first.dependencies.notify = (id, title) => {
        first.calls.push(`notice:${id}:${title}`);
      };
      assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [item.id], paused: [] });
      assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [], paused: [] });
      assert.deepEqual(first.calls, ["cancel:41", "notice:A-13:Avatar"]);
    } finally {
      unlock?.();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("a reported cancellation clears its owned attempt after busy finalization", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-reported-busy-"));
  let unlock: (() => void) | undefined;
  try {
    const first = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        unlock = lockWorkspace(dir, `stop-fence:${item.id}`);
      },
    );
    await assert.rejects(stopActiveRuns(first.dependencies), /locked|busy/i);
    const fence = stopFencePath(dir, item.id);
    assert.equal(existsSync(`${fence}.reported`), true);
    unlock?.();
    unlock = undefined;
    first.dependencies.state = async () => ({ runs: [] });
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [], paused: [] });
    assert.equal(JSON.parse(readFileSync(fence, "utf8")).attempt, undefined);
    assert.deepEqual(first.calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    unlock?.();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terminal retry requires matching durable receipt and marker identities", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-retry-proof-"));
  try {
    const fence = stopFencePath(dir, item.id);
    const attempt = deps(dir, async () => null);
    attempt.dependencies.state = async () => ({ runs: [] });
    for (const [marker, receipt] of [
      [{ id: item.id, title: item.title, run: 41 }, null],
      [{ id: item.id, title: item.title, run: 41 }, "42\n"],
      [{ id: "other", title: item.title, run: 41 }, "41\n"],
      [{ title: item.title }, "41\n"],
      [{ id: item.id, title: item.title, run: 41, attempt: "pending" }, "41\n"],
      [{ id: item.id, title: item.title, run: 41, attempt: "pending" }, "41\nother\n"],
      [{ id: item.id, title: item.title, run: 42, attempt: "pending" }, "41\npending\n"],
    ] as const) {
      writeFileSync(fence, JSON.stringify(marker));
      if (receipt === null) rmSync(`${fence}.cancelled`, { force: true });
      else writeFileSync(`${fence}.cancelled`, receipt);
      assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [], paused: [] });
    }
    assert.deepEqual(attempt.calls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a legacy fence survives a rejected cancellation and can be retried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-legacy-409-"));
  try {
    const fence = stopFencePath(dir, item.id);
    const before = JSON.stringify({ title: item.title });
    writeFileSync(fence, before);
    const first = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        throw new HubError(409, "stale");
      },
    );
    assert.deepEqual(await stopActiveRuns(first.dependencies), { stopped: [], paused: [item.id] });
    assert.equal(readFileSync(fence, "utf8"), before);
    const second = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(second.dependencies), { stopped: [item.id], paused: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a concurrent controller pauses while the first cancellation is pending", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-concurrent-"));
  try {
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = deps(
      dir,
      async () => ({ ...item, status: "COMPLETED" }),
      async () => {
        entered();
        await response;
        throw new HubError(409, "stale");
      },
    );
    const pending = stopActiveRuns(first.dependencies);
    await waiting;
    const second = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    assert.deepEqual(await stopActiveRuns(second.dependencies), { stopped: [], paused: [item.id] });
    assert.deepEqual(second.calls, []);
    writeStopFence(dir, { id: item.id, title: item.title, verified: true });
    assert.deepEqual(await stopActiveRuns(second.dependencies), { stopped: [], paused: [item.id] });
    assert.deepEqual(second.calls, []);
    release();
    assert.deepEqual(await pending, { stopped: [], paused: [item.id] });
    assert.equal(existsSync(stopFencePath(dir, item.id)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unknown or still-eligible tracker results never fence or cancel", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-unknown-"));
  try {
    const unknown = deps(dir, async () => null);
    assert.deepEqual(await stopActiveRuns(unknown.dependencies), { stopped: [], paused: ["A-13"] });
    assert.deepEqual(unknown.calls, []);
    for (const detail of [
      { ...item, status: ["IN_PROGRESS"] },
      { ...item, deletedAt: Infinity },
    ]) {
      const malformed = deps(dir, async () => detail);
      assert.deepEqual(await stopActiveRuns(malformed.dependencies), { stopped: [], paused: ["A-13"] });
      assert.deepEqual(malformed.calls, []);
      assert.equal(existsSync(stopFencePath(dir, item.id)), false);
    }
    const eligible = deps(dir, async () => item);
    assert.deepEqual(await stopActiveRuns(eligible.dependencies), { stopped: [], paused: [] });
    assert.deepEqual(eligible.calls, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("incomplete or incoherent ancestry pauses without fencing, cancelling, or notifying", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-ancestry-"));
  try {
    const child: WorkItem = { ...item, rootId: "A-13-root", parentId: null, type: "TASK" };
    const parent: WorkItem = { ...child, id: "A-13-parent", parentId: null, type: "WORKGROUP" };
    for (const detail of [
      async (id: string) => (id === item.id ? child : null),
      async (id: string) => (id === item.id ? { ...child, parentId: parent.id } : id === parent.id ? parent : null),
      async () => ({ ...item, type: "TASK" as const }),
      async () => ({ ...item, type: "WORKGROUP" as const }),
    ]) {
      const unknown = deps(dir, detail);
      assert.deepEqual(await stopActiveRuns(unknown.dependencies), { stopped: [], paused: ["A-13"] });
      assert.deepEqual(unknown.calls, []);
      assert.equal(existsSync(join(dir, `${createHash("sha256").update("A-13").digest("hex")}.stopped.json`)), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an authenticated root category change remains confirmed ineligibility", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-root-category-"));
  try {
    const changedCategory = { ...item, categoryId: "different-category" };
    const { dependencies, calls } = deps(dir, async () => changedCategory);
    assert.deepEqual(await stopActiveRuns(dependencies), { stopped: ["A-13"], paused: [] });
    assert.deepEqual(calls, ["cancel:41", "notice:A-13:Avatar"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing or mismatched cancel conditions pause without cancellation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-condition-"));
  try {
    for (const cancelCondition of [
      undefined,
      { issued: 0, events: [78] },
      { issued: 101, events: [79] },
      { issued: 101, events: [78, 79] },
    ]) {
      const attempt = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
      attempt.dependencies.state = async () => ({ runs: [{ ...run, cancelCondition }] });
      assert.deepEqual(await stopActiveRuns(attempt.dependencies), { stopped: [], paused: ["41"] });
      assert.deepEqual(attempt.calls, []);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ambiguous binding and owner API failure cannot stop a different run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-stop-ambiguous-"));
  try {
    const ambiguous = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    ambiguous.dependencies.why = async () => [
      {
        changes: [
          { table: "events", key: "78", row: { ...run.events[0], id: 78 } },
          { table: "run_events", key: "42:78", row: { run_id: 42, event_id: 78 } },
          { table: "runs", key: "41", row: { id: 41 } },
        ],
      },
    ];
    assert.deepEqual(await stopActiveRuns(ambiguous.dependencies), { stopped: [], paused: ["41"] });
    assert.deepEqual(ambiguous.calls, []);
    const failure = deps(dir, async () => ({ ...item, status: "COMPLETED" }));
    failure.dependencies.cancel = async () => {
      throw new Error("offline");
    };
    await assert.rejects(stopActiveRuns(failure.dependencies), /offline/);
    assert.equal(failure.calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
