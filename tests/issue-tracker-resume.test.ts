// Failure mode: answering a card loses the original dispatch and cannot recheck the item.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { resumeDispatch } from "../examples/recipes/issue-tracker/resume.ts";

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
