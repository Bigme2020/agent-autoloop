import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assignAvatarMarket, explicitAvatarMarketRoles } from "../avatar-market/work-assignment.ts";
import { durableMarker } from "./stop-fence.ts";

const title = "请确认工作项分工";
const options = ["我负责前端", "我负责后端或后台"];

type Item = { id: string; title: string; description?: string | null; ownerId: string | null };
type Answer = { about?: unknown; title?: unknown; options?: unknown; choice?: unknown; supersededBy?: unknown };

export function resolveWorkRole(input: {
  item: Item;
  memberId: string;
  materialSnapshot: string;
  reference: string;
  generation: string | undefined;
  stateDir: string;
  answers: Answer[];
}) {
  const { item, memberId, materialSnapshot, reference, generation, stateDir, answers } = input;
  if (item.ownerId !== memberId) throw new Error("Work assignment owner changed");
  const identity = createHash("sha256")
    .update(JSON.stringify([item.id, memberId, materialSnapshot, reference, generation]))
    .digest("hex");
  const about = `${reference}\nissue-work-role:${identity}`;
  const file = join(stateDir, `role-${identity}.json`);
  const assignments = explicitAvatarMarketRoles(item, memberId).map((entry) => ({ memberId, ...entry }));
  const explicitRole = assignAvatarMarket({ memberId, assignments, work: [] });
  if (explicitRole.kind !== "clarify-role")
    return { kind: explicitRole.kind, evidence: assignments.map((entry) => entry.evidence) };

  const answer = answers.find(
    (answer) =>
      !answer.supersededBy &&
      answer.about === about &&
      answer.title === title &&
      JSON.stringify(answer.options) === JSON.stringify(options) &&
      (answer.choice === 0 || answer.choice === 1),
  );
  if (answer) durableMarker(file, { choice: answer.choice });
  if (existsSync(file)) {
    const record: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (record && typeof record === "object" && "choice" in record && (record.choice === 0 || record.choice === 1))
      return {
        kind: record.choice === 0 ? "frontend" : "other-role",
        evidence: [`本人在中台选择「${options[record.choice]}」`],
      } as const;
    throw new Error("Invalid saved work role");
  }
  const text = [`工单 ${item.id} · ${item.title}`, ...assignments.map((entry) => entry.evidence)].join("\n");
  return {
    kind: "clarify-role" as const,
    card: {
      title,
      text: `${[...text].slice(0, 3800).join("")}\n当前分工缺失或冲突。确认后继续核对工作范围。`,
      options,
      about,
      key: `issue-work-role:${identity}`,
    },
  };
}
