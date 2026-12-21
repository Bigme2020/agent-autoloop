import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { assignAvatarMarket } from "../avatar-market/work-assignment.ts";

type DraftWork = Parameters<typeof assignAvatarMarket>[0]["work"][number];
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const label = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= 500 && !/[\r\n\p{C}]/u.test(value);

export function workProjects(input: unknown) {
  if (!object(input)) throw new Error("Invalid work assignment projects");
  const projects = new Map<string, string>();
  for (const [key, value] of Object.entries(input)) {
    if (!label(key) || !object(value) || typeof value.repo !== "string" || !isAbsolute(value.repo))
      throw new Error("Invalid work assignment project");
    projects.set(key, value.repo);
  }
  if (!projects.size) throw new Error("Missing work assignment projects");
  return projects;
}

export function confirmedWorkProject(projects: unknown, plan: unknown) {
  if (
    !object(plan) ||
    !Array.isArray(plan.projects) ||
    plan.projects.length !== 1 ||
    !label(plan.projects[0]) ||
    !Array.isArray(plan.targets) ||
    !Array.isArray(plan.ready) ||
    plan.ready.length === 0
  )
    throw new Error("The confirmed assignment must select one configured development project");
  const project = plan.projects[0];
  const repo = workProjects(projects).get(project);
  if (
    !repo ||
    JSON.stringify(plan.targets) !== JSON.stringify([[project, repo]]) ||
    !plan.ready.every(
      (entry: unknown) =>
        object(entry) &&
        entry.project === project &&
        Array.isArray(entry.dependencies) &&
        entry.dependencies.every((dependency: unknown) => object(dependency) && dependency.ready === true),
    )
  )
    throw new Error("The confirmed project or its prerequisites changed");
  return repo;
}

export function proposeWorkPlan(input: {
  draft: unknown;
  memberId: string;
  evidence: readonly string[];
  projects: ReadonlyMap<string, string>;
  snapshot: string;
  reference: string;
  generation: string | undefined;
  answers: { about?: unknown; title?: unknown; options?: unknown; choice?: unknown; supersededBy?: unknown }[];
}) {
  const work: DraftWork[] = [];
  if (!Array.isArray(input.draft) || input.draft.length === 0 || input.draft.length > 8) return undefined;
  for (const value of input.draft) {
    if (
      !object(value) ||
      !label(value.project) ||
      !input.projects.has(value.project) ||
      !label(value.scope) ||
      !Array.isArray(value.dependencies) ||
      value.dependencies.length > 8
    )
      return undefined;
    const dependencies: DraftWork["dependencies"] = [];
    for (const dependency of value.dependencies) {
      if (
        !object(dependency) ||
        !label(dependency.project) ||
        !label(dependency.missing) ||
        !label(dependency.reason) ||
        !label(dependency.condition)
      )
        return undefined;
      const { project, missing, reason, condition } = dependency;
      dependencies.push({ project, missing, reason, condition, ready: false });
    }
    work.push({ project: value.project, scope: value.scope, dependencies });
  }
  const assignments = input.evidence.map((evidence) => ({
    memberId: input.memberId,
    role: "frontend" as const,
    evidence,
  }));
  const plan = assignAvatarMarket({ memberId: input.memberId, assignments, work });
  if (plan.kind !== "frontend") return undefined;
  const identity = createHash("sha256")
    .update(JSON.stringify([input.snapshot, input.reference, input.generation, assignments, work, [...input.projects]]))
    .digest("hex");
  const question = {
    title: "请核对开工前置条件",
    options: ["卡片所列前置条件均已满足", "保持暂停"],
    about: `${input.reference}\nissue-work-plan:${identity}`,
    key: `issue-work-plan:${identity}`,
  };
  const verified = input.answers.some(
    (answer) =>
      !answer.supersededBy &&
      answer.about === question.about &&
      answer.title === question.title &&
      JSON.stringify(answer.options) === JSON.stringify(question.options) &&
      answer.choice === 0,
  );
  const waitingLines = plan.waiting.flatMap((entry) =>
    entry.dependencies.map(
      (dep) =>
        `${entry.project} · ${entry.scope}：缺少 ${dep.project} 的 ${dep.missing}（${dep.reason}）。续办条件：${dep.condition}`,
    ),
  );
  const evidence = input.evidence.map((entry) => entry.replace(/\s+/g, " ")).join("；");
  if (!plan.ready.length && !verified) {
    return {
      kind: "blocked" as const,
      card: { ...question, text: `前端分工依据：${evidence}\n${waitingLines.join("\n")}` },
    };
  }
  const ready = plan.ready.length
    ? plan.ready
    : plan.waiting.map((entry) => ({
        ...entry,
        dependencies: entry.dependencies.map((dependency) => ({ ...dependency, ready: true })),
      }));
  const waiting = plan.ready.length ? plan.waiting : [];
  const projects = [...new Set(ready.map((entry) => entry.project))];
  return {
    kind: "ready" as const,
    plan: {
      ready,
      waiting,
      projects,
      targets: [...input.projects].filter(([project]) => projects.includes(project)),
      ...(verified ? { prerequisites: identity } : {}),
    },
    scope: `${ready.map((entry) => `${entry.project} · ${entry.scope}`).join("；")}。前端分工依据：${evidence}`,
    followup: waiting.length
      ? waitingLines.join("；")
      : verified
        ? `本人已核对前置条件：${waitingLines.join("；")}`
        : "",
  };
}
