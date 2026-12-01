import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { trackerFromEvents } from "./adapter.ts";
import { receive } from "./receive.ts";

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
      const result = await receive(input, config, trackerFromEvents(pi.events));
      writeFileSync(output, JSON.stringify(result), { mode: 0o600 });
    } finally {
      context.shutdown();
    }
  });
}
