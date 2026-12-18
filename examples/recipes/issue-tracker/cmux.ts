import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stopFencePending, writeStopFence } from "./stop-fence.ts";
import { lockStopNotification } from "./stop-notification.ts";

type Entry = { workspace: string; surface: string; session: string; window: string };
export function alignmentSession(itemId: string): string {
  const hash = createHash("sha256").update(itemId).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid cmux response");
  return value as Record<string, unknown>;
};
export class WorkspaceCreationPending extends Error {
  readonly path: string;
  readonly marker: string;
  constructor(path: string, marker: string) {
    super("Still awaiting cmux workspace publication");
    this.path = path;
    this.marker = marker;
  }
}

export function alignmentEntry(options: {
  command: string;
  stateDir: string;
  itemId: string;
  title: string;
  cwd: string;
  openCommand: string;
}): Entry {
  const { command, stateDir, itemId, title, cwd, openCommand } = options;
  const execute = (...args: string[]) => {
    const result = spawnSync(command, ["--json", "--id-format", "uuids", ...args], {
      encoding: "utf8",
      timeout: 15000,
    });
    if (result.error || result.status !== 0) throw new Error("cmux unavailable", { cause: result.error });
    return result.stdout;
  };
  const rawCall = (...args: string[]): Record<string, unknown> | Record<string, unknown>[] => {
    const value: unknown = JSON.parse(execute(...args));
    return Array.isArray(value) ? value.map(object) : object(value);
  };
  const call = (...args: string[]) => object(rawCall(...args));
  const ping = () => {
    const result = spawnSync(command, ["ping"], { encoding: "utf8", timeout: 15000 });
    if (result.error && "code" in result.error && result.error.code === "ENOENT") {
      spawnSync("osascript", ["-e", 'display notification "请安装 cmux。" with title "工作项需要处理"'], {
        stdio: "ignore",
      });
      throw new Error("cmux missing");
    }
    if (result.error || result.status !== 0) throw new Error("cmux unavailable");
  };
  try {
    ping();
  } catch (error) {
    if (error instanceof Error && error.message === "cmux missing") throw error;
    const start = spawnSync("open", ["-g", "-a", "cmux"], { encoding: "utf8", timeout: 15000 });
    if (start.error || start.status !== 0) {
      spawnSync("osascript", ["-e", 'display notification "请安装或打开 cmux。" with title "工作项需要处理"'], {
        stdio: "ignore",
      });
      throw new Error("cmux unavailable");
    }
    let ready = false;
    for (let i = 0; i < 25; i++) {
      try {
        ping();
        ready = true;
        break;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
    if (!ready) throw new Error("cmux unavailable");
  }
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const hash = createHash("sha256").update(itemId).digest("hex");
  const session = alignmentSession(itemId);
  const statePath = join(stateDir, `${hash}.cmux.json`);
  const pendingPath = `${statePath}.pending`;
  const pending = existsSync(pendingPath);
  const saved: unknown = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
  const windows = rawCall("list-windows");
  if (!Array.isArray(windows) || !windows.length) throw new Error("Invalid cmux windows");
  const marker = `agent-autoloop:${hash}`;
  const workspacesIn = (window: string) => {
    const list = call("list-workspaces", "--window", window).workspaces;
    if (!Array.isArray(list)) throw new Error("Invalid cmux workspaces");
    return list
      .map(object)
      .flatMap((row) =>
        row.description === marker && typeof row.id === "string" ? [{ workspace: row.id, window }] : [],
      );
  };
  const matches = windows.flatMap((value) => {
    const win = object(value);
    if (typeof win.id !== "string") throw new Error("Invalid cmux window");
    return workspacesIn(win.id);
  });
  if (matches.length > 1) throw new Error("Duplicate cmux workspace identity");
  let workspace = matches[0]?.workspace ?? "";
  let createdWorkspace = false;
  if (!workspace && pending) throw new WorkspaceCreationPending(pendingPath, marker);
  let window =
    matches[0]?.window ?? String(object(windows.find((value: unknown) => object(value).key === true) ?? windows[0]).id);
  if (!workspace) {
    const group = object(
      call(
        "workspace-group",
        "create",
        "--window",
        window,
        "--name",
        "自动",
        "--idempotency-key",
        "agent-autoloop-automatic",
      ).group,
    );
    if (typeof group.id !== "string") throw new Error("Invalid cmux group");
    const label = `${itemId} · ${title}`
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
      .slice(0, 300);
    const quoted = openCommand.replace(/'/g, "'\\''");
    // Reserve the attempt before contacting cmux so a lost acknowledgement cannot cause a second create.
    writeFileSync(pendingPath, "creating", { mode: 0o600, flag: "wx" });
    // Some cmux versions acknowledge creation with a text ref even in JSON mode.
    let createdOutput: string;
    try {
      createdOutput = execute(
        "new-workspace",
        "--name",
        label,
        "--cwd",
        cwd,
        "--description",
        marker,
        "--window",
        window,
        "--group",
        group.id,
        "--focus",
        "false",
        "--command",
        `printf '%s\\n' '${quoted}'`,
      );
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (cause instanceof Error && "code" in cause && (cause.code === "ENOENT" || cause.code === "EACCES")) {
        rmSync(pendingPath);
        throw error;
      }
      throw new WorkspaceCreationPending(pendingPath, marker);
    }
    if (/^OK workspace:\d+\s*$/.test(createdOutput)) {
      writeFileSync(pendingPath, createdOutput, { mode: 0o600 });
      let published = workspacesIn(window);
      for (let i = 0; published.length === 0 && i < 5; i++) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 100);
        published = workspacesIn(window);
      }
      const [created, duplicate] = published;
      if (duplicate) throw new Error("Duplicate cmux workspace identity");
      if (!created) throw new WorkspaceCreationPending(pendingPath, marker);
      workspace = created.workspace;
    } else {
      const created = object(JSON.parse(createdOutput));
      if (typeof created.workspace_id !== "string") throw new Error("Invalid cmux workspace");
      workspace = created.workspace_id;
    }
    createdWorkspace = true;
  }
  const panes = call("list-panes", "--window", window, "--workspace", workspace).panes;
  if (!Array.isArray(panes)) throw new Error("Missing cmux panes");
  const surfaces = panes.flatMap((value: unknown) => {
    const pane = object(value);
    if (typeof pane.id !== "string") throw new Error("Invalid cmux pane");
    const list = call("list-pane-surfaces", "--window", window, "--workspace", workspace, "--pane", pane.id).surfaces;
    if (!Array.isArray(list)) throw new Error("Missing cmux surface");
    return list;
  });
  let selected =
    saved &&
    typeof saved === "object" &&
    "workspace" in saved &&
    saved.workspace === workspace &&
    "surface" in saved &&
    typeof saved.surface === "string"
      ? surfaces.find((row: unknown) => object(row).id === saved.surface)
      : undefined;
  if (!selected && !createdWorkspace) {
    const expected = openCommand.replace(/\s/g, "");
    const matching = surfaces.filter((value: unknown) => {
      const row = object(value);
      if (typeof row.id !== "string") return false;
      try {
        const text = call(
          "read-screen",
          "--window",
          window,
          "--workspace",
          workspace,
          "--surface",
          row.id,
          "--scrollback",
        ).text;
        return typeof text === "string" && text.replace(/\s/g, "").includes(expected);
      } catch {
        return false;
      }
    });
    if (matching.length > 1) throw new Error("Duplicate alignment surface identity");
    selected = matching[0];
  }
  if (!selected && createdWorkspace) selected = surfaces[0];
  let surface: string;
  if (selected) {
    const row = object(selected);
    if (typeof row.id !== "string") throw new Error("Invalid cmux surface");
    surface = row.id;
  } else {
    if (
      surfaces.length &&
      (!saved ||
        typeof saved !== "object" ||
        !("workspace" in saved) ||
        saved.workspace !== workspace ||
        !("surface" in saved))
    )
      throw new Error("Cannot identify alignment surface safely");
    const created = call(
      "new-surface",
      "--window",
      window,
      "--workspace",
      workspace,
      "--type",
      "terminal",
      "--focus",
      "false",
      "--command",
      `printf '%s\\n' '${openCommand.replace(/'/g, "'\\''")}'`,
    );
    if (typeof created.surface_id !== "string") throw new Error("Invalid cmux surface");
    surface = created.surface_id;
  }
  const entry = { workspace, surface, session, window };
  const tmp = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
  renameSync(tmp, statePath);
  rmSync(pendingPath, { force: true });
  call("rename-tab", "--window", window, "--workspace", workspace, "--surface", surface, "A · 需求对齐");
  return entry;
}
export function developmentEntry(
  command: string,
  stateDir: string,
  itemId: string,
  entry: Entry,
  cwd: string,
  session: string,
  openCommand: string,
): Entry {
  const hash = createHash("sha256").update(itemId).digest("hex");
  const path = join(stateDir, `${hash}.development.json`);
  const call = (...args: string[]) => {
    const result = spawnSync(command, ["--json", "--id-format", "uuids", ...args], {
      encoding: "utf8",
      timeout: 15000,
    });
    if (result.error || result.status !== 0) throw new Error("cmux unavailable", { cause: result.error });
    return object(JSON.parse(result.stdout));
  };
  const pendingPath = `${path}.pending`;
  const inventory = (window: string, workspace: string) => {
    const panes = call("list-panes", "--window", window, "--workspace", workspace).panes;
    if (!Array.isArray(panes) || panes.length === 0) throw new Error("Invalid cmux panes");
    const surfaces = panes.flatMap((value: unknown) => {
      const pane = object(value);
      if (typeof pane.id !== "string" || !pane.id) throw new Error("Invalid cmux pane");
      const list = call("list-pane-surfaces", "--window", window, "--workspace", workspace, "--pane", pane.id).surfaces;
      if (!Array.isArray(list)) throw new Error("Missing cmux surface");
      return list.map((value: unknown) => {
        const surface = object(value);
        if (typeof surface.id !== "string" || !surface.id) throw new Error("Invalid cmux surface");
        return { id: surface.id, type: surface.type };
      });
    });
    if (new Set(surfaces.map((surface) => surface.id)).size !== surfaces.length)
      throw new Error("Duplicate cmux surface identity");
    return surfaces;
  };
  const workspaceExists = (workspace: string) => {
    const result = spawnSync(command, ["--json", "--id-format", "uuids", "list-windows"], {
      encoding: "utf8",
      timeout: 15000,
    });
    if (result.error || result.status !== 0) throw new Error("cmux unavailable");
    const windows: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(windows) || !windows.length) throw new Error("Invalid cmux windows");
    let exists = false;
    for (const value of windows) {
      const window = object(value);
      if (typeof window.id !== "string") throw new Error("Invalid cmux window");
      const workspaces = call("list-workspaces", "--window", window.id).workspaces;
      if (!Array.isArray(workspaces)) throw new Error("Invalid cmux workspaces");
      for (const value of workspaces) {
        const row = object(value);
        if (typeof row.id !== "string" || !row.id) throw new Error("Invalid cmux workspace");
        if (row.id === workspace) exists = true;
      }
    }
    return exists;
  };
  let absentSavedWorkspace = false;
  if (existsSync(path)) {
    const saved = object(JSON.parse(readFileSync(path, "utf8")));
    if (
      saved.session !== session ||
      typeof saved.window !== "string" ||
      !saved.window ||
      typeof saved.workspace !== "string" ||
      !saved.workspace ||
      typeof saved.surface !== "string" ||
      !saved.surface
    )
      throw new Error("Invalid development entry");
    const exists =
      (saved.window === entry.window && saved.workspace === entry.workspace) || workspaceExists(saved.workspace);
    absentSavedWorkspace = !exists;
    if (exists && inventory(saved.window, saved.workspace).some((surface) => surface.id === saved.surface)) {
      if (saved.window !== entry.window || saved.workspace !== entry.workspace || saved.openCommand !== openCommand)
        throw new Error("Cannot identify development surface safely");
      if (existsSync(pendingPath)) {
        let pending: Record<string, unknown>;
        try {
          pending = object(JSON.parse(readFileSync(pendingPath, "utf8")));
        } catch {
          throw new Error(`Development surface creation pending: ${pendingPath}`);
        }
        if (
          pending.surface !== saved.surface ||
          pending.session !== session ||
          pending.workspace !== saved.workspace ||
          pending.window !== saved.window ||
          pending.openCommand !== openCommand
        )
          throw new Error(`Development surface creation pending: ${pendingPath}`);
        rmSync(pendingPath);
      }
      return { window: saved.window, workspace: saved.workspace, surface: saved.surface, session };
    }
  }
  if (existsSync(pendingPath)) {
    if (absentSavedWorkspace && readFileSync(pendingPath, "utf8") === "creating") rmSync(pendingPath);
  }
  if (existsSync(pendingPath)) {
    try {
      const pending = object(JSON.parse(readFileSync(pendingPath, "utf8")));
      if (
        typeof pending.workspace === "string" &&
        pending.workspace !== entry.workspace &&
        pending.session === session &&
        !workspaceExists(pending.workspace)
      )
        rmSync(pendingPath);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  let surface: string;
  if (existsSync(pendingPath)) {
    let pending: Record<string, unknown>;
    try {
      pending = object(JSON.parse(readFileSync(pendingPath, "utf8")));
    } catch {
      throw new Error(`Development surface creation pending: ${pendingPath}`);
    }
    if (
      pending.window !== entry.window ||
      pending.workspace !== entry.workspace ||
      pending.session !== session ||
      pending.openCommand !== openCommand ||
      typeof pending.marker !== "string" ||
      !Array.isArray(pending.before) ||
      !pending.before.every((value: unknown) => typeof value === "string")
    )
      throw new Error(`Development surface creation pending: ${pendingPath}`);
    if (typeof pending.surface === "string") surface = pending.surface;
    else {
      const candidates = inventory(entry.window, entry.workspace).filter(
        (surface) => !(pending.before as string[]).includes(surface.id) && surface.type !== "browser",
      );
      const matches = candidates.filter(({ id }) => {
        try {
          const text = call(
            "read-screen",
            "--window",
            entry.window,
            "--workspace",
            entry.workspace,
            "--surface",
            id,
            "--scrollback",
          ).text;
          if (typeof text !== "string") throw new Error("Invalid cmux screen");
          return text.split(/\r?\n/).some((line) => line.trim() === pending.marker);
        } catch {
          throw new Error(`Development surface creation pending: ${pendingPath}`);
        }
      });
      if (matches.length !== 1) throw new Error(`Development surface creation pending: ${pendingPath}`);
      surface = matches[0].id;
    }
  } else {
    const before = inventory(entry.window, entry.workspace).map((surface) => surface.id);
    const pending = {
      window: entry.window,
      workspace: entry.workspace,
      session,
      openCommand,
      before,
      marker: `agent-autoloop:${randomUUID()}`,
    };
    writeFileSync(pendingPath, JSON.stringify(pending), { mode: 0o600, flag: "wx" });
    let created: Record<string, unknown>;
    try {
      created = call(
        "new-surface",
        "--window",
        entry.window,
        "--workspace",
        entry.workspace,
        "--type",
        "terminal",
        "--focus",
        "false",
        "--cwd",
        cwd,
        "--command",
        `printf '%s\\n%s\\n' '${pending.marker}' '${openCommand.replace(/'/g, "'\\''")}'`,
      );
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (cause instanceof Error && "code" in cause && (cause.code === "ENOENT" || cause.code === "EACCES"))
        rmSync(pendingPath);
      throw error;
    }
    if (typeof created.surface_id !== "string") throw new Error("Invalid cmux surface");
    surface = created.surface_id;
    writeFileSync(pendingPath, JSON.stringify({ ...pending, surface }), { mode: 0o600 });
  }
  call("rename-tab", "--window", entry.window, "--workspace", entry.workspace, "--surface", surface, "B · 开发");
  const result = { workspace: entry.workspace, window: entry.window, surface, session, openCommand };
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(result), { mode: 0o600 });
  renameSync(temporary, path);
  rmSync(pendingPath);
  return result;
}

export function stopWorkspace(
  command: string,
  stateDir: string,
  itemId: string,
  title: string,
  verified = false,
): void {
  const stopped = writeStopFence(stateDir, { id: itemId, title, ...(verified ? { verified: true as const } : {}) });
  if (stopFencePending(JSON.parse(readFileSync(stopped, "utf8")))) return;
  const entry = renameStoppedWorkspace(command, stateDir, itemId, title);
  if (!entry) return;
  const unlock = lockStopNotification(stateDir, itemId);
  if (!unlock) throw new Error("Stop notification in progress");
  try {
    const notified = `${stopped}.notified`;
    if (!existsSync(notified)) {
      const notification = spawnSync(
        command,
        [
          "notify",
          "--window",
          entry.window,
          "--workspace",
          entry.workspace,
          "--surface",
          entry.surface,
          "--title",
          "工作项已停止",
          "--body",
          "资格已变化，已有改动和会话已保留。",
        ],
        { stdio: "ignore", timeout: 15000 },
      );
      if (notification.error || notification.status !== 0) throw new Error("cmux notification failed");
      writeFileSync(notified, "done\n", { mode: 0o600, flag: "wx" });
    }
  } finally {
    unlock();
  }
}

export function renameStoppedWorkspace(command: string, stateDir: string, itemId: string, title: string) {
  const hash = createHash("sha256").update(itemId).digest("hex");
  const sessionPath = join(stateDir, `${hash}.alignment.json`);
  if (!existsSync(sessionPath)) return;
  const entry = JSON.parse(readFileSync(sessionPath, "utf8")).entry;
  if (
    !entry ||
    typeof entry.window !== "string" ||
    typeof entry.workspace !== "string" ||
    typeof entry.surface !== "string"
  )
    throw new Error("Invalid alignment entry");
  const suffix = " · 已停止";
  const label =
    `${itemId} · ${title}`
      .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
      .slice(0, 300 - suffix.length) + suffix;
  const renamed = spawnSync(
    command,
    ["rename-workspace", "--window", entry.window, "--workspace", entry.workspace, label],
    { stdio: "ignore", timeout: 15000 },
  );
  if (renamed.error || renamed.status !== 0) throw new Error("cmux workspace update failed");
  return { window: entry.window, workspace: entry.workspace, surface: entry.surface };
}

export function completeWorkspace(command: string, entry: Entry, title: string): void {
  const label = `${title} · 已完成`
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
    .slice(0, 300);
  const result = spawnSync(
    command,
    ["rename-workspace", "--window", entry.window, "--workspace", entry.workspace, label],
    {
      stdio: "ignore",
      timeout: 15000,
    },
  );
  if (result.error || result.status !== 0) throw new Error("cmux workspace update failed");
  spawnSync(
    "osascript",
    [
      "-e",
      'on run argv\ndisplay notification (item 1 of argv) with title "工作项进展"\nend run',
      "--",
      `${title}：本地提交完成`,
    ],
    { stdio: "ignore" },
  );
}

export function notifyAlignment(command: string, entry: Entry, development = false): void {
  const result = spawnSync(
    command,
    [
      "notify",
      "--window",
      entry.window,
      "--workspace",
      entry.workspace,
      "--surface",
      entry.surface,
      "--title",
      development ? "开发需要你处理" : "工作项需要你确认",
      "--body",
      development ? "打开开发标签页查看。" : "打开需求对齐标签页查看。",
    ],
    { stdio: "ignore", timeout: 15000 },
  );
  if (result.error || result.status !== 0) throw new Error("cmux notification failed");
}
