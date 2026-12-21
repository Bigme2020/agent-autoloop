// Failure modes: an owner's identity selects the wrong role, or blocked work is offered as ready.
import assert from "node:assert/strict";
import test from "node:test";
import { assignAvatarMarket, explicitAvatarMarketRoles } from "../examples/recipes/avatar-market/work-assignment.ts";

const facts = {
  memberId: "me",
  assignments: [{ memberId: "me", role: "frontend" as const, evidence: "前端：me" }],
  work: [],
};

test("the frontend policy only applies to an explicit current-item frontend assignment", () => {
  assert.equal(assignAvatarMarket(facts).kind, "frontend");
  assert.equal(
    assignAvatarMarket({ ...facts, assignments: [{ memberId: "me", role: "backend", evidence: "后端：me" }] }).kind,
    "other-role",
  );
  assert.equal(assignAvatarMarket({ ...facts, assignments: [] }).kind, "clarify-role");
  assert.equal(
    assignAvatarMarket({
      ...facts,
      assignments: [...facts.assignments, { memberId: "me", role: "backend", evidence: "后端：me" }],
    }).kind,
    "clarify-role",
  );
});

test("role evidence must explicitly assign responsibility to the current owner", () => {
  assert.deepEqual(explicitAvatarMarketRoles({ title: "前端：核对后端接口", description: "需要后端补 API" }), []);
  assert.deepEqual(explicitAvatarMarketRoles({ title: "前端：me" }, "me"), [
    { role: "frontend", evidence: "前端：me" },
  ]);
  assert.deepEqual(explicitAvatarMarketRoles({ title: "前端：someone-else" }, "me"), []);
  assert.deepEqual(explicitAvatarMarketRoles({ title: "头像购买", description: "负责人分工：前端" }), [
    { role: "frontend", evidence: "负责人分工：前端" },
  ]);
  assert.deepEqual(explicitAvatarMarketRoles({ title: "头像购买", description: "负责人负责：后端" }), [
    { role: "backend", evidence: "负责人负责：后端" },
  ]);
});

test("unverified roles and dependency readiness cannot authorize frontend work", () => {
  const malformedRole = JSON.parse('{"memberId":"me","role":"unknown","evidence":"assigned"}');
  assert.equal(assignAvatarMarket({ ...facts, assignments: [malformedRole] }).kind, "clarify-role");
  const unverifiedDependency = JSON.parse(
    '{"project":"backend","missing":"API","reason":"not verified","condition":"API ready","ready":"yes"}',
  );
  const result = assignAvatarMarket({
    ...facts,
    work: [{ project: "other-frontend", scope: "connect API", dependencies: [unverifiedDependency] }],
  });
  assert.equal(result.kind, "frontend");
  if (result.kind !== "frontend") throw new Error("expected frontend");
  assert.equal(result.ready.length, 0);
  assert.equal(result.waiting.length, 1);
});

test("separates immediately deliverable frontend work from unmet dependencies", () => {
  const result = assignAvatarMarket({
    ...facts,
    work: [
      { project: "other-frontend", scope: "build UI", dependencies: [] },
      {
        project: "other-frontend",
        scope: "connect API",
        dependencies: [
          { project: "backend", missing: "API", reason: "not available", condition: "API is available", ready: false },
        ],
      },
    ],
  });
  assert.equal(result.kind, "frontend");
  if (result.kind !== "frontend") throw new Error("expected frontend");
  assert.deepEqual(
    result.ready.map((entry) => entry.scope),
    ["build UI"],
  );
  assert.deepEqual(
    result.waiting.map((entry) => entry.scope),
    ["connect API"],
  );
  assert.deepEqual(result.projects, ["other-frontend"]);
});
