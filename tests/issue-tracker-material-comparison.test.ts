// Failure mode: harmless Markdown heading formatting forces another alignment, or substantive changes go unnoticed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { materialsChanged } from "../examples/recipes/issue-tracker/material-comparison.ts";

const materials = (description: string) => ({
  item: { title: "Preview", description },
  parents: [],
  excluded: [],
  unassigned: [],
  documents: [],
});

test("equivalent heading formatting preserves the agreement but acceptance changes do not", () => {
  const original = materials("# Scope\nShow preview.\n\n## Acceptance\nShow the selected frame.");
  assert.equal(
    materialsChanged(original, materials("#  Scope #\nShow preview.\n\n## Acceptance ##\nShow the selected frame.")),
    false,
  );
  assert.equal(
    materialsChanged(original, materials("# Scope\nShow preview.\n\n## Acceptance\nShow all frames.")),
    true,
  );
});

test("ambiguous fenced or HTML content is not normalized", () => {
  assert.equal(materialsChanged(materials("```\n# Scope #\n```"), materials("```\n# Scope\n```")), true);
  assert.equal(materialsChanged(materials("<div>\n# Scope #\n</div>"), materials("<div>\n# Scope\n</div>")), true);
});
