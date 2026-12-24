// Prevent changed project targets or execution settings from inheriting an old confirmation, and sibling scope from reaching B.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as assignment from "../examples/recipes/issue-tracker/work-plan.ts";

const { confirmedWorkProject, proposeWorkPlan, workProjects } = assignment;

test("a confirmation binds execution configuration before workspace creation", () => {
  const projects = { frontend: { repo: "/tmp/frontend" } };
  const config = {
    workspaceSetup: process.execPath,
    developmentTools: "read,write,bash",
    developmentSkill: "/tmp/skill",
  };
  const proposal = proposeWorkPlan({
    draft: [{ project: "frontend", scope: "preview", acceptance: "shows preview", dependencies: [] }],
    memberId: "owner",
    evidence: ["frontend"],
    projects: workProjects(projects),
    snapshot: "current",
    reference: "item",
    generation: undefined,
    answers: [],
    execution: config,
  });
  assert.equal(proposal?.kind, "ready");
  if (proposal?.kind !== "ready") return;
  assert.equal(confirmedWorkProject(projects, proposal.plan, config), "/tmp/frontend");
  assert.throws(() => confirmedWorkProject(projects, proposal.plan, { ...config, workspaceSetup: "/tmp/changed" }));
  assert.throws(() => confirmedWorkProject(projects, proposal.plan, { ...config, developmentTools: "read" }));
  assert.throws(() => confirmedWorkProject(projects, proposal.plan, { ...config, developmentSkill: "/tmp/other" }));
  assert.throws(() =>
    proposeWorkPlan({
      draft: [{ project: "frontend", scope: "preview", dependencies: [] }],
      memberId: "owner",
      evidence: ["frontend"],
      projects: workProjects(projects),
      snapshot: "current",
      reference: "item",
      generation: undefined,
      answers: [],
      execution: { ...config, developmentTools: "" },
    }),
  );
});

test("all confirmed targets validate together and B only gets the chosen project's scope and acceptance", () => {
  const projects = { first: { repo: "/tmp/first" }, second: { repo: "/tmp/second" } };
  const execution = { developmentTools: "read,write,bash" };
  const proposal = proposeWorkPlan({
    draft: [
      { project: "first", scope: "previews", acceptance: "shows previews", dependencies: [] },
      { project: "second", scope: "purchase entry", acceptance: "opens purchase", dependencies: [] },
      {
        project: "second",
        scope: "backend integration",
        acceptance: "completed purchase",
        dependencies: [{ project: "backend", missing: "API", reason: "unavailable", condition: "API available" }],
      },
    ],
    memberId: "owner",
    evidence: ["frontend"],
    projects: workProjects(projects),
    snapshot: "current",
    pending: "真机验证",
    reference: "item",
    generation: undefined,
    answers: [],
    execution,
  });
  assert.ok(proposal?.kind === "ready");
  assert.equal(
    typeof assignment.confirmedWorkProjects,
    "function",
    "confirming two projects must yield both bound targets",
  );
  const targets = assignment.confirmedWorkProjects(projects, proposal.plan, execution);
  assert.deepEqual(
    [...targets],
    [
      ["first", "/tmp/first"],
      ["second", "/tmp/second"],
    ],
  );
  assert.throws(() =>
    assignment.confirmedWorkProjects({ ...projects, second: { repo: "/tmp/changed" } }, proposal.plan, execution),
  );
  assert.throws(() =>
    assignment.confirmedWorkProjects(projects, { ...proposal.plan, ready: proposal.plan.ready.slice(0, 1) }, execution),
  );
  const agreement = {
    title: "confirmed",
    text: `范围：${proposal.scope}\n验收项：${proposal.acceptance}\n待验项：真机验证；${proposal.followup}`,
    workPlan: proposal.plan,
  };
  const product = "产品方案：展示头像并支持购买。\n产品验收：可预览和购买。\n交付内容：演示录屏。";
  const scoped = assignment.projectWorkAgreement({ ...agreement, text: `${agreement.text}\n${product}` }, "first");
  assert.ok(scoped.text.endsWith(product));
  assert.doesNotMatch(scoped.text, /purchase|integration/);
  const first = assignment.projectWorkAgreement(agreement, "first");
  const second = assignment.projectWorkAgreement(agreement, "second");
  assert.deepEqual(
    first.workPlan.ready.map(({ scope }) => scope),
    ["previews"],
  );
  assert.deepEqual(first.workPlan.waiting, []);
  assert.match(first.text, /shows previews/);
  assert.match(first.text, /真机验证/);
  assert.doesNotMatch(first.text, /purchase|integration/);
  assert.deepEqual(
    second.workPlan.ready.map(({ scope }) => scope),
    ["purchase entry"],
  );
  assert.deepEqual(
    second.workPlan.waiting.map(({ scope }) => scope),
    ["backend integration"],
  );
  assert.match(second.text, /opens purchase/);
  assert.match(second.text, /真机验证/);
  assert.doesNotMatch(second.text, /previews|completed purchase/);
  assert.equal(agreement.workPlan.ready.length, 2, "the saved agreement still records the entire scope");
});
