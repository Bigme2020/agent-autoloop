import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function workspaceStateDir(repo: string): string {
  const common = git(repo, "rev-parse", "--git-common-dir");
  return join(isAbsolute(common) ? common : resolve(repo, common), "issue-tracker-workspaces");
}

export function prepareWorkspace(repo: string, itemId: string, title: string, existingOnly = false): string {
  if (!itemId || itemId.length > 512) throw new Error("Invalid tracker item id");
  const common = git(repo, "rev-parse", "--git-common-dir");
  const stateDir = workspaceStateDir(repo);
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const digest = createHash("sha256").update(itemId).digest("hex");
  const statePath = join(stateDir, `${digest}.json`);
  const key =
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(itemId) && !/^id-[a-f0-9]{64}$/.test(itemId) ? itemId : `id-${digest}`;
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "work";
  if (existingOnly && !existsSync(statePath)) throw new Error("Missing saved workspace identity");
  if (!existsSync(statePath)) {
    const temporary = `${statePath}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ id: itemId, key, slug }), { mode: 0o600 });
    renameSync(temporary, statePath);
  }
  const state: unknown = JSON.parse(readFileSync(statePath, "utf8"));
  if (
    !state ||
    typeof state !== "object" ||
    !("id" in state) ||
    state.id !== itemId ||
    !("key" in state) ||
    state.key !== key ||
    !("slug" in state) ||
    typeof state.slug !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(state.slug)
  )
    throw new Error("Invalid saved workspace identity");
  const suffix = `${key}-${state.slug}`;
  const path = join(dirname(resolve(repo)), `${basename(resolve(repo))}-worktree-${suffix}`);
  const branch = `feature/jy/${suffix}`;
  const ownerPath = join(stateDir, `owner-${createHash("sha256").update(suffix).digest("hex")}`);
  if (existingOnly && (!existsSync(ownerPath) || !existsSync(path))) throw new Error("Missing original worktree");
  if (!existsSync(ownerPath) && existsSync(path)) throw new Error("Existing worktree has no recorded identity");
  try {
    if (!existingOnly) writeFileSync(ownerPath, digest, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
  }
  if (readFileSync(ownerPath, "utf8") !== digest) throw new Error("Worktree identity collision");
  if (existsSync(path)) {
    if (
      git(path, "branch", "--show-current") !== branch ||
      realpathSync(resolve(path, git(path, "rev-parse", "--git-common-dir"))) !== realpathSync(resolve(repo, common))
    )
      throw new Error("Existing worktree does not match item");
    return path;
  }
  if (existingOnly) throw new Error("Missing original worktree");
  git(repo, "fetch", "origin", "master");
  git(repo, "worktree", "add", "-b", branch, path, "origin/master");
  return path;
}
