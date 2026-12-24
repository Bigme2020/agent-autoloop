import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { analysisDirectory } from "./launcher-preflight.ts";
import { trackerFromEvents } from "./adapter.ts";
import { IneligibleItem, inspectWorkItem, receive } from "./receive.ts";

type Events = Parameters<typeof trackerFromEvents>[0];
type Pi = {
  events: Events;
  on(name: "session_start", callback: (event: unknown, context: { shutdown(): void }) => Promise<void>): void;
};
export default function extension(pi: Pi) {
  pi.on("session_start", async (_event, context) => {
    try {
      const configPath = process.env.ISSUE_TRACKER_RECEIVER_CONFIG;
      const contextPath = process.env.AGENT_AUTOLOOP_CONTEXT;
      const output = process.env.ISSUE_TRACKER_RECEIVER_OUTPUT;
      if (!configPath || !contextPath || !output) throw new Error("Missing receiver configuration");
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      if (
        !config ||
        typeof config.repo !== "string" ||
        realpathSync(config.repo) !== realpathSync(process.cwd()) ||
        typeof config.categoryId !== "string" ||
        !config.categoryId ||
        typeof config.memberId !== "string" ||
        !config.memberId ||
        typeof config.classifierModel !== "string" ||
        !config.classifierModel
      )
        throw new Error("Invalid receiver configuration");
      const input = JSON.parse(readFileSync(contextPath, "utf8"));
      const tracker = trackerFromEvents(pi.events);
      const progressPath = process.env.ISSUE_TRACKER_PROGRESS_INPUT;
      if (progressPath) {
        const progress: unknown = JSON.parse(readFileSync(progressPath, "utf8"));
        if (
          !progress ||
          typeof progress !== "object" ||
          !("id" in progress) ||
          typeof progress.id !== "string" ||
          !progress.id ||
          !("key" in progress) ||
          typeof progress.key !== "string" ||
          !progress.key ||
          !("content" in progress) ||
          typeof progress.content !== "string" ||
          !progress.content
        )
          throw new Error("Invalid progress request");
        await tracker.publishActivity(progress.id, progress.key, progress.content);
        writeFileSync(output, JSON.stringify({ acknowledged: true }), { mode: 0o600 });
      } else {
        try {
          const result =
            config.analysisCwd === undefined
              ? await receive(input, config, tracker, undefined, process.env.ISSUE_TRACKER_EXISTING_WORKTREE === "1")
              : { path: analysisDirectory(config.analysisCwd), ...(await inspectWorkItem(input, config, tracker)) };
          writeFileSync(output, JSON.stringify(result), { mode: 0o600 });
        } catch (error) {
          if (!(error instanceof IneligibleItem)) {
            // RPC can exit successfully after a session_start exception. Never forward raw tracker errors.
            const reason = error instanceof Error ? error.message : "";
            const code =
              reason === "pi-mcp-adapter is unavailable"
                ? "adapter"
                : reason === "Tracker tree changed"
                  ? "changed"
                  : reason === "Work item requirements unavailable"
                    ? "requirements"
                    : "inspection";
            writeFileSync(`${output}.failure`, code, { mode: 0o600 });
            throw error;
          }
          writeFileSync(output, JSON.stringify({ ineligible: true, item: error.item }), { mode: 0o600 });
        }
      }
    } finally {
      context.shutdown();
    }
  });
}
