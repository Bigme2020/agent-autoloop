// Failure modes: an obsolete answer reaches tracker or cmux, or suppresses a current answer's outage recovery.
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
for (const [name, choice, outage, fresh, mixed, extra] of [
  ["continue discussion with a closed pane", 1, false, false, false, ""],
  ["approval during tracker outage", 0, true, false, false, ""],
  ["adapter unavailable during verification", 0, "adapter", false, true, ""],
  ["missing verification result after approval", 0, "empty", false, true, ""],
  ["current approval during tracker outage", 0, true, true, false, ""],
  ["mixed obsolete and current answers during tracker outage", 1, true, false, true, ""],
  ["obsolete answer with fresh dispatch", 1, true, false, false, "dispatch"],
  ["obsolete answer with unrelated card notification", 1, true, false, false, "card"],
  ["obsolete answer with timer wake-up", 1, true, false, false, "timer"],
] as const) {
  test(`${name} ${fresh || mixed || extra ? "keeps outage recovery" : "has no side effects when obsolete"}`, () => {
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
        detail: JSON.stringify({ id, title: "菜单动画", excluded: [], unassigned: [] }),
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
      const currentToken = "d".repeat(64);
      if (mixed)
        writeFileSync(
          join(routes, `${currentToken}.json`),
          JSON.stringify({
            kind: "agreement",
            reference,
            itemId: id,
            hash: current,
            session: alignmentSession(`development:${id}:${current}`),
            title,
            options,
            baseAgreement: null,
            binding: { mode: "logic", skill: "/ship" },
          }),
        );
      const context = join(home, "context.json");
      writeFileSync(
        context,
        JSON.stringify({
          events: [
            {
              id: "card:1:1",
              source: "issue-tracker",
              sourceName: "issue-tracker",
              type: "card.answered",
              subject: id,
              summary: title,
              detail: "",
              link: "",
              receivedAt: "2026-01-01T00:00:00.000Z",
              hops: 0,
            },
            ...(mixed
              ? [
                  {
                    id: "card:2",
                    source: "issue-tracker",
                    sourceName: "issue-tracker",
                    type: "card.answered",
                    subject: id,
                    summary: title,
                    detail: "",
                    link: "",
                    receivedAt: "2026-01-01T00:00:00.000Z",
                    hops: 0,
                  },
                ]
              : []),
            ...(extra === "dispatch" ? [event] : []),
            ...(extra === "card" ? [{ id: "card:10", source: "issue-tracker", type: "card.answered" }] : []),
            ...(extra === "timer" ? [{ id: "timer:1", source: "issue-tracker", type: "timer.due" }] : []),
          ],
          timers: extra === "timer" ? [{ key: "wake", about: "check", at: "2026-01-01T00:00:00.000Z" }] : [],
          answers: [
            { card: 1, about: `${reference}\nissue-route:${token}`, title, options, choice },
            ...(mixed
              ? [{ card: 2, about: `${reference}\nissue-route:${currentToken}`, title, options, choice: 0 }]
              : []),
          ],
        }),
      );
      const config = join(home, "config.json");
      writeFileSync(
        config,
        JSON.stringify({
          repo,
          categoryId: "test",
          memberId: "me",
          classifierModel: "test",
          alignmentSkill: "skill",
          alignmentTools: "read",
          mcpConfig: "mcp",
          alignmentMcpConfig: "mcp",
          alignmentSessionDir: home,
          interactiveAlignment: false,
          developmentLauncher: "launcher",
        }),
      );
      const calls = join(home, "calls");
      const fake = join(home, "fake");
      writeFileSync(
        fake,
        `#!/bin/sh\nprintf '%s\\n' "$0 $*" >> '${calls}'\n${outage === "empty" ? "exit 0" : outage ? "exit 1" : `printf '%s' '${JSON.stringify({ path: repo, item: { id, title: "Item" } })}' > "$ISSUE_TRACKER_RECEIVER_OUTPUT"`}\n`,
        { mode: 0o700 },
      );
      if (outage === "adapter") {
        const extension = new URL("../examples/recipes/issue-tracker/receive-extension.ts", import.meta.url);
        writeFileSync(
          fake,
          `#!${process.execPath}\nimport install from '${extension.href}';
          import {appendFileSync} from 'node:fs';
          appendFileSync('${calls}', 'verify');
          let start;
          install({events:{emit(){}},on(_, handler){start=handler}});
          await start({}, {shutdown(){}}).catch(()=>{});`,
        );
      }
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
      if (fresh || mixed || extra) {
        assert.equal(existsSync(calls), true);
        const card = JSON.parse(run.stdout.split("```agent-autoloop\n")[1].split("\n")[0]).ask[0];
        if (outage === "empty" || outage === "adapter") {
          assert.match(card.title, /菜单动画/);
          assert.match(card.text, outage === "empty" ? /未返回核对结果/ : /工单连接器未就绪/);
          assert.match(card.text, /确认逻辑开发/);
          assert.doesNotMatch(run.stdout, /权限|打开会话|open-session/);
          assert.deepEqual(card.options, ["重新核对并继续", "稍后再说"]);
        } else assert.match(run.stdout, /请核对工作项和访问权限/);
        if (mixed) {
          const continuationToken = /issue-continuation:([a-f0-9]{64})/.exec(run.stdout)?.[1];
          assert.ok(continuationToken);
          const saved = JSON.parse(readFileSync(join(state, "continuations", `${continuationToken}.json`), "utf8"));
          assert.deepEqual(
            saved.answers.map((answer: { card: number }) => answer.card),
            [2],
          );
          assert.equal(saved.answers[0].about, `${reference}\nissue-route:${currentToken}`);
          const resumed = join(home, "resumed.json");
          writeFileSync(fake, `#!/bin/sh\ncp "$AGENT_AUTOLOOP_CONTEXT" '${resumed}'\nexit 1\n`, { mode: 0o700 });
          writeFileSync(
            context,
            JSON.stringify({
              events: [],
              answers: [
                {
                  card: 3,
                  about: `${reference}\nissue-continuation:${continuationToken}`,
                  title: card.title,
                  options: card.options,
                  choice: 0,
                },
              ],
            }),
          );
          spawnSync(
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
                ISSUE_TRACKER_CMUX: desktop,
              },
            },
          );
          const resumedContext = JSON.parse(readFileSync(resumed, "utf8"));
          assert.deepEqual(resumedContext.answers[0], saved.answers[0]);
          assert.ok(!resumedContext.events.some((event: { id: string }) => event.id === "card:1:1"));
        }
      } else {
        assert.equal(existsSync(calls), false, "obsolete answer must not call tracker or cmux");
        assert.doesNotMatch(run.stdout, /请核对工作项和访问权限/);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}
