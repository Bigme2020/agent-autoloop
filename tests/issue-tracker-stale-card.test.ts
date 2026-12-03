// Failure modes: an obsolete bound answer reaches tracker verification, changes A or B, or creates an outage recovery card.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { alignmentSession } from "../examples/recipes/issue-tracker/cmux.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
for (const [name, choice, outage, fresh] of [
  ["continue discussion with a closed pane", 1, false, false],
  ["approval during tracker outage", 0, true, false],
  ["current approval during tracker outage", 0, true, true],
] as const) {
  test(`${name} ${fresh ? "keeps outage recovery" : "has no side effects when obsolete"}`, () => {
    const home = mkdtempSync(join(tmpdir(), "stale-card-"));
    try {
      const repo = join(home, "repo");
      mkdirSync(repo);
      assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
      const state = join(repo, ".git", "issue-tracker-workspaces");
      const dispatches = join(state, "dispatches");
      const routes = join(state, "agreement-routes");
      mkdirSync(dispatches, { recursive: true });
      mkdirSync(routes);
      const id = "ABC-1",
        digest = hash(id),
        old = "a".repeat(64),
        current = fresh ? old : "b".repeat(64),
        token = "c".repeat(64);
      const event = {
        id: "event",
        source: "issue-tracker",
        type: "issue.ready",
        detail: JSON.stringify({ id, excluded: [], unassigned: [] }),
      };
      const serialized = JSON.stringify(event),
        reference = `issue-tracker-dispatch:${hash(serialized)}`;
      writeFileSync(join(dispatches, `${hash(serialized)}.json`), serialized);
      const title = "旧确认",
        options = ["确认逻辑开发", "继续讨论"];
      writeFileSync(
        join(routes, `${token}.json`),
        JSON.stringify({
          kind: "agreement",
          reference,
          itemId: id,
          hash: old,
          session: alignmentSession(`development:${id}:${old}`),
          title,
          options,
          baseAgreement: null,
          binding: { mode: "logic", skill: "/ship" },
        }),
      );
      const alignment = join(state, `${digest}.alignment.json`),
        materials = join(state, `${digest}.materials.json`),
        binding = join(state, `${digest}.development-current.json`);
      writeFileSync(join(state, `${digest}.agreement-current.json`), current);
      writeFileSync(
        alignment,
        JSON.stringify({
          path: repo,
          entry: { session: alignmentSession(id), workspace: "w", window: "window", surface: "closed" },
        }),
      );
      writeFileSync(materials, "original materials");
      writeFileSync(binding, "{}");
      const context = join(home, "context.json");
      writeFileSync(
        context,
        JSON.stringify({
          events: [],
          answers: [{ card: 1, about: `${reference}\nissue-route:${token}`, title, options, choice }],
        }),
      );
      const config = join(home, "config.json");
      writeFileSync(
        config,
        JSON.stringify({
          alignmentSkill: "skill",
          alignmentTools: "read",
          mcpConfig: "mcp",
          alignmentMcpConfig: "mcp",
          alignmentSessionDir: home,
          developmentLauncher: "launcher",
        }),
      );
      const calls = join(home, "calls");
      const fake = join(home, "fake");
      writeFileSync(
        fake,
        `#!/bin/sh\nprintf '%s\\n' "$0 $*" >> '${calls}'\n${outage ? "exit 1" : `printf '%s' '${JSON.stringify({ path: repo, item: { id, title: "Item" } })}' > "$ISSUE_TRACKER_RECEIVER_OUTPUT"`}\n`,
        { mode: 0o700 },
      );
      const desktop = join(home, "osascript");
      writeFileSync(desktop, `#!/bin/sh\nprintf desktop >> '${calls}'\n`, { mode: 0o700 });
      const run = spawnSync(
        process.execPath,
        [fileURLToPath(new URL("../examples/recipes/issue-tracker/receive-run.ts", import.meta.url))],
        {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...process.env,
            SHELL: "/bin/sh",
            PATH: `${home}:${process.env.PATH}`,
            AGENT_AUTOLOOP_CONTEXT: context,
            ISSUE_TRACKER_RECEIVER_CONFIG: config,
            ISSUE_TRACKER_ADAPTER_EXTENSION: "/fake",
            ISSUE_TRACKER_PI: fake,
            ISSUE_TRACKER_CMUX: fake,
          },
        },
      );
      assert.equal(
        readFileSync(alignment, "utf8"),
        JSON.stringify({
          path: repo,
          entry: { session: alignmentSession(id), workspace: "w", window: "window", surface: "closed" },
        }),
      );
      assert.equal(readFileSync(materials, "utf8"), "original materials");
      assert.equal(readFileSync(binding, "utf8"), "{}");
      if (fresh) {
        assert.equal(existsSync(calls), true);
        assert.match(run.stdout, /请核对工作项和访问权限/);
      } else {
        assert.equal(existsSync(calls), false, "obsolete answer must not call tracker or cmux");
        assert.doesNotMatch(run.stdout, /请核对工作项和访问权限/);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}
