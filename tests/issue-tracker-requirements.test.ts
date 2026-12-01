// Failure modes: broad or excluded work is accepted, a fabricated quote is trusted,
// or an inaccessible parent document is mistaken for absent requirements.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assessRequirements } from "../examples/recipes/issue-tracker/requirements.ts";
import type { WorkItem } from "../examples/recipes/issue-tracker/eligibility.ts";
const child: WorkItem = {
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
const parent: WorkItem = {
  ...child,
  id: "root",
  rootId: "root",
  parentId: null,
  type: "ITEM",
  description: "Preview: render the selected avatar",
  categoryId: "avatar",
};
test("accepts only child-bound coverage supported by a verbatim excerpt", async () => {
  const deps = {
    read: async () => "",
    classify: async () => ({
      result: "covered",
      childId: "child",
      sourceId: "root",
      excerpt: "render the selected avatar",
    }),
  };
  assert.equal(await assessRequirements(child, [parent], deps), "yes");
  assert.equal(
    await assessRequirements(child, [parent], {
      ...deps,
      classify: async () => ({ result: "covered", childId: "child", sourceId: "root", excerpt: "invented" }),
    }),
    "unknown",
  );
});
test("a description containing only its title document link requires reading that document", async () => {
  const url = "https://example.com/doc";
  for (const description of [
    url,
    `<${url}>`,
    `[Document](${url})`,
    `[Document](<${url}>)`,
    `[Document](${url} "title")`,
    `[Document](<${url}> "title")`,
    `[Document](${url} (title))`,
  ]) {
    assert.equal(
      await assessRequirements({ ...child, description, titleDocumentUrl: url }, [], {
        read: async () => {
          throw new Error("offline");
        },
        classify: async () => null,
      }),
      "unknown",
    );
  }
});

test("a blank child document can fall back to explicit parent requirements", async () => {
  const result = await assessRequirements({ ...child, titleDocumentUrl: "https://example.com/doc" }, [parent], {
    read: async () => " ",
    classify: async () => ({
      result: "covered",
      childId: "child",
      sourceId: "root",
      excerpt: "render the selected avatar",
    }),
  });
  assert.equal(result, "yes");
});
test("keeps unreadable material blocked and excludes broad or explicitly excluded requirements", async () => {
  const no = async () => ({ result: "not-covered", childId: "child", sourceId: "root" });
  assert.equal(
    await assessRequirements(child, [{ ...parent, description: "Improve the avatar experience" }], {
      read: async () => "",
      classify: no,
    }),
    "no",
  );
  assert.equal(
    await assessRequirements(child, [{ ...parent, description: "Preview is explicitly excluded" }], {
      read: async () => "",
      classify: no,
    }),
    "no",
  );
  assert.equal(
    await assessRequirements(child, [{ ...parent, description: "", titleDocumentUrl: "https://example.com/doc" }], {
      read: async () => {
        throw new Error("offline");
      },
      classify: no,
    }),
    "unknown",
  );
});
