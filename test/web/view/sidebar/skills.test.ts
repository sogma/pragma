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

vi.mock("../../../../web/core/apiClient.ts", () => ({
  fetchSkills: vi.fn(async () => {
    if (failing) throw new Error("down");
    return answer;
  }),
}));

const { fetchSkills } = await import("../../../../web/core/apiClient.ts");
const { createSkillsSection } = await import("../../../../web/view/sidebar/skills.ts");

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
  const setCount = vi.fn();
  const skills = createSkillsSection({ trustSpace });
  skills.showCountIn(setCount);
  const body = skills.body;
  const rows = () => [...body.querySelectorAll<HTMLElement>(".skill-row > .node-label")];
  const message = () => body.querySelector<HTMLElement>(".stack-section-message");
  const trust = () => body.querySelector<HTMLElement>(".skills-trust");
  return { skills, body, rows, message, trust, trustSpace, setCount, followed: () => followed };
}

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
