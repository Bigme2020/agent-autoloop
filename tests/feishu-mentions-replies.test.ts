// Failure mode: a direct reply is dispatched as a new task, or an unrelated message resumes another task.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

const collector = join(import.meta.dirname, "../examples/recipes/feishu-mentions/collect.ts");
test("verified direct replies retain their parent subject after restart, while unrelated mentions stay independent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mentions-reply-"));
  const key = join(dir, "key");
  const fixture = join(dir, "fixture.json");
  const calls = join(dir, "calls");
  writeFileSync(key, "synthetic-key");
  writeFileSync(
    join(dir, "lark-cli"),
    `#!${process.execPath}\nconst fs=require('node:fs');\nconst args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');\nconst f=JSON.parse(fs.readFileSync(${JSON.stringify(fixture)},'utf8'));\nif(args[0]==='auth') console.log(JSON.stringify({identity:'user',userOpenId:'ou_owner'}));\nelse if(args[0]==='api') {const p=JSON.parse(args[args.indexOf('--params')+1]);const id=p.message_ids[0];console.log(JSON.stringify({code:0,msg:'success',data:{items:f.unavailable?.includes(id)?[]:[{message_id:id,parent_id:f.parents[id]||''}]}}));}\nelse console.log(JSON.stringify({identity:'user',data:{messages:f.messages,has_more:false}}));\n`,
    { mode: 0o700 },
  );
  const events: { id: string; subject: string }[] = [];
  const submissions: { id: string; subject: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const event = JSON.parse(body);
      submissions.push(event);
      const duplicate = events.some((e) => e.id === event.id);
      if (!duplicate) events.push(event);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ event: 1, duplicate, routed: ["mentions"] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const config = join(dir, "mentions.json");
    writeFileSync(
      config,
      JSON.stringify({
        owner: "ou_owner",
        chats: ["oc_one"],
        senders: [],
        startAt: "2020-01-01T00:00:00Z",
        hubUrl: `http://127.0.0.1:${address.port}`,
        keyFile: key,
      }),
    );
    const msg = (id: string, extra = {}) => ({
      message_id: id,
      chat_id: "oc_one",
      sender: { id: "ou_sender", sender_type: "user" },
      content: "text",
      msg_type: "text",
      create_time: "2024-01-01T00:00:00Z",
      mentions: [{ id: "ou_owner" }],
      ...extra,
    });
    const run = async (messages: unknown[], parents: Record<string, string>, unavailable: string[] = []) => {
      writeFileSync(fixture, JSON.stringify({ messages, parents, unavailable }));
      const child = spawn(process.execPath, [collector, config], {
        env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      const code = await new Promise((resolve) => child.on("close", resolve));
      assert.equal(code, unavailable.length ? 1 : 0, output);
    };
    await run([msg("om_root")], {});
    await run(
      [
        msg("om_root"),
        msg("om_reply", { thread_id: "omt_thread" }),
        msg("om_reply2", { reply_to: "om_root" }),
        msg("om_other", { thread_id: "omt_thread" }),
        msg("om_unmentioned", { mentions: [] }),
      ],
      { om_reply: "om_root", om_reply2: "om_root", om_other: "om_unknown", om_unmentioned: "om_root" },
    );
    await run(
      [
        msg("om_reply", { thread_id: "omt_thread" }),
        msg("om_reply2", { reply_to: "om_root" }),
        msg("om_other", { thread_id: "omt_thread" }),
        msg("om_later_reply", { thread_id: "omt_thread" }),
        msg("om_later_root"),
      ],
      { om_reply: "om_root", om_reply2: "om_root", om_other: "om_unknown", om_later_reply: "om_later_root" },
    );
    await run([msg("om_unavailable"), msg("om_still_collects")], {}, ["om_unavailable"]);
    assert.deepEqual(
      events.map(({ id, subject }) => ({ id, subject })),
      [
        { id: "om_root", subject: "om_root" },
        { id: "om_reply", subject: "om_root" },
        { id: "om_reply2", subject: "om_root" },
        { id: "om_other", subject: "om_other" },
        { id: "om_later_root", subject: "om_later_root" },
        { id: "om_later_reply", subject: "om_later_root" },
        { id: "om_still_collects", subject: "om_still_collects" },
      ],
    );
    assert.deepEqual(
      submissions.filter((event) => event.id === "om_reply").map((event) => event.subject),
      ["om_root", "om_root"],
    );
    const apiCalls: string[][] = readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(apiCalls.filter((args) => args[0] === "api").every((args) => args[args.indexOf("--as") + 1] === "user"));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
