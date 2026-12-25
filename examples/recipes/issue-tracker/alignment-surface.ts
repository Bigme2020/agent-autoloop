import { spawnSync } from "node:child_process";

type Surface = { window: string; workspace: string; id: string };

export function alignmentSurfaceDisappeared(command: string, surface: Surface): boolean {
  return alignmentSurfaceState(command, surface) === "missing";
}

export function alignmentSurfaceState(command: string, surface: Surface): "present" | "missing" | "unknown" {
  const query = (...args: string[]) => {
    const response = spawnSync(command, ["--json", "--id-format", "uuids", ...args], {
      encoding: "utf8",
      timeout: 5000,
    });
    if (response.status !== 0) throw new Error("cmux unavailable");
    return JSON.parse(response.stdout);
  };
  try {
    const windows = query("list-windows");
    if (!windows.some((window: { id: string }) => window.id === surface.window)) return "unknown";
    const workspaces = query("list-workspaces", "--window", surface.window).workspaces;
    if (!workspaces.every((workspace: { id?: unknown }) => typeof workspace?.id === "string")) return "unknown";
    if (!workspaces.some((workspace: { id: string }) => workspace.id === surface.workspace)) return "missing";
    const panes = query("list-panes", "--window", surface.window, "--workspace", surface.workspace).panes;
    if (
      !panes.length ||
      !panes.every(
        (pane: { surface_ids: unknown }) =>
          Array.isArray(pane.surface_ids) && pane.surface_ids.every((id) => typeof id === "string"),
      )
    )
      return "unknown";
    return panes.some((pane: { surface_ids: string[] }) => pane.surface_ids.includes(surface.id))
      ? "present"
      : "missing";
  } catch {
    return "unknown";
  }
}
