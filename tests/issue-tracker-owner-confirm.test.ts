// Failure modes: a queued terminal command confirms before review, or a different run/card is answered.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { setup } from "./helpers.ts";
import { hubClient } from "../protocol/client.ts";

const home = setup("owner-confirm");
const work = join(home, "work");
mkdirSync(work);
const rules = join(home, "rules.json");
writeFileSync(
  rules,
  JSON.stringify({
    sources: { tracker: { name: "Tracker" } },
    agents: { receiver: { name: "Receiver", worker: "receiver", use: "command", command: ["true"] } },
    rules: [{ name: "receive", when: { source: "tracker", types: ["ready"] }, to: "receiver", cwd: work }],
  }),
);
process.env.AGENT_AUTOLOOP_RULES = rules;

test(
  "owner confirmation discards pre-review input and answers only the exact run card",
  { skip: process.platform !== "darwin", timeout: 20_000 },
  async (t) => {
    const runtime = await import("../host/runtime.ts");
    const { serve } = await import("../host/http.ts");
    const key = runtime.addKey("owner", "owner-confirm-test");
    const server = serve(0);
    const privateDir = mkdtempSync(join(process.cwd(), ".owner-confirm-test-"));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      rmSync(privateDir, { recursive: true, force: true });
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    const keyPath = join(privateDir, "key");
    const configPath = join(privateDir, "config.json");
    writeFileSync(keyPath, key, { mode: 0o600 });
    writeFileSync(configPath, JSON.stringify({ hubUrl: url, ownerKeyFile: keyPath }), { mode: 0o600 });
    runtime.ingest("tracker", { id: "1", type: "ready", subject: "ONE" }, Date.now());
    const job = runtime.claimNext("receiver", "owner-confirm", Date.now());
    assert.ok(job);
    const about = "unique owner card";
    runtime.finish(
      job.run,
      job.token,
      {
        outcome: "done",
        summary: "ready",
        ask: [{ title: "Review", text: "Current review", about, options: ["确认逻辑开发", "继续讨论"] }],
      },
      Date.now(),
    );
    const runner = join(privateDir, "runner.mjs");
    const entry = new URL("../examples/recipes/issue-tracker/owner-confirmation.ts", import.meta.url).href;
    writeFileSync(
      runner,
      `import {confirmOwnerCard} from ${JSON.stringify(entry)}; await confirmOwnerCard(${JSON.stringify({ run: job.run, about })}, () => false);`,
    );
    const driver = join(privateDir, "driver.py");
    writeFileSync(
      driver,
      `import os,pty,sys,fcntl,termios,select,time\nm,s=pty.openpty()\npid=os.fork()\nif pid==0:\n os.setsid(); fcntl.ioctl(s,termios.TIOCSCTTY,0); os.dup2(s,0); os.dup2(s,1); os.dup2(s,2); os.close(m); os.close(s); os.execv(sys.argv[1],[sys.argv[1],sys.argv[2]])\nos.close(s); os.write(m,b'/confirm\\n'); buf=b''\nwhile b'\\xe8\\xbe\\x93\\xe5\\x85\\xa5 /confirm' not in buf:\n r,_,_=select.select([m],[],[],10)\n if not r: print(repr(buf),flush=True); sys.exit(3)\n try: buf+=os.read(m,4096)\n except OSError: print(repr(buf),flush=True); sys.exit(4)\ntime.sleep(0.5); print('READY',flush=True); sys.stdin.readline(); os.write(m,b'/confirm\\n')\nwhile True:\n try:\n  data=os.read(m,4096)\n  if not data: break\n except OSError: break\n_,status=os.waitpid(pid,0); sys.exit(os.waitstatus_to_exitcode(status))\n`,
    );
    const child = spawn("/usr/bin/python3", [driver, process.execPath, runner], {
      env: { ...process.env, ISSUE_TRACKER_OWNER_CONFIRM_CONFIG: configPath },
    });
    t.after(() => child.kill("SIGKILL"));
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    for (let i = 0; i < 240 && !output.includes("READY"); i++) await delay(50);
    assert.match(output, /READY/);
    const owner = hubClient(url, key);
    const state = await owner.state();
    const card = state.cards.find((entry: { title: string }) => entry.title === "Review");
    assert.ok(card, "pre-review input must not decide the card");
    child.stdin.write("go\n");
    const [status] = await once(child, "close");
    assert.equal(status, 0);
    const facts = await owner.why(job.run);
    assert.ok(
      facts.some((fact: { changes: { table: string; row: { id?: number; state?: string; choice?: number } }[] }) =>
        fact.changes.some(
          (change) =>
            change.table === "cards" &&
            change.row?.id === card.id &&
            change.row.state === "decided" &&
            change.row.choice === 0,
        ),
      ),
    );
  },
);
