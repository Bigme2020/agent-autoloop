// Failure modes: partial or unauthorized documents are classified as complete, or model output
// changes executable settings instead of returning a bounded coverage decision.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { documentReader, classifier } from "../examples/recipes/issue-tracker/materials.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
const row: WorkItem = {
  id: "child",
  rootId: "root",
  parentId: "root",
  title: "Preview",
  type: "TASK",
  categoryId: null,
  ownerId: "me",
  collaborators: [],
  description: "",
  titleDocumentUrl: null,
  status: "TODO",
  deletedAt: null,
};
function command(dir: string, name: string, body: string) {
  const path = join(dir, name);
  writeFileSync(path, `#!${process.execPath}\n${body}`, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}
test("document reader accepts only complete user-scoped pages", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-doc-"));
  try {
    const good = command(
      dir,
      "good",
      `const args=process.argv; const offset=Number(args[args.indexOf('--offset')+1]); console.log(JSON.stringify({ok:true,identity:'user',data:{doc_id:'doc',markdown:offset===0?'甲'.repeat(200):'乙'.repeat(111),has_more:offset===0,offset,next_offset:offset===0?200:311,total_length:311}}))`,
    );
    const partial = command(
      dir,
      "partial",
      `console.log(JSON.stringify({ok:true,identity:'user',data:{doc_id:'doc',markdown:'Preview',has_more:true,offset:0,next_offset:0,total_length:311}}))`,
    );
    const premature = command(
      dir,
      "premature",
      `console.log(JSON.stringify({ok:true,identity:'user',data:{doc_id:'doc',markdown:'Preview',has_more:false,offset:0,next_offset:200,total_length:311}}))`,
    );
    const truncated = command(
      dir,
      "truncated",
      `console.log(JSON.stringify({ok:true,identity:'user',data:{doc_id:'doc',markdown:'Preview',has_more:false,offset:0,next_offset:311,total_length:311}}))`,
    );
    assert.equal(await documentReader(good)("https://example.com/doc"), "甲".repeat(200) + "乙".repeat(111));
    await assert.rejects(documentReader(truncated)("https://example.com/doc"));
    await assert.rejects(documentReader(partial)("https://example.com/doc"));
    await assert.rejects(documentReader(premature)("https://example.com/doc"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("classifier uses a private data file and a read-only isolated Pi invocation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-classify-"));
  try {
    const fake = command(
      dir,
      "pi",
      `import fs from 'node:fs'; const data=JSON.parse(fs.readFileSync('input.json','utf8')); if (!process.argv.includes('--no-extensions') || !process.argv.includes('--no-mcp') || !process.argv.includes('--tools') || !process.argv.includes('requirements_input') || !process.argv.includes('-e')) process.exit(2); console.log(JSON.stringify({result:'covered',childId:data.child.id,sourceId:data.source.id,excerpt:'render'}));`,
    );
    const result = await classifier(fake, "fake-model")(row, { ...row, id: "root" }, "render");
    assert.deepEqual(result, { result: "covered", childId: "child", sourceId: "root", excerpt: "render" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
