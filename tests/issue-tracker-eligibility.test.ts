// Failure modes: a directly assigned item or nested task is missed, or its category, people, status or requirements are taken from the wrong row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleItemIds, type WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";

const pilot = { categoryId: "category-avatar", memberId: "member-jy" };
const other = "member-other";
const item = (id: string, fields: Partial<Omit<WorkItem, "id">> = {}): WorkItem => ({
  id,
  rootId: id,
  parentId: null,
  title: id,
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

test("selects only directly assigned items and nested work by member ID and the root category", () => {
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
  assert.deepEqual(eligibleItemIds(rows, pilot), ["group", "task"]);
});

test("prefers eligible descendants and falls back to the closest eligible parent", () => {
  const rows = [
    item("root", { ownerId: pilot.memberId }),
    item("group", { type: "WORKGROUP", rootId: "root", parentId: "root", ownerId: pilot.memberId }),
    item("task", { type: "TASK", rootId: "root", parentId: "group", ownerId: pilot.memberId }),
    item("other", { type: "TASK", rootId: "root", parentId: "group" }),
  ];
  assert.deepEqual(eligibleItemIds(rows, pilot), ["task"]);
  rows[2] = item("task", { type: "TASK", rootId: "root", parentId: "group", status: "COMPLETED" });
  assert.deepEqual(eligibleItemIds(rows, pilot), ["group"]);
});

test("does not use a broad parent description or a missing owner as qualification", () => {
  const rows = [
    item("root", { description: "Improve the avatar experience" }),
    item("child", {
      type: "TASK",
      rootId: "root",
      parentId: "root",
      title: "Preview",
      description: "",
      ownerId: pilot.memberId,
    }),
    item("unassigned", { ownerId: null }),
  ];
  assert.deepEqual(eligibleItemIds(rows, pilot), []);
});

test("excludes ended and deleted work and does not guess parent requirements", () => {
  const assigned = { ownerId: pilot.memberId };
  const rows = [
    item("no-description", { ...assigned, description: " \n " }),
    item("done", { ...assigned, status: "COMPLETED" }),
    item("cancelled", { ...assigned, status: "CANCELLED" }),
    item("deleted", { ...assigned, deletedAt: 1 }),
    item("root-with-description", { description: "Improve the avatar experience" }),
    item("child", {
      type: "TASK",
      rootId: "root-with-description",
      parentId: "root-with-description",
      ownerId: pilot.memberId,
      description: "",
      title: "Preview",
    }),
    item("ready", assigned),
  ];
  assert.deepEqual(eligibleItemIds(rows, pilot), ["ready"]);
});
