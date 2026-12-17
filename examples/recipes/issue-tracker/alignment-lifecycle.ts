import { writeSync } from "node:fs";

type Message = { role: string; stopReason?: string; content?: { type: string; text?: string }[] };
type Context = {
  shutdown(): void;
  abort(): void;
  sessionManager: { getEntries(): { type: string; message?: Message }[] };
};

export default function alignmentLifecycle(pi: {
  on(name: "agent_start" | "agent_settled", handler: (event: { aborted?: boolean }, ctx: Context) => void): void;
  registerCommand(name: string, command: { description: string; handler(args: string, ctx: Context): void }): void;
}) {
  const report = (kind: string, text?: string) => writeSync(4, `${JSON.stringify({ kind, text })}\n`);
  let started = false;
  let interrupted = false;
  let paused = false;
  pi.on("agent_start", () => {
    if (paused) return;
    if (!started) report("started");
    else if (interrupted) report("resumed");
    started = true;
    interrupted = false;
  });
  pi.registerCommand("pause", {
    description: "暂停需求对齐",
    handler(_args, ctx) {
      paused = true;
      report("paused");
      ctx.abort();
      ctx.shutdown();
    },
  });
  pi.on("agent_settled", (event, ctx) => {
    if (paused) return;
    if (event.aborted) {
      interrupted = true;
      report("interrupted");
      return;
    }
    const message = ctx.sessionManager.getEntries().at(-1)?.message;
    if (message?.role !== "assistant" || message.stopReason !== "stop") return;
    const text = message.content
      ?.filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    if (!text?.trim()) return;
    report("completed", text);
    ctx.shutdown();
  });
}
