import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { accessSync, constants, lstatSync } from "node:fs";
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

export function executionBinding(value: unknown) {
  if (!object(value) || !label(value.developmentTools)) throw new Error("Missing development configuration");
  if (value.workspaceSetup !== undefined) {
    if (typeof value.workspaceSetup !== "string" || !isAbsolute(value.workspaceSetup))
      throw new Error("Untrusted workspace setup");
    accessSync(value.workspaceSetup, constants.X_OK);
    const setup = lstatSync(value.workspaceSetup);
    if (!setup.isFile() || (setup.uid !== 0 && setup.uid !== process.getuid?.()) || setup.mode & 0o022)
      throw new Error("Untrusted workspace setup");
  }
  return [
    value.workspaceSetup ?? null,
    value.developmentTools,
    value.developmentSkill ?? null,
    value.frontendSkill ?? null,
    value.developmentLauncher ?? null,
    value.developmentSessionDir ?? null,
  ];
}

export function confirmedWorkProjects(projects: unknown, plan: unknown, execution: unknown) {
  const configured = workProjects(projects);
  if (
    !object(plan) ||
    !Array.isArray(plan.projects) ||
    !plan.projects.length ||
    !plan.projects.every(label) ||
    !Array.isArray(plan.ready) ||
    !plan.ready.length ||
    JSON.stringify(plan.execution) !== JSON.stringify(executionBinding(execution))
  )
    throw new Error("Invalid confirmed project or development configuration");
  const readyProjects = new Set<string>();
  for (const entry of plan.ready) {
    if (
      !object(entry) ||
      !label(entry.project) ||
      !configured.has(entry.project) ||
      !Array.isArray(entry.dependencies) ||
      !entry.dependencies.every((dependency: unknown) => object(dependency) && dependency.ready === true)
    )
      throw new Error("The confirmed project or its prerequisites changed");
    readyProjects.add(entry.project);
  }
  const targets = [...configured].filter(([project]) => readyProjects.has(project));
  if (
    JSON.stringify(plan.projects) !== JSON.stringify([...readyProjects]) ||
    JSON.stringify(plan.targets) !== JSON.stringify(targets) ||
    new Set(targets.map(([, repo]) => repo)).size !== targets.length
  )
    throw new Error("The confirmed project mapping changed");
  return new Map(targets);
}

export function workDevelopmentIdentity(itemId: string, project?: string) {
  return project === undefined ? itemId : JSON.stringify([itemId, project]);
}

export function confirmedWorkProject(projects: unknown, plan: unknown, execution: unknown, project?: string) {
  const targets = confirmedWorkProjects(projects, plan, execution);
  if (project !== undefined) {
    const repo = targets.get(project);
    if (!repo) throw new Error("The selected project has no confirmed target");
    return repo;
  }
  if (targets.size !== 1) throw new Error("The confirmed assignment must select one configured development project");
  return [...targets.values()][0];
}

type ApprovedWorkPlan = Extract<NonNullable<ReturnType<typeof proposeWorkPlan>>, { kind: "ready" }>["plan"];

export function projectWorkAgreement<T extends { text: string; workPlan: ApprovedWorkPlan }>(
  agreement: T,
  project: string,
) {
  const { workPlan } = agreement;
  const ready = workPlan.ready.filter((entry) => entry.project === project);
  if (!ready.length) throw new Error("The selected project has no confirmed ready scope");
  const waiting = workPlan.waiting.filter((entry) => entry.project === project);
  const targets = workPlan.targets.filter(([name]) => name === project);
  if (workPlan.projects.length === 1) return agreement;
  const waitingText = waiting.flatMap(({ scope, dependencies }) =>
    dependencies.map(
      ({ project, missing, reason, condition }) =>
        `${scope}：缺少 ${project} 的 ${missing}（${reason}）。续办条件：${condition}`,
    ),
  );
  const pending = workPlan.pending ?? /^待验项[：:]\s*(.+)$/m.exec(agreement.text)?.[1];
  return {
    ...agreement,
    text: [
      `范围：${project} · ${ready.map(({ scope }) => scope).join("；")}`,
      `验收项：${ready.map(({ acceptance }) => acceptance).join("；")}`,
      `待验项：${[pending, ...waitingText].filter(Boolean).join("；") || "无"}`,
      ...agreement.text
        .split("\n")
        .slice(3)
        .filter((line) => /^(产品方案|产品验收|交付内容)：/.test(line)),
    ].join("\n"),
    workPlan: { ...workPlan, ready, waiting, targets, projects: [project] },
  };
}

export function proposeWorkPlan(input: {
  execution: unknown;
  draft: unknown;
  memberId: string;
  evidence: readonly string[];
  projects: ReadonlyMap<string, string>;
  snapshot: string;
  pending?: string;
  reference: string;
  generation: string | undefined;
  answers: { about?: unknown; title?: unknown; options?: unknown; choice?: unknown; supersededBy?: unknown }[];
}) {
  const execution = executionBinding(input.execution);
  const work: (DraftWork & { acceptance?: string })[] = [];
  if (!Array.isArray(input.draft) || input.draft.length === 0 || input.draft.length > 8) return undefined;
  for (const value of input.draft) {
    if (
      !object(value) ||
      !label(value.project) ||
      !input.projects.has(value.project) ||
      !label(value.scope) ||
      (value.acceptance !== undefined && !label(value.acceptance)) ||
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
    work.push({
      project: value.project,
      scope: value.scope,
      dependencies,
      ...(value.acceptance ? { acceptance: value.acceptance } : {}),
    });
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
  if (work.length > 1 && ready.some((entry) => !entry.acceptance)) return undefined;
  const waiting = plan.ready.length ? plan.waiting : [];
  const projects = [...new Set(ready.map((entry) => entry.project))];
  return {
    kind: "ready" as const,
    plan: {
      execution,
      ready,
      waiting,
      pending: input.pending,
      projects,
      targets: [...input.projects].filter(([project]) => projects.includes(project)),
      ...(verified ? { prerequisites: identity } : {}),
    },
    acceptance: ready
      .map((entry) => entry.acceptance)
      .filter(Boolean)
      .join("；"),
    scope: `${ready.map((entry) => `${entry.project} · ${entry.scope}`).join("；")}。前端分工依据：${evidence}`,
    followup: waiting.length
      ? waitingLines.join("；")
      : verified
        ? `本人已核对前置条件：${waitingLines.join("；")}`
        : "",
  };
}
