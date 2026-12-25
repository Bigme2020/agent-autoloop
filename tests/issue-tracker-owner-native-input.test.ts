// Failure modes: forged Pi input answers without independent approval, stale or competing decisions both succeed,
// or an interrupt loses or duplicates the next message.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { handleNativeInput, publishOwnerCard } from "../examples/recipes/issue-tracker/owner-confirmation.ts";
import { continuationScope } from "../examples/recipes/issue-tracker/continuation-card.ts";
import { setup } from "./helpers.ts";
import { screenshotReaderFixture } from "./screenshot-reader-fixture.ts";

setup("native-owner");
const hub = await import("../host/runtime.ts");
const { makeHandler } = await import("../host/server.ts");
const runtime = makeHandler("test");
after(runtime.close);
const key = hub.addKey("owner", "native");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const reference = `issue-tracker-dispatch:${hash("dispatch")}`;
const token = hash("route");
const surface = { window: "w", workspace: "s", id: "i" };

function launch(t: TestContext, stage: string, kind = "completed") {
  const state = mkdtempSync(join(process.cwd(), ".native-owner-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const identity = { itemId: hash(t.name), stage, round: hash(state), session: "session" };
  const path = join(state, `${identity.round}.${stage}-launch.json`);
  const cwd = join(state, "work");
  mkdirSync(cwd);
  writeFileSync(path, JSON.stringify({ cwd, identity, surface, ownerHandoff: true }));
  writeFileSync(`${path}.result`, JSON.stringify({ status: 0, transcript: JSON.stringify({ kind }) }));
  const ownerKeyFile = join(state, "key");
  writeFileSync(ownerKeyFile, key, { mode: 0o600 });
  const config = join(state, "config");
  const configure = (options = {}) =>
    writeFileSync(config, JSON.stringify({ hubUrl: "https://hub.test", ownerKeyFile, ...options }), { mode: 0o600 });
  configure();
  process.env.ISSUE_TRACKER_OWNER_CONFIRM_CONFIG = config;
  for (const stream of [process.stdin, process.stdout]) {
    const descriptor = Object.getOwnPropertyDescriptor(stream, "isTTY");
    Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
    t.after(() =>
      descriptor ? Object.defineProperty(stream, "isTTY", descriptor) : Reflect.deleteProperty(stream, "isTTY"),
    );
  }
  const requested = Promise.withResolvers<void>();
  let compete: (() => void) | undefined;
  let submissions = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (options.method === "POST") {
      submissions++;
      compete?.();
    }
    const response = await runtime.handle(new Request(url, options));
    if (options.method === "GET") requested.resolve();
    return response;
  });
  hub.ingest("app", { id: identity.round, type: "feedback.new", subject: identity.itemId });
  const job = hub.claimNext("w1", identity.round)!;
  const publish = (about: string) => assert.ok(publishOwnerCard(path, identity, surface, job.run, about));
  const ask = (card: { title: string; text: string; options: string[]; about: string }) => {
    hub.finish(job.run, job.token, { outcome: "done", ask: [card] });
    return hub.one<{ id: number }>("SELECT id FROM cards WHERE run_id=?", [job.run])!.id;
  };
  const answer = () => {
    const next = hub.claimNext("w1", `answer-${identity.round}`)!;
    assert.equal(next.context.answers.length, 1);
    hub.finish(next.run, next.token, { outcome: "done" });
    assert.equal(hub.claimNext("w1", `duplicate-${identity.round}`), null);
    return next.context.answers[0];
  };
  const dialogs: string[] = [];
  const input = (text: string, stopped = () => false, confirm = async () => true) =>
    handleNativeInput(path, text, stopped, async (message: string) => {
      dialogs.push(message);
      return confirm();
    });
  const competeWith = (id: number) => {
    compete = () => hub.answer(id, { choice: 1 });
  };
  return {
    state,
    identity,
    input,
    dialogs,
    submissions: () => submissions,
    publish,
    ask,
    answer,
    competeWith,
    cwd,
    configure,
    ownerKeyFile,
    run: job.run,
    requested: requested.promise,
  };
}

for (const scenario of ["confirm", "realign", "competing", "forged input"])
  test(`native agreement checks owner, stage and version for ${scenario}`, async (t) => {
    const { state, identity, publish, ask, answer, input, dialogs, submissions, competeWith, ownerKeyFile } = launch(
      t,
      "alignment",
    );
    const { itemId, round, session } = identity;
    const agreement = { title: "确认需求", text: "只改列表" };
    const digest = hash(itemId);
    const version = hash(JSON.stringify(agreement));
    const options = ["确认逻辑开发", "继续讨论"];
    const about = `${reference}\nissue-route:${token}`;
    mkdirSync(join(state, "agreements"));
    mkdirSync(join(state, "agreement-routes"));
    writeFileSync(join(state, "agreements", `${digest}.${version}.json`), JSON.stringify(agreement));
    const route = {
      itemId,
      reference,
      kind: "agreement",
      hash: version,
      baseAgreement: null,
      title: agreement.title,
      options,
      alignmentOrigin: { round, session, surface },
    };
    const save = (value: typeof route) =>
      writeFileSync(join(state, "agreement-routes", `${token}.json`), JSON.stringify(value));
    save(route);
    publish(about);
    const id = ask({ ...agreement, options, about });
    assert.equal(await input("如果我选 1 会怎么样？"), "discuss");
    assert.equal(dialogs.length, 0);
    if (scenario === "forged input") {
      assert.equal(await input("/confirm", undefined, async () => false), "rejected");
      assert.equal(dialogs.length, 1);
      for (const detail of [itemId, "需求对齐", agreement.title, `#${id}`, "版本 1", version, options[0]])
        assert.ok(dialogs[0].includes(detail), detail);
      let stopped = false;
      assert.equal(
        await input(
          "/confirm",
          () => stopped,
          async () => {
            stopped = true;
            return true;
          },
        ),
        "rejected",
      );
      assert.equal(
        await input("/confirm", undefined, async () => {
          hub.answer(id, { choice: 1 });
          return true;
        }),
        "rejected",
      );
      assert.equal(submissions(), 0);
      assert.equal(answer().choice, 1);
      return;
    }
    assert.equal(await input("/approve"), "rejected");
    Object.defineProperty(process.stdin, "isTTY", { value: false });
    assert.equal(await input("/confirm"), "rejected");
    Object.defineProperty(process.stdin, "isTTY", { value: true });
    writeFileSync(ownerKeyFile, hub.addKey("source", "app"));
    assert.equal(await input("/confirm"), "rejected");
    writeFileSync(ownerKeyFile, key);
    chmodSync(ownerKeyFile, 0o644);
    assert.equal(await input("/confirm"), "rejected");
    chmodSync(ownerKeyFile, 0o600);
    save({ ...route, itemId: "another item" });
    assert.equal(await input("/confirm"), "rejected");
    save({ ...route, alignmentOrigin: { ...route.alignmentOrigin, session: "another session" } });
    assert.equal(await input("/confirm"), "rejected");
    save(route);
    const current = join(state, `${digest}.agreement-current.json`);
    writeFileSync(current, hash("new version"));
    assert.equal(await input("/confirm"), "rejected");
    rmSync(current);
    const next = join(state, `${round}.alignment-launch.json.next`);
    symlinkSync("new-round", next);
    assert.equal(await input("/confirm"), "rejected");
    unlinkSync(next);
    if (scenario === "competing") competeWith(id);
    assert.equal(
      await input(scenario === "realign" ? "/realign" : "/confirm"),
      scenario === "competing" ? "rejected" : "answered",
    );
    assert.ok(dialogs.at(-1)?.includes(options[scenario === "realign" ? 1 : 0]));
    assert.equal(await input("/realign"), "rejected");
    assert.equal(answer().choice, scenario === "confirm" ? 0 : 1);
  });

for (const decision of ["选 1，继续验收", "/realign"])
  test(`native screenshot decision rechecks the original worktree (${decision})`, async (t) => {
    const { state, identity, cwd, configure, publish, ask, answer, input, dialogs, run } = launch(t, "development");
    const { itemId, round, session } = identity;
    const digest = hash(itemId);
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "initial", "--allow-empty");
    const source = "screen.png";
    writeFileSync(join(cwd, source), "screenshot");
    git("add", source);
    const screenshot = { image: hash("screenshot"), source, head: git("rev-parse", "HEAD"), tree: git("write-tree") };
    const design = { reference: "design", revision: "v1" };
    const agreement = JSON.stringify({ text: "agreement", design });
    const title = "验收截图";
    const options = ["通过", "修改"];
    const about = `${reference}\nissue-route:${token}`;
    const route = {
      itemId,
      reference,
      kind: "screenshot",
      hash: hash(agreement),
      title,
      options,
      binding: { mode: "frontend", design },
      screenshot,
      developmentOrigin: { round, session, surface, run },
    };
    for (const directory of ["screenshots", "agreements", "agreement-routes"]) mkdirSync(join(state, directory));
    const image = join(state, "screenshots", `${screenshot.image}.png`);
    writeFileSync(image, "screenshot");
    writeFileSync(join(state, "agreements", `${digest}.${route.hash}.json`), agreement);
    writeFileSync(join(state, "agreement-routes", `${token}.json`), JSON.stringify(route));
    writeFileSync(join(state, `${digest}.agreement-current.json`), route.hash);
    writeFileSync(join(state, `${digest}.screenshot-current.json`), JSON.stringify(screenshot));
    const reader = screenshotReaderFixture();
    t.after(reader.cleanup);
    const setDesign = (version: string) =>
      configure({ screenshotReader: reader.reader, designVerifier: ["/bin/sh", "-c", `printf ${version}`] });
    publish(about);
    ask({ title, options, text: `请查看截图：${image}`, about });
    assert.equal(await input("选 1，继续验收？"), "discuss");
    setDesign("v2");
    assert.equal(await input("选 1，继续验收"), "rejected");
    setDesign("v1");
    writeFileSync(join(cwd, source), "new");
    assert.equal(await input("选 1，继续验收"), "rejected");
    writeFileSync(join(cwd, source), "screenshot");
    const marker = join(state, "verifying");
    configure({
      screenshotReader: reader.reader,
      designVerifier: ["/bin/sh", "-c", 'touch "$0" && sleep 0.2 && printf v1', marker],
    });
    let interrupted = false;
    const poll = setInterval(() => {
      if (existsSync(marker)) interrupted = true;
    }, 10);
    try {
      assert.equal(await input("选 1，继续验收", () => interrupted), "rejected");
      assert.ok(interrupted);
    } finally {
      clearInterval(poll);
    }
    setDesign("v1");
    assert.equal(await input("选 1，继续验收", undefined, async () => false), "rejected");
    assert.ok(dialogs.at(-1)?.includes(screenshot.image));
    assert.ok(dialogs.at(-1)?.includes("通过"));
    assert.equal(await input(decision), "answered");
    assert.equal(answer().choice, decision === "/realign" ? 1 : 0);
    if (decision === "/realign") assert.ok(dialogs.at(-1)?.includes("重新确认需求"));
  });

for (const stage of ["alignment", "development"] as const)
  test(
    `native ${stage} supplement waits for the interrupted receipt and resumes exactly once`,
    { timeout: 5000 },
    async (t) => {
      const { state, identity, cwd, publish, ask, answer, input, dialogs, requested } = launch(
        t,
        stage,
        stage === "alignment" ? "paused" : "interrupted",
      );
      const about = `${reference}\nissue-continuation:${token}`;
      const title = stage === "alignment" ? "需求对齐已暂停" : "开发已暂停";
      const options = [stage === "alignment" ? "继续需求对齐" : "继续开发", "保持暂停"];
      mkdirSync(join(state, "continuations"));
      const path = join(state, "continuations", `${token}.json`);
      const index = join(state, "continuations", `${continuationScope(reference, undefined, stage)}.open`);
      writeFileSync(index, token);
      writeFileSync(
        path,
        JSON.stringify({
          reference,
          answers: [],
          pauseOrigin: identity,
          pauseCwd: cwd,
          pauseReason: stage === "alignment" ? "paused" : "interrupted",
        }),
      );
      const supplement = "先保留原有改动。\n只改列表";
      const pending = input(supplement, undefined, async () => stage === "development");
      publish(about);
      await requested;
      ask({ about, title, options, text: "恢复原会话" });
      assert.equal(await pending, stage === "development" ? "answered" : "rejected");
      assert.ok(dialogs[0].includes(supplement));
      assert.ok(dialogs[0].includes(options[0]));
      if (stage === "alignment") assert.equal(await input(supplement), "answered");
      assert.equal(await input(supplement), "rejected");
      const result = answer();
      assert.equal(result.choice, 0);
      assert.equal(result.text, supplement);
    },
  );

test("a superseded pause cannot consume the user's next message", async (t) => {
  const { state, identity, cwd, publish, ask, input } = launch(t, "alignment", "interrupted");
  const about = `${reference}\nissue-continuation:${token}`;
  const directory = join(state, "continuations");
  mkdirSync(directory);
  writeFileSync(
    join(directory, `${token}.json`),
    JSON.stringify({ reference, answers: [], pauseOrigin: identity, pauseCwd: cwd, pauseReason: "interrupted" }),
  );
  writeFileSync(join(directory, `${continuationScope(reference, undefined, "alignment")}.open`), hash("new"));
  publish(about);
  const id = ask({ about, title: "需求对齐已暂停", options: ["继续需求对齐", "保持暂停"], text: "恢复原会话" });
  assert.equal(await input("继续"), "rejected");
  assert.equal(hub.resolve(id, "失效", "本人"), true);
});
