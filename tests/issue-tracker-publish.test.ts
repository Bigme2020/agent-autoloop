// Failure modes: a lost hub response loses or duplicates work, or a batch is lost after partial acknowledgement.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { publishPending } from "../examples/recipes/issue-tracker/publish.ts";

test("legacy hold does not publish already pending events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-publish-"));
  try {
    const path = join(dir, "state.json");
    const state = { accepted: ["parent"], events: [{ id: "pending", detail: "{}" }] };
    writeFileSync(path, JSON.stringify(state));
    assert.equal(await publishPending("http://127.0.0.1:1", "fake", path), false);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), state);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("quarantined work does not prevent publishing unrelated work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-publish-"));
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    seen.push(JSON.parse(Buffer.concat(chunks).toString()).id);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: false, routed: ["pilot"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const path = join(dir, "state.json");
    const events = ["stale", "valid"].map((id) => ({
      id,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id }),
    }));
    writeFileSync(
      path,
      JSON.stringify({ baseline: [], pending: [], accepted: [], ancestry: {}, quarantined: ["stale"], events }),
    );
    await publishPending(`http://127.0.0.1:${address.port}`, "fake-source-key", path);
    assert.deepEqual(seen, ["valid"]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).events, [events[0]]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a partial batch resumes at the unacknowledged event with its original scope", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-publish-"));
  const seen: { id: string; detail: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const event = JSON.parse(Buffer.concat(chunks).toString());
    seen.push(event);
    if (seen.length === 2) {
      req.socket.destroy();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: seen.length === 3, routed: ["pilot"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const path = join(dir, "state.json");
    const events = ["one", "two"].map((id) => ({
      id,
      type: "issue.ready",
      subject: id,
      summary: "ready",
      detail: JSON.stringify({ id, excluded: ["coworker"] }),
    }));
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: { one: [], two: [] },
        reservations: { one: [], two: [] },
        events,
      }),
    );
    await assert.rejects(publishPending(`http://127.0.0.1:${address.port}`, "fake-source-key", path));
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).events, [events[1]]);
    await publishPending(`http://127.0.0.1:${address.port}`, "fake-source-key", path);
    assert.deepEqual(
      seen.map((event) => event.id),
      ["one", "two", "two"],
    );
    assert.equal(seen[1].detail, seen[2].detail);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a duplicate event with no original routes remains unacknowledged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-publish-"));
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: true, routed: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const path = join(dir, "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: {},
        events: [
          {
            id: "unrouted",
            type: "issue.ready",
            subject: "one",
            summary: "ready",
            detail: JSON.stringify({ id: "one" }),
          },
        ],
      }),
    );
    assert.equal(await publishPending(`http://127.0.0.1:${address.port}`, "fake-source-key", path), true);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).events.length, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lost response retries the same event and acknowledges it only after a duplicate response", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-publish-"));
  const seen: string[] = [];
  let first = true;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const event = JSON.parse(Buffer.concat(chunks).toString());
    seen.push(event.id);
    if (first) {
      first = false;
      req.socket.destroy();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ event: 1, duplicate: true, routed: ["pilot"] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const path = join(dir, "state.json");
    writeFileSync(
      path,
      JSON.stringify({
        baseline: [],
        pending: [],
        accepted: [],
        ancestry: { one: [] },
        reservations: { one: [] },
        events: [
          {
            id: "stable",
            type: "issue.ready",
            subject: "one",
            summary: "ready",
            detail: JSON.stringify({ id: "one" }),
          },
        ],
      }),
    );
    await assert.rejects(publishPending(`http://127.0.0.1:${address.port}`, "fake-source-key", path));
    assert.equal(JSON.parse(readFileSync(path, "utf8")).events.length, 1);
    await publishPending(`http://127.0.0.1:${address.port}`, "fake-source-key", path);
    assert.deepEqual(seen, ["stable", "stable"]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).events, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
