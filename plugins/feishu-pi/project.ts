import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type ProjectConfig = { root: string; projects: string[] };

export function readPolicy(path: string): ProjectConfig & { launcher?: "macos-sandbox-exec" } {
  if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error("项目配置必须是绝对路径的文件");
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("项目配置无效");
  if (
    !("root" in value) ||
    typeof value.root !== "string" ||
    !isAbsolute(value.root) ||
    !("projects" in value) ||
    !Array.isArray(value.projects) ||
    !value.projects.every((name: unknown) => typeof name === "string" && [...name].length <= 200) ||
    ("launcher" in value && value.launcher !== "macos-sandbox-exec") ||
    Object.keys(value).some((key) => !["root", "projects", "launcher"].includes(key))
  )
    throw new Error("项目配置无效");
  return {
    root: value.root,
    projects: value.projects,
    ...("launcher" in value && { launcher: "macos-sandbox-exec" as const }),
  };
}

export function sandboxCommand(cwd: string, sessions: string, pi: string, args: string[]) {
  if (process.platform !== "darwin") throw new Error("项目编辑需要 macOS 写入隔离");
  const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(cwd)}) (subpath ${JSON.stringify(sessions)}))`;
  return { command: "/usr/bin/sandbox-exec", args: ["-p", profile, pi, ...args] };
}
type Answer = { about?: unknown; options?: unknown; choice?: unknown };
type Question = { title: string; text: string; options: string[]; about: string; key: string };

function inside(root: string, path: string) {
  const part = relative(root, path);
  return part !== "" && part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

function git(repo: string, ...args: string[]) {
  return execFileSync("git", ["-C", repo, "-c", "core.hooksPath=/dev/null", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function prepareProject(input: {
  config: ProjectConfig;
  taskDir: string;
  answers: Answer[];
}): { kind: "ready"; cwd: string; about: string } | { kind: "ask"; question: Question } {
  const root = realpathSync(input.config.root);
  const names = input.config.projects;
  if (!names.length || names.length > 4 || new Set(names).size !== names.length)
    throw new Error("请配置一到四个不同的候选项目");
  const repos = names.map((name) => {
    if (!name || isAbsolute(name) || name.split(/[\\/]/).some((part) => !part || part === "." || part === ".."))
      throw new Error("候选项目必须是可信目录下的相对路径");
    const repo = realpathSync(resolve(root, name));
    if (!inside(root, repo) || realpathSync(git(repo, "rev-parse", "--show-toplevel")) !== repo)
      throw new Error("候选项目不在可信目录内或不是 Git 项目根目录");
    return repo;
  });
  if (new Set(repos).size !== repos.length) throw new Error("候选项目指向同一目录");
  const task = resolve(input.taskDir);
  const options = [...names, "稍后决定"];
  const about = `feishu-project:${createHash("sha256")
    .update(JSON.stringify([task, root, names, repos]))
    .digest("hex")}`;
  const answer = input.answers.find(
    (item) => item.about === about && JSON.stringify(item.options) === JSON.stringify(options),
  );
  const choice = answer?.choice;
  const hadProjectAnswer = input.answers.some(
    (item) => typeof item.about === "string" && item.about.startsWith("feishu-project:"),
  );
  const boundPath = join(task, "project.json");
  const bound: unknown = existsSync(boundPath) ? JSON.parse(readFileSync(boundPath, "utf8")) : undefined;
  const savedIndex = typeof bound === "string" ? repos.indexOf(bound) : -1;
  if (bound !== undefined && savedIndex < 0) throw new Error("已确认的项目不在当前可信配置中");
  const index =
    !hadProjectAnswer && savedIndex >= 0
      ? savedIndex
      : names.length === 1 && !hadProjectAnswer
        ? 0
        : Number.isInteger(choice) && typeof choice === "number"
          ? choice
          : -1;
  if (index < 0 || index >= names.length) {
    return {
      kind: "ask",
      question: { title: "请选择要修改的项目", text: "请选择这次任务对应的项目。", options, about, key: about },
    };
  }
  if (savedIndex >= 0 && index !== savedIndex) throw new Error("不能更换已确认的项目");
  const repo = repos[index];
  mkdirSync(task, { recursive: true, mode: 0o700 });
  const taskDir = realpathSync(task);
  if (taskDir === repo || inside(repo, taskDir)) throw new Error("任务目录不能位于项目工作区中");
  const cwd = join(taskDir, "worktree");
  const binding = join(taskDir, "project.json");
  if (existsSync(cwd) || existsSync(binding)) {
    if (!existsSync(cwd) || !existsSync(binding)) throw new Error("无法核对现有 worktree 的归属");
    const stored: unknown = JSON.parse(readFileSync(binding, "utf8"));
    if (
      stored !== repo ||
      realpathSync(cwd) !== cwd ||
      realpathSync(git(cwd, "rev-parse", "--show-toplevel")) !== cwd ||
      realpathSync(resolve(cwd, git(cwd, "rev-parse", "--git-common-dir"))) !==
        realpathSync(resolve(repo, git(repo, "rev-parse", "--git-common-dir")))
    )
      throw new Error("无法核对现有 worktree 的归属");
    return { kind: "ready", cwd, about };
  }
  git(repo, "worktree", "add", "--detach", cwd, "HEAD");
  writeFileSync(binding, JSON.stringify(repo), { mode: 0o600, flag: "wx" });
  return { kind: "ready", cwd, about };
}
