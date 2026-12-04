// Failure modes: a design changes at the same reference or cannot be verified, but old approval remains usable.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { designEvidence, verifyDesign } from "../examples/recipes/issue-tracker/design-evidence.ts";

test("same reference revision drift and unverifiable evidence fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "design-evidence-"));
  try {
    const revision = join(dir, "revision");
    const verifier = join(dir, "verifier.mjs");
    writeFileSync(
      verifier,
      `import {readFileSync} from 'node:fs'; if(process.argv[2] !== 'design://one') process.exit(1); process.stdout.write(readFileSync(${JSON.stringify(revision)}));`,
    );
    const config = { designReferences: { "ABC-1": "design://one" }, designVerifier: [process.execPath, verifier] };
    writeFileSync(revision, "revision-1");
    const evidence = designEvidence(config, "ABC-1");
    assert.deepEqual(evidence, { reference: "design://one", revision: "revision-1" });
    verifyDesign(config, "ABC-1", evidence);
    writeFileSync(revision, "revision-2");
    assert.throws(() => verifyDesign(config, "ABC-1", evidence), /changed/i);
    writeFileSync(revision, "\n");
    assert.throws(() => verifyDesign(config, "ABC-1", evidence), /verif/i);
    assert.throws(() => verifyDesign(config, "ABC-1", undefined), /evidence/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
