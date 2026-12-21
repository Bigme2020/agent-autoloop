// Prevent a confirmed assignment from silently adopting changed execution permissions or setup.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { confirmedWorkProject, proposeWorkPlan, workProjects } from "../examples/recipes/issue-tracker/work-plan.ts";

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
