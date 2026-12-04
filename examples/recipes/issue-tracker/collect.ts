import { readFileSync } from "node:fs";
import { trackerFromEvents } from "./adapter.ts";
import { poll } from "./poll.ts";
import { classifier, documentReader } from "./materials.ts";
import { assessRequirements } from "./requirements.ts";

type Events = Parameters<typeof trackerFromEvents>[0];
export async function runCollection(
  events: Events,
  configPath: string,
  statePath: string,
  dependencies?: Parameters<typeof assessRequirements>[2],
  skipBlocked = false,
) {
  const config: unknown = JSON.parse(readFileSync(configPath, "utf8"));
  if (
    !config ||
    typeof config !== "object" ||
    !("categoryId" in config) ||
    typeof config.categoryId !== "string" ||
    !config.categoryId ||
    !("memberId" in config) ||
    typeof config.memberId !== "string" ||
    !config.memberId ||
    !("classifierModel" in config) ||
    typeof config.classifierModel !== "string" ||
    !config.classifierModel
  )
    throw new Error("Invalid issue tracker configuration");
  const deps = dependencies ?? { read: documentReader(), classify: classifier("pi", config.classifierModel) };
  const result = await poll(
    trackerFromEvents(events),
    { categoryId: config.categoryId, memberId: config.memberId },
    statePath,
    (item, parents) => assessRequirements(item, parents, deps),
    skipBlocked,
  );
  return {
    events: [],
    ...(result.blocked
      ? {
          ask: [
            {
              key: "issue-material",
              title: "请恢复工作项资料读取",
              text: "有工作项资料读不到、待发送工作项发生变化，或旧的已接单范围缺少记录。请按示例说明核对资料、派单记录和旧范围。",
              options: ["已恢复，继续读取", "本轮先跳过"],
              recommend: 0,
              about: "核对受阻资料，以及变化的工作项是否已经派发；只在确认后继续处理。",
            },
          ],
        }
      : {}),
  };
}
