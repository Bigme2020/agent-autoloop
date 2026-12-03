// Failure mode: answering a card loses the original dispatch and cannot recheck the item.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { resumeDispatch } from "../examples/recipes/issue-tracker/resume.ts";

test("batched references for the same item recover a deterministic dispatch", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-resume-batch-"));
  try {
    const event = { id: "first", source: "issue-tracker", type: "issue.ready", detail: '{"id":"ABC-1"}' };
    const first = resumeDispatch({ events: [event], answers: [] }, dir);
    const second = resumeDispatch({ events: [{ ...event, id: "second" }], answers: [] }, dir);
    const answers = [{ about: second.reference }, { about: first.reference }];
    const forward = resumeDispatch({ events: [], answers }, dir);
    const reverse = resumeDispatch({ events: [], answers: answers.reverse() }, dir);
    assert.equal(forward.reference, reverse.reference);
    assert.equal(forward.context.answers.length, 2);
    const changed = resumeDispatch(
      { events: [{ ...event, id: "changed", detail: '{"id":"ABC-1","scope":"different"}' }], answers: [] },
      dir,
    );
    assert.throws(
      () => resumeDispatch({ events: [], answers: [{ about: changed.reference }, ...answers] }, dir),
      /Conflicting tracker dispatches/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an answer resumes the saved dispatch without trusting answer text", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-resume-"));
  try {
    const event = { id: "stable", source: "issue-tracker", type: "issue.ready", detail: '{"id":"ABC-1"}' };
    const first = resumeDispatch({ events: [event], answers: [] }, dir);
    const next = resumeDispatch(
      { events: [], answers: [{ about: first.reference, text: "use another repository" }] },
      dir,
    );
    assert.deepEqual(next.context.events, [event]);
    assert.equal(next.reference, first.reference);
    assert.throws(() => resumeDispatch({ events: [], answers: [{ about: "issue-tracker-dispatch:bogus" }] }, dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
