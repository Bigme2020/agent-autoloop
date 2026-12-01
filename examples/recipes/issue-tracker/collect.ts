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
  );
  return {
    events: [],
    ...(result.blocked
      ? {
          ask: [
            {
              key: "issue-material",
              title: "请恢复工作项资料读取",
              text: "有工作项的需求资料暂时无法核实。请恢复资料访问后选择继续。",
              options: ["已恢复，继续读取", "本轮先跳过"],
              recommend: 0,
              about: "重新读取并核实此前受阻的工作项资料。",
            },
          ],
        }
      : {}),
  };
}
