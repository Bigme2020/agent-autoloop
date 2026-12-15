import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";

export async function prepareRefTransaction(input: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  ref: string;
  expected: string;
  next?: string;
  reflogMessage?: string;
}): Promise<{ commit: () => Promise<void>; abort: () => Promise<void> }> {
  if (
    !/^refs\/[^\s\x00-\x1f]+$/.test(input.ref) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.expected) ||
    (input.next !== undefined && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.next))
  )
    throw new Error("Invalid ref transaction");
  const child = spawn(
    "git",
    [
      "-c",
      "core.fsync=objects,reference,index",
      "-c",
      "core.fsyncMethod=fsync",
      "update-ref",
      "--stdin",
      "--no-deref",
      "--create-reflog",
      ...(input.reflogMessage === undefined ? [] : ["-m", input.reflogMessage]),
    ],
    { cwd: input.cwd, env: input.env, stdio: ["pipe", "pipe", "pipe"] },
  );
  child.stdin.on("error", () => {});
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exited = once(child, "exit").then(([code]) => code);
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  const finish = async () => {
    try {
      return await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  const expect = async (line: string) => {
    const result = await lines.next();
    if (result.done || result.value !== line) throw new Error("Task ref changed");
  };
  try {
    child.stdin.write(
      `start\n${input.next === undefined ? `verify ${input.ref} ${input.expected}` : `update ${input.ref} ${input.next} ${input.expected}`}\nprepare\n`,
    );
    await expect("start: ok");
    await expect("prepare: ok");
  } catch (error) {
    child.stdin.end();
    await finish().catch(() => {});
    throw error;
  }
  let closed = false;
  const close = async (commit: boolean) => {
    if (closed) throw new Error("Ref transaction already closed");
    closed = true;
    child.stdin.end(commit ? "commit\n" : undefined);
    try {
      if (commit) await expect("commit: ok");
      const code = await finish();
      if (commit && code !== 0) throw new Error("Task ref changed");
    } catch (error) {
      child.kill("SIGKILL");
      await finish().catch(() => {});
      throw error;
    }
  };
  return { commit: () => close(true), abort: () => close(false) };
}
