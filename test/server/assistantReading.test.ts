import { writeFileSync } from "node:fs";
import path from "node:path";
import { tool } from "ai";
import sharp from "sharp";
import { assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AssistantAccess, ChatMode } from "../../src/protocol/api.ts";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { MetadataEntry } from "../../src/protocol/types.ts";
import { namedAttachmentTexts } from "../../src/server/assistantReading.ts";
import type { EditorContext } from "../../src/server/chatHandler.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { recordCall, recordRun } from "../../src/server/generationLog.ts";
import type { McpConnector } from "../../src/server/mcpTools.ts";
import { assistantFixture, createFile, editFile, readFile } from "../support/assistantFixture.ts";
import { tempDir, trustSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import type { AssistantCall } from "../support/scriptedAssistant.ts";

// What the built-in assistant can find and read in a turn whose changes the
// host makes: the same as in one whose changes are cards, over the files as
// they wait for review.

const plan = "Notes/Plan.md";
const PRIVATE: MetadataEntry[] = [{ key: "visibility", values: ["private"] }];
const hidden = (text: string) => `---\nvisibility: private\n---\n${text}`;
const nothing: EditorContext = { view: "none" };
const call = (name: string, input: object = {}): AssistantCall => ({ name, input });
const png = (background: string) =>
  sharp({ create: { width: 4, height: 4, channels: 4, background } })
    .png()
    .toBuffer();
const flow = (metadata?: MetadataEntry[]) =>
  serializeFlowFile({ version: "1.0", name: "Names", metadata, graph: { nodes: [], edges: [] } });

type Fixture = Awaited<ReturnType<typeof assistantFixture>>;
type Asked = NonNullable<Parameters<Fixture["run"]>[4]> & { mode?: ChatMode; shown?: EditorContext };
const ask = ({ run }: Fixture, calls: AssistantCall[], { mode, shown = nothing, ...asked }: Asked = {}) =>
  run(calls, mode, shown, undefined, asked);

// The user's own words and what goes with them, as the model is sent them.
function sent({ model }: Awaited<ReturnType<Fixture["run"]>>) {
  const { content, role } = model.doStreamCalls[0].prompt.at(-1) ?? {};
  assert(role === "user" && Array.isArray(content));
  const parts = content as { type: string; text?: string; mediaType?: string; data?: { data?: Uint8Array } }[];
  return {
    text: parts[0].text ?? "",
    parts: parts.slice(1).map((part) => part.text ?? part.mediaType),
    files: parts.flatMap((part) => (part.type === "file" && part.data?.data ? [part.data.data] : [])),
  };
}

describe("finding and reading files", () => {
  it("pages recursive listings with fresh access checks while keeping the attached folder intact", async () => {
    const scenes = Array.from({ length: 32 }, (_, i) => `Story/Act/Scene ${i + 10} ${"x".repeat(100)}.md`);
    const fixture = await assistantFixture({
      ...Object.fromEntries(scenes.map((name) => [name, "Draft."])),
      "Story/Act/Diary.md": hidden("Private."),
      "Story/Act/Yard.md": "Visible at first.",
      "Story/Act/Zoom.md": "Closing shot.",
    });
    const inventory = { folder: "Story", inventory: true };
    const tail = call("list_space_files", { ...inventory, from: scenes.length + 2 });
    const answer = await ask(
      fixture,
      [
        call("list_space_files", { folder: "Story" }),
        {
          ...call("list_space_files", inventory),
          before: () => fixture.put("Story/Act/Yard.md", hidden("Now private.")),
        },
        tail,
        {
          ...tail,
          before: () => {
            fixture.grants.current = undefined;
          },
        },
      ],
      { mode: "viewing", attached: [{ path: "Story", folder: true }] },
    );
    const { text } = sent(answer);
    const last = "Story/Act/Zoom.md (link [[Story/Act/Zoom]])";
    expect(text).toContain("Story/Act/Yard.md");
    expect(text).toContain(last);
    expect(text).not.toContain("Diary.md");
    const [first, all, next, denied] = answer.answers;
    expect(first).toContain("Story/Act/ (link [[Story/Act/]])");
    expect(first).toContain(scenes[0]);
    expect(first).not.toMatch(/Diary\.md|Yard\.md|Zoom\.md/);
    expect(all?.length).toBeGreaterThan(6_000);
    expect(all).toContain(scenes[0]);
    expect(all).toContain(last);
    expect(all).not.toMatch(/Diary\.md|Yard\.md/);
    expect(next).toContain(last);
    expect(next).not.toMatch(/Diary\.md|Yard\.md|Scene /);
    expect(denied).toContain("Request refused (denied)");
    expect(denied).not.toContain("Zoom.md");
  });

  it("returns a fresh root listing after a denied request with explicit page defaults", async () => {
    const fixture = await assistantFixture(
      Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Scene ${i} ${"x".repeat(60)}.md`, "Draft."])),
    );
    const grants = fixture.grants.current;
    const list = call("list_space_files");
    const first = call("list_space_files", { folder: "", from: 1, inventory: false });
    const { answers } = await ask(fixture, [
      list,
      first,
      {
        ...first,
        before: () => {
          fixture.grants.current = undefined;
        },
      },
      {
        ...list,
        before: () => {
          fixture.grants.current = grants;
        },
      },
    ]);
    expect(answers[0]).toContain("Scene 0");
    expect(answers[1]).toMatch(/same text.*for this page/i);
    expect(answers[2]).toContain("Request refused (denied)");
    expect(answers[3]).toBe(answers[0]);
    expect(fixture.activity.listed).toHaveBeenCalledTimes(3);
  });

  it("previews an open folder and numbers the remaining names after rechecking privacy", async () => {
    const shot = (n: number) => `Shot ${n} ${"x".repeat(100)}.md`;
    const fixture = await assistantFixture({
      ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Reel/${shot(i + 10)}`, "Draft."])),
      "Reel/Diary.md": hidden("Private."),
      "Reel/Yard.md": "Visible at first.",
      "Reel/Zoom.md": "Closing shot.",
    });
    const shown: EditorContext = { view: "folder", dirPath: path.join(fixture.spaceRoot, "Reel") };
    const { instructions, offered, answers } = await ask(
      fixture,
      [
        {
          ...call("list_open_folder", { pane: "focused", from: 41 }),
          before: () => fixture.put("Reel/Yard.md", hidden("Now private.")),
        },
      ],
      { mode: "viewing", shown },
    );
    expect(offered).toContain("list_open_folder");
    expect(instructions).toContain(shot(10));
    expect(instructions).not.toMatch(/Diary\.md|Yard\.md|Zoom\.md/);
    expect(answers[0]).toContain("41. `Zoom.md`");
    expect(answers[0]).not.toMatch(/Diary\.md|Yard\.md|Shot /);
  });

  it("shows a small open folder in full without offering another listing tool", async () => {
    const fixture = await assistantFixture({ "Cast/Ada.md": "Ada", "Cast/Bo.md": "Bo" });
    const shown: EditorContext = { view: "folder", dirPath: path.join(fixture.spaceRoot, "Cast") };
    const { instructions, offered } = await ask(fixture, [], { shown });
    expect(instructions).toContain('"entries":["Ada.md","Bo.md"]');
    expect(offered).not.toContain("list_open_folder");
  });

  it("hides a private note in an open library inside the space while a public revision awaits review", async () => {
    const fixture = await assistantFixture({ "Notes/Diary.md": hidden("Private.") });
    const dirPath = path.join(fixture.spaceRoot, "Notes");
    giveSpaceLibraries(fixture.configDir, fixture.spaceRoot, [
      { id: "notes", label: "Notes", path: dirPath, access: "read-only", assistant: "read-only" },
    ]);
    await fixture.stage("Notes/Diary.md", "Public draft.");
    const shown: EditorContext = { view: "folder", dirPath, path: "lib:notes" };
    const { instructions } = await ask(fixture, [], { shown, mode: "viewing" });
    expect(instructions).toContain("Plan.md");
    expect(instructions).not.toContain("Diary.md");
  });

  it("searches the whole space by text, by tag and by meaning, seeing what waits for review", async () => {
    const fixture = await assistantFixture({
      "Cast/Ada.md": "---\ntags: [hero]\n---\nAda finds the lighthouse.\n",
      "Cast/Bo.md": "Bo sails.\n",
    });
    await fixture.stage(plan, "# Act one\nThe lighthouse burns.\nA lighthouse keeper flees.\n\n# Act two\nRain.\n");
    const { answers, instructions } = await ask(fixture, [
      call("search_space_files", { query: "lighthouse" }),
      call("search_space_files", { query: "tag:hero" }),
      call("search_space_passages", { query: "lighthouse burns", folder: "Notes" }),
      call("list_space_files", { folder: "Cast" }),
      { ...readFile(plan), input: { path: plan, section: "Act two" } },
    ]);
    expect(answers[0]).toContain("Cast/Ada.md");
    expect(answers[0]).toContain(
      `${plan}:2 (link [[/Notes/Plan|Plan]]): The lighthouse burns.\n  3: A lighthouse keeper flees.`,
    );
    expect(answers[1]).toContain("Cast/Ada.md");
    expect(answers[1]).not.toContain("Bo.md");
    expect(answers[2]).toContain("Act one");
    expect(answers[3]).toContain("Cast/Bo.md (link [[Cast/Bo]])");
    expect(answers[4]).toContain("Rain.");
    expect(answers[4]).not.toContain("lighthouse");
    expect(instructions).toContain("Use search_space_files for exact wording");
    expect(instructions).toContain("copy it exactly as a tool result gives it after `link`");
  });

  it("follows links and tags as they wait for review, none of them a hidden file's", async () => {
    const fixture = await assistantFixture({
      "Cast/Bo.md": "Bo sails.\n",
      "Notes/Diary.md": hidden("Quiet."),
      "Notes/Draft.md": "Quiet.",
    });
    const waiting = "---\ntags: [crew]\n---\nWith [[/Cast/Bo]].\n";
    await fixture.stage(plan, waiting);
    await fixture.stage("Notes/Diary.md", waiting);
    await fixture.stage("Notes/Draft.md", waiting.replace("tags", "visibility: private\ntags"));
    const { answers } = await ask(fixture, [
      call("list_space_file_links", { path: "Cast/Bo.md" }),
      call("search_space_files", { query: "tag:crew" }),
    ]);
    for (const answer of answers) {
      expect(answer).toContain(plan);
      expect(answer).not.toMatch(/Diary|Draft/);
    }
  });

  it("takes only a whole read of a document as what an edit to it is based on", async () => {
    const fixture = await assistantFixture({ [plan]: "# One\nfirst\n\n# Two\nsecond\n" });
    const section = { path: plan, section: "One" };
    const { answers } = await ask(fixture, [
      call("read_space_file", section),
      editFile(plan, "rewritten"),
      call("search_space_files", { query: "first" }),
      editFile(plan, "rewritten"),
      readFile("Notes/plan.md"),
      editFile(plan, "rewritten"),
    ]);
    expect(answers[0]).toContain("first");
    for (const at of [1, 3]) expect(answers[at]).toContain("read the whole file before editing");
    expect(answers[4]).toContain("second");
    expect(answers[5]).toContain("Staged");
    expect(fixture.backend.working().readText(plan)).toBe("rewritten");
  });

  it("rechecks access to a staged section even when the model repeats it by anchor", async () => {
    const fixture = await assistantFixture();
    const waiting = `## Act Two\n${"The ferry leaves at noon. ".repeat(60).trim()}`;
    await fixture.stage(plan, waiting);
    const read = (section: string) => call("read_space_file", { path: plan, section });
    const { answers } = await ask(fixture, [
      read("Act Two"),
      read(`${plan}#act-two`),
      editFile(plan, "Rewritten."),
      {
        ...read("#act-two"),
        before: () => {
          fixture.grants.current = undefined;
        },
      },
    ]);
    expect(answers[0]).toBe(waiting);
    expect(answers[1]).toMatch(/same text.*for this section/i);
    expect(answers[2]).toContain("read the whole file before editing");
    expect(answers[3]).toContain("Request refused (denied)");
    expect(fixture.activity.read).toHaveBeenCalledTimes(2);
    expect(fixture.backend.working().readText(plan)).toBe(waiting);
  });

  it("returns the full staged lines after a denied read with an explicit first line", async () => {
    const fixture = await assistantFixture();
    const waiting = "The ferry leaves at noon. ".repeat(60).trim();
    await fixture.stage(plan, waiting);
    const grants = fixture.grants.current;
    const first = call("read_space_file", { path: plan, endLine: 1 });
    const explicit = call("read_space_file", { path: plan, startLine: 1, endLine: 1 });
    const { answers } = await ask(fixture, [
      first,
      explicit,
      {
        ...explicit,
        before: () => {
          fixture.grants.current = undefined;
        },
      },
      {
        ...first,
        before: () => {
          fixture.grants.current = grants;
        },
      },
    ]);
    expect(answers[0]).toBe(waiting);
    expect(answers[1]).toMatch(/same text.*for this line range/i);
    expect(answers[2]).toContain("Request refused (denied)");
    expect(answers[3]).toBe(waiting);
    expect(fixture.activity.read).toHaveBeenCalledTimes(3);
  });

  it("reads the waiting lines inclusively but needs a path-only read to edit, even after reading every line", async () => {
    const fixture = await assistantFixture();
    const waiting = "Opening\nJune\nJuly\nClosing";
    await fixture.stage(plan, waiting);
    const { answers } = await ask(fixture, [
      call("read_space_file", { path: plan, startLine: 2, endLine: 3 }),
      call("read_space_file", { path: plan, startLine: 1 }),
      editFile(plan, "rewritten"),
      readFile(plan),
      editFile(plan, "rewritten"),
    ]);
    expect(answers[0]).toBe("June\nJuly");
    expect(answers[1]).toBe(waiting);
    expect(answers[2]).toContain("read the whole file before editing");
    expect(answers[3]).toBe(waiting);
    expect(answers[4]).toContain("Staged");
  });

  it("reads a file it just created or changed, in the order it asked", async () => {
    const fixture = await assistantFixture();
    const { answers } = await ask(fixture, [
      createFile("Notes/New.md", "Fresh words"),
      call("search_space_files", { query: "Fresh words" }),
      call("list_space_files", { folder: "Notes" }),
      readFile("Notes/New.md"),
    ]);
    expect(answers[1]).toContain("Notes/New.md:1");
    expect(answers[2]).toContain("Notes/New.md");
    expect(answers[3]).toContain("Fresh words");
  });

  it("shortens an identical reread but returns the full staged revision for the next edit", async () => {
    const original = `${"First scene. ".repeat(200)}June. ${"Last scene. ".repeat(200)}`;
    const staged = original.replace("June", "July");
    const fixture = await assistantFixture({ [plan]: original });
    const { answers } = await ask(fixture, [
      readFile(plan),
      readFile(plan),
      editFile(plan, staged),
      readFile(plan),
      editFile(plan, "Final draft."),
    ]);
    expect(answers[0]).toBe(original);
    expect(answers[1]).toMatch(/same text/i);
    expect(answers[1]?.length).toBeLessThan(300);
    expect(answers[2]).toContain("Staged");
    expect(answers[3]).toBe(staged);
    expect(answers[4]).toContain("Staged");
    expect(fixture.activity.read).toHaveBeenCalledTimes(3);
    expect(fixture.backend.working().readText(plan)).toBe("Final draft.");
  });

  it("compares with the attached draft while rechecking staged changes and access", async () => {
    const fixture = await assistantFixture();
    const draft = "First scene. ".repeat(150);
    const revision = "Final scene. ".repeat(150);
    await fixture.stage(plan, draft);
    const { answers } = await ask(
      fixture,
      [
        readFile(plan),
        editFile(plan, revision),
        readFile(plan),
        {
          ...readFile(plan),
          before: () => {
            fixture.grants.current = undefined;
          },
        },
      ],
      { attached: [{ path: plan }] },
    );
    expect(answers[0]).toMatch(/same text.*attachment/i);
    expect(answers[1]).toContain("Staged");
    expect(answers[2]).toBe(revision);
    expect(answers[3]).toContain("Request refused (denied)");
    expect(fixture.activity.read).toHaveBeenCalledTimes(2);
  });

  it("refuses every read once the thread is out of reach, or may no longer read the whole space", async () => {
    for (const left of [undefined, { read: ["Notes"], edit: ["Notes"] }]) {
      const original = "kept draft. ".repeat(400);
      const fixture = await assistantFixture({ [plan]: original });
      const revoked = () => {
        fixture.grants.current = left;
      };
      const { answers } = await ask(fixture, [
        readFile(plan),
        { ...readFile(plan), before: revoked },
        call("list_space_files", { folder: "" }),
        call("search_space_files", { query: "kept" }),
        call("read_generations"),
      ]);
      expect(answers[0]).toBe(original);
      for (const answer of answers.slice(1)) {
        expect(answer).toContain("Request refused (denied)");
        expect(answer).not.toContain("kept draft.");
        // Told no more than that, a model has said the user declined.
        expect(answer).toContain("Pragma refused this, not the user.");
      }
    }
  });

  it("reads a library the user opened to it until they close it, and changes nothing there", async () => {
    const fixture = await assistantFixture();
    const library = tempDir("pragma-reading-library-");
    writeFileSync(path.join(library, "Bible.md"), "The tunnel shot.\nCut to black.");
    writeFileSync(path.join(library, "Mine.md"), hidden("The tunnel ends."));
    const give = (assistant: AssistantAccess) =>
      giveSpaceLibraries(fixture.configDir, fixture.spaceRoot, [
        { id: "footage", label: "Footage", path: library, access: "read-write", assistant },
        { id: "shut", label: "Shut", path: library, access: "read-write" },
      ]);
    give("read-write");
    const bible = "lib:footage/Bible.md";
    const opening = call("read_space_file", { path: bible, endLine: 1 });
    const { answers, instructions } = await ask(fixture, [
      readFile(bible),
      call("list_space_files", { folder: "lib:footage/" }),
      call("search_space_files", { query: "tunnel", folder: "lib:footage/" }),
      readFile("lib:footage/Mine.md"),
      readFile("lib:shut/Bible.md"),
      editFile(bible, "changed"),
      opening,
      call("read_space_file", { path: "lib:footage/Mine.md", startLine: 4 }),
      { ...readFile(bible), before: () => give("none") },
      opening,
    ]);
    expect(instructions).toContain('- `lib:footage/` "Footage". You may read it, but not change it.');
    expect(instructions).toContain('- `lib:shut/` "Shut". You may not see it');
    expect(answers[0]).toBe("The tunnel shot.\nCut to black.");
    expect(answers[1]).toContain(bible);
    expect(answers[1]).not.toContain("Mine.md");
    expect(answers[2]).toContain(`${bible}:1`);
    expect(answers[2]).not.toContain("Mine.md");
    expect(answers[3]).toBe("There's no file at lib:footage/Mine.md in the space.");
    expect(answers[4]).toBe("There's no file at lib:shut/Bible.md in the space.");
    expect(answers[5]).toContain("No change was made");
    expect(answers[6]).toBe("The tunnel shot.");
    expect(answers[7]).toBe(answers[3]);
    expect(answers[8]).toBe(`There's no file at ${bible} in the space.`);
    expect(answers[9]).toBe(answers[8]);
  });
});

// Each of these files is private in one of its two versions, or holds rules
// nobody accepted.
describe("a waiting file the assistant may not be shown", () => {
  it("reads as the space keeps it, or as nothing there", async () => {
    const { spaceRoot, host, backend, set, stage, put } = await assistantFixture({
      "Notes/Diary.md": hidden("kept diary"),
      "Notes/Draft.md": "kept draft",
      "Notes/Open.md": "kept open",
    });
    await stage("Notes/Diary.md", "waiting diary");
    await stage("Notes/Draft.md", hidden("waiting draft"));
    await stage("Notes/Open.md", "waiting open");
    await stage("AGENTS.md", "Waiting rules.");
    const before = backend.working().stat("Notes/Draft.md");
    assert(before);
    // A text file's name says nothing of privacy, so the note's own name does.
    await backend.stage(
      { set, turnId: "previous", callId: "move" },
      [{ kind: "move", path: "Notes/Draft.md", to: "Notes/Draft.txt", expected: before.revision }],
      () => undefined,
    );
    // From inside a request of the editor's own, which sees every waiting file.
    const seen = (name: string) =>
      host.viewing(() =>
        host.assistantViewing(() =>
          contentFiles.readText(contentFiles.path(spaceRoot, name)).catch((error: NodeJS.ErrnoException) => error.code),
        ),
      );
    expect(await seen("Notes/Open.md")).toBe("waiting open");
    expect(await seen("Notes/Diary.md")).toBe(hidden("kept diary"));
    expect(await seen("Notes/Draft.txt")).toBe("ENOENT");
    expect(await seen("AGENTS.md")).toBe("Root guidelines.");
    // Made private in the space itself, with nothing waiting moved by it.
    put("Notes/Open.md", hidden("kept open"));
    expect(await seen("Notes/Open.md")).toBe(hidden("kept open"));
  });
});

describe("skills", () => {
  const SKILL = ".agents/skills/review/SKILL.md";
  const files = {
    [SKILL]: "---\nname: review\ndescription: Reviews a draft.\n---\n\nQuokka steps.\n",
    ".agents/skills/review/more.md": "Wombat steps.\n",
  };
  function trust({ spaceRoot, grants }: Fixture) {
    trustSpace(spaceRoot);
    assert(grants.current);
    grants.current = { ...grants.current, skills: true };
  }

  it("never counts a line request for a skill or waiting rules as a whole read for editing", async () => {
    const fixture = await assistantFixture(files);
    trust(fixture);
    const rules = "Notes/AGENTS.md";
    await fixture.stage(rules, "Waiting rules.\nKeep this.");
    const { answers } = await ask(fixture, [
      call("read_space_file", { path: SKILL, endLine: 1 }),
      editFile(SKILL, files[SKILL].replace("Quokka", "Numbat")),
      call("read_space_file", { path: rules, endLine: 1 }),
      editFile(rules, "New rules."),
    ]);
    for (const at of [0, 2]) expect(answers[at]).toContain("Read skills and pending instructions with path only.");
    for (const at of [1, 3]) expect(answers[at]).toContain("read the whole file before editing");
  });

  it("are listed, read by name or address and named on the answer, in a trusted space alone", async () => {
    const fixture = await assistantFixture(files);
    const calls = [
      call("read_skill", { skill: "review" }),
      readFile(".agents/skills/review/more.md"),
      editFile(SKILL, files[SKILL].replace("Quokka", "Numbat")),
    ];
    const untrusted = await ask(fixture, [readFile(SKILL)], { mode: "viewing" });
    expect(untrusted.offered).not.toContain("read_skill");
    expect(untrusted.answers[0]).not.toContain("Quokka");

    trust(fixture);
    const { offered, instructions, answers, response } = await ask(fixture, calls);
    expect(offered).toContain("read_skill");
    expect(instructions).toContain("- `review`: Reviews a draft.");
    expect(answers[0]).toContain("Quokka steps.");
    expect(answers[1]).toContain("Wombat steps.");
    // Read whole by its own tool, it can be changed as any file read can.
    expect(answers[2]).toContain("Staged for thread review");
    expect(response.usedSkills).toEqual(["review"]);
    expect((await ask(fixture, [])).response.usedSkills).toBeUndefined();
  });

  it("shows a supporting file in full after the other skill reader loses access", async () => {
    const path = ".agents/skills/review/refs/checklist.md";
    const text = "Review the draft. ".repeat(90);
    const fixture = await assistantFixture({ ...files, [path]: text });
    trust(fixture);
    const read = call("read_skill", { file: "refs/checklist.md", skill: "review" });
    const grants = fixture.grants.current;
    const { answers } = await ask(fixture, [
      read,
      readFile(path),
      {
        ...readFile(path),
        before: () => {
          fixture.grants.current = undefined;
        },
      },
      {
        ...read,
        before: () => {
          fixture.grants.current = grants;
        },
      },
    ]);
    expect(answers[0]).toContain(text);
    expect(answers[1]).toMatch(/same text.*for this skill file/i);
    expect(answers[2]).toContain("Request refused (denied)");
    expect(answers[3]).toBe(answers[0]);
    expect(fixture.activity.read).toHaveBeenCalledTimes(3);
  });

  it("shows the kept skill again after a file read shows pending instructions", async () => {
    const kept = files[SKILL] + "Review the draft. ".repeat(90);
    const fixture = await assistantFixture({ ...files, [SKILL]: kept });
    trust(fixture);
    await fixture.stage(SKILL, kept.replace("Quokka", "Numbat"));
    const read = call("read_skill", { skill: "review" });
    const { answers } = await ask(fixture, [read, readFile(SKILL), read]);
    expect(answers[0]).toContain(kept);
    expect(answers[1]).toContain("Numbat steps.");
    expect(answers[1]).toContain("which the user hasn't kept");
    expect(answers[2]).toBe(answers[0]);
  });

  it("checks access again before referring to a named skill by name or address", async () => {
    const fixture = await assistantFixture({ ...files, [SKILL]: files[SKILL] + "Review the draft. ".repeat(90) });
    trust(fixture);
    const read = call("read_skill", { skill: "review" });
    const { instructions, answers } = await ask(
      fixture,
      [
        read,
        readFile(SKILL),
        {
          ...read,
          before: () => fixture.put(".agents/skills/review/checklist.md", "Check every scene."),
        },
        {
          ...read,
          before: () => {
            fixture.grants.current = undefined;
          },
        },
      ],
      { message: "/review this" },
    );
    expect(instructions).toContain("more.md");
    for (const at of [0, 1]) expect(answers[at]).toMatch(/same text.*skill.*system prompt/i);
    expect(answers[2]).toContain("checklist.md");
    expect(answers[3]).toContain("Request refused (denied)");
    expect(fixture.activity.read).toHaveBeenCalledTimes(3);
  });

  it("keeps only the last skill in full when the instructions trimmed its trailing whitespace", async () => {
    const review = files[SKILL] + "Review the draft.\n".repeat(90);
    const outline = `---\nname: outline\ndescription: Outlines a draft.\n---\n\n${"Plan the plot.\n".repeat(90)}`;
    const fixture = await assistantFixture({ [SKILL]: review, ".agents/skills/outline/SKILL.md": outline });
    trust(fixture);
    const { instructions, answers } = await ask(fixture, [readFile(SKILL), call("read_skill", { skill: "outline" })], {
      message: "/review this, then /outline it",
    });
    expect(instructions).toContain(review);
    expect(instructions).toContain(outline.trimEnd());
    expect(instructions).not.toContain(outline);
    expect(answers[0]).toMatch(/same text.*skill.*system prompt/i);
    expect(answers[1]).toContain(outline);
  });

  it("named with /name go with the message, and one open on screen is named for the assistant", async () => {
    const fixture = await assistantFixture(files);
    trust(fixture);
    const selection = { startLine: 3, startColumn: 1, endLine: 3, endColumn: 12 };
    const shown: EditorContext = { view: "document", filePath: path.join(fixture.spaceRoot, SKILL), selection };
    const { instructions, response } = await ask(fixture, [], { message: "/review this", shown });
    expect(instructions).toContain("## Skills the user named\n\n");
    expect(instructions.match(/Quokka steps\./g)).toHaveLength(1);
    expect(instructions).toContain(`The user has the skill file \`${SKILL}\` open.`);
    expect(instructions).toContain(`${SKILL}:3:1-3:12`);
    expect(response.usedSkills).toEqual(["review"]);
    fixture.put(".agents/skills/review/more.md", hidden("Wombat steps."));
    const filePath = path.join(fixture.spaceRoot, ".agents/skills/review/more.md");
    expect((await ask(fixture, [], { shown: { view: "document", filePath, selection } })).prompt).not.toMatch(
      /more\.md|Wombat/,
    );
  });
});

describe("what lies outside the space's files", () => {
  it("reads a web page the user linked, in Viewing too, and says which it asked for", async () => {
    const fixture = await assistantFixture();
    const kept = { file: "Plans.md", url: "https://site.example/pricing", title: "Plans", readAt: 1 };
    const never = async () => {
      throw new Error("nothing is downloaded, and a short page isn't distilled");
    };
    const page = (url: string) => call("read_webpage", { urls: [url], query: "price" });
    const { offered, instructions, answers, response } = await ask(
      fixture,
      [page(kept.url), page("https://other.example/")],
      {
        mode: "viewing",
        pages: {
          userTexts: [`What does Pro cost? ${kept.url}`],
          read: [kept],
          readFile: async (name) => (name === kept.file ? "Pro is $9 a month." : undefined),
          keepFile: never,
          distill: never,
        },
      },
    );
    expect(offered).toContain("read_webpage");
    expect(instructions).toContain("read it with read_webpage before answering");
    expect(answers[0]).toContain("Pro is $9 a month.");
    expect(answers[1]).toContain("Pragma didn't read https://other.example/");
    expect(response.readPages).toEqual([kept]);
    expect(response.askedToRead).toEqual(["https://other.example/"]);
  });

  it("keeps a repeated batch of web results in full if even one link was refused", async () => {
    const fixture = await assistantFixture();
    const kept = { file: "Plans.md", url: "https://site.example/plans", title: "Plans", readAt: 1 };
    const other = "https://other.example/";
    const page = (...urls: string[]) => call("read_webpage", { urls, query: "price" });
    const single = page(kept.url);
    const mixed = page(kept.url, other);
    const answer = "The price includes support. ".repeat(60);
    const distill = vi.fn(async () => answer);
    const { answers, response } = await ask(fixture, [single, single, mixed, mixed], {
      mode: "viewing",
      pages: {
        userTexts: [kept.url],
        read: [kept],
        readFile: async () => "Terms. ".repeat(2_000),
        keepFile: async () => {
          throw new Error("No download expected.");
        },
        distill,
      },
    });
    expect(answers[0]).toContain(answer.trim());
    expect(answers[1]).toMatch(/same text.*read_webpage/i);
    expect(answers[2]).toContain(answers[0]);
    expect(answers[2]).toContain(`Pragma didn't read ${other}`);
    expect(answers[3]).toBe(answers[2]);
    expect(response.askedToRead).toEqual([other]);
    expect(response.readPages).toMatchObject([{ ...kept, query: "price", answer: answer.trim() }]);
    expect(distill).toHaveBeenCalledTimes(1);
  });

  it("uses the user's connected tools, only those that read in Viewing, and closes them whatever happens", async () => {
    const fixture = await assistantFixture();
    const close = vi.fn(async () => undefined);
    const connect: McpConnector = async () => ({
      tools: {
        search: tool({
          description: "Search the web",
          inputSchema: z.object({ q: z.string() }),
          metadata: { annotations: { readOnlyHint: true } },
          execute: async ({ q }) => `results for ${q}`,
        }),
        post: tool({ description: "Post", inputSchema: z.object({}), execute: async () => "posted" }),
      },
      close,
    });
    const servers = [{ id: "web", label: "Web", url: "http://x", assistant: true, flows: false }];
    const external = { servers, connect };
    const connected = (offered: string[] = []) => offered.filter((name) => name.startsWith("mcp_")).toSorted();
    const viewing = await ask(fixture, [call("mcp_web_search", { q: "owls" })], { mode: "viewing", external });
    expect(connected(viewing.offered)).toEqual(["mcp_web_search"]);
    expect(JSON.stringify(viewing.model.doStreamCalls[1].prompt.at(-1))).toContain("results for owls");
    expect(close).toHaveBeenCalledTimes(1);
    for (const mode of ["suggesting", "editing"] as const) {
      const { offered, instructions } = await ask(fixture, [], { mode, external });
      expect(connected(offered)).toEqual(["mcp_web_post", "mcp_web_search"]);
      expect(offered).not.toContain("load_mcp_tools");
      expect(instructions).toContain("mcp_web_");
    }
    await expect(ask(fixture, [call("stream failure")], { external })).rejects.toThrow("provider failure");
    expect(close).toHaveBeenCalledTimes(4);

    const down = { servers, connect: async () => Promise.reject(new Error("connection refused")) };
    const without = await ask(fixture, [], { external: down });
    expect(without.response.reply).toBe("Ready for review.");
    expect(without.instructions).toContain("`web` couldn't be reached");
    expect(connected(without.offered)).toEqual([]);
    expect(without.offered).not.toContain("load_mcp_tools");
  });

  it("loads only the requested permitted MCP tools in Viewing", async () => {
    const fixture = await assistantFixture();
    const close = vi.fn(async () => undefined);
    const inputSchema = z.object({});
    const read = tool({
      inputSchema,
      metadata: { annotations: { readOnlyHint: true } },
      execute: async () => "Search results",
    });
    const write = vi.fn(async () => "posted");
    const connect: McpConnector = async () => ({
      tools: {
        search: read,
        list: read,
        inspect: read,
        post: tool({ inputSchema, execute: write }),
        publish: tool({ inputSchema, metadata: { annotations: { readOnlyHint: false } }, execute: write }),
      },
      close,
    });
    const servers = [{ id: "web", label: "Web", url: "http://x", assistant: true, flows: false }];
    const { instructions, model, answers, offered } = await ask(
      fixture,
      [
        call("load_mcp_tools", { names: ["mcp_web_post", "mcp_web_publish", "propose_edit_file", "read_generations"] }),
        call("mcp_web_post"),
        call("load_mcp_tools", { names: ["mcp_web_search"] }),
        call("mcp_web_search"),
      ],
      { mode: "viewing", message: "Summarize the document.", external: { servers, connect } },
    );
    expect(offered).toContain("load_mcp_tools");
    expect(instructions).not.toMatch(/mcp_web_post|mcp_web_publish/);
    const actions = model.doStreamCalls.map(({ tools }) =>
      tools
        ?.map(({ name }) => name)
        .filter((name) => name.startsWith("mcp_") || name === "propose_edit_file" || name === "read_generations"),
    );
    expect(actions).toEqual([[], [], [], ["mcp_web_search"], ["mcp_web_search"]]);
    expect(answers[3]).toBe("Search results");
    expect(write).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("reads passages locally across tool loads in Viewing without repeating the MCP action", async () => {
    const fixture = await assistantFixture();
    const close = vi.fn(async () => undefined);
    const execute = vi.fn(async () => `${"a".repeat(12_000)}June July${"b".repeat(12_000)}`);
    const read = tool({ inputSchema: z.object({}), metadata: { annotations: { readOnlyHint: true } }, execute });
    const connect: McpConnector = async () => ({ tools: { search: read, list: read, inspect: read }, close });
    const servers = [{ id: "web", label: "Web", url: "http://x", assistant: true, flows: false }];
    const { model, answers } = await ask(
      fixture,
      [
        call("load_mcp_tools", { names: ["mcp_web_search"] }),
        call("mcp_web_search"),
        call("read_mcp_result", { result: 1, query: "June", length: 4 }),
        call("load_more_tools"),
        call("read_mcp_result", { result: 1, offset: 12_004, length: 5 }),
      ],
      { mode: "viewing", message: "Review the document.", external: { servers, connect } },
    );
    const steps = model.doStreamCalls;
    const offered = (step: number) => steps[step].tools?.map(({ name }) => name);
    expect(offered(0)).toContain("load_mcp_tools");
    expect(offered(0)).not.toContain("mcp_web_search");
    expect(offered(1)).not.toContain("read_mcp_result");
    expect(offered(2)).toContain("read_mcp_result");
    expect(answers[1]).toContain("read_mcp_result");
    expect(answers[1]).not.toContain("June");
    expect(steps[3].prompt.at(-1)).toMatchObject({
      content: [{ output: { value: { offset: 12_000, text: "June", next: 12_004 } } }],
    });
    expect(offered(4)).toEqual(expect.arrayContaining(["read_mcp_result", "read_generations"]));
    expect(offered(4)).not.toContain("mcp_web_list");
    expect(steps[5].prompt.at(-1)).toMatchObject({
      content: [{ output: { value: { offset: 12_004, text: " July", next: 12_009 } } }],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("reads past generations, but none of a Flow private in either version", async () => {
    const names = ["Open", "Kept", "Waiting"].map((name) => `Notes/${name}.flow.html`);
    const [open, kept, waiting] = names;
    const fixture = await assistantFixture({ [open]: flow(), [kept]: flow(PRIVATE), [waiting]: flow() });
    for (const name of names) {
      const run = { flow: name, run: name };
      await recordRun(fixture.spaceId, { ...run, event: "start", started: "graph" });
      const prompt = `prompt of ${name}`;
      await recordCall(fixture.spaceId, { ...run, media: "text", node: "p", model: "m", prompt, outcome: "answered" });
      await recordRun(fixture.spaceId, { ...run, event: "end", outcome: "finished" });
    }
    await fixture.stage(kept, flow());
    await fixture.stage(waiting, flow(PRIVATE));
    const shown: EditorContext = { view: "flow", filePath: path.join(fixture.spaceRoot, open) };
    const { answers, instructions } = await ask(fixture, [call("read_generations")], { shown });
    expect(instructions).toContain(`read_generations, passing flow \`${open}\``);
    expect(answers[0]).toContain(`prompt of ${open}`);
    expect(answers[0]).not.toContain(kept);
    expect(answers[0]).not.toContain(waiting);
  });

  it("looks at a picture made earlier in the thread, and names it on the answer", async () => {
    const fixture = await assistantFixture();
    const data = await png("#ff0000");
    const chatImages = { names: ["fox 1.png"], read: async () => ({ mediaType: "image/png" as const, data }) };
    const { offered, model, response } = await ask(fixture, [call("look_at_chat_image", { name: "fox 1.png" })], {
      mode: "viewing",
      chatImages,
      imagesInToolResults: true,
    });
    expect(offered).toContain("look_at_chat_image");
    expect(JSON.stringify(model.doStreamCalls[1].prompt.at(-1))).toContain('The image \\"fox 1.png\\":');
    expect(response.lookedAtChatImages).toEqual(["fox 1.png"]);
    expect((await ask(fixture, [])).offered).not.toContain("look_at_chat_image");
  });
});

describe("what the user attached", () => {
  it("matches exact thread filenames once, including overlapping names and PDF snapshots", () => {
    const names = ["draft.md", "last draft.md", "café (2).txt", "terms.pdf 2.md", "cost[1].csv"];
    const fileText = vi.fn((name: string) => `Content of ${name}`);
    const blocks = namedAttachmentTexts(
      "What's in last draft.md, 'café (2).txt' and `terms.pdf 2.md`? Compare cost[1].csv with “last draft.md”.",
      names,
      fileText,
      new Set(),
    );
    expect(fileText.mock.calls.flat()).toEqual(names.slice(1));
    expect(blocks).toHaveLength(4);
    expect(blocks[0].body).toBe("Content of last draft.md");
    expect(blocks[0].text).toContain("<attached>\nContent of last draft.md\n</attached>");
  });

  it("matches anchors inside or after quotes and preserves literal # characters in filenames", () => {
    const names = ["brief.md", "brief.md#v2.md", "client brief.md", "terms.pdf 2.md"];
    const fileText = vi.fn((name: string) =>
      name === "terms.pdf 2.md" ? "## Page 1\n\nIntro\n\n## Page 2\n\nTerms" : "## Café\nWelcome\n## Price\n$9",
    );
    const blocks = namedAttachmentTexts(
      'Compare brief.md#v2.md#price, "client brief.md#café" and "terms.pdf 2.md"#page-2. Check `client brief.md#café`.',
      names,
      fileText,
      new Set(),
    );
    expect(fileText.mock.calls.flat()).toEqual(names.slice(1));
    expect(blocks.map(({ name, section }) => [name, section])).toEqual([
      ["brief.md#v2.md", "price"],
      ["client brief.md", "café"],
      ["terms.pdf 2.md", "page-2"],
    ]);
    expect(blocks[1].body).toBe("## Café\nWelcome");
    expect(blocks[1].text).toContain("## Café\nWelcome");
    expect(blocks[1].text).not.toContain("$9");
    expect(blocks[2].text).not.toContain("Intro");
  });

  it("lets a whole-file request cover its sections and never expands an unknown anchor into a file", () => {
    const text = "## Intro\nWelcome\n## Price\n$9";
    const read = (message: string) => namedAttachmentTexts(message, ["brief.md"], () => text, new Set());
    const whole = read("Read brief.md.");
    expect(read("Read brief.md#price and brief.md.")).toEqual(whole);
    expect(read("Read brief.md and brief.md#price.")).toEqual(whole);
    expect(read("Read brief.md#price and brief.md#missing.")).toEqual([]);
    expect(read("Read brief.md#, brief.md#price#intro and brief.md#price.other.")).toEqual([]);
  });

  it("ignores other names, paths and files already present before consulting the thread store", () => {
    const fileText = vi.fn(() => "Hidden");
    const texts = namedAttachmentTexts(
      [
        'DRAFT.md, "another draft.md", [[draft.md]], older-draft.md, draft.md.bak and draft.md?view=1.',
        "archive/draft.md, archive/last draft.md, https://site.example/draft.md and C:\\archive\\draft.md.",
        'See [doc](draft.md), https://site.example/(draft.md) and report(draft.md).txt or "archive/my draft.md".',
        "Use terms.pdf, unsent.md, page.md, open.txt and new draft.md.",
        "Try draft.md#price?id=1, [price](draft.md#price), archive/draft.md#price, unsent.md#price or open.txt#price.",
      ].join(" "),
      ["draft.md", "last draft.md", "terms.pdf.md", "open.txt"],
      fileText,
      new Set(["open.txt", "new draft.md"]),
    );
    expect(texts).toEqual([]);
    expect(fileText).not.toHaveBeenCalled();
  });

  it("goes with the message as it waits for review, and a document is ready to edit", async () => {
    const poster = "Art/Poster.canvas.html";
    const canvas = (name: string) =>
      newCanvasHtml(
        { name: "Poster", width: 4, height: 4, layers: [{ name, src: `${name}.png`, x: 0, y: 0, opacity: 1 }] },
        poster,
      );
    const fixture = await assistantFixture({
      "Art/sun.png": await png("#ff0000"),
      "Art/moon.png": await png("#0000ff"),
      [poster]: canvas("sun"),
    });
    await fixture.stage(plan, "waiting plan");
    await fixture.stage(poster, canvas("moon"));
    // One the thread made, which the space doesn't hold yet.
    await fixture.backend.stage(
      { set: fixture.set, turnId: "previous", callId: "star" },
      [{ kind: "create", path: "Art/star.png", content: await png("#ffffff") }],
      () => undefined,
    );
    const answer = await ask(fixture, [editFile(plan, "revised")], {
      message: "Use these",
      attached: [
        { path: plan },
        { path: "Art", folder: true },
        { path: "Art/sun.png" },
        { path: "Art/star.png" },
        { path: poster },
        { file: "scene.md" },
        { path: "Paper.pdf", text: "Paper.pdf.md" },
        { file: "photo.png" },
      ],
      fileText: (name) => ({ "scene.md": "INT. KITCHEN", "Paper.pdf.md": "Paper words" })[name],
      chatImages: {
        names: ["photo.png"],
        read: async () => ({ mediaType: "image/png", data: await png("#00ff00") }),
      },
    });
    const { text, parts, files } = sent(answer);
    expect(text).toContain("Use these");
    expect(text).toContain(
      "The user attached `Notes/Plan.md`. Its link is [[/Notes/Plan|Plan]].\n<attached>\nwaiting plan",
    );
    expect(text).toContain("The user attached the folder `Art`.");
    expect(text).toContain("Art/moon.png");
    expect(text).toContain("INT. KITCHEN");
    expect(text).toContain("Paper words");
    expect(parts.filter((part) => part === "image/png")).toHaveLength(4);
    const colors = await Promise.all(
      files.map(async (data) => [...(await sharp(data).raw().toBuffer()).subarray(0, 3)].join()),
    );
    expect(colors).toEqual(["255,0,0", "255,255,255", "0,0,255", "0,255,0"]);
    expect(answer.answers[0]).toContain("Staged");
    expect(answer.response.lookedAt).toEqual(["Art/sun.png", "Art/star.png", poster]);
    expect(answer.response.lookedAtChatImages).toEqual(["photo.png"]);
    // What went with the message isn't something the assistant looked up.
    expect(fixture.activity.read).not.toHaveBeenCalled();
  });

  it("hands over nothing private in either version, and says when it isn't there", async () => {
    const fixture = await assistantFixture({
      "Notes/Diary.md": hidden("kept diary"),
      "Notes/Draft.md": "kept draft",
    });
    await fixture.stage("Notes/Diary.md", "waiting diary");
    await fixture.stage("Notes/Draft.md", hidden("waiting draft"));
    const attached = ["Notes/Diary.md", "Notes/Draft.md", "Notes/Gone.md", "Gone.png"].map((path) => ({ path }));
    const { prompt } = await ask(fixture, [], { attached });
    expect(prompt).not.toMatch(/kept diary|waiting diary|kept draft|waiting draft/);
    expect(prompt).toContain("There's no file at Notes/Gone.md");
    expect(prompt).toContain("The user attached the image `Gone.png`, @image_1 in the message, which isn't there.");
  });

  it("holds a library's picture only while the assistant may see the library", async () => {
    const fixture = await assistantFixture();
    const library = tempDir("pragma-attached-library-");
    writeFileSync(path.join(library, "still.png"), await png("#00ff00"));
    const attached = [{ path: "lib:stock/still.png" }];
    for (const assistant of ["read-only", "none"] as const) {
      giveSpaceLibraries(fixture.configDir, fixture.spaceRoot, [
        { id: "stock", label: "Stock", path: library, access: "read-only", assistant },
      ]);
      const { prompt, response } = await ask(fixture, [], { attached });
      expect(prompt.includes("image/png")).toBe(assistant === "read-only");
      expect(response.lookedAt).toEqual(assistant === "read-only" ? ["lib:stock/still.png"] : undefined);
    }
  });
});

it("tells the assistant of the place it is in: the project's README and each scope's kept rules", async () => {
  const fixture = await assistantFixture({
    "Notes/README.md": "Kept readme",
    "Notes/Deep/Scene.md": "Scene",
  });
  await fixture.stage("Notes/README.md", "Waiting readme");
  await fixture.stage("Notes/AGENTS.md", "---\npragma:\n---\nWaiting rules.");
  const shown: EditorContext = { view: "document", filePath: path.join(fixture.spaceRoot, "Notes/Deep/Scene.md") };
  const { instructions } = await ask(fixture, [], { shown, mode: "viewing" });
  expect(instructions).toContain("Waiting readme");
  expect(instructions.indexOf('"focused"')).toBeGreaterThan(instructions.indexOf("Waiting readme"));
  expect(instructions).toContain("Scope guidelines.");
  expect(instructions).toContain("Root guidelines.");
  expect(instructions).not.toContain("Waiting rules.");
});

it("previews and reads the same pending project README in Viewing", async () => {
  const name = "Notes/README.md";
  const fixture = await assistantFixture({ [name]: "Kept version." });
  const section = "## Schedule\nThe launch moved to July.";
  await fixture.stage(
    name,
    `Pending version.\n${"a".repeat(5_000)}\n\n${section}\n\n## Log\n${"b".repeat(5_000)}\nLatest.`,
  );
  const shown: EditorContext = { view: "document", filePath: path.join(fixture.spaceRoot, plan) };
  const { instructions, answers, offered } = await ask(
    fixture,
    [call("read_space_file", { path: name, section: "schedule" })],
    { shown, mode: "viewing", message: "What do the project notes say about the launch?" },
  );
  expect(instructions).toContain("Pending version.");
  expect(instructions).toContain("Latest.");
  expect(instructions).toContain("schedule");
  expect(instructions).not.toContain("Kept version.");
  expect(instructions).not.toContain("The launch moved to July.");
  expect(answers[0]).toBe(section);
  expect(offered).not.toContain("propose_edits");
});
