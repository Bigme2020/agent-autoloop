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
  parents: [{ id: "PARENT", title: "所属需求", description: "#  Overview" }],
  excluded: [],
  unassigned: ["CHILD"],
  children: [{ id: "CHILD", title: "另一项", description: "Old" }],
  documents: [],
});

test("assigned work preserves rulings across equivalent headings and rejects changed scope", () => {
  const baseline = materials("#  Preview\nShow avatars.");
  const formatted = materials("# Preview\nShow avatars.");
  const changed = materials("# Preview\nEdit avatars.");
  const agreement = {
    text: "范围：头像预览〔范围外子项：CHILD〕",
    materialSnapshot: createHash("sha256").update(JSON.stringify(baseline)).digest("hex"),
  };
  const snapshot = conflictEvidence(config, "ITEM", baseline).snapshot;
  assert.equal(conflictEvidence(config, "ITEM", formatted).snapshot, snapshot);
  assert.equal(conflictSnapshotForAgreement(config, "ITEM", formatted, baseline, agreement), snapshot);
  const outsideChanged = { ...formatted, children: [{ ...formatted.children[0], description: "New" }] };
  assert.equal(conflictSnapshotForAgreement(config, "ITEM", outsideChanged, baseline, agreement), snapshot);
  const moved = { ...formatted, parents: [{ ...formatted.parents[0], id: "OTHER-PARENT" }] };
  assert.notEqual(conflictSnapshotForAgreement(config, "ITEM", moved, baseline, agreement), snapshot);
  assert.notEqual(conflictSnapshotForAgreement(config, "ITEM", changed, baseline, agreement), snapshot);
  assert.notEqual(conflictEvidence({}, "ITEM", baseline).snapshot, conflictEvidence({}, "ITEM", formatted).snapshot);
});
