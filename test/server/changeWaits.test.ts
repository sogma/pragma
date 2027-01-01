// A change to instructions, to a skill or outside a thread's folders waits for
// the user in every mode, and nothing follows it until they keep it.
import path from "node:path";
import { assert, describe, expect, it, vi } from "vitest";
import {
  type AgentCommand,
  type AgentGrants,
  type AgentRequest,
  type CommandResult,
  createAgentHost,
  openedEntry,
} from "../../src/server/workArea/agentHost.ts";
import type { WriteDocument } from "../../src/server/workArea/directWrites.ts";
import { assistantFixture, createFile, editFile, readFile } from "../support/assistantFixture.ts";
import { trustSpace } from "../support/isolation.ts";
import { type SetupWorkArea, workAreas } from "../support/workAreaFixtures.ts";

const rules = "Notes/AGENTS.md";
const skill = ".agents/skills/review/SKILL.md";
const tips = ".agents/skills/review/references/tips.md";
const skillText = (name: string, more = "", fields = "") =>
  `---\nname: ${name}\ndescription: Reviews a draft.\n${fields}---\n${more}`;
const hiddenSkill = skillText("secret", "Hidden steps.", "visibility: private\n");

const read = (target: string): AgentCommand => ({ name: "read_space_file", arguments: { path: target } });
const replace = (target: string, newContent: string): AgentCommand => ({
  name: "propose_edit_file",
  arguments: { path: target, newContent },
});
const change = (target: string, find: string, to: string): AgentCommand => ({
  name: "propose_edits",
  arguments: { path: target, changes: [{ find, replace: to }] },
});
const create = (target: string, content = "x"): AgentCommand => ({
  name: "propose_create_document",
  arguments: { path: target, content },
});
const unavailable = { kind: "refused", code: "unavailable" };

const files = {
  "Notes/Plan.md": "kept",
  [rules]: "Kept rules.",
  "World/Map.md": "a map",
  [skill]: skillText("review", "Quokka steps."),
  [tips]: "Quokka tips.",
  ".agents/skills/review/scripts/run.sh": "echo hi",
  ".agents/skills/secret/SKILL.md": hiddenSkill,
  ".agents/skills/secret/more.md": "More hidden steps.",
};

async function fixture(setup: SetupWorkArea, initial: Record<string, string> = files) {
  const backend = await setup(initial);
  const grants: { current?: AgentGrants } = { current: { read: [""], edit: ["Notes"], skills: true } };
  let turns = 0;
  async function turn(
    script: (request: AgentRequest) => Promise<void>,
    { thread = "A", write }: { thread?: string; write?: WriteDocument } = {},
  ) {
    const host = createAgentHost(backend, backend.thread(thread), {
      async run(request) {
        await script(request);
        return { status: "completed" };
      },
    });
    const { signal } = new AbortController();
    await host.prompt({ turnId: `turn ${++turns}`, prompt: "Go on", signal, grants: () => grants.current, write });
  }
  const pending = (thread: string) => backend.review(backend.begin(backend.thread(thread)));
  const paths = (thread = "A") => pending(thread).operations.flatMap(({ changes }) => changes.map((each) => each.path));
  return { backend, grants, turn, pending, paths };
}

const problems = (result: CommandResult) => (result.kind === "refused" ? result.problems?.join("\n") : undefined);

describe.each(workAreas)("a change that waits whatever the mode, in $storage", ({ create: setup }) => {
  it("stages edits to instructions and skills even when the thread can write directly", async () => {
    const { backend, turn, paths } = await fixture(setup, { [rules]: files[rules], [skill]: files[skill] });
    const write = vi.fn<WriteDocument>(async () => ({ undo: true }));
    await turn(
      async ({ invoke }) => {
        await invoke(read(rules));
        expect(await invoke(change(rules, "missing", "changed"))).toMatchObject({ kind: "refused", code: "invalid" });
        expect(await invoke(change(rules, "Kept rules.", "New rules."))).toMatchObject({ kind: "staged" });
        await invoke(read(skill));
        expect(await invoke(change(skill, "steps", "changes"))).toMatchObject({ kind: "staged" });
      },
      { write },
    );
    expect(write).not.toHaveBeenCalled();
    expect(paths()).toEqual([rules, skill]);
    expect(backend.working().readText(rules)).toBe("New rules.");
    expect(backend.working().readText(skill)).toBe(skillText("review", "Quokka changes."));
    expect(backend.kept().readText(rules)).toBe(files[rules]);
    expect(backend.kept().readText(skill)).toBe(files[skill]);
  });

  it("stages edits and new files outside the thread's folders while writing inside them", async () => {
    const { backend, turn, paths } = await fixture(setup, { "World/Map.md": "a map", "Notes/Plan.md": "kept" });
    const write = vi.fn<WriteDocument>(async () => ({ undo: true }));
    await turn(
      async ({ invoke }) => {
        await invoke(read("World/Map.md"));
        expect(await invoke(change("World/Map.md", "a map", "changed"))).toMatchObject({
          kind: "staged",
          outside: true,
        });
        expect(await invoke(create("World/New.md"))).toMatchObject({ kind: "staged", outside: true });
        expect(await invoke(create("Notes/Act.md"))).toMatchObject({ kind: "written" });
      },
      { write },
    );
    expect(write.mock.calls.map(([document]) => document.path)).toEqual(["Notes/Act.md"]);
    expect(paths()).toEqual(["World/Map.md", "World/New.md"]);
    expect(backend.kept().readText("World/Map.md")).toBe("a map");
    expect(backend.kept().stat("World/New.md")).toBeUndefined();
  });

  it("isn't slipped past by a folder taken back while its write waits", async () => {
    const { grants, turn, paths } = await fixture(setup);
    grants.current = { read: [""], edit: ["Notes", "World"] };
    const write = vi.fn<WriteDocument>(async (_document, authorize) => {
      grants.current = { read: [""], edit: ["Notes"] };
      authorize();
      return { undo: true };
    });
    await turn(
      async ({ invoke }) => {
        await invoke(read("World/Map.md"));
        expect(await invoke(replace("World/Map.md", "x"))).toEqual({ kind: "refused", code: "denied" });
      },
      { write },
    );
    expect(write).toHaveBeenCalledOnce();
    expect(paths()).toEqual([]);
  });

  it("is read again only by the thread that made it, and changed by no other", async () => {
    const { backend, turn, pending, paths } = await fixture(setup);
    await turn(async ({ invoke, waitingRules }) => {
      expect(waitingRules(rules)).toBeUndefined();
      await invoke(read(rules));
      await invoke(replace(rules, "Waiting rules."));
      expect(waitingRules(`space:${rules}`)).toBe("Waiting rules.");
      expect(waitingRules("Notes/Plan.md")).toBeUndefined();
    });
    // The files as they stand hold them for the user's tab, never for a reader.
    expect(backend.working().readText(rules)).toBe("Waiting rules.");
    expect(openedEntry(backend.working(), backend.kept(), rules)).toBeUndefined();
    await turn(async ({ invoke }) => {
      expect(await invoke(read(rules))).toEqual({
        kind: "read",
        path: rules,
        content: "Waiting rules.",
        waiting: true,
      });
      expect(await invoke(change(rules, "Waiting", "Longer"))).toMatchObject({ kind: "staged" });
      const found = await invoke({ name: "search_space_passages", arguments: { query: "Longer rules" } });
      expect(JSON.stringify(found)).not.toContain("Longer rules.");
    });
    await turn(
      async ({ invoke, waitingRules }) => {
        expect(waitingRules(rules)).toBeNull();
        expect(await invoke(read(rules))).toEqual({ kind: "read", path: rules, content: "Kept rules." });
        expect(await invoke(replace(rules, "Mine"))).toEqual({ kind: "blocked", path: rules, thread: "A" });
      },
      { thread: "B" },
    );
    expect(paths("B")).toEqual([]);
    await backend.decide(pending("A"), "keep", () => undefined);
    await turn(
      async ({ invoke, waitingRules }) => {
        expect(waitingRules(rules)).toBeUndefined();
        expect(await invoke(read(rules))).toEqual({ kind: "read", path: rules, content: "Longer rules." });
      },
      { thread: "B" },
    );
  });
});

describe.each(workAreas)("a thread's changes to skills, in $storage", ({ create: setup }) => {
  it("reach none in a space nobody trusted, and leave with the trust", async () => {
    const { grants, turn, paths } = await fixture(setup);
    grants.current = { read: [""], edit: [""] };
    await turn(async ({ invoke }) => {
      expect(await invoke(read(skill))).toEqual(unavailable);
      expect(await invoke(replace(skill, "x"))).toMatchObject({ kind: "refused" });
      expect(await invoke(create(".agents/skills/plan/SKILL.md", skillText("plan")))).toEqual(unavailable);
      grants.current = { read: [""], edit: [""], skills: true };
      expect(await invoke(read(skill))).toMatchObject({ kind: "read" });
      grants.current = { read: [""], edit: [""] };
      expect(await invoke(replace(skill, skillText("review")))).toEqual(unavailable);
    });
    expect(paths()).toEqual([]);
  });

  it("are found by address alone, never in a listing or a search", async () => {
    const { turn } = await fixture(setup);
    await turn(async ({ invoke }) => {
      for (const target of ["", ".agents", ".agents/skills", ".agents/skills/review"]) {
        const listed = await invoke({ name: "list_space_files", arguments: { path: target } });
        if (target) expect(listed, target).toEqual(unavailable);
        else expect(listed).toMatchObject({ kind: "list", paths: ["Notes/", "World/"] });
      }
      const search = (folder?: string) =>
        invoke({ name: "search_space_passages", arguments: { query: "Quokka", folder } });
      expect(await search()).toMatchObject({ data: { matches: [] } });
      expect(await search(".agents/skills")).toEqual(unavailable);
    });
  });

  it("hold to the skill format, and to Markdown", async () => {
    const { turn, paths } = await fixture(setup);
    const at = (name: string) => `.agents/skills/${name}`;
    await turn(async ({ invoke }) => {
      expect(await invoke(replace(skill, skillText("review", "x")))).toEqual({ kind: "refused", code: "invalid" });
      const refused = async (command: AgentCommand) => {
        const said = problems(await invoke(command));
        assert(said, JSON.stringify(command));
        return said;
      };
      expect(await refused(create(at("plan/notes.md")))).toContain("Propose its `.agents/skills/plan/SKILL.md` first");
      expect(await refused(create(at("plan/SKILL.md"), "No head."))).toContain("must name it and say when to use it");
      expect(await refused(create(at("plan/SKILL.md"), skillText("other")))).toContain("must name it");
      expect(await refused(create(at("Plan It/SKILL.md"), skillText("Plan It")))).toContain("can't name a skill");
      expect(await refused(create(at("Review/more.md")))).toContain("That skill's folder is `review`");
      expect(await refused(create(at("secret/new.md")))).toContain("pick another name");
      expect(await refused(create(at("review/data.table.html")))).toContain("Only a skill's Markdown files change");
      // A file is no folder to put another in.
      expect(await invoke(create(`${tips}/more.md`))).toMatchObject({ kind: "refused", code: "conflict" });
      expect(await invoke(read(skill))).toMatchObject({ kind: "read" });
      expect(await refused(replace(skill, "No head."))).toBeTruthy();
      for (const target of [at("secret/SKILL.md"), at("secret/more.md"), at("review/scripts/run.sh")]) {
        expect((await invoke(read(target))).kind, target).toBe("refused");
      }
    });
    expect(paths()).toEqual([]);
  });

  it("leave alone a skill the space keeps private, whatever waits in it", async () => {
    const { backend, turn } = await fixture(setup);
    const at = (name: string) => `.agents/skills/secret/${name}`;
    const head = backend.kept().stat(at("SKILL.md"));
    assert(head);
    const set = backend.begin(backend.thread("A"));
    const open = { kind: "replace", path: head.path, expected: head.revision, content: skillText("secret") } as const;
    await backend.stage({ set, turnId: "other", callId: "open" }, [open], () => undefined);
    await turn(async ({ invoke }) => {
      expect(await invoke(read(at("more.md")))).toEqual(unavailable);
      expect(problems(await invoke(create(at("new.md"))))).toContain("pick another name");
    });
  });

  it("wait with the thread's others, one thread's new skill apart from another's", async () => {
    const { backend, turn, pending } = await fixture(setup, { "Notes/Plan.md": "kept" });
    const make = (name: string, thread: string) =>
      turn(
        async ({ invoke }) => {
          const head = `.agents/skills/${name}/SKILL.md`;
          expect(await invoke(create(head, skillText(name)))).toMatchObject({
            kind: "staged",
            receipt: { paths: [head] },
          });
          expect(await invoke(create(`.agents/skills/${name}/references/more.md`))).toMatchObject({ kind: "staged" });
        },
        { thread },
      );
    await make("plan", "A");
    await make("cast", "B");
    await turn(
      async ({ invoke }) => {
        // Listed nowhere, so naming one another thread is making says who.
        expect(await invoke(create(".agents/skills/plan/other.md"))).toMatchObject({ kind: "refused" });
        expect(await invoke(read(".agents/skills/plan/SKILL.md"))).toEqual(unavailable);
      },
      { thread: "B" },
    );
    await backend.decide(pending("A"), "keep", () => undefined);
    expect(backend.kept().stat(".agents/skills/plan/references/more.md")?.kind).toBe("file");
    expect(backend.kept().stat(".agents/skills/cast")).toBeUndefined();
    await backend.decide(pending("B"), "discard", () => undefined);
    expect(backend.kept().stat(".agents/skills/cast")).toBeUndefined();
  });

  it("can't mend a skill the user left broken, but may change the rest of it", async () => {
    const { turn } = await fixture(setup, { [skill]: "Steps without a head.", "Notes/Plan.md": "kept" });
    await turn(async ({ invoke }) => {
      await invoke(read(skill));
      expect(await invoke(change(skill, "Steps", "Better steps"))).toMatchObject({ kind: "staged" });
    });
  });
});

describe("the built-in assistant, told what waits", () => {
  const scoped = (text: string) => `---\npragma:\n---\n${text}`;
  const at = (spaceRoot: string, target: string) => ({
    view: "document" as const,
    filePath: path.join(spaceRoot, target),
  });
  const waitsLine = (text: string) => text.split("\n").find((line) => line.startsWith("Whatever the mode,"));

  async function trusted(more: Record<string, string> = {}) {
    const fixture = await assistantFixture({
      [skill]: skillText("review", "Quokka steps.\n"),
      [tips]: "Quokka tips.\n",
      "World/AGENTS.md": scoped("World guidelines."),
      "World/Map.md": "a map",
      ...more,
    });
    trustSpace(fixture.spaceRoot);
    fixture.grants.current = { read: [""], edit: ["Notes"], skills: true };
    return fixture;
  }

  it("hears another folder's own rules once a turn, as a change there is staged", async () => {
    const { run } = await trusted();
    const calls = [createFile("World/A.md", "x"), createFile("World/B.md", "x"), createFile("Notes/C.md", "x")];
    for (const mode of ["suggesting", "editing"] as const) {
      const { answers, prompt } = await run(
        calls.map((call) => ({
          ...call,
          input: { ...call.input, path: call.input.path.replace(".md", ` ${mode}.md`) },
        })),
        mode,
      );
      expect(prompt).not.toContain("World guidelines.");
      expect(answers[0]).toContain("It's outside the folders this thread changes");
      expect(answers[0]).toContain("World guidelines.");
      expect(answers[1]).toContain("It's outside the folders this thread changes");
      expect(answers[1]).not.toContain("World guidelines.");
      expect(answers[2]).not.toContain("outside");
    }
  });

  it("goes on following the rules the user keeps, its own waiting ones read as a proposal", async () => {
    const { run, spaceRoot } = await trusted();
    const first = await run([
      readFile("World/AGENTS.md"),
      editFile("World/AGENTS.md", scoped("Waiting guidelines.")),
      createFile("World/A.md", "x"),
    ]);
    // Told as the change to them was staged, and as the space keeps them.
    expect(first.answers[1]).toContain("Until they keep it, go on following the instructions as the space has them.");
    expect(first.answers[1]).toContain("World guidelines.");
    const later = await run([createFile("World/B.md", "x"), readFile("World/AGENTS.md")]);
    expect(later.answers[0]).toContain("World guidelines.");
    expect(later.answers[0]).not.toContain("Waiting guidelines.");
    expect(later.answers[1]).toContain("Waiting guidelines.");
    expect(later.answers[1]).toContain("which the user hasn't kept");
    const shown = await run([], "suggesting", at(spaceRoot, "World/AGENTS.md"));
    expect(shown.prompt).toContain("so a change to it waits for the user to keep it");
  });

  it("knows what waits before it is asked for anything", async () => {
    const { run, grants, spaceRoot } = await trusted();
    const { instructions } = await run([]);
    expect(waitsLine(instructions)).toContain("an `AGENTS.md`, a skill or a file outside those folders waits");
    grants.current = { read: [""], edit: [""] };
    trustSpace(spaceRoot, false);
    expect(waitsLine((await run([])).instructions)).toContain("a change to an `AGENTS.md` waits for the user");
    expect(waitsLine((await run([], "viewing")).instructions)).toBeUndefined();
  });

  it("changes a skill it read by name, by address or as the user named it, and follows the kept one", async () => {
    const { run, backend, set } = await trusted();
    const next = (text: string) => skillText("review", `${text} steps.\n`);
    const read = { name: "read_skill", input: { skill: "review" } };
    const named = await run([editFile(skill, next("Numbat"))], "editing", undefined, undefined, {
      message: "/review it",
    });
    expect(named.answers[0]).toContain("Staged for thread review");
    expect(named.answers[0]).toContain("It changes instructions, so it waits for the user in every mode.");
    const again = await run([read, readFile(skill), editFile(skill, next("Potoroo"))]);
    expect(again.instructions).not.toContain("Numbat");
    expect(again.answers[0]).toContain("Quokka steps.");
    expect(again.answers[0]).not.toContain("Numbat");
    expect(again.answers[1]).toContain("Numbat steps.");
    expect(again.answers[1]).toContain("which the user hasn't kept");
    expect(again.answers[2]).toContain("Staged for thread review");
    expect(backend.reviewView(set).readText(skill)).toContain("Potoroo");
    expect(backend.kept().readText(skill)).toContain("Quokka");
  });

  it("makes a new skill file by file, and lists it only once kept", async () => {
    const { run } = await trusted();
    const { answers } = await run([
      createFile(".agents/skills/plan/more.md", "x"),
      createFile(".agents/skills/plan/SKILL.md", skillText("plan")),
      createFile(".agents/skills/plan/more.md", "x"),
      { name: "list_space_files", input: {} },
      { name: "search_space_files", input: { query: "Reviews a draft" } },
    ]);
    expect(answers[0]).toContain("Propose its `.agents/skills/plan/SKILL.md` first");
    for (const answer of answers.slice(1, 3)) expect(answer).toContain("Staged for thread review");
    for (const answer of answers.slice(3)) expect(answer).not.toContain("plan");
    expect((await run([])).instructions).not.toContain("- `plan`");
  });

  it("says a skill on screen can be changed, and leaves out a selection in another thread's text", async () => {
    const { run, backend, spaceRoot } = await trusted();
    const selection = { startLine: 5, startColumn: 1, endLine: 5, endColumn: 7 };
    const shown = { ...at(spaceRoot, skill), selection };
    const mine = await run([], "suggesting", shown);
    expect(mine.prompt).toContain("A change to it waits for the user to keep it.");
    expect(mine.prompt).toContain(`${skill}:5:1`);
    const entry = backend.kept().stat(skill);
    assert(entry);
    await backend.stage(
      { set: backend.begin(backend.thread("B")), turnId: "other", callId: "other" },
      [{ kind: "replace", path: skill, expected: entry.revision, content: skillText("review", "Wombat steps.\n") }],
      () => undefined,
    );
    const theirs = await run([], "suggesting", shown);
    expect(theirs.prompt).toContain(`The user has the skill file \`${skill}\` open.`);
    expect(theirs.prompt).not.toContain(`${skill}:5:1`);
    expect(theirs.prompt).not.toContain("Wombat");
  });
});
