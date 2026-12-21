type Assignment = { memberId: string; role: "frontend" | "backend"; evidence: string };
type Dependency = { project: string; missing: string; reason: string; condition: string; ready: boolean };
type Work = { project: string; scope: string; acceptance?: string; dependencies: Dependency[] };
type Facts = { memberId: string; assignments: Assignment[]; work: Work[] };

export function explicitAvatarMarketRoles(item: { title: string; description?: string | null }) {
  const assignments: Omit<Assignment, "memberId">[] = [];
  const record = (label: string | undefined, evidence: string) => {
    if (label === "前端" || label === "后端" || label === "后台") {
      assignments.push({ role: label === "前端" ? "frontend" : "backend", evidence });
    }
  };
  record(/^\s*(?:【(前端|后端|后台)】|(前端|后端|后台)\s*[:：])/.exec(item.title)?.slice(1).find(Boolean), item.title);
  for (const line of item.description?.split(/\r?\n/) ?? []) {
    const match = /^\s*(?:分工|角色)\s*[:：]\s*(前端|后端|后台)\s*$/.exec(line);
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
