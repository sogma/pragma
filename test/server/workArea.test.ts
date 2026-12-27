import { assert, describe, expect, it } from "vitest";
import { type PendingSet, type SpaceFS, WorkAreaError } from "../../src/server/workArea/spaceFS.ts";
import { foldsCase } from "../support/foldingDisk.ts";
import { workAreas } from "../support/workAreaFixtures.ts";

const allow = () => undefined;
const deny = () => {
  throw new WorkAreaError("denied", "Permission revoked");
};

function call(set: PendingSet, callId = "edit") {
  return { set, turnId: "turn", callId };
}

function revision(view: SpaceFS, path: string) {
  const entry = view.stat(path);
  assert(entry);
  return entry.revision;
}

function replace(view: SpaceFS, path: string, content: string) {
  return { kind: "replace", path, content, expected: revision(view, path) } as const;
}

const cast = "Notes/Cast.md";
const scene = "Scene.fountain";
const budget = "Budget.md";
const props = "Notes/Props.md";

describe.each(workAreas)("$storage whole-thread review", ({ create }) => {
  it("binds each thread to one known sandbox and replaces the pending set after a decision", async () => {
    const area = await create();
    const thread = area.thread("A");
    expect(thread.sandboxId).toBe("default");
    expect(() => area.working("missing")).toThrow(/Unknown sandbox/);
    expect(() => area.thread("B", "missing")).toThrow(/Unknown sandbox/);
    const a = area.begin(thread);
    expect(area.begin(thread)).toEqual(a);
    expect(() => area.begin({ ...thread, spaceId: "different" })).toThrow(/Unknown thread/);
    const version = area.review(a);
    await area.decide(version, "discard", allow);
    expect(area.begin(thread).setId).not.toBe(a.setId);
    await expect(area.decide(version, "keep", allow)).rejects.toMatchObject({ code: "closed" });
  });

  it.each(["keep", "discard"] as const)("isolates two variants and a second thread on %s", async (action) => {
    const area = await create(
      { [cast]: "Mara", [scene]: "Original", [budget]: "Draft", [`lib:refs/${cast}`]: "Reference" },
      { sandboxIds: ["other"] },
    );
    const a = area.begin(area.thread("A"));
    const b = area.begin(area.thread("B"));
    const c = area.begin(area.thread("C", "other"));
    expect(() => area.thread("A", "other")).toThrow(/another sandbox/);
    const before = area.working();
    const rename = [replace(before, cast, "Mira"), replace(before, scene, "Mira enters")];
    await area.stage(call(a), rename, allow);
    const stale = area.review(a);
    const edited = area.working();
    await area.save("default", scene, revision(edited, scene), "Mira enters quietly");
    await area.save("default", budget, revision(before, budget), "Final");
    const review = area.review(a);
    await area.stage(call(b), [{ kind: "create", path: props, content: "A book" }], allow);
    const shared = area.working();
    await area.stage(call(c), [replace(area.working("other"), cast, "Maya")], allow);
    const alternate = area.working("other");
    expect(area.working().version).toBe(shared.version);
    expect(shared.readText(cast)).toBe("Mira");
    expect(alternate.readText(cast)).toBe("Maya");
    expect(area.kept().readText(cast)).toBe("Mara");
    expect(area.reviewView(a).stat(props)).toBeUndefined();
    expect(area.reviewView(b).readText(cast)).toBe("Mara");
    expect(shared.list("Notes").map((e) => e.path)).toEqual([cast, props]);
    expect(alternate.list("Notes").map((e) => e.path)).toEqual([cast]);
    expect(shared.readText(`lib:refs/${cast}`)).toBe("Reference");
    expect(review.operations).toMatchObject([
      { by: { kind: "assistant", turn: "turn", call: "edit" } },
      {
        by: { kind: "user" },
        changes: [{ base: before.stat(scene), before: edited.stat(scene), after: shared.stat(scene) }],
      },
    ]);
    await expect(area.decide(stale, action, allow)).rejects.toMatchObject({ code: "conflict" });
    await expect(area.stage(call({ ...a, sandboxId: "other" }), rename, allow)).rejects.toMatchObject({
      code: "closed",
    });
    const decision = await area.decide(review, action, (view) => {
      expect(view.readText(scene)).toBe("Mira enters quietly");
      expect(view.stat(props)).toBeUndefined();
    });
    if (action === "keep") {
      expect(area.kept().readText(scene)).toBe("Mira enters quietly");
      expect(area.kept().readText(cast)).toBe("Mira");
      await expect(area.decide(area.review(c), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    } else {
      expect(area.kept().readText(scene)).toBe("Original");
      expect(area.kept().readText(cast)).toBe("Mara");
      expect(decision.recovery.map((entry) => Buffer.from(area.readVersion(entry)).toString())).toEqual([
        "Mira enters quietly",
      ]);
    }
    expect(area.working("other").readText(cast)).toBe("Maya");
    await area.decide(area.review(c), "discard", allow);
    expect(area.working("other").readText(cast)).toBe(area.kept().readText(cast));
    expect(area.kept().readText(budget)).toBe("Final");
    expect(area.kept().stat(props)).toBeUndefined();
    expect(area.working().readText(props)).toBe("A book");
    expect(edited.readText(scene)).toBe("Mira enters");
    expect(before.readText(budget)).toBe("Draft");
  });

  it("preserves a manual version after a later edit and reveals a newer kept save on Discard", async () => {
    const area = await create({ [cast]: "Mara" }, { sandboxIds: ["other"] });
    const a = area.begin(area.thread("A", "other"));
    const view = () => area.working("other");
    const first = revision(view(), cast);
    await area.stage(call(a), [replace(view(), cast, "Mara")], allow);
    await expect(area.save("other", cast, first, "stale")).rejects.toMatchObject({ code: "conflict" });
    await area.save("other", cast, revision(view(), cast), "Manual");
    await area.stage(call(a, "again"), [replace(view(), cast, "Revised")], allow);
    await area.save("default", cast, first, "Saved elsewhere");
    const review = area.review(a);
    await expect(area.decide(review, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    const result = await area.decide(review, "discard", allow);
    expect(result.recovery.map((entry) => Buffer.from(area.readVersion(entry)).toString())).toEqual(["Manual"]);
    expect(view().readText(cast)).toBe("Saved elsewhere");
  });

  it("requires a pending dependency to be kept separately, even after the user edits the dependent file", async () => {
    const area = await create();
    const a = area.begin(area.thread("A"));
    const b = area.begin(area.thread("B"));
    await area.stage(call(a), [{ kind: "create", path: "Tool.md", content: "new" }], allow);
    await area.stage(call(b), [{ kind: "create", path: "Flow.md", content: "tool", needs: ["Tool.md"] }], allow);
    await area.save("default", "Flow.md", revision(area.working(), "Flow.md"), "My tool");
    const review = area.review(b);
    await expect(area.decide(review, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(area.kept().list("")).toEqual([]);
    await area.decide(area.review(a), "keep", allow);
    await expect(area.decide(review, "keep", deny)).rejects.toMatchObject({ code: "denied" });
    expect(area.kept().stat("Flow.md")).toBeUndefined();
    await area.decide(review, "keep", allow);
    expect(area.kept().readText("Flow.md")).toBe("My tool");
  });
});

describe.each(workAreas)("$storage staging an operation", ({ create }) => {
  it("publishes once, checks authority on retries and rejects another writer without partial changes", async () => {
    const area = await create({ [cast]: "Mara" });
    const a = area.begin(area.thread("A"));
    const b = area.begin(area.thread("B"));
    const edit = [replace(area.working(), cast, "Mira")];
    const receipt = await area.stage(call(a), edit, allow);
    expect(area.review(a).operations[0].operationId).toBe(receipt.operationId);
    await expect(area.stage(call(a), edit, allow)).resolves.toEqual(receipt);
    await expect(area.stage(call(a), edit, deny)).rejects.toMatchObject({ code: "denied" });
    await expect(area.stage(call(a), [replace(area.working(), cast, "Other")], allow)).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      area.stage(
        call(b),
        [{ kind: "create", path: props, content: "new" }, replace(area.working(), cast, "Other")],
        allow,
      ),
    ).rejects.toMatchObject({ code: "owned" });
    expect(area.working().version).toBe(receipt.version);
    expect(area.working().stat(props)).toBeUndefined();
    expect(area.review(b).operations).toEqual([]);
    expect(area.review(a).operations).toHaveLength(1);
  });

  it.skipIf(foldsCase)("names neither of two entries that differ only by case, except as spelled", async () => {
    const view = (await create({ "A.md": "one", "a.md": "two" })).working();
    expect(view.stat("A.md", "held")).toBeUndefined();
    expect(view.stat("A.md", "as-spelled")?.path).toBe("A.md");
  });

  it("checks exact and held spelling, empty files, Unicode equivalents, hidden entries and roots", async () => {
    const area = await create({ "Café.md": "", "lib:refs/A.md": "three" });
    const a = area.begin(area.thread("A"));
    const view = area.working();
    expect(view.stat("cafe\u0301.md", "as-spelled")?.path).toBe("Café.md");
    expect(view.stat("cafe\u0301.md")).toBeUndefined();
    expect(view.stat("lib:refs/a.md", "held")?.path).toBe("lib:refs/A.md");
    expect(view.readText("space:Café.md")).toBe("");
    for (const [path, code] of [
      ["Café.md", "conflict"],
      ["Cafe\u0301.md", "conflict"],
      [".hidden", "invalid"],
      ["../x", "invalid"],
      ["lib:refs/New.md", "denied"],
    ]) {
      await expect(area.stage(call(a), [{ kind: "create", path, content: "new" }], allow)).rejects.toMatchObject({
        code,
      });
    }
    expect(area.review(a).operations).toEqual([]);
  });

  it("moves a folder with its empty children and link rewrite, then detects a new kept child", async () => {
    const area = await create(
      { [cast]: "Mara", "Notes/Empty": null, "Index.md": "[[Notes/Cast]]" },
      { sandboxIds: ["other"] },
    );
    const a = area.begin(area.thread("A"));
    const b = area.begin(area.thread("B"));
    const before = area.working();
    const move = { kind: "move", path: "Notes", to: "notes", expected: revision(before, "Notes") } as const;
    const rewrite = replace(before, "Index.md", "[[notes/Cast]]");
    await expect(area.stage(call(a), [move, { ...rewrite, expected: "stale" }], allow)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(area.working().list("Notes")).toEqual(before.list("Notes"));
    await area.stage(call(a), [move, rewrite], allow);
    const after = area.working();
    expect(after.stat(cast)).toBeUndefined();
    expect(after.stat("Notes")).toBeUndefined();
    expect(after.list("notes/Empty")).toEqual([]);
    expect(after.readText("notes/Cast.md")).toBe("Mara");
    expect(after.readText("Index.md")).toBe("[[notes/Cast]]");
    await expect(
      area.stage(call(b), [{ kind: "create", path: "notes/Extra.md", content: "new" }], allow),
    ).rejects.toMatchObject({ code: "owned" });
    const c = area.begin(area.thread("C", "other"));
    await area.stage(call(c), [{ kind: "create", path: props, content: "new" }], allow);
    await area.decide(area.review(c), "keep", allow);
    await expect(area.decide(area.review(a), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(area.kept().readText(props)).toBe("new");
    expect(area.kept().readText("Index.md")).toBe("[[Notes/Cast]]");
  });

  it("keeps pending children visible when a second sandbox removes their kept parent", async () => {
    const area = await create({ [cast]: "Mara" }, { sandboxIds: ["other"] });
    const a = area.begin(area.thread("A"));
    const b = area.begin(area.thread("B", "other"));
    await area.stage(call(a), [{ kind: "create", path: props, content: "Manual" }], allow);
    await area.stage(
      call(b),
      [{ kind: "delete", path: "Notes", expected: revision(area.working("other"), "Notes") }],
      allow,
    );
    await area.decide(area.review(b), "keep", allow);
    expect(
      area
        .working()
        .list("")
        .map((entry) => entry.path),
    ).toEqual(["Notes"]);
    expect(
      area
        .working()
        .list("Notes")
        .map((entry) => entry.path),
    ).toEqual([props]);
    // The folder is part of what the file needs, so it comes back with it.
    await area.decide(area.review(a), "keep", allow);
    expect(area.kept().readText(props)).toBe("Manual");
    expect(area.kept().stat(cast)).toBeUndefined();
  });

  it("keeps a folder move without changing the snapshot used to validate it", async () => {
    const area = await create({ [cast]: "Mara" });
    const a = area.begin(area.thread("A"));
    const path = "Drafts/Cast.md";
    await area.stage(
      call(a),
      [
        { kind: "mkdir", path: "Drafts" },
        { kind: "move", path: cast, to: path, expected: revision(area.working(), cast) },
      ],
      allow,
    );
    const review = area.review(a);
    expect(review.operations[0].changes[0].after).toEqual(area.working().stat("Drafts"));
    let inspected: SpaceFS | undefined;
    await area.decide(review, "keep", (view) => {
      inspected = view;
    });
    expect(inspected?.stat(path)?.sources).toEqual([cast]);
    expect(area.kept().stat(path)?.sources).toBeUndefined();
    expect(area.kept().readText(path)).toBe("Mara");
    expect(area.kept().list("Notes")).toEqual([]);
  });

  it("brings a moved folder's own folders along, for what the operation puts there next", async () => {
    const area = await create({ [cast]: "Mara" });
    const a = area.begin(area.thread("A"));
    const { revision: expected } = area.working().stat("Notes") ?? {};
    assert(expected);
    await area.stage(
      call(a),
      [
        { kind: "move", path: "Notes", to: "Old/Drafts/Notes", expected },
        { kind: "create", path: "Old/Drafts/Index.md", content: "Index" },
      ],
      allow,
    );
    await area.decide(area.review(a), "keep", allow);
    expect(area.kept().readText("Old/Drafts/Notes/Cast.md")).toBe("Mara");
    expect(area.kept().readText("Old/Drafts/Index.md")).toBe("Index");
    expect(area.kept().stat("Notes")).toBeUndefined();
    const b = area.begin(area.thread("B"));
    const { revision: moved } = area.working().stat("Old") ?? {};
    assert(moved);
    const clash = [
      { kind: "move", path: "Old", to: "Archive/Old", expected: moved },
      { kind: "create", path: "ARCHIVE/Index.md", content: "Index" },
    ] as const;
    await expect(area.stage(call(b), clash, allow)).rejects.toMatchObject({ code: "conflict" });
  });

  it("brings a new file's folders with it, never one that reads as an entry already there", async () => {
    const area = await create({ [cast]: "Mara", [budget]: "Draft" }, { sandboxIds: ["other"] });
    const a = area.begin(area.thread("A"));
    const make = (set: PendingSet, path: string) =>
      area.stage(call(set, path), [{ kind: "create", path, content: "New" }], allow);
    for (const path of ["notes/Props.md", "Budget.md/Props.md", "NOTES/Old/Props.md"]) {
      await expect(make(a, path), path).rejects.toMatchObject({ code: "conflict" });
    }
    await make(a, "Story/Two.md");
    const b = area.begin(area.thread("B", "other"));
    await make(b, "story/One.md");
    await area.decide(area.review(b), "keep", allow);
    // The folder it brings is taken in another spelling since.
    await expect(area.decide(area.review(a), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    expect(area.kept().stat("Story/Two.md")).toBeUndefined();
  });

  it("pins immutable media ranges across a pending removal", async () => {
    const content = new Uint8Array([1, 2, 3, 4]);
    const area = await create({ "Clip.mp4": content });
    const before = area.working();
    const a = area.begin(area.thread("A"));
    await area.stage(call(a), [{ kind: "delete", path: "Clip.mp4", expected: revision(before, "Clip.mp4") }], allow);
    content.fill(0);
    before.readBytes("Clip.mp4").fill(0);
    expect(before.readBytes("Clip.mp4", { start: 1, end: 2 })).toEqual(new Uint8Array([2, 3]));
    expect(() => before.readBytes("Clip.mp4", { start: 1, end: 4 })).toThrow(/range/);
    expect(area.working().list("")).toEqual([]);
    expect(() => area.working().readBytes("Clip.mp4")).toThrow(/No such entry/);
    expect(area.kept().readBytes("Clip.mp4")).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});
