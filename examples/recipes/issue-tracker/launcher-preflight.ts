import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export function analysisDirectory(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error("Invalid analysis directory");
  const path = realpathSync(value);
  if (!statSync(path).isDirectory()) throw new Error("Invalid analysis directory");
  for (let ancestor = path; ; ancestor = dirname(ancestor)) {
    if (existsSync(join(ancestor, ".git"))) throw new Error("Analysis directory must be outside Git checkouts");
    if (dirname(ancestor) === ancestor) break;
  }
  const git = spawnSync("git", ["rev-parse", "--git-dir"], { cwd: path, stdio: "ignore" });
  if (git.error || git.status !== 128) throw new Error("Cannot verify a non-Git analysis directory");
  return path;
}

// The launcher must run this probe with exactly the same credentials and restrictions as the requested phase.
const probe = `const fs = require('node:fs');
const paths = process.argv.slice(1);
const uid = process.getuid?.();
if (!Number.isSafeInteger(uid)) process.exit(2);
const writable = [];
for (const path of paths) {
  try { fs.accessSync(path, fs.constants.W_OK); writable.push(path); }
  catch (error) { if (error.code !== 'EACCES' && error.code !== 'EPERM') process.exit(3); }
}
process.stdout.write(JSON.stringify({uid, writable}));`;

export function protectedWorkspace(cwd: string, stateDir: string): string[] {
  const paths = [stateDir, resolve(cwd, ".git")];
  for (const option of ["--git-dir", "--git-common-dir"]) {
    const git = spawnSync("git", ["rev-parse", option], { cwd, encoding: "utf8" });
    if (git.error || git.status !== 0 || !git.stdout.trim()) throw new Error("Cannot identify Git metadata");
    paths.push(resolve(cwd, git.stdout.trim()));
  }
  return paths;
}

export function preflight(
  launcher: string,
  phase: "alignment" | "development" | "check",
  cwd: string,
  protectedPaths: string[],
) {
  if (!isAbsolute(launcher) || typeof process.getuid !== "function") throw new Error("Untrusted launcher");
  const file = lstatSync(launcher);
  if (
    !file.isFile() ||
    (file.uid !== 0 && file.uid !== process.getuid()) ||
    (file.mode & 0o022) !== 0 ||
    !(file.mode & 0o111)
  )
    throw new Error("Untrusted launcher");
  const result = spawnSync(launcher, ["preflight", phase, process.execPath, "-e", probe, ...protectedPaths], {
    cwd,
    env: { PATH: process.env.PATH, SHELL: "/bin/sh" },
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("Launcher preflight failed");
  const report: unknown = JSON.parse(result.stdout);
  if (
    !report ||
    typeof report !== "object" ||
    !("uid" in report) ||
    typeof report.uid !== "number" ||
    !Number.isSafeInteger(report.uid) ||
    report.uid < 0 ||
    report.uid === process.getuid() ||
    !("writable" in report) ||
    !Array.isArray(report.writable) ||
    report.writable.length !== 0
  )
    throw new Error("Launcher isolation preflight failed");
}
