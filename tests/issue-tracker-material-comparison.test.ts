// Failure mode: harmless Markdown heading formatting forces another alignment, or substantive changes go unnoticed; unverified document scope lets relevant edits through.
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

test("confirmed exact document section permits only outside edits", () => {
  const url = "https://example.invalid/prd";
  const agreement = `范围：头像〔文档范围：${url} | # 头像〕\n验收项：显示头像\n待验项：无`;
  const withDocument = (text: string) => ({ ...materials("requirements"), documents: [{ url, text }] });
  const old = withDocument("# 头像\n显示头像\n# 支付\n原内容");
  assert.equal(materialsChanged(old, withDocument("# 头像\n显示头像\n# 支付\n新内容"), agreement), false);
  assert.equal(materialsChanged(old, withDocument("# 头像\n显示所有头像\n# 支付\n原内容"), agreement), true);
  assert.equal(materialsChanged(old, withDocument("# 头像\n显示头像\n# 支付\n新内容")), true);
  assert.equal(
    materialsChanged(old, withDocument("# 头像\n显示头像\n# 支付\n新内容"), agreement.replace("# 头像", "# 头象")),
    true,
  );
  assert.equal(
    materialsChanged(
      withDocument("#  头像\n显示头像\n# 支付\n旧内容"),
      withDocument("#  头像\n显示头像\n# 支付\n新内容"),
      agreement,
    ),
    true,
  );
  assert.equal(materialsChanged(old, withDocument("# 头像\n显示头像\n# 头像\n新内容"), agreement), true);
  assert.equal(materialsChanged(old, withDocument("# 头像\n显示头像\n# 支付\n```\n新内容\n```"), agreement), true);
});

test("ambiguous fenced or HTML content is not normalized", () => {
  assert.equal(materialsChanged(materials("```\n# Scope #\n```"), materials("```\n# Scope\n```")), true);
  assert.equal(materialsChanged(materials("<div>\n# Scope #\n</div>"), materials("<div>\n# Scope\n</div>")), true);
});

const url = "https://example.invalid/prd";
const marker = `〔文档范围：${url} | # 头像〕`;
const agreement = `范围：头像${marker}\n验收项：显示头像\n待验项：无`;
const scopedMaterials = (text: string) => ({
  item: { title: "头像", description: "需求" },
  parents: [],
  excluded: [],
  unassigned: [],
  documents: [{ url, text }],
});

test("Unicode separators within a paragraph cannot end the selected section", () => {
  for (const separator of ["\u2028", "\u2029"]) {
    const previous = scopedMaterials(`# 头像\n说明${separator}# 支付\n验收：必须显示头像`);
    const current = scopedMaterials(`# 头像\n说明${separator}# 支付\n验收：禁止显示头像`);
    assert.equal(materialsChanged(previous, current, agreement), true);
    assert.equal(
      materialsChanged(previous, scopedMaterials(`# 头像\n说明${separator}#  支付\n验收：必须显示头像`), agreement),
      true,
    );
  }
});

test("unique plain sections ignore unrelated body edits but detect selected edits", () => {
  const previous = scopedMaterials("# 头像\n显示头像\n# 支付\n旧内容");
  assert.equal(materialsChanged(previous, scopedMaterials("# 头像\n显示头像\n# 支付\n新内容"), agreement), false);
  assert.equal(materialsChanged(previous, scopedMaterials("# 头像\n显示全部头像\n# 支付\n旧内容"), agreement), true);
});

test("ambiguous normalized headings fall back to the whole document", () => {
  const previous = scopedMaterials("# 头像\n显示头像\n#  头像\n旧验收");
  assert.equal(materialsChanged(previous, scopedMaterials("# 头像\n显示头像\n#  头像\n新验收"), agreement), true);
});

test("references can make another section part of the selected acceptance criteria", () => {
  const previous = scopedMaterials("# 头像\n## 验收\n[验收标准][criteria]\n# 支付\n[criteria]: /old");
  assert.equal(
    materialsChanged(
      previous,
      scopedMaterials("# 头像\n## 验收\n[验收标准][criteria]\n# 支付\n[criteria]: /new"),
      agreement,
    ),
    true,
  );
});

test("a marker outside the scope line does not narrow the agreement", () => {
  const previous = scopedMaterials("# 头像\n显示头像\n# 支付\n旧内容");
  assert.equal(
    materialsChanged(
      previous,
      scopedMaterials("# 头像\n显示头像\n# 支付\n新内容"),
      `范围：头像\n验收项：显示头像\n待验项：${marker}`,
    ),
    true,
  );
});
