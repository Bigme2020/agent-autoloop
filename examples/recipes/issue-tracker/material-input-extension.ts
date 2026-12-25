import { fstatSync, readFileSync } from "node:fs";

export const materialEvent = "issue-tracker:material";
export const materialInputInstruction =
  "本轮资料由启动器以只读方式传入。直接用 read 工具读取指定的 /dev/fd 路径。该工具已支持这些路径，请先调用它核实，不要改用 shell 或要求提供普通文件路径。";

type ReadResult = { toolName: string; input: Record<string, unknown>; isError: boolean };
type Patch = { content: [{ type: "text"; text: string }]; isError: false };

export default function materialInputExtension(pi: {
  events: { on(name: string, handler: (text: string) => void): void };
  on(name: "tool_result", handler: (event: ReadResult) => Patch | undefined): void;
}) {
  const materials = new Map<number, string>();
  let replacement: string | undefined;
  if (process.env.AGENT_AUTOLOOP_NATIVE === "1") {
    pi.events.on(materialEvent, (text) => {
      replacement = text;
    });
  }
  pi.on("tool_result", ({ toolName, input, isError }) => {
    if (toolName !== "read") return;
    // The inherited descriptor still points at the first round even when the read succeeds.
    if (input.path === "/dev/fd/3" && replacement !== undefined) {
      return { content: [{ type: "text", text: replacement }], isError: false };
    }
    if (!isError) return;
    const fd = input.path === "/dev/fd/3" ? 3 : input.path === "/dev/fd/4" ? 4 : undefined;
    if (fd === undefined) return;
    try {
      if (!materials.has(fd)) {
        // The inherited file is readable even when macOS refuses to reopen /dev/fd under the restricted UID.
        if (!fstatSync(fd).isFile()) return;
        materials.set(fd, readFileSync(fd, "utf8"));
      }
    } catch {
      return;
    }
    const text = materials.get(fd);
    if (text !== undefined) return { content: [{ type: "text", text }], isError: false };
  });
}
