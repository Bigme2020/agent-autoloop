import { readFileSync } from "node:fs";
import { runCollection } from "./collect.ts";

type Events = Parameters<typeof runCollection>[0];
type Pi = {
  events: Events;
  on(name: "session_start", callback: (event: unknown, context: { shutdown(): void }) => Promise<void>): void;
};
export default function extension(pi: Pi) {
  pi.on("session_start", async (_event, context) => {
    try {
      const input = process.env.AGENT_AUTOLOOP_CONTEXT
        ? JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT, "utf8"))
        : { open: [], answers: [] };
      const titles = new Set(["请恢复工作项读取", "请恢复工作项资料读取"]);
      const answers = input.answers.filter((answer: { title: string }) => titles.has(answer.title));
      if (
        (!answers.length && input.open.some((card: { title: string }) => titles.has(card.title))) ||
        answers.some((answer: { choice: number | null }) => answer.choice !== 0)
      ) {
        console.log("没事可做：等待恢复工作项资料读取");
        return;
      }
      const receipt = await runCollection(pi.events, "issue-tracker.json", "issue-tracker-state.json");
      console.log(`已读取工作项\n\n\`\`\`agent-autoloop\n${JSON.stringify(receipt)}\n\`\`\``);
    } catch {
      console.log(
        `待你处理：请恢复工作项读取\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-read", title: "请恢复工作项读取", text: "暂时无法完整读取工作项，请检查连接和授权，恢复后继续。", options: ["已恢复，继续读取", "本轮先跳过"], recommend: 0, about: "重新完整读取工作项。" }] })}\n\`\`\``,
      );
    } finally {
      context.shutdown();
    }
  });
}
