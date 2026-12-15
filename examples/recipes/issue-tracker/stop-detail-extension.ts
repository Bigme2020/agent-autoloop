import { writeFileSync } from "node:fs";
import { trackerFromEvents } from "./adapter.ts";

type Pi = {
  events: Parameters<typeof trackerFromEvents>[0];
  on(name: "session_start", callback: (event: unknown, context: { shutdown(): void }) => Promise<void>): void;
};

export default function extension(pi: Pi) {
  pi.on("session_start", async (_event, context) => {
    try {
      const id = process.env.ISSUE_TRACKER_STOP_DETAIL_ID;
      const output = process.env.ISSUE_TRACKER_STOP_DETAIL_OUTPUT;
      if (!id || !output) throw new Error("Missing stop detail request");
      const { data } = await trackerFromEvents(pi.events).detail(id);
      if (data.id !== id) throw new Error("Invalid stop detail identity");
      writeFileSync(output, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    } finally {
      context.shutdown();
    }
  });
}
