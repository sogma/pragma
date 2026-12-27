// @vitest-environment jsdom
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SkillEntry, SkillsResponse } from "../../../../src/protocol/api.ts";

let answer: SkillsResponse;
let failing = false;

// What the section follows, as the change ask would tell it.
let followed: { readAt: () => string | undefined; onChanged: () => void } | undefined;
const { createThreadReviews } = await import("../../../../web/services/threadReviews.ts");
const reviews = createThreadReviews(() => undefined);

vi.mock("../../../../web/services/spaceChanges.ts", () => ({
  spaceChanges: {
    get reviews() {
      return reviews;
    },
    followSkills: (readAt: () => string | undefined, onChanged: () => void) => {
      followed = { readAt, onChanged };
      return () => undefined;
    },
  },
}));

vi.mock("../../../../web/core/apiClient.ts", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../../../../web/core/apiClient.ts")>()).ApiError,
  SaveConflictError: (await importOriginal<typeof import("../../../../web/core/apiClient.ts")>()).SaveConflictError,
  fetchSkills: vi.fn(async () => {
    if (failing) throw new Error("down");
    return answer;
  }),
  postNewSkill: vi.fn(async (name: string) => ({ address: `.agents/skills/${name}/SKILL.md` })),
  postRenameSkill: vi.fn(async () => undefined),
  postDeleteSkill: vi.fn(async () => undefined),
  postRestoreSkill: vi.fn(async (_entry: string, name: string) => ({ address: `.agents/skills/${name}/SKILL.md` })),
  postAdoptSkill: vi.fn(async (_from: string, name: string) => ({ address: `.agents/skills/${name}/SKILL.md` })),
  postImportSkill: vi.fn(async (name: string) => ({ address: `.agents/skills/${name}/SKILL.md` })),
  fetchFile: vi.fn(),
  fetchLinkedFrom: vi.fn(async () => ({ files: [], links: 0 })),
  // The space's tree takes these as it loads.
  fetchLibraryTree: vi.fn(),
  fetchLibraryPaths: vi.fn(),
}));

const {
  ApiError,
  SaveConflictError,
  fetchFile,
  fetchLinkedFrom,
  fetchSkills,
  postAdoptSkill,
  postImportSkill,
  postNewSkill,
  postRenameSkill,
  postDeleteSkill,
  postRestoreSkill,
} = await import("../../../../web/core/apiClient.ts");
const { DRAGGED_ENTRY_TYPE, noteDragInFlight, SELECTION_DRAG_TYPE } = await import("../../../../web/core/paths.ts");
const { notifyWritten } = await import("../../../../web/core/written.ts");
const { createSkillsSection } = await import("../../../../web/view/sidebar/skills.ts");
const { createActiveRowMarker } = await import("../../../../web/view/treeRows.ts");
type FormOptions = import("../../../../web/services/dialog.ts").FormOptions;
type ConfirmOptions = import("../../../../web/services/dialog.ts").ConfirmOptions;
type PromptOptions = import("../../../../web/services/dialog.ts").PromptOptions;
type MenuItem = import("../../../../web/services/menus.ts").MenuItem;
const { createSaveQueue } = await import("../../../../web/services/saveQueue.ts");

const review: SkillEntry = {
  folder: "review",
  name: "review",
  description: "Reviews a draft.",
  problems: [],
  private: false,
  files: [{ path: "SKILL.md" }, { path: "references/pacing.md" }, { path: "references/kept.md", private: true }],
};

function section() {
  const trustSpace = vi.fn(async () => {});
  const tabs = {
    openSkill: vi.fn(async () => {}),
    repath: vi.fn(() => true),
    followMove: vi.fn(async () => {}),
    dropDeleted: vi.fn(),
  };
  const openSkill = tabs.openSkill;
  // The dialogs opened, kept so a test can fill and submit them.
  let form: FormOptions | undefined;
  let confirm: ConfirmOptions | undefined;
  let prompt: PromptOptions | undefined;
  const dialog = {
    form: vi.fn(async (options: FormOptions) => {
      form = options;
      return null;
    }),
    confirm: vi.fn(async (options: ConfirmOptions) => {
      confirm = options;
      return false;
    }),
    prompt: vi.fn(async (options: PromptOptions) => {
      prompt = options;
      return null;
    }),
  };
  // The items a row's right-click opened.
  let menu: MenuItem[] = [];
  const contextMenu = {
    open: vi.fn((options: { items?: MenuItem[] }) => {
      menu = options.items ?? [];
    }),
  };
  let trash = true;
  const putFile = vi.fn(async () => ({ revision: "saved" }));
  const queue = createSaveQueue({ putFile });
  const setCount = vi.fn();
  const skills = createSkillsSection({
    spaceTrust: () => ({ askForOpenSpace: trustSpace }),
    dialog: () => dialog,
    tabs: () => tabs,
    contextMenu,
    moveToTrash: { get: () => trash },
    withMove: queue.withMove,
  });
  skills.showCountIn(setCount);
  const body = skills.body;
  const rows = () => [...body.querySelectorAll<HTMLElement>(".skill-row > .node-label")];
  const message = () => body.querySelector<HTMLElement>(".section-message");
  const trust = () => body.querySelector<HTMLElement>(".skills-trust");
  return {
    skills,
    body,
    rows,
    message,
    trust,
    trustSpace,
    openSkill,
    tabs,
    queue,
    putFile,
    setCount,
    form: () => form,
    confirm: () => confirm,
    prompt: () => prompt,
    followed: () => followed,
    setTrash: (on: boolean) => {
      trash = on;
    },
    contextMenu,
    // The row's right-click menu, as labels, and a way to pick one.
    menu: (row: HTMLElement) => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      return menu;
    },
  };
}

const run = (items: MenuItem[], label: string) => {
  const item = items.find((each) => (typeof each.label === "string" ? each.label : "") === label);
  return item?.run?.({} as never, undefined);
};
// A command's item is named by its command, which the menu labels.
const labelsOf = (items: MenuItem[]) => items.map((item) => item.label ?? item.command);
const argsOf = (items: MenuItem[]) => items.map((item) => item.arg);
const fileRow = (body: HTMLElement, path: string) =>
  [...body.querySelectorAll<HTMLElement>(".skill-file > .node-label")].find(
    (label) => label.querySelector(".node-name")?.textContent === path,
  );

const outline: SkillEntry = {
  folder: "outline",
  name: "outline",
  description: "Outlines a draft.",
  problems: [],
  private: false,
  files: [{ path: "SKILL.md" }],
};

describe("the user's own skills in the section", () => {
  beforeEach(() => {
    failing = false;
    answer = { version: "v1", trusted: true, skills: [review], user: [outline, { ...review, description: "Mine." }] };
  });

  const groups = (body: HTMLElement) =>
    [...body.querySelectorAll<HTMLElement>(".skills-group")].map((group) => ({
      title: group.querySelector<HTMLElement>(".skills-group-title")?.hidden
        ? undefined
        : group.querySelector(".skills-group-title")?.textContent,
      shown: !group.hidden,
      skills: [...group.querySelectorAll(".skill-row > .node-label .node-name")].map((name) => name.textContent),
    }));

  it("follow the space's in a User group, counted with them", async () => {
    const { body, rows, setCount } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    expect(groups(body)).toEqual([
      { title: "Space", shown: true, skills: ["review"] },
      { title: "User", shown: true, skills: ["outline", "review"] },
    ]);
    expect(setCount).toHaveBeenLastCalledWith("3");
  });

  it("marks a file with a change waiting, and its skill while the skill is shut", async () => {
    answer = { version: "v1", trusted: true, skills: [review], user: [review] };
    const { body, rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const waiting = { id: "one", setId: "set", version: 1, jobs: 0, recoveries: 0 };
    const [head, pacing] = ["SKILL.md", "references/pacing.md"].map((file) => `.agents/skills/review/${file}`);
    reviews.update([{ ...waiting, changes: [{ path: pacing, kind: "edit" }] }]);
    onTestFinished(() => reviews.update([]));
    const dots = () => [...body.querySelectorAll<HTMLElement>(".skill-row > .node-label > .node-pending")];
    // The user's own skill of the same name wears none.
    expect(dots().map((dot) => dot.dataset.pending)).toEqual(["edit"]);
    expect(rows()[0].contains(dots()[0])).toBe(true);
    rows()[0].click();
    const file = (address: string) => body.querySelector<HTMLElement>(`.skill-file > [data-address="${address}"]`);
    const mark = file(pacing)?.querySelector<HTMLElement>(".pending-mark");
    expect(mark?.getAttribute("aria-label")).toBe("Edited: review changes");
    expect(file(pacing)?.parentElement?.dataset.pending).toBe("edit");
    expect(file(head)?.querySelector(".pending-mark")).toBeNull();
    const opened = vi.fn();
    reviews.onOpen(opened);
    mark?.click();
    expect(opened).toHaveBeenCalledWith("one", pacing);
    reviews.update([]);
    expect(dots()).toEqual([]);
    expect(body.querySelector(".pending-mark")).toBeNull();
  });

  it("show no group headings while the setting is off", async () => {
    answer = { version: "v1", trusted: true, skills: [review] };
    const { body, rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(groups(body)).toEqual([
      { title: undefined, shown: true, skills: ["review"] },
      { title: "User", shown: false, skills: [] },
    ]);
  });

  it("say so when the folder holds none", async () => {
    answer = { version: "v1", trusted: true, skills: [review], user: [] };
    const { body, rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const message = body.querySelector<HTMLElement>(".skills-group.is-user .section-message");
    expect(message?.hidden).toBe(false);
    expect(message?.textContent).toBe("No user skills yet.");
  });

  it("mark one the space has a skill of the same name for", async () => {
    const { rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const marks = rows().map((row) => row.querySelector<HTMLElement>(".skill-mark")?.dataset.mark);
    expect(marks).toEqual([undefined, undefined, "shadowed"]);
    expect(rows()[2].querySelector<HTMLElement>(".skill-mark")?.dataset.tooltip).toBe(
      "This space has its own “review” skill, so this one isn't used here.",
    );
  });

  it("open apart from the space's skill of the same name, its files by their user: address", async () => {
    const { body, rows, openSkill } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    rows()[2].click();
    expect(rows().map((row) => row.getAttribute("aria-expanded"))).toEqual(["false", "false", "true"]);
    body.querySelector<HTMLElement>(".skill-file > .node-label")?.click();
    expect(openSkill).toHaveBeenLastCalledWith("user:.agents/skills/review/SKILL.md", undefined);
  });

  // Pragma only reads them: the folder is where one is edited.
  it("rename and delete nothing, their menu showing the folder and copying its path", async () => {
    const { rows, menu } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const items = menu(rows()[1]);
    expect(labelsOf(items)).toEqual(["file.revealInFolder", "Copy path"]);
    expect(argsOf(items)).toEqual([
      { folder: "user:.agents/skills/outline" },
      { folder: "user:.agents/skills/outline" },
    ]);
  });

  it("offer a file's ways to open, then its folder in place of its history, and only those two for a script", async () => {
    answer = { ...answer, user: [{ ...outline, files: [{ path: "SKILL.md" }, { path: "run.py" }] }] };
    const { body, rows, menu } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    rows()[1].click();
    const skillFile = { file: "user:.agents/skills/outline/SKILL.md" };
    const items = menu(fileRow(body, "SKILL.md") as HTMLElement);
    expect(labelsOf(items)).toEqual(["editor.openInNewTab", "editor.openToSide", "file.revealInFolder", "Copy path"]);
    expect(argsOf(items)).toEqual([skillFile, skillFile, skillFile, skillFile]);
    expect(labelsOf(menu(fileRow(body, "run.py") as HTMLElement))).toEqual(["file.revealInFolder", "Copy path"]);
  });
});

describe("the Skills section", () => {
  beforeEach(() => {
    failing = false;
    answer = { version: "v1", trusted: true, skills: [review] };
    vi.mocked(fetchSkills).mockClear();
  });

  it("lists each skill with its description, and counts them", async () => {
    const { rows, setCount, trust } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].querySelector(".node-name")?.textContent).toBe("review");
    expect(rows()[0].querySelector(".skill-description")?.textContent).toBe("Reviews a draft.");
    expect(rows()[0].querySelector(".skill-mark")).toBeNull();
    expect(setCount).toHaveBeenLastCalledWith("1");
    expect(trust()?.hidden).toBe(true);
  });

  // History marks a skill's file it can't find as deleted, so a list not
  // yet read must not say a file is gone.
  it("says whether its skills hold a file by its address, and that they do before a list has come", async () => {
    failing = true;
    const { skills } = section();
    expect(skills.holds(".agents/skills/gone/SKILL.md")).toBe(true);
    failing = false;
    skills.refresh();
    await vi.waitFor(() => expect(skills.holds(".agents/skills/gone/SKILL.md")).toBe(false));
    expect(skills.holds(".agents/skills/review/references/pacing.md")).toBe(true);
    expect(skills.holds(".agents/skills/review/references/other.md")).toBe(false);
  });

  it("opens a skill to its files, a private one marked", async () => {
    const { body, rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();
    const files = [...body.querySelectorAll<HTMLElement>(".skill-file > .node-label")];
    expect(files.map((file) => file.querySelector(".node-name")?.textContent)).toEqual([
      "SKILL.md",
      "references/pacing.md",
      "references/kept.md",
    ]);
    expect(files.map((file) => file.querySelector<HTMLElement>(".skill-mark")?.dataset.mark)).toEqual([
      undefined,
      undefined,
      "private",
    ]);
    expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
    rows()[0].click();
    expect(body.querySelectorAll(".skill-file")).toHaveLength(0);
  });

  it("opens a skill's Markdown files in tabs, and lists any other file only", async () => {
    answer = { version: "v1", trusted: true, skills: [{ ...review, files: [...review.files, { path: "run.py" }] }] };
    const { body, rows, openSkill } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();
    const file = (path: string) => fileRow(body, path);
    file("references/pacing.md")?.click();
    expect(openSkill).toHaveBeenLastCalledWith(".agents/skills/review/references/pacing.md", undefined);
    file("run.py")?.click();
    expect(openSkill).toHaveBeenCalledTimes(1);
    expect(file("run.py")?.getAttribute("role")).toBeNull();
  });

  it("opens a Markdown file in a new tab or beside, as the click or the Enter asks", async () => {
    const { body, rows, openSkill } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();
    const label = fileRow(body, "SKILL.md") as HTMLElement;
    const opened = () => openSkill.mock.calls.at(-1) as unknown[];
    label.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    expect(opened()).toEqual([".agents/skills/review/SKILL.md", "tab"]);
    label.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, altKey: true }));
    expect(opened()[1]).toBe("side");
    label.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(opened()[1]).toBe("tab");
    label.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, altKey: true }));
    expect(opened()[1]).toBe("side");
    label.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(opened()[1]).toBeUndefined();
    label.dispatchEvent(new KeyboardEvent("keydown", { key: " ", ctrlKey: true }));
    expect(opened()[1]).toBeUndefined();
    expect(openSkill).toHaveBeenCalledTimes(6);
  });

  it("offers a Markdown file's ways to open, its history and its path, and only its path for a script", async () => {
    answer = { version: "v1", trusted: true, skills: [{ ...review, files: [...review.files, { path: "run.py" }] }] };
    const { body, rows, menu } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();
    const items = menu(fileRow(body, "references/pacing.md") as HTMLElement);
    expect(labelsOf(items)).toEqual(["editor.openInNewTab", "editor.openToSide", "history.reveal", "Copy path"]);
    expect(argsOf(items)).toEqual(Array(4).fill({ file: ".agents/skills/review/references/pacing.md" }));
    expect(items.slice(0, 2)).toMatchObject([
      { clicks: ["Mod+Click", "Middle-click"], keys: ["Mod+Enter"] },
      { clicks: ["Mod+Alt+Click"], keys: ["Mod+Alt+Enter"] },
    ]);
    const script = menu(fileRow(body, "run.py") as HTMLElement);
    expect(labelsOf(script)).toEqual(["Copy path"]);
    expect(argsOf(script)).toEqual([{ file: ".agents/skills/review/run.py" }]);
  });

  it("marks a skill file's row while its tab shows, as the open tab's highlight says", async () => {
    answer = { version: "v1", trusted: true, skills: [review] };
    const { skills, body, rows } = section();
    const marker = createActiveRowMarker(body);
    skills.showActiveFrom(marker);
    marker.set(".agents/skills/review/references/pacing.md");
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].click();
    const active = () =>
      [...body.querySelectorAll(".skill-file > .node-label.active")].map(
        (el) => el.querySelector(".node-name")?.textContent,
      );
    expect(active()).toEqual(["references/pacing.md"]);
    marker.set(".agents/skills/review/SKILL.md");
    expect(active()).toEqual(["SKILL.md"]);
    marker.set("notes/a.md");
    expect(active()).toEqual([]);
  });

  it("makes a skill from its name and description, and opens its SKILL.md", async () => {
    const { skills, form, openSkill } = section();
    skills.actions[0].click();
    const opened = form();
    expect(opened?.fields.map((field) => field.id)).toEqual(["name", "description"]);
    expect(opened?.validate?.({ name: "Review Draft", description: "Reviews." })).toBe(
      "Its name takes only lowercase letters, digits and single hyphens",
    );
    expect(opened?.validate?.({ name: "review-draft", description: " " })).toBe(
      "Say what the skill does, and when to use it.",
    );
    expect(await opened?.submit?.({ name: "review-draft", description: " Reviews a draft. " })).toBeUndefined();
    expect(postNewSkill).toHaveBeenLastCalledWith("review-draft", "Reviews a draft.");
    expect(openSkill).toHaveBeenLastCalledWith(".agents/skills/review-draft/SKILL.md");

    vi.mocked(postNewSkill).mockRejectedValueOnce(new Error("A skill named “review-draft” is already here"));
    expect(await opened?.submit?.({ name: "review-draft", description: "Again." })).toBe(
      "A skill named “review-draft” is already here",
    );
  });

  it("renames a skill in its row and takes its tabs and edits along", async () => {
    const { rows, menu, tabs, queue, putFile } = section();
    const file = ".agents/skills/review/guide.md";
    queue.noteRevision(file, "before");
    vi.mocked(postRenameSkill).mockImplementationOnce(async () => queue.schedule(file, "edited"));
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const items = menu(rows()[0]);
    expect(labelsOf(items)).toEqual(["Rename…", "file.revealInFolder", "Copy path", "Move to trash"]);
    expect(argsOf(items).slice(1, 3)).toEqual([
      { folder: ".agents/skills/review" },
      { folder: ".agents/skills/review" },
    ]);
    run(items, "Rename…");
    const input = rows()[0].querySelector("input");
    expect(input?.value).toBe("review");
    if (!input) return;
    input.value = " critique ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(tabs.followMove).toHaveBeenCalledWith(".agents/skills/critique"));
    expect(await queue.flush()).toBe(true);
    expect(putFile).toHaveBeenCalledExactlyOnceWith(".agents/skills/critique/guide.md", "edited", "before", undefined);
    expect(postRenameSkill).toHaveBeenLastCalledWith("review", "critique");
    expect(tabs.repath).toHaveBeenLastCalledWith(".agents/skills/review", ".agents/skills/critique");
  });

  it("renames nothing on Escape, an unchanged name, a refused name, or edits still unsaved", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    vi.mocked(postRenameSkill).mockClear();
    const { rows, menu, queue, putFile } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const typeName = (value: string, key = "Enter") => {
      run(menu(rows()[0]), "Rename…");
      const input = rows()[0].querySelector("input");
      if (!input) throw new Error("no field");
      input.value = value;
      input.dispatchEvent(new KeyboardEvent("keydown", { key }));
    };
    typeName("critique", "Escape");
    expect(rows()[0].querySelector("input")).toBeNull();
    typeName("review");
    typeName("Critique");
    expect(alert).toHaveBeenLastCalledWith("Its name takes only lowercase letters, digits and single hyphens");
    putFile.mockRejectedValueOnce(new SaveConflictError("changed", 409));
    queue.schedule(".agents/skills/review/SKILL.md", "edited");
    typeName("critique");
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
    expect(alert.mock.calls[1][0]).toContain("has a save conflict");
    expect(postRenameSkill).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it("moves a skill to the trash, or deletes it, as the setting says when asked, and closes its tabs", async () => {
    const { rows, menu, confirm, tabs, setTrash } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    run(menu(rows()[0]), "Move to trash");
    expect(confirm()).toMatchObject({ title: 'Move "review" skill to trash', confirmLabel: "Move to trash" });
    await confirm()?.action?.();
    expect(postDeleteSkill).toHaveBeenLastCalledWith("review", true);
    expect(tabs.dropDeleted).toHaveBeenLastCalledWith(".agents/skills/review");

    setTrash(false);
    const items = menu(rows()[0]);
    expect(labelsOf(items)).toEqual(["Rename…", "file.revealInFolder", "Copy path", "Delete"]);
    run(items, "Delete");
    expect(confirm()).toMatchObject({ title: 'Delete "review" skill', confirmLabel: "Delete", danger: true });
    await confirm()?.action?.();
    expect(postDeleteSkill).toHaveBeenLastCalledWith("review", false);
  });

  it("restores a skill under its SKILL.md's name, asking for another when that one is taken", async () => {
    const { skills, prompt } = section();
    await skills.restore({ name: "review 2", type: "directory", skill: { name: "outline" } });
    expect(postRestoreSkill).toHaveBeenLastCalledWith("review 2", "outline");
    expect(prompt()).toBeUndefined();

    vi.mocked(postRestoreSkill).mockRejectedValueOnce(new ApiError("A skill named “review” is already here", 409));
    await skills.restore({ name: "review 2", type: "directory", skill: { name: "review" } });
    expect(prompt()).toMatchObject({
      title: "Restore skill",
      message: "A skill named “review” is already here. Restore this one under another name.",
      value: "review",
    });
    expect(prompt()?.validate?.("Review 2")).toBe("Its name takes only lowercase letters, digits and single hyphens");
    expect(await prompt()?.submit?.(" review-again ")).toBeUndefined();
    expect(postRestoreSkill).toHaveBeenLastCalledWith("review 2", "review-again");
  });

  it("asks for a name when the trashed SKILL.md gives none the format takes", async () => {
    const { skills, prompt } = section();
    await skills.restore({ name: "notes", type: "directory", skill: {} });
    expect(prompt()).toMatchObject({
      value: "",
      message: "Give it a name: lowercase letters, digits and single hyphens.",
    });
    vi.mocked(postRestoreSkill).mockRejectedValueOnce(new Error("A skill named “notes” is already here"));
    expect(await prompt()?.submit?.("notes")).toBe("A skill named “notes” is already here");
  });

  it("reads the skills again when this window writes one", async () => {
    const { rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const reads = vi.mocked(fetchSkills).mock.calls.length;
    notifyWritten(["notes/a.md"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(fetchSkills).mock.calls.length).toBe(reads);
    // Every section made in this file hears it, so only a rise is counted.
    notifyWritten([".agents/skills/outline/SKILL.md"]);
    await vi.waitFor(() => expect(vi.mocked(fetchSkills).mock.calls.length).toBeGreaterThan(reads));
  });

  it("marks a skill that breaks the format with each problem, and one kept from models", async () => {
    answer = {
      version: "v1",
      trusted: true,
      skills: [
        { ...review, problems: ["Its frontmatter has no name", "It's named “x”, not after its folder"], private: true },
      ],
    };
    const { rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const marks = [...rows()[0].querySelectorAll<HTMLElement>(".skill-mark")];
    expect(marks.map((mark) => mark.dataset.mark)).toEqual(["problem", "private"]);
    expect(marks[0].dataset.tooltip).toBe("Its frontmatter has no name\nIt's named “x”, not after its folder");
    expect(marks[0].dataset.tooltipLook).toBe("warning");
  });

  it("says when there are none, when the folder is a link, and when it can't read them", async () => {
    answer = { version: "v1", trusted: true, skills: [] };
    const empty = section();
    await vi.waitFor(() => expect(empty.message()?.hidden).toBe(false));
    expect(empty.message()?.textContent).toBe("No skills yet.");
    expect(empty.setCount).toHaveBeenLastCalledWith("");

    answer = { version: "v1", trusted: true, linked: ".agents", skills: [] };
    const linked = section();
    await vi.waitFor(() =>
      expect(linked.message()?.textContent).toBe(
        ".agents is a link, which Pragma doesn't follow, so its skills aren't listed.",
      ),
    );

    failing = true;
    const down = section();
    await vi.waitFor(() => expect(down.message()?.textContent).toBe("Couldn't read the skills."));
  });

  it("offers to trust a space nobody trusted, and reads the skills again once asked", async () => {
    answer = { version: "v1", trusted: false, skills: [review] };
    const { trust, trustSpace, rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(trust()?.hidden).toBe(false);
    expect(trust()?.textContent).toContain("The assistant uses these skills only once you trust this space.");

    answer = { version: "v1", trusted: true, skills: [review] };
    trust()?.querySelector("button")?.click();
    expect(trustSpace).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(trust()?.hidden).toBe(true));
  });

  it("says why the space couldn't be trusted", async () => {
    answer = { version: "v1", trusted: false, skills: [review] };
    const { trust, trustSpace, rows } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    trustSpace.mockRejectedValueOnce(new Error("This space isn't registered."));
    trust()?.querySelector("button")?.click();
    await vi.waitFor(() =>
      expect(trust()?.querySelector(".is-error")?.textContent).toBe("This space isn't registered."),
    );
  });

  it("follows the skills from the version its list was read at, and reads them again on a change", async () => {
    const { followed, rows } = section();
    expect(followed()?.readAt()).toBeUndefined();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(followed()?.readAt()).toBe("v1");

    answer = { version: "v2", trusted: true, skills: [{ ...review, description: "Reviews a story." }] };
    followed()?.onChanged();
    await vi.waitFor(() => expect(rows()[0].querySelector(".skill-description")?.textContent).toBe("Reviews a story."));
    expect(followed()?.readAt()).toBe("v2");

    // A failed read keeps the version, so the next change is still noticed.
    failing = true;
    followed()?.onChanged();
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(followed()?.readAt()).toBe("v2");
  });
});

// A drag as the section's handlers read it: its types, what `getData` gives
// at the drop, and a dropped folder's entries for a drag from the computer.
function drag(types: string[], data: Record<string, string> = {}, items: unknown[] = []) {
  const transfer = { types, items, dropEffect: "none", getData: (type: string) => data[type] ?? "" };
  const event = { dataTransfer: transfer, defaultPrevented: false, preventDefault: () => undefined };
  event.preventDefault = () => {
    event.defaultPrevented = true;
  };
  return event as unknown as DragEvent & { dataTransfer: typeof transfer };
}

type FakeEntry = { name: string; isFile: boolean; isDirectory: boolean };

function fileEntry(name: string, text: string): FakeEntry {
  return {
    name,
    isFile: true,
    isDirectory: false,
    file: (take: (file: File) => void) => take(new File([text], name)),
  } as FakeEntry;
}

// Its entries in two batches, as a reader may hand them over.
function folderEntry(name: string, children: FakeEntry[]): FakeEntry {
  const batches = [children.slice(0, 1), children.slice(1), []];
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => ({ readEntries: (take: (entries: FakeEntry[]) => void) => take(batches.shift() ?? []) }),
  } as FakeEntry;
}

const asItem = (entry: FakeEntry) => ({ kind: "file", webkitGetAsEntry: () => entry });
const decoded = (content: string) => Buffer.from(content, "base64").toString("utf8");

describe("a folder dropped on the Skills section", () => {
  beforeEach(() => {
    answer = { version: "v1", trusted: true, skills: [review] };
    noteDragInFlight(undefined);
    vi.mocked(postImportSkill).mockClear();
    vi.mocked(postAdoptSkill).mockClear();
    vi.spyOn(window, "alert").mockImplementation(() => undefined);
  });

  it("is taken from the computer or the space tree, never a library's or several picked together", () => {
    const { skills } = section();
    const desktop = drag(["Files"]);
    skills.dragOver(desktop);
    expect([desktop.defaultPrevented, desktop.dataTransfer.dropEffect]).toEqual([true, "copy"]);

    noteDragInFlight("drafts/review");
    const fromTree = drag([DRAGGED_ENTRY_TYPE, "text/plain"]);
    skills.dragOver(fromTree);
    expect([fromTree.defaultPrevented, fromTree.dataTransfer.dropEffect]).toEqual([true, "move"]);
    const together = drag([DRAGGED_ENTRY_TYPE, SELECTION_DRAG_TYPE, "text/plain"]);
    skills.dragOver(together);
    expect(together.defaultPrevented).toBe(false);

    noteDragInFlight("lib:refs/review");
    const fromLibrary = drag([DRAGGED_ENTRY_TYPE, "text/plain"]);
    skills.dragOver(fromLibrary);
    expect(fromLibrary.defaultPrevented).toBe(false);
    const words = drag(["text/plain"]);
    skills.dragOver(words);
    expect(words.defaultPrevented).toBe(false);
  });

  it("comes in from the computer under its SKILL.md's name, its hidden entries left behind", async () => {
    const { skills } = section();
    const head = "---\nname: review-draft\ndescription: Reviews.\n---\n";
    const folder = folderEntry("Review Draft", [
      fileEntry("SKILL.md", head),
      folderEntry("references", [fileEntry("pacing.md", "Pacing.\n")]),
      folderEntry(".git", [fileEntry("HEAD", "ref")]),
    ]);
    skills.drop(drag(["Files"], {}, [asItem(folder), asItem(fileEntry("loose.md", ""))]));
    await vi.waitFor(() => expect(postImportSkill).toHaveBeenCalledOnce());
    const [name, files] = vi.mocked(postImportSkill).mock.calls[0];
    expect(name).toBe("review-draft");
    expect(files.map((file) => [file.path, decoded(file.content)])).toEqual([
      ["SKILL.md", head],
      ["references/pacing.md", "Pacing.\n"],
    ]);
  });

  it("asks a name for one whose SKILL.md names none the format takes, showing its folder's", async () => {
    const { skills, prompt } = section();
    const folder = folderEntry("Review Draft", [fileEntry("SKILL.md", "---\ndescription: Reviews.\n---\n")]);
    skills.drop(drag(["Files"], {}, [asItem(folder)]));
    await vi.waitFor(() => expect(prompt()).toMatchObject({ title: "Add skill", value: "Review Draft" }));
    expect(postImportSkill).not.toHaveBeenCalled();
    expect(await prompt()?.submit?.("review-draft")).toBeUndefined();
    expect(postImportSkill).toHaveBeenLastCalledWith("review-draft", expect.any(Array));
  });

  it("refuses loose files, and a folder with no SKILL.md", async () => {
    const { skills } = section();
    skills.drop(drag(["Files"], {}, [asItem(fileEntry("loose.md", ""))]));
    expect(window.alert).toHaveBeenLastCalledWith("Drop a skill's folder: one holding a SKILL.md.");
    skills.drop(drag(["Files"], {}, [asItem(folderEntry("notes", [fileEntry("a.md", "")]))]));
    await vi.waitFor(() =>
      expect(window.alert).toHaveBeenLastCalledWith("“notes” holds no SKILL.md, so it can't be a skill."),
    );
    expect(postImportSkill).not.toHaveBeenCalled();
  });

  it("moves in from the space tree after unsaved edits are written, closing its tabs", async () => {
    const { skills, tabs, queue, putFile, confirm } = section();
    queue.schedule("drafts/review/guide.md", "before");
    vi.mocked(postAdoptSkill).mockImplementationOnce(async () => {
      queue.schedule("drafts/review/guide.md", "during");
      return { address: ".agents/skills/review-notes/SKILL.md" };
    });
    vi.mocked(fetchFile).mockResolvedValueOnce({
      kind: "text",
      content: "---\nname: review-notes\ndescription: Notes.\n---\n",
    } as never);
    noteDragInFlight("drafts/review");
    skills.drop(drag([DRAGGED_ENTRY_TYPE], { "text/plain": "drafts/review", [DRAGGED_ENTRY_TYPE]: "directory" }));
    await vi.waitFor(() => expect(postAdoptSkill).toHaveBeenLastCalledWith("drafts/review", "review-notes"));
    expect(fetchFile).toHaveBeenLastCalledWith("drafts/review/SKILL.md");
    expect(await queue.flush()).toBe(true);
    expect(putFile).toHaveBeenNthCalledWith(1, "drafts/review/guide.md", "before", undefined, undefined);
    expect(putFile).toHaveBeenNthCalledWith(2, ".agents/skills/review-notes/guide.md", "during", "saved", undefined);
    expect(confirm()).toBeUndefined();
    expect(tabs.dropDeleted).toHaveBeenLastCalledWith("drafts/review");
  });

  it("asks first when links into the folder would break", async () => {
    const { skills, confirm } = section();
    vi.mocked(fetchFile).mockResolvedValueOnce({ kind: "text", content: "---\nname: review\n---\n" } as never);
    vi.mocked(fetchLinkedFrom).mockResolvedValueOnce({ files: ["chapter.md"], links: 1 });
    skills.drop(drag([DRAGGED_ENTRY_TYPE], { "text/plain": "drafts/review", [DRAGGED_ENTRY_TYPE]: "directory" }));
    await vi.waitFor(() =>
      expect(confirm()).toMatchObject({
        title: 'Move "review" folder to Skills',
        warning: 'Linked from 1 file: "chapter.md". That link will break.',
      }),
    );
    expect(postAdoptSkill).not.toHaveBeenCalled();
  });

  it("refuses a file from the tree, and a folder with no SKILL.md", async () => {
    const { skills } = section();
    skills.drop(drag([DRAGGED_ENTRY_TYPE], { "text/plain": "note.md", [DRAGGED_ENTRY_TYPE]: "file" }));
    expect(window.alert).toHaveBeenLastCalledWith("Only a folder holding a SKILL.md can become a skill.");
    vi.mocked(fetchFile).mockRejectedValueOnce(new Error("Not found"));
    skills.drop(drag([DRAGGED_ENTRY_TYPE], { "text/plain": "notes", [DRAGGED_ENTRY_TYPE]: "directory" }));
    await vi.waitFor(() =>
      expect(window.alert).toHaveBeenLastCalledWith("“notes” holds no SKILL.md, so it can't be a skill."),
    );
    expect(postAdoptSkill).not.toHaveBeenCalled();
  });
});
