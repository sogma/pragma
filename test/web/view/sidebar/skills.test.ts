// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillEntry, SkillsResponse } from "../../../../src/protocol/api.ts";

let answer: SkillsResponse;
let failing = false;

// What the section follows, as the change ask would tell it.
let followed: { readAt: () => string | undefined; onChanged: () => void } | undefined;

vi.mock("../../../../web/services/spaceChanges.ts", () => ({
  spaceChanges: {
    followSkills: (readAt: () => string | undefined, onChanged: () => void) => {
      followed = { readAt, onChanged };
      return () => undefined;
    },
  },
}));

vi.mock("../../../../web/core/apiClient.ts", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../../../../web/core/apiClient.ts")>()).ApiError,
  fetchSkills: vi.fn(async () => {
    if (failing) throw new Error("down");
    return answer;
  }),
  postNewSkill: vi.fn(async (name: string) => ({ address: `agents:skills/${name}/SKILL.md` })),
  postRenameSkill: vi.fn(async () => undefined),
  postDeleteSkill: vi.fn(async () => undefined),
  postRestoreSkill: vi.fn(async (_entry: string, name: string) => ({ address: `agents:skills/${name}/SKILL.md` })),
}));

const { ApiError, fetchSkills, postNewSkill, postRenameSkill, postDeleteSkill, postRestoreSkill } = await import(
  "../../../../web/core/apiClient.ts"
);
const { notifyWritten } = await import("../../../../web/core/written.ts");
const { createSkillsSection } = await import("../../../../web/view/sidebar/skills.ts");
type FormOptions = import("../../../../web/services/dialog.ts").FormOptions;
type ConfirmOptions = import("../../../../web/services/dialog.ts").ConfirmOptions;
type PromptOptions = import("../../../../web/services/dialog.ts").PromptOptions;
type MenuItem = import("../../../../web/services/menus.ts").MenuItem;
type SaveQueueState = import("../../../../web/services/saveQueue.ts").SaveQueueState;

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
  const flushPendingSave = vi.fn(async (): Promise<SaveQueueState | undefined> => undefined);
  const setCount = vi.fn();
  const skills = createSkillsSection({
    spaceTrust: () => ({ askForOpenSpace: trustSpace }),
    dialog: () => dialog,
    tabs: () => tabs,
    contextMenu,
    moveToTrash: { get: () => trash },
    flushPendingSave,
  });
  skills.showCountIn(setCount);
  const body = skills.body;
  const rows = () => [...body.querySelectorAll<HTMLElement>(".skill-row > .node-label")];
  const message = () => body.querySelector<HTMLElement>(".stack-section-message");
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
    flushPendingSave,
    setCount,
    form: () => form,
    confirm: () => confirm,
    prompt: () => prompt,
    followed: () => followed,
    setTrash: (on: boolean) => {
      trash = on;
    },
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
const labelsOf = (items: MenuItem[]) => items.map((item) => item.label);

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
    const file = (path: string) =>
      [...body.querySelectorAll<HTMLElement>(".skill-file > .node-label")].find(
        (label) => label.querySelector(".node-name")?.textContent === path,
      );
    file("references/pacing.md")?.click();
    expect(openSkill).toHaveBeenLastCalledWith("agents:skills/review/references/pacing.md");
    file("run.py")?.click();
    expect(openSkill).toHaveBeenCalledTimes(1);
    expect(file("run.py")?.getAttribute("role")).toBeNull();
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
    expect(openSkill).toHaveBeenLastCalledWith("agents:skills/review-draft/SKILL.md");

    vi.mocked(postNewSkill).mockRejectedValueOnce(new Error("A skill named “review-draft” is already here"));
    expect(await opened?.submit?.({ name: "review-draft", description: "Again." })).toBe(
      "A skill named “review-draft” is already here",
    );
  });

  it("renames a skill in its row, after unsaved edits are written, and repoints its tabs", async () => {
    const { rows, menu, tabs, flushPendingSave } = section();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const items = menu(rows()[0]);
    expect(labelsOf(items)).toEqual(["Rename…", "Move to trash"]);
    run(items, "Rename…");
    const input = rows()[0].querySelector("input");
    expect(input?.value).toBe("review");
    if (!input) return;
    input.value = " critique ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(tabs.followMove).toHaveBeenCalledWith("agents:skills/critique"));
    expect(flushPendingSave).toHaveBeenCalledTimes(1);
    expect(postRenameSkill).toHaveBeenLastCalledWith("review", "critique");
    expect(tabs.repath).toHaveBeenLastCalledWith("agents:skills/review", "agents:skills/critique");
  });

  it("renames nothing on Escape, an unchanged name, a refused name, or edits still unsaved", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    vi.mocked(postRenameSkill).mockClear();
    const { rows, menu, flushPendingSave } = section();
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
    flushPendingSave.mockResolvedValueOnce({ failedPaths: [], conflictPaths: ["agents:skills/review/SKILL.md"] });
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
    expect(tabs.dropDeleted).toHaveBeenLastCalledWith("agents:skills/review");

    setTrash(false);
    const items = menu(rows()[0]);
    expect(labelsOf(items)).toEqual(["Rename…", "Delete"]);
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
    notifyWritten(["agents:skills/outline/SKILL.md"]);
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
    expect(empty.message()?.textContent).toBe(
      "No skills yet. A skill is a folder in .agents/skills/ holding a SKILL.md.",
    );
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
    expect(trust()?.textContent).toContain("The copilot uses these skills only once you trust this space.");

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
