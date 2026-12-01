import { readFileSync, writeFileSync } from "node:fs";
import { runCollection } from "./collect.ts";

type Events = Parameters<typeof runCollection>[0];
type Pi = {
  events: Events;
  on(name: "session_start", callback: (event: unknown, context: { shutdown(): void }) => Promise<void>): void;
};
export default function extension(pi: Pi) {
  const output = (text: string) => {
    const path = process.env.ISSUE_TRACKER_RECEIPT_FILE;
    if (!path) throw new Error("Missing issue tracker receipt path");
    writeFileSync(path, text, { mode: 0o600 });
  };
  pi.on("session_start", async (_event, context) => {
    try {
      const input = process.env.AGENT_AUTOLOOP_CONTEXT
        ? JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT, "utf8"))
        : { open: [], answers: [] };
      const waiting = (title: string) => {
        const answer = input.answers.filter((entry: { title: string }) => entry.title === title).at(-1);
        return answer ? answer.choice !== 0 : input.open.some((card: { title: string }) => card.title === title);
      };
      if (waiting("请恢复工作项读取")) {
        output("没事可做：等待恢复工作项读取\n");
        return;
      }
      const skipBlocked = waiting("请恢复工作项资料读取");
      const receipt = await runCollection(
        pi.events,
        "issue-tracker.json",
        "issue-tracker-state.json",
        undefined,
        skipBlocked,
      );
      if (skipBlocked) delete receipt.ask;
      output(`已读取工作项\n\n\`\`\`agent-autoloop\n${JSON.stringify(receipt)}\n\`\`\`\n`);
    } catch {
      output(
        `待你处理：请恢复工作项读取\n\n\`\`\`agent-autoloop\n${JSON.stringify({ ask: [{ key: "issue-read", title: "请恢复工作项读取", text: "暂时无法完整读取工作项，请检查连接和授权，恢复后继续。", options: ["已恢复，继续读取", "本轮先跳过"], recommend: 0, about: "重新完整读取工作项。" }] })}\n\`\`\`\n`,
      );
    } finally {
      context.shutdown();
    }
  });
}
