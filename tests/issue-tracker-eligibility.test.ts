// Failure modes: a directly assigned item or nested task is missed, or its category, people, status or requirements are taken from the wrong row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleItemIds, type WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

const pilot = { categoryId: "category-avatar", memberId: "member-jy" };
const other = "member-other";
const item = (id: string, fields: Partial<Omit<WorkItem, "id">> = {}): WorkItem => ({
  id,
  rootId: id,
  type: "ITEM",
  categoryId: pilot.categoryId,
  ownerId: other,
  collaborators: [],
  description: "增加一个导出入口",
  titleDocumentUrl: null,
  status: "TODO",
  deletedAt: null,
  ...fields,
});

test("selects directly assigned items and nested work by member ID and the root category", () => {
  const rows = [
    item("direct", { collaborators: [pilot.memberId], status: "IN_PROGRESS" }),
    item("root"),
    item("group", { type: "WORKGROUP", rootId: "root", ownerId: pilot.memberId, categoryId: null }),
    item("task", {
      type: "TASK",
      rootId: "root",
      ownerId: pilot.memberId,
      categoryId: null,
      description: "",
      titleDocumentUrl: "https://example.com/doc",
    }),
    item("sibling", { type: "TASK", rootId: "root", categoryId: null }),
    item("unrelated", { categoryId: "other-category" }),
    item("wrong-root", { type: "TASK", rootId: "unrelated", ownerId: pilot.memberId }),
    item("unresolved-root", { type: "TASK", rootId: "missing", ownerId: pilot.memberId }),
  ];
  assert.deepEqual(eligibleItemIds(rows, pilot), ["direct", "group", "task"]);
});

test("excludes ended or deleted work and waits for each assigned task's own requirements", () => {
  const assigned = { ownerId: pilot.memberId };
  const rows = [
    item("no-description", { ...assigned, description: " \n " }),
    item("done", { ...assigned, status: "COMPLETED" }),
    item("cancelled", { ...assigned, status: "CANCELLED" }),
    item("deleted", { ...assigned, deletedAt: 1 }),
    item("root-with-description"),
    item("empty-child", { ...assigned, type: "TASK", rootId: "root-with-description", description: "" }),
    item("ready", assigned),
  ];
  assert.deepEqual(eligibleItemIds(rows, pilot), ["ready"]);
});
