// Failure modes: a queued terminal command confirms before review, /redo accepts stale evidence or ordinary words, a different run/card is answered, or TLS settings or redirects expose owner credentials.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { once } from "node:events";
import { after, test } from "node:test";
import { createServer, request } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { setup } from "./helpers.ts";
import { screenshotReaderFixture } from "./screenshot-reader-fixture.ts";
import { hubClient } from "../protocol/client.ts";

const screenshotReader = screenshotReaderFixture();
after(screenshotReader.cleanup);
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

for (const scenario of ["http", "unsafe-tls", "untrusted", "redirect"])
  test(`owner credentials are protected from ${scenario}`, { timeout: 10_000 }, async (t) => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests++;
      response.writeHead(500).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const dir = mkdtempSync(join(process.cwd(), ".owner-confirm-test-"));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const cert = join(dir, "cert.pem");
    const certKey = join(dir, "cert-key.pem");
    assert.equal(
      spawnSync(
        "/usr/bin/openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          certKey,
          "-out",
          cert,
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
        ],
        { stdio: "ignore" },
      ).status,
      0,
    );
    let httpsRequests = 0;
    const secure = createHttpsServer({ key: readFileSync(certKey), cert: readFileSync(cert) }, (_request, response) => {
      httpsRequests++;
      response.writeHead(302, { location: `http://127.0.0.1:${address.port}/redirected` }).end();
    });
    secure.listen(0, "127.0.0.1");
    await once(secure, "listening");
    t.after(() => {
      secure.closeAllConnections();
      secure.close();
    });
    const secureAddress = secure.address();
    assert.ok(secureAddress && typeof secureAddress !== "string");
    const keyPath = join(dir, "key");
    const configPath = join(dir, "config.json");
    writeFileSync(keyPath, "synthetic-test-key", { mode: 0o600 });
    writeFileSync(
      configPath,
      JSON.stringify({
        hubUrl: scenario === "http" ? `http://127.0.0.1:${address.port}` : `https://127.0.0.1:${secureAddress.port}`,
        ownerKeyFile: keyPath,
      }),
      {
        mode: 0o600,
      },
    );
    const entry = new URL("../examples/recipes/issue-tracker/owner-confirmation.ts", import.meta.url).href;
    const runner = join(dir, "runner.mjs");
    writeFileSync(
      runner,
      `import {confirmOwnerCard} from ${JSON.stringify(entry)}; await confirmOwnerCard({run:1,about:"test"},()=>false).catch(()=>{});`,
    );
    const driver = join(dir, "driver.py");
    writeFileSync(
      driver,
      `import os,pty,sys,fcntl,termios\nm,s=pty.openpty()\npid=os.fork()\nif pid==0:\n os.setsid(); fcntl.ioctl(s,termios.TIOCSCTTY,0); os.dup2(s,0); os.dup2(s,1); os.dup2(s,2); os.close(m); os.close(s); os.execv(sys.argv[1],[sys.argv[1],sys.argv[2]])\nos.close(s)\nwhile True:\n try:\n  if not os.read(m,4096): break\n except OSError: break\n_,status=os.waitpid(pid,0); sys.exit(os.waitstatus_to_exitcode(status))\n`,
    );
    const child = spawn("/usr/bin/python3", [driver, process.execPath, runner], {
      env: {
        ...process.env,
        ISSUE_TRACKER_OWNER_CONFIRM_CONFIG: configPath,
        NODE_TLS_REJECT_UNAUTHORIZED: scenario === "unsafe-tls" ? "0" : "1",
        NODE_EXTRA_CA_CERTS: scenario === "redirect" ? cert : "",
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    t.after(() => child.kill("SIGKILL"));
    await once(child, "close");
    assert.equal(requests, 0);
    assert.equal(httpsRequests, scenario === "redirect" ? 1 : 0);
  });

for (const scenario of [
  "answer",
  "realign",
  "stop",
  "long",
  "full",
  "changed",
  "screenshot",
  "screenshot-match",
  "screenshot-final-generation",
  "screenshot-design-changed",
  "screenshot-verifier-failed",
  "screenshot-verifier-stop",
  "screenshot-verifier-replaced",
  "screenshot-redo",
  "screenshot-stale",
  "screenshot-resume",
  "screenshot-worktree",
  "screenshot-image",
  "screenshot-head",
])
  test(
    scenario === "stop"
      ? "owner confirmation does not answer after the stop fence appears"
      : scenario === "long"
        ? "file-only agreement falls back to the card without allowing terminal confirmation"
        : scenario === "full" || scenario === "changed"
          ? `terminal confirmation ${scenario === "full" ? "displays" : "rechecks"} the complete agreement`
          : "owner confirmation discards pre-review input and answers only the exact run card",
    { skip: process.platform !== "darwin", timeout: 20_000 },
    async (t) => {
      const runtime = await import("../host/runtime.ts");
      const { serve } = await import("../host/http.ts");
      const key = runtime.addKey("owner", "owner-confirm-test");
      const server = serve(0);
      await once(server, "listening");
      const privateDir = mkdtempSync(join(process.cwd(), ".owner-confirm-test-"));
      const cert = join(privateDir, "cert.pem");
      const certKey = join(privateDir, "cert-key.pem");
      const generated = spawnSync(
        "/usr/bin/openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          certKey,
          "-out",
          cert,
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
        ],
        { stdio: "ignore" },
      );
      assert.equal(generated.status, 0);
      const proxy = createHttpsServer(
        { key: readFileSync(certKey), cert: readFileSync(cert) },
        (incoming, outgoing) => {
          const upstream = request(
            {
              hostname: "127.0.0.1",
              port: (server.address() as { port: number }).port,
              method: incoming.method,
              path: incoming.url,
              headers: incoming.headers,
            },
            (response) => {
              outgoing.writeHead(response.statusCode ?? 500, response.headers);
              response.pipe(outgoing);
            },
          );
          incoming.pipe(upstream);
        },
      );
      proxy.listen(0, "127.0.0.1");
      await once(proxy, "listening");
      t.after(() => {
        proxy.closeAllConnections();
        proxy.close();
        server.closeAllConnections();
        server.close();
        rmSync(privateDir, { recursive: true, force: true });
      });
      const address = proxy.address();
      assert.ok(address && typeof address !== "string");
      const url = `https://127.0.0.1:${address.port}`;
      const keyPath = join(privateDir, "key");
      const configPath = join(privateDir, "config.json");
      writeFileSync(keyPath, key, { mode: 0o600 });
      const verifier = join(privateDir, "verifier.sh");
      const changeDuringVerification =
        scenario === "screenshot-verifier-failed"
          ? "exit 1"
          : scenario === "screenshot-verifier-stop"
            ? `: > '${join(privateDir, "stopped")}'`
            : scenario === "screenshot-verifier-replaced"
              ? `printf 1 > '${join(privateDir, `${createHash("sha256").update("fixture-item").digest("hex")}.conflict-generation`)}'`
              : ":";
      writeFileSync(
        verifier,
        `test "$#" = 1 && test "$1" = 'design link' && test -z "$ISSUE_TRACKER_OWNER_CONFIRM_CONFIG" && test -z "$NODE_EXTRA_CA_CERTS" || exit 1\n${changeDuringVerification}\nprintf '%s' '${scenario === "screenshot-design-changed" ? "version 43" : "version 42"}'\n`,
      );
      writeFileSync(
        configPath,
        JSON.stringify({
          hubUrl: url,
          ownerKeyFile: keyPath,
          screenshotReader: screenshotReader.reader,
          ...([
            "screenshot-match",
            "screenshot-final-generation",
            "screenshot-design-changed",
            "screenshot-verifier-failed",
            "screenshot-verifier-stop",
            "screenshot-verifier-replaced",
          ].includes(scenario) && { designVerifier: ["/bin/sh", verifier] }),
        }),
        { mode: 0o600 },
      );
      runtime.ingest("tracker", { id: scenario, type: "ready", subject: scenario.toUpperCase() }, Date.now());
      const job = runtime.claimNext("receiver", "owner-confirm", Date.now());
      assert.ok(job);
      const itemId = "fixture-item";
      const itemDigest = createHash("sha256").update(itemId).digest("hex");
      const routeId = "b".repeat(64);
      const reference = `issue-tracker-dispatch:${"c".repeat(64)}`;
      const about =
        ["full", "changed"].includes(scenario) || scenario.startsWith("screenshot")
          ? `${reference}\nissue-route:${routeId}`
          : "unique owner card";
      const screenshotScenario = scenario.startsWith("screenshot");
      const design = { reference: "design link", revision: "version 42" };
      const agreement = { text: `${"完整约定".repeat(1100)}�`, ...(screenshotScenario && { design }) };
      const agreementHash = createHash("sha256").update(JSON.stringify(agreement)).digest("hex");
      mkdirSync(join(privateDir, "agreement-routes"));
      mkdirSync(join(privateDir, "agreements"));
      const display = join(privateDir, "agreements", `${itemDigest}.${agreementHash}.txt`);
      writeFileSync(
        join(privateDir, "agreement-routes", `${routeId}.json`),
        JSON.stringify({ itemId, reference, kind: "agreement", hash: agreementHash, baseAgreement: null }),
      );
      writeFileSync(display.replace(/\.txt$/, ".json"), JSON.stringify(agreement));
      writeFileSync(display, `${agreement.text}\n`);
      if (screenshotScenario) {
        const workspace = join(privateDir, "workspace");
        mkdirSync(workspace);
        const git = (...args: string[]) => {
          const result = spawnSync("git", args, { cwd: workspace, encoding: "utf8" });
          assert.equal(result.status, 0, result.stderr);
          return result.stdout.trim();
        };
        git("init", "-q");
        git("config", "user.name", "Test");
        git("config", "user.email", "test@example.com");
        writeFileSync(join(workspace, "file"), "original");
        git("add", "file");
        git("commit", "-qm", "initial");
        const image = Buffer.from("screenshot fixture");
        writeFileSync(join(workspace, "screen.png"), image);
        git("add", "screen.png");
        const tree = git("write-tree");
        git("reset", "-q");
        const round = "d".repeat(64);
        const surface = { window: "w", workspace: "s", id: "i" };
        writeFileSync(
          join(privateDir, `${round}.development-launch.json`),
          JSON.stringify({
            cwd: workspace,
            identity: { itemId, stage: "development", round, session: "session" },
            surface,
            ownerHandoff: true,
          }),
        );
        const imageHash = createHash("sha256").update(image).digest("hex");
        const screenshot = {
          source: "screen.png",
          image: imageHash,
          tree,
          head: git("rev-parse", "HEAD"),
          nonce: "f".repeat(64),
        };
        mkdirSync(join(privateDir, "screenshots"));
        writeFileSync(join(privateDir, "screenshots", `${imageHash}.png`), image);
        writeFileSync(join(privateDir, `${itemDigest}.agreement-current.json`), agreementHash);
        writeFileSync(join(privateDir, `${itemDigest}.screenshot-current.json`), JSON.stringify(screenshot));
        writeFileSync(
          join(privateDir, "agreement-routes", `${routeId}.json`),
          JSON.stringify({
            itemId,
            reference,
            kind: "screenshot",
            hash: agreementHash,
            screenshot,
            binding: { mode: "frontend", design },
            developmentOrigin: { round, session: "session", run: job.run, surface },
            title: "验收截图",
            options: ["通过", "修改"],
          }),
        );
      }
      const longText = `请在接单机上读完整份约定，再回答本卡。\n完整约定文件：${display}\n查看命令：less -- '${display}'`;
      runtime.finish(
        job.run,
        job.token,
        {
          outcome: "done",
          summary: "ready",
          ask: [
            {
              title: screenshotScenario ? "验收截图" : "Review",
              text: screenshotScenario
                ? `请查看截图：${join(privateDir, "screenshots", `${createHash("sha256").update("screenshot fixture").digest("hex")}.png`)}`
                : scenario === "long"
                  ? "请在接单机上读完整份约定，再回答本卡。\n完整约定文件：/tmp/agreement"
                  : scenario === "full" || scenario === "changed"
                    ? longText
                    : "Current review",
              about,
              options: screenshotScenario ? ["通过", "修改"] : ["确认逻辑开发", "继续讨论"],
            },
            ...(screenshotScenario
              ? [{ title: "验收截图", text: "competing card", about: "different route", options: ["通过", "修改"] }]
              : []),
          ],
        },
        Date.now(),
      );
      const runner = join(privateDir, "runner.mjs");
      const entry = new URL("../examples/recipes/issue-tracker/owner-confirmation.ts", import.meta.url).href;
      const stopMarker = join(privateDir, "stopped");
      writeFileSync(
        runner,
        `import {existsSync,writeFileSync} from 'node:fs'; import {confirmOwnerCard, ownerAgreementText, ownerScreenshotText} from ${JSON.stringify(entry)}; let checks=0; await confirmOwnerCard(${JSON.stringify({ run: job.run, about })}, () => existsSync(${JSON.stringify(stopMarker)}), (text, reader) => { const result = ${screenshotScenario ? "ownerScreenshotText" : "ownerAgreementText"}(${JSON.stringify(privateDir)}, ${JSON.stringify(itemId)}, ${JSON.stringify(about)}, text${screenshotScenario ? ", reader" : ""}); if (${scenario === "screenshot-final-generation"} && ++checks === 3) writeFileSync(${JSON.stringify(join(privateDir, `${itemDigest}.conflict-generation`))}, '1'); return result; }, ${screenshotScenario ? '"screenshot"' : '"agreement"'}, ${JSON.stringify({ state: privateDir, item: itemId })});`,
      );
      const driver = join(privateDir, "driver.py");
      writeFileSync(
        driver,
        `import os,pty,sys,fcntl,termios,select,time\nm,s=pty.openpty()\npid=os.fork()\nif pid==0:\n os.setsid(); fcntl.ioctl(s,termios.TIOCSCTTY,0); os.dup2(s,0); os.dup2(s,1); os.dup2(s,2); os.close(m); os.close(s); os.execv(sys.argv[1],[sys.argv[1],sys.argv[2]])\nos.close(s); os.write(m,b'/approve\\n' if sys.argv[3] in ('screenshot','redo') else b'/confirm\\n'); buf=b''\nwhile (('请使用需求确认卡'.encode() if sys.argv[3]=='long' else (b'\\xe8\\xbe\\x93\\xe5\\x85\\xa5 /approve' if sys.argv[3] in ('screenshot','redo') else b'\\xe8\\xbe\\x93\\xe5\\x85\\xa5 /confirm')) not in buf):\n r,_,_=select.select([m],[],[],10)\n if not r: print(repr(buf),flush=True); sys.exit(3)\n try: buf+=os.read(m,4096)\n except OSError: print(repr(buf),flush=True); sys.exit(4)\nprint('MISSING FULL AGREEMENT',flush=True) if sys.argv[3] in ('full','changed') and '完整约定'.encode() not in buf else None\nprint('MISSING SCREENSHOT REVIEW',flush=True) if sys.argv[3] in ('screenshot','redo') and not all(x.encode() in buf for x in ['截图版本：','设计资料：design link','设计版本：version 42','.png']) else None\nprint('READY',flush=True); sys.stdin.readline(); os.write(m,b'approve\\n/approve please\\n') if sys.argv[3] in ('screenshot','redo') else None\nif sys.argv[3] in ('screenshot','redo'):\n time.sleep(0.4); print('UNRELATED SENT',flush=True); sys.stdin.readline()\nos.write(m,((b'/redo\\n' if sys.argv[3]=='redo' else b'/approve\\n') if sys.argv[3] in ('screenshot','redo') else (b'/realign\\n' if sys.argv[3]=='realign' else b'/confirm\\n'))) if sys.argv[3]!='long' else None\nwhile True:\n try:\n  data=os.read(m,4096)\n  if not data: break\n except OSError: break\n_,status=os.waitpid(pid,0); sys.exit(os.waitstatus_to_exitcode(status))\n`,
      );
      const child = spawn(
        "/usr/bin/python3",
        [
          driver,
          process.execPath,
          runner,
          screenshotScenario ? (scenario === "screenshot-redo" ? "redo" : "screenshot") : scenario,
        ],
        {
          env: { ...process.env, ISSUE_TRACKER_OWNER_CONFIRM_CONFIG: configPath, NODE_EXTRA_CA_CERTS: cert },
        },
      );
      t.after(() => child.kill("SIGKILL"));
      let output = "";
      const ready = new Promise<void>((resolve) => {
        const collect = (chunk: Buffer) => {
          output += String(chunk);
          if (output.includes("READY")) resolve();
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
      });
      await ready;
      assert.doesNotMatch(output, /MISSING FULL AGREEMENT|MISSING SCREENSHOT REVIEW/);
      const hubAddress = server.address();
      assert.ok(hubAddress && typeof hubAddress !== "string");
      const owner = hubClient(`http://127.0.0.1:${hubAddress.port}`, key);
      const state = await owner.state();
      const card = state.cards.find(
        (entry: { title: string; text: string }) =>
          entry.title === (screenshotScenario ? "验收截图" : "Review") && entry.text !== "competing card",
      );
      assert.ok(card, "pre-review input must not decide the card");
      if (scenario === "stop") writeFileSync(stopMarker, "stopped");
      if (scenario === "changed")
        writeFileSync(display, Buffer.concat([Buffer.from(agreement.text.slice(0, -1)), Buffer.from([0xff, 10])]));
      if (scenario === "screenshot-stale") writeFileSync(join(privateDir, `${itemDigest}.conflict-generation`), "1");
      if (scenario === "screenshot-resume")
        writeFileSync(join(privateDir, `${itemDigest}.resume-generation`), "e".repeat(64));
      if (scenario === "screenshot-worktree") writeFileSync(join(privateDir, "workspace", "file"), "changed");
      if (scenario === "screenshot-image") writeFileSync(join(privateDir, "workspace", "screen.png"), "changed");
      if (scenario === "screenshot-head") {
        const result = spawnSync("git", ["commit", "--allow-empty", "-qm", "advance"], {
          cwd: join(privateDir, "workspace"),
        });
        assert.equal(result.status, 0);
      }
      child.stdin.write("go\n");
      if (screenshotScenario) {
        while (!output.includes("UNRELATED SENT")) await new Promise((resolve) => setTimeout(resolve, 20));
        const afterUnrelated = await owner.state();
        assert.ok(afterUnrelated.cards.some((entry: { id: number }) => entry.id === card.id));
        child.stdin.write("go\n");
      }
      const [status] = await once(child, "close");
      assert.equal(status, 0);
      const facts = await owner.why(job.run);
      const decided = facts.some(
        (fact: { changes: { table: string; row: { id?: number; state?: string; choice?: number } }[] }) =>
          fact.changes.some(
            (change) =>
              change.table === "cards" &&
              change.row?.id === card.id &&
              change.row.state === "decided" &&
              change.row.choice === (scenario === "realign" ? 1 : 0),
          ),
      );
      assert.equal(
        decided,
        scenario === "answer" || scenario === "full" || scenario === "realign" || scenario === "screenshot-match",
      );
      if (scenario === "screenshot-redo") {
        assert.equal((await owner.answer(card.id, { choice: 0 })).changed, false);
        assert.ok(
          facts.some((fact: { changes: { table: string; row: { id?: number; state?: string; choice?: number } }[] }) =>
            fact.changes.some(
              (change) =>
                change.table === "cards" &&
                change.row?.id === card.id &&
                change.row.state === "decided" &&
                change.row.choice === 1,
            ),
          ),
        );
      }
      if (screenshotScenario) {
        const remaining = await owner.state();
        assert.ok(
          remaining.cards.some(
            (entry: { title: string; text: string }) => entry.title === "验收截图" && entry.text === "competing card",
          ),
        );
      }
    },
  );
