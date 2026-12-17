import { writeSync } from "node:fs";

type Message = { role: string; stopReason?: string; content?: { type: string; text?: string }[] };
type Context = { shutdown(): void; sessionManager: { getEntries(): { type: string; message?: Message }[] } };

export default function alignmentLifecycle(pi: {
  on(name: "agent_settled", handler: (event: { aborted?: boolean }, ctx: Context) => void): void;
}) {
  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted) return;
    const message = ctx.sessionManager.getEntries().at(-1)?.message;
    if (message?.role !== "assistant" || message.stopReason !== "stop") return;
    const text = message.content
      ?.filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    if (!text?.trim()) return;
    writeSync(4, JSON.stringify({ kind: "completed", text }));
    ctx.shutdown();
  });
}
