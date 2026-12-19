// Failure modes: stale screenshot evidence can be approved, or a non-regular or oversized image can hang or exhaust the owner terminal.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ownerScreenshotText } from "../examples/recipes/issue-tracker/owner-confirmation.ts";
import { screenshotReaderFixture } from "./screenshot-reader-fixture.ts";

test("screenshot review rejects stale receiver generations and workspace evidence", (t) => {
  const root = mkdtempSync(join(tmpdir(), "screenshot-current-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, "state");
  const work = join(root, "work");
  mkdirSync(state);
  mkdirSync(work);
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: work, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  writeFileSync(join(work, "file"), "original");
  git("add", "file");
  git("commit", "-qm", "initial");
  const head = git("rev-parse", "HEAD");
  const image = Buffer.from("fixture image");
  writeFileSync(join(work, "screen.png"), image);
  git("add", "screen.png");
  const tree = git("write-tree");
  git("reset", "-q");
  const index = readFileSync(join(work, ".git", "index"));
  const item = "item";
  const digest = createHash("sha256").update(item).digest("hex");
  const id = "a".repeat(64);
  const round = "b".repeat(64);
  const reference = `issue-tracker-dispatch:${"c".repeat(64)}`;
  const about = `${reference}\nissue-route:${id}`;
  const design = { reference: "design", revision: "v1" };
  const agreement = { text: "agreement", design };
  const hash = createHash("sha256").update(JSON.stringify(agreement)).digest("hex");
  const proof = {
    source: "screen.png",
    image: createHash("sha256").update(image).digest("hex"),
    head,
    tree,
    nonce: "d".repeat(64),
  };
  mkdirSync(join(state, "agreement-routes"));
  mkdirSync(join(state, "agreements"));
  mkdirSync(join(state, "screenshots"));
  writeFileSync(join(state, "agreements", `${digest}.${hash}.json`), JSON.stringify(agreement));
  writeFileSync(join(state, "screenshots", `${proof.image}.png`), image);
  writeFileSync(join(state, `${digest}.agreement-current.json`), hash);
  writeFileSync(join(state, `${digest}.screenshot-current.json`), JSON.stringify(proof));
  const surface = { window: "w", workspace: "s", id: "i" };
  const identity = { itemId: item, stage: "development", round, session: "session" };
  writeFileSync(
    join(state, `${round}.development-launch.json`),
    JSON.stringify({ cwd: work, identity, surface, ownerHandoff: true }),
  );
  const route = {
    itemId: item,
    reference,
    kind: "screenshot",
    hash,
    screenshot: proof,
    binding: { mode: "frontend", design },
    title: "验收截图",
    options: ["通过", "修改"],
    conflictGeneration: 0,
    developmentOrigin: { round, session: "session", run: 1, surface },
  };
  writeFileSync(join(state, "agreement-routes", `${id}.json`), JSON.stringify(route));
  const saved = join(state, "screenshots", `${proof.image}.png`);
  const card = `请查看截图：${saved}`;
  const fixture = screenshotReaderFixture();
  t.after(fixture.cleanup);
  assert.equal(
    ownerScreenshotText(state, item, about, card),
    undefined,
    "missing trusted reader must not approve a screenshot",
  );
  assert.equal(ownerScreenshotText(state, item, about, card, "/missing-reader"), undefined);
  const current = () => ownerScreenshotText(state, item, about, card, fixture.reader);
  assert.ok(current());
  chmodSync(fixture.reader, 0o777);
  assert.equal(current(), undefined, "writable reader must not approve a screenshot");
  chmodSync(fixture.reader, 0o755);
  truncateSync(saved, 20 * 1024 * 1024 + 1);
  assert.equal(current(), undefined);
  writeFileSync(saved, image);
  writeFileSync(join(state, `${digest}.resume-generation`), "e".repeat(64));
  assert.equal(current(), undefined);
  rmSync(join(state, `${digest}.resume-generation`));
  writeFileSync(join(state, `${digest}.conflict-generation`), "1");
  assert.equal(current(), undefined);
  rmSync(join(state, `${digest}.conflict-generation`));
  writeFileSync(join(work, "file"), "changed");
  assert.equal(current(), undefined);
  writeFileSync(join(work, "file"), "original");
  writeFileSync(join(work, "screen.png"), "changed");
  assert.equal(current(), undefined);
  writeFileSync(join(work, "screen.png"), image);
  truncateSync(join(work, "screen.png"), 20 * 1024 * 1024 + 1);
  assert.equal(current(), undefined);
  rmSync(join(work, "screen.png"));
  assert.equal(spawnSync("mkfifo", [join(work, "screen.png")]).status, 0);
  const entry = new URL("../examples/recipes/issue-tracker/owner-confirmation.ts", import.meta.url).href;
  const check = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { ownerScreenshotText } from ${JSON.stringify(entry)}; if (ownerScreenshotText(...${JSON.stringify([state, item, about, card, fixture.reader])}) !== undefined) process.exit(1);`,
    ],
    { timeout: 2000 },
  );
  assert.equal(check.status, 0, `non-regular screenshot must not block: ${check.error}`);
  rmSync(join(work, "screen.png"));
  writeFileSync(join(work, "screen.png"), image);
  assert.deepEqual(readFileSync(join(work, ".git", "index")), index);
  git("commit", "--allow-empty", "-qm", "advance");
  assert.equal(current(), undefined);
});
