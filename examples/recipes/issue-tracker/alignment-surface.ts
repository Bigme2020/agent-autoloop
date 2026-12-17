import { spawnSync } from "node:child_process";

export function alignmentSurfaceDisappeared(
  command: string,
  surface: { window: string; workspace: string; id: string },
): boolean {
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
    if (!windows.some((window: { id: string }) => window.id === surface.window)) return false;
    const workspaces = query("list-workspaces", "--window", surface.window).workspaces;
    if (!workspaces.every((workspace: { id?: unknown }) => typeof workspace?.id === "string")) return false;
    if (!workspaces.some((workspace: { id: string }) => workspace.id === surface.workspace)) return true;
    const panes = query("list-panes", "--window", surface.window, "--workspace", surface.workspace).panes;
    return (
      panes.length > 0 &&
      panes.every(
        (pane: { surface_ids: string[] }) => Array.isArray(pane.surface_ids) && !pane.surface_ids.includes(surface.id),
      )
    );
  } catch {
    return false;
  }
}
