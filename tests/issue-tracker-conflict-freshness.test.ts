// Failure mode: a harmless heading edit expires an assigned project's existing material ruling or hides a change in scope.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  conflictEvidence,
  conflictSnapshotForAgreement,
} from "../examples/recipes/issue-tracker/conflict-freshness.ts";

const config = { workAssignmentPolicy: "avatar-market-frontend" };
const materials = (description: string) => ({
  item: { title: "头像预览", description, titleDocumentUrl: null },
  parents: [],
  excluded: [],
  unassigned: [],
  documents: [],
});

test("assigned work preserves rulings across equivalent headings and rejects changed scope", () => {
  const baseline = materials("#  Preview\nShow avatars.");
  const formatted = materials("# Preview\nShow avatars.");
  const changed = materials("# Preview\nEdit avatars.");
  const agreement = {
    text: "范围：头像预览",
    materialSnapshot: createHash("sha256").update(JSON.stringify(baseline)).digest("hex"),
  };
  const snapshot = conflictEvidence(config, "ITEM", baseline).snapshot;
  assert.equal(conflictEvidence(config, "ITEM", formatted).snapshot, snapshot);
  assert.equal(conflictSnapshotForAgreement(config, "ITEM", formatted, baseline, agreement), snapshot);
  assert.notEqual(conflictSnapshotForAgreement(config, "ITEM", changed, baseline, agreement), snapshot);
  assert.notEqual(conflictEvidence({}, "ITEM", baseline).snapshot, conflictEvidence({}, "ITEM", formatted).snapshot);
});
