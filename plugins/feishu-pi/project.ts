import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type ProjectConfig = { root: string; projects: string[] };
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
}): { kind: "ready"; cwd: string } | { kind: "ask"; question: Question } {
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
  const index =
    names.length === 1 && !hadProjectAnswer ? 0 : Number.isInteger(choice) && typeof choice === "number" ? choice : -1;
  if (index < 0 || index >= names.length) {
    return {
      kind: "ask",
      question: { title: "请选择要修改的项目", text: "请选择这次任务对应的项目。", options, about, key: about },
    };
  }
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
    return { kind: "ready", cwd };
  }
  git(repo, "worktree", "add", "--detach", cwd, "HEAD");
  writeFileSync(binding, JSON.stringify(repo), { mode: 0o600, flag: "wx" });
  return { kind: "ready", cwd };
}
