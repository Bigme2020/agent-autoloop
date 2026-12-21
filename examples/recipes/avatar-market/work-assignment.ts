type Assignment = { memberId: string; role: "frontend" | "backend"; evidence: string };
type Dependency = { project: string; missing: string; reason: string; condition: string; ready: boolean };
type Work = { project: string; scope: string; acceptance?: string; dependencies: Dependency[] };
type Facts = { memberId: string; assignments: Assignment[]; work: Work[] };

export function explicitAvatarMarketRoles(item: { title: string; description?: string | null }, memberId?: string) {
  const assignments: Omit<Assignment, "memberId">[] = [];
  const record = (label: string | undefined, evidence: string) => {
    if (label === "前端" || label === "后端" || label === "后台") {
      assignments.push({ role: label === "前端" ? "frontend" : "backend", evidence });
    }
  };
  for (const line of [item.title, ...(item.description?.split(/\r?\n/) ?? [])]) {
    const assigned = /^\s*(前端|后端|后台)\s*[:：]\s*(\S+)\s*$/.exec(line);
    if (assigned && memberId && assigned[2] === memberId) record(assigned[1], line.trim());
    const match = /^\s*(?:负责人分工|负责人角色|负责人负责)\s*[:：]\s*(前端|后端|后台)\s*$/.exec(line);
    if (match) record(match[1], line.trim());
  }
  return assignments;
}

export function assignAvatarMarket(facts: Facts) {
  const assignments = facts.assignments.filter((entry) => entry.memberId === facts.memberId && entry.evidence.trim());
  const roles = new Set(assignments.map((entry) => entry.role));
  if (roles.size !== 1 || (!roles.has("frontend") && !roles.has("backend")))
    return { kind: "clarify-role" as const, assignments };
  if (roles.has("backend")) return { kind: "other-role" as const, assignments };
  return {
    kind: "frontend" as const,
    assignments,
    projects: [...new Set(facts.work.map((entry) => entry.project))],
    ready: facts.work.filter((entry) => entry.dependencies.every((dependency) => dependency.ready === true)),
    waiting: facts.work.filter((entry) => entry.dependencies.some((dependency) => dependency.ready !== true)),
  };
}
