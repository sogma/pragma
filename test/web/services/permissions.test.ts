// @vitest-environment jsdom
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { localDayAfter, parseLocalDay } from "../../../src/protocol/localDay.ts";
import { setLibraryPermissions } from "../../../web/core/libraries.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus } from "../../../web/services/menus.ts";
import {
  capabilityListPrompt,
  capabilityPrompt,
  createPermissions,
  type PermissionSubject,
} from "../../../web/services/permissions.ts";
import { createContextMenu } from "../../../web/view/contextMenu.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  document.body.replaceChildren();
});

function subjectOf(overrides: Partial<PermissionSubject> = {}): PermissionSubject {
  return {
    kind: "flow",
    path: "a.flow.html",
    name: "Hello",
    capabilities: () => [
      { key: "readFile:n.md", type: "readFile", path: "n.md", description: "needs it" },
      { key: "generateText", type: "generateText" },
    ],
    grantedCapabilities: new Set(),
    ...overrides,
  };
}

function setup() {
  const commands = createCommands();
  const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };
  const keybindings = createKeybindings(commands, { mac: false });
  const contextMenu = createContextMenu({
    commands,
    menus: createMenus(commands),
    keybindings,
    context: () => context,
  });
  const deps = {
    dialog: createDialogService(document.body, { commands, keybindings, contextMenu }),
    contextMenu,
    grant: vi.fn(async () => undefined),
    revoke: vi.fn(async () => undefined),
  };
  const host = document.createElement("div");
  document.body.append(host);
  return { permissions: createPermissions(deps), deps, host };
}

// An element's text, each line break in it as a newline.
function lines(element: Element | null | undefined): string | undefined {
  if (!element) return undefined;
  const copy = element.cloneNode(true) as Element;
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  return copy.textContent ?? undefined;
}

const panel = () => document.querySelector<HTMLElement>(".dialog-panel");
const message = () => lines(panel()?.querySelector(".dialog-message"));

// A list's rows, each as what it reaches and the permission at its end.
const rowsOf = (root: Element | null) =>
  [...(root?.querySelectorAll(".run-permission-row") ?? [])].map((row) => [
    row.querySelector(".run-permission-target")?.textContent,
    row.querySelector(".run-permission-action")?.textContent,
  ]);

function buttonNamed(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no "${label}" button`);
  return found;
}

describe("capabilityPrompt", () => {
  // A Flow asking, by its name.
  const flow = (name: string) => ({ name, path: "tools/a.flow.html" });
  const text = (name: string, capability: Parameters<typeof capabilityPrompt>[1]) =>
    lines(capabilityPrompt(flow(name), capability).message[0]);

  it("titles itself Flow permissions after the Flow's icon, then names the Flow in a chip, the action, the path below it and the description", () => {
    const prompt = capabilityPrompt(flow("Hello"), {
      key: "k",
      type: "readFile",
      path: "n.md",
      description: "needs it",
    });
    expect(prompt.title).toBe("Flow permissions");
    expect(prompt.icon?.glyph).toBe("flow");
    expect(prompt.message).toHaveLength(1);
    expect(lines(prompt.message[0])).toBe("Grant Hello permission to read:\nn.md (needs it)");
    expect(prompt.message[0].querySelector(".permission-prompt-name")?.textContent).toBe("Hello");
    // An unnamed Flow goes by its file name, as the editor's title calls it.
    const unnamed = capabilityPrompt(
      { name: "", path: "space:tools/stage.flow.html" },
      { key: "k", type: "generateText" },
    );
    expect(lines(unnamed.message[0])).toBe("Grant stage permission to run an AI generation.");
    expect(text("Hello", { key: "k", type: "writeDocument", path: "o.md" })).toBe(
      "Grant Hello permission to write:\no.md",
    );
    expect(text("Hello", { key: "k", type: "generateText", description: "needs it" })).toBe(
      "Grant Hello permission to run an AI generation (needs it).",
    );
    expect(text("Hello", { key: "k", type: "generateText" })).toBe("Grant Hello permission to run an AI generation.");
    expect(text("Tools", { key: "k", type: "readCurrentDocument" })).toBe(
      "Grant Tools permission to read the currently open document.",
    );
    expect(text("Tools", { key: "k", type: "mystery" })).toBe("Grant Tools permission to mystery.");
  });

  it("draws the path as a path label on a line of its own, the full path in its tooltip", () => {
    const [message] = capabilityPrompt(flow("Casting"), {
      key: "k",
      type: "generateVideo",
      path: "space:projects/pre-prod/casting",
    }).message;
    expect(lines(message)).toBe("Grant Casting permission to Generate Video in:\nprojects/pre-prod/casting");
    const label = message.querySelector<HTMLElement>(".path-label");
    expect(label?.dataset.tooltip).toBe("projects/pre-prod/casting");
    expect(label?.textContent).toBe("projects/pre-prod/casting");
  });

  it.each([
    ["useClaudeCode", "Claude Code", "Anthropic", "Claude subscription", "extra charges"],
    ["useCodex", "Codex", "OpenAI", "ChatGPT plan", "credits"],
    ["useAntigravity", "Antigravity", "Google", "Google account’s quota", "credits"],
  ])("explains %s access and usage for individual and grouped grants", (type, name, provider, plan, cost) => {
    const agent = { key: type, type };
    const single = capabilityPrompt(flow("Shots"), agent);
    const grouped = capabilityListPrompt(flow("Shots"), [{ key: "generateText", type: "generateText" }, agent]);
    expect(lines(single.message[0])).toContain(`run ${name} on this computer`);
    expect(rowsOf(grouped.message[1] as HTMLElement)).toEqual([
      ["Text with AI", "Generate"],
      [`${name} on this computer`, "Run"],
    ]);
    expect(single.message[1]).toContain("permissions");
    expect(single.message[1]).toContain("no editor tools");
    expect(single.message[1]).toContain(`${provider} receives the prompt and any attached images`);
    expect(single.message[1]).toContain(plan);
    expect(single.message[1]).toContain(cost);
    expect(grouped.message[2]).toBe(single.message[1]);
  });

  it("says in a paragraph after an image or video generation's sentence that it spends credits and images leave for the provider", () => {
    const note =
      "Each generation consumes AI credits. Images are sent to the model provider for processing. Each provider handles them according to its own data retention and privacy policies.";
    const [sentence, ...rest] = capabilityPrompt(flow("Art"), {
      key: "k",
      type: "generateImage",
      path: "renders",
    }).message;
    expect(lines(sentence)).toBe("Grant Art permission to Generate Image in:\nrenders");
    expect(rest).toEqual([note]);
    expect(
      capabilityPrompt(flow("Shots"), { key: "k", type: "generateVideo", path: "clips" }).message.slice(1),
    ).toEqual([note]);
  });

  it("asks to send files from a scope's folder, the space's own named as the status bar names it, and says what goes", () => {
    const [sentence, ...rest] = capabilityPrompt(flow("Shots"), {
      key: "k",
      type: "sendContext",
      path: "space:projects/story",
    }).message;
    expect(lines(sentence)).toBe("Grant Shots permission to send files to an AI model from:\nprojects/story");
    expect(rest).toEqual([
      "Each run may send the model provider files from here: the notes the connected document names and the pictures shown in what it sends. For a document inside, it also sends the AGENTS.md, the README nearest the document and any other file the model searches and reads here. Private files are never sent.",
    ]);
    const [root] = capabilityPrompt(flow("Shots"), { key: "k", type: "sendContext", path: "space:" }).message;
    expect(lines(root)).toBe("Grant Shots permission to send files to an AI model from:\nSpace");
  });

  it("asks to send files from a library's scope as from any other folder, never as a read", () => {
    const [sentence] = capabilityPrompt(flow("Shots"), {
      key: "k",
      type: "sendContext",
      path: "lib:refs/cast",
    }).message;
    expect(lines(sentence)).toMatch(/^Grant Shots permission to send files to an AI model from:\n/);
    expect(lines(sentence)).not.toContain("read from a library");
  });
});

describe("ensure", () => {
  it("is true at once for a granted key, and otherwise prompts in the host and grants on Allow", async () => {
    const { permissions, deps, host } = setup();
    const subject = subjectOf({ grantedCapabilities: new Set(["generateText"]) });
    permissions.mount(subject, host);
    await expect(permissions.ensure({ key: "generateText", type: "generateText" })).resolves.toBe(true);
    expect(panel()).toBeNull();

    const pending = permissions.ensure(subject.capabilities()[0]);
    await tick();
    expect(panel()?.parentElement?.classList.contains("dialog-scoped")).toBe(true);
    expect(host.contains(panel())).toBe(true);
    expect(panel()?.querySelector(".dialog-title")?.textContent).toBe("Flow permissions");
    expect(panel()?.querySelector<HTMLElement>(".dialog-title .dialog-title-icon")?.dataset.entryIcon).toBe("flow");
    expect(message()).toBe("Grant Hello permission to read:\nn.md (needs it)");
    expect(buttonNamed(panel() as HTMLElement, "Allow").classList.contains("danger")).toBe(true);

    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toBe(true);
    expect(deps.grant).toHaveBeenCalledWith("flow", "a.flow.html", "readFile:n.md");
    expect(subject.grantedCapabilities.has("readFile:n.md")).toBe(true);
    expect(panel()).toBeNull();
  });

  it("resolves false on Deny, with nothing mounted, and for a subject that moved on while it waited", async () => {
    const { permissions, deps, host } = setup();
    await expect(permissions.ensure({ key: "generateText", type: "generateText" })).resolves.toBe(false);

    const first = subjectOf();
    permissions.mount(first, host);
    const denied = permissions.ensure({ key: "generateText", type: "generateText" });
    await tick();
    buttonNamed(panel() as HTMLElement, "Deny").click();
    await expect(denied).resolves.toBe(false);
    expect(deps.grant).not.toHaveBeenCalled();

    const stale = permissions.ensure({ key: "generateText", type: "generateText" }, first);
    permissions.mount(subjectOf({ name: "Other" }), host);
    await expect(stale).resolves.toBe(false);
    expect(panel()).toBeNull();
  });

  it("shows one dialog at a time: a second prompt waits for the first", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    const first = permissions.ensure({ key: "readFile:n.md", type: "readFile", path: "n.md" });
    const second = permissions.ensure({ key: "generateText", type: "generateText" });
    await tick();
    expect(document.querySelectorAll(".dialog-panel")).toHaveLength(1);
    expect(message()).toBe("Grant Hello permission to read:\nn.md");
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(first).resolves.toBe(true);
    await tick();
    expect(message()).toBe("Grant Hello permission to run an AI generation.");
    buttonNamed(panel() as HTMLElement, "Deny").click();
    await expect(second).resolves.toBe(false);
  });

  it("two requests for the same key made back to back prompt once", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const capability = { key: "generateText", type: "generateText" };
    const first = permissions.ensure(capability);
    const second = permissions.ensure(capability);
    await tick();
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    await tick();
    expect(panel()).toBeNull();
    expect(deps.grant).toHaveBeenCalledTimes(1);
  });

  it("a prompt queued behind the Permissions panel waits for the panel to close", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    const first = permissions.ensure({ key: "readFile:n.md", type: "readFile", path: "n.md" });
    const second = permissions.ensure({ key: "generateText", type: "generateText" });
    await tick();
    permissions.showPanel(); // answers the showing prompt with a close (Deny) and takes its place
    await expect(first).resolves.toBe(false);
    await tick();
    expect(panel()?.querySelector(".dialog-title")?.textContent).toBe("Permissions: Hello");
    // The prompt's icon too: the panel holds what those prompts allowed.
    expect(panel()?.querySelector<HTMLElement>(".dialog-title .dialog-title-icon")?.dataset.entryIcon).toBe("flow");

    const scrim = (panel() as HTMLElement).parentElement as HTMLElement;
    scrim.click();
    await tick();
    await tick();
    expect(message()).toBe("Grant Hello permission to run an AI generation.");
    buttonNamed(panel() as HTMLElement, "Deny").click();
    await expect(second).resolves.toBe(false);
  });

  it("a failed grant shows in the dialog and leaves it open", async () => {
    const { permissions, deps, host } = setup();
    deps.grant.mockRejectedValueOnce(new Error("disk full"));
    permissions.mount(subjectOf(), host);
    void permissions.ensure({ key: "generateText", type: "generateText" });
    await tick();
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await tick();
    await tick();
    expect(panel()).not.toBeNull();
    expect(panel()?.querySelector(".dialog-error")?.textContent).toBe("disk full");
  });
});

// The files a run asks to read, and the folders that could stand for them.
describe("allowing a folder in place of files", () => {
  const read = (path: string) => ({ key: `readFile:${path}`, type: "readFile", path });
  const RORY = "lib:film/PREPRO/CHARACTERS/Rory/a.png";
  const COAT = "lib:film/PREPRO/COSTUMES/Lina/b.png";
  const pickers = () => [...(panel() as HTMLElement).querySelectorAll<HTMLButtonElement>(".folder-access button")];
  const menu = () => document.querySelector<HTMLElement>(".context-menu");
  const rows = () => [...(menu() as HTMLElement).querySelectorAll("button")];
  const nameOf = (row: HTMLElement) => row.querySelector(".context-menu-name")?.textContent;
  const labels = () => rows().map(nameOf);
  const depths = () => rows().map((row) => Number(row.style.getPropertyValue("--menu-depth")));
  const icons = () => rows().map((row) => row.querySelector<HTMLElement>(".context-menu-icon")?.dataset.entryIcon);
  const note = () => (panel() as HTMLElement).querySelector(".folder-access-note")?.textContent;
  const granted = (deps: ReturnType<typeof setup>["deps"]) =>
    (deps.grant.mock.calls as unknown[][]).map((call) => call[2]);
  function pick(button: HTMLButtonElement, label: string) {
    button.click();
    const row = rows().find((each) => nameOf(each) === label);
    if (!row) throw new Error(`no "${label}" row`);
    row.click();
  }

  beforeEach(() => {
    setLibraryPermissions([{ id: "film", label: "Film", access: "read-only", missing: false, assistant: "none" }]);
    onTestFinished(() => setLibraryPermissions([]));
  });

  it("shows the closest folder in place of the file, saying what it includes and why, and Allow then grants that folder", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const pending = permissions.ensure(read(RORY));
    await tick();
    expect(message()).toBe("Grant Hello permission to read from a library:");
    expect(pickers()).toHaveLength(1);
    expect(pickers()[0].getAttribute("aria-label")).toBe("Read access: Film/PREPRO/CHARACTERS/Rory");
    expect(pickers()[0].querySelector(".picker-choice.current")?.textContent).toBe("Film/PREPRO/CHARACTERS/Rory");
    expect(note()).toBe("Includes subfolders. This Flow needs a.png.");
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toBe(true);
    expect(deps.grant.mock.calls).toEqual([["flow", "a.flow.html", "readFolder:lib:film/PREPRO/CHARACTERS/Rory"]]);
  });

  it("grants the file alone once that is picked", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const pending = permissions.ensure(read(RORY));
    await tick();
    pick(pickers()[0], "Only this file");
    expect(pickers()[0].getAttribute("aria-label")).toBe("Read access: Film/PREPRO/CHARACTERS/Rory/a.png");
    expect(note()).toBe("Asks again for any other file.");
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toBe(true);
    expect(deps.grant.mock.calls).toEqual([["flow", "a.flow.html", `readFile:${RORY}`]]);
  });

  it("starts on the files where only the whole library holds them", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const pending = permissions.ensureAll([read("lib:film/PREPRO/a.png"), read("lib:film/POST/b.png")]);
    await tick();
    expect(pickers().map((button) => button.getAttribute("aria-label"))).toEqual(["Read access: Only these 2 files"]);
    pickers()[0].click();
    expect(labels()).toEqual(["Film", "Only these 2 files"]);
    deps.contextMenu.close();
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toMatchObject({ allowed: true });
    expect(granted(deps)).toEqual(["readFile:lib:film/PREPRO/a.png", "readFile:lib:film/POST/b.png"]);
  });

  it("asks for files sharing one line as it asks for one file, naming every file it would grant", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    const files = ["a", "b", "c", "d", "e"].map((name) => read(`space:refs/${name}.png`));
    void permissions.ensureAll(files);
    await tick();
    expect(message()).toBe("Grant Hello permission to read:");
    expect(rowsOf(panel())).toEqual([]);
    expect(pickers().map((button) => button.getAttribute("aria-label"))).toEqual(["Read access: refs"]);

    pick(pickers()[0], "Only these 5 files");
    const listed = [...(panel() as HTMLElement).querySelectorAll(".folder-access-files > span")];
    expect(listed.map((file) => file.textContent)).toEqual(files.map(({ path }) => path.replace("space:", "")));
    expect(note()).toMatch(/Asks again for any other file\.$/);
    permissions.unmount();
  });

  it("names up to four files a folder is allowed for, and three of any more", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    const names = ["a.png", "b.png", "more/c.png", "d.png", "e.png"];
    for (const [count, needs] of [
      [2, "a.png and b.png"],
      [4, "a.png, b.png, more/c.png and d.png"],
      [5, "a.png, b.png, more/c.png and 2 more"],
    ] as const) {
      void permissions.ensureAll(names.slice(0, count).map((name) => read(`space:refs/${name}`)));
      await tick();
      expect(note()).toBe(`Includes subfolders. This Flow needs ${needs}.`);
      buttonNamed(panel() as HTMLElement, "Deny").click();
      await tick();
    }
  });

  it("says why a file is asked for, where the asker does", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    const wired = { ...read("space:refs/a.png"), description: "a path from a connected node" };
    void permissions.ensure(wired);
    await tick();
    expect(note()).toBe("Includes subfolders. This Flow needs a.png (a path from a connected node).");
    pick(pickers()[0], "Only this file");
    expect(note()).toBe("A path from a connected node. Asks again for any other file.");
    permissions.unmount();
  });

  it("offers no folder to a run that finds no other file as it goes, whose files are then rows as any grant is", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const files = [read("space:refs/a.png"), read("space:refs/b.png")];
    const pending = permissions.ensureAll(files, undefined, { folders: false });
    await tick();
    expect(pickers()).toEqual([]);
    expect(rowsOf(panel())).toEqual([
      ["refs/a.png", "Read"],
      ["refs/b.png", "Read"],
    ]);
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toMatchObject({ allowed: true });
    expect(granted(deps)).toEqual(files.map(({ key }) => key));

    const lone = permissions.ensureAll([read(RORY)], undefined, { folders: false });
    await tick();
    expect(pickers()).toEqual([]);
    expect(message()).toBe("Grant Hello permission to read from a library:\nFilm/PREPRO/CHARACTERS/Rory/a.png");
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(lone).resolves.toMatchObject({ allowed: true });
    expect(granted(deps).at(-1)).toBe(`readFile:${RORY}`);
  });

  it("offers the folders as a tree from the library down, and asks for nothing under the one picked again", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const pending = permissions.ensure(read(RORY));
    const queued = permissions.ensure(read(COAT));
    await tick();
    pickers()[0].click();
    expect(labels()).toEqual(["Film", "PREPRO", "CHARACTERS", "Rory", "Only this file"]);
    expect(depths()).toEqual([0, 1, 2, 3, 4]);
    expect(icons()).toEqual(["library", "folder", "folder", "folder", "image"]);
    expect(rows().map((row) => row.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "true", "false"]);
    deps.contextMenu.close();
    pick(pickers()[0], "Film");
    expect(note()).toBe("The whole library. This Flow needs PREPRO/CHARACTERS/Rory/a.png.");
    pick(pickers()[0], "PREPRO");
    expect(note()).toBe("Includes subfolders. This Flow needs CHARACTERS/Rory/a.png.");
    expect(pickers()[0].getAttribute("aria-label")).toBe("Read access: Film/PREPRO");

    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toBe(true);
    // Waiting behind the first, and under the folder it allowed.
    await expect(queued).resolves.toBe(true);
    await expect(permissions.ensureAll([read(RORY), read(COAT), read("lib:film/PREPRO/new.png")])).resolves.toEqual({
      allowed: true,
      asked: [],
    });
    expect(panel()).toBeNull();
    expect(deps.grant.mock.calls).toEqual([["flow", "a.flow.html", "readFolder:lib:film/PREPRO"]]);

    void permissions.ensure(read("lib:film/POST/c.png"));
    await tick();
    expect(panel()).not.toBeNull();
    permissions.unmount();
  });

  it("gives each library's files one line and each top folder's, among the rows of the rest, which it grants as asked", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const text = { key: "generateText", type: "generateText" };
    const pending = permissions.ensureAll([
      read(RORY),
      read("space:notes/a.md"),
      text,
      read(COAT),
      read("space:top.md"),
    ]);
    await tick();
    expect(rowsOf(panel())).toEqual([
      [expect.stringContaining("This Flow needs CHARACTERS/Rory/a.png and COSTUMES/Lina/b.png."), "Read"],
      [expect.stringContaining("This Flow needs a.md."), "Read"],
      ["Text with AI", "Generate"],
      ["top.md", "Read"],
    ]);
    expect(pickers().map((button) => button.getAttribute("aria-label"))).toEqual([
      "Read access: Film/PREPRO",
      "Read access: notes",
    ]);
    // Only folders holding both.
    pickers()[0].click();
    expect(labels()).toEqual(["Film", "PREPRO", "Only these 2 files"]);
    deps.contextMenu.close();
    pick(pickers()[0], "Film");

    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toMatchObject({ allowed: true });
    expect(granted(deps)).toEqual([
      "readFolder:lib:film",
      "readFolder:space:notes",
      "generateText",
      "readFile:space:top.md",
    ]);
  });

  it("offers nothing for a folder a node reads, a hidden file, a write or a file at the space's top", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    void permissions.ensureAll([
      read("space:notes"),
      read("space:notes/.drafts/a.md"),
      read("space:top.md"),
      { key: "writeDocument:space:notes/a.md", type: "writeDocument", path: "space:notes/a.md" },
    ]);
    await tick();
    expect(panel()).not.toBeNull();
    expect(pickers()).toEqual([]);
    permissions.unmount();
  });

  it("closes the menu on Escape before the prompt, and with a prompt that goes away", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const pending = permissions.ensure(read(RORY));
    await tick();
    pickers()[0].click();
    deps.dialog.escape();
    expect(menu()).toBeNull();
    expect(panel()).not.toBeNull();

    pickers()[0].click();
    permissions.closeDialogs();
    await expect(pending).resolves.toBe(false);
    expect(menu()).toBeNull();
    expect(deps.grant).not.toHaveBeenCalled();
  });

  it("lists the folder in Permissions with its own Revoke", () => {
    const { permissions, host } = setup();
    const key = "readFolder:lib:film/PREPRO";
    permissions.mount(
      subjectOf({
        capabilities: () => [{ key, type: "readFolder", path: "lib:film/PREPRO" }],
        grantedCapabilities: new Set([key]),
      }),
      host,
    );
    permissions.showPanel();
    const row = (panel() as HTMLElement).querySelector(".field-row");
    expect(row?.querySelector(".field-row-title")?.textContent).toBe("Read every file under lib:film/PREPRO");
    expect(row?.querySelector("button")?.textContent).toBe("Revoke");
  });
});

describe("showPanel", () => {
  it("names a root by its name, a library's included, never by its address", () => {
    setLibraryPermissions([{ id: "refs", label: "Refs", access: "read-only", missing: false, assistant: "none" }]);
    onTestFinished(() => setLibraryPermissions([]));
    const { permissions, host } = setup();
    const scope = (path: string) => ({ key: `sendContext:${path}`, type: "sendContext", path });
    permissions.mount(
      subjectOf({ capabilities: () => [scope("space:"), scope("lib:refs"), scope("lib:refs/cast")] }),
      host,
    );
    permissions.showPanel();
    const targets = [...(panel() as HTMLElement).querySelectorAll(".permission-target")].map((t) => t.textContent);
    expect(targets).toEqual(["Space", "Refs", "lib:refs/cast"]);
  });

  it("lists a library's file as a read of its address", () => {
    const { permissions, host } = setup();
    const path = "lib:refs/cast/a.png";
    permissions.mount(subjectOf({ capabilities: () => [{ key: `readFile:${path}`, type: "readFile", path }] }), host);
    permissions.showPanel();
    expect(panel()?.querySelector(".field-row-title")?.textContent).toBe("Read lib:refs/cast/a.png");
  });

  it("lists every declared capability, revokes a granted one, and shows a failed revoke inline", async () => {
    const { permissions, deps, host } = setup();
    const subject = subjectOf({ grantedCapabilities: new Set(["readFile:n.md"]) });
    permissions.mount(subject, host);
    permissions.showPanel();
    const rows = () => [...(panel() as HTMLElement).querySelectorAll(".field-row")];
    expect(panel()?.querySelector(".dialog-title")?.textContent).toBe("Permissions: Hello");
    expect(rows()).toHaveLength(2);
    // The title names the document, so a row is the verb, the target muted
    // after it, and a declared description on its own line.
    expect(rows()[0].querySelector(".field-row-title")?.textContent).toBe("Read n.md");
    expect(rows()[0].querySelector(".permission-target")?.textContent).toBe("n.md");
    // Written to follow a prompt in parentheses, so a line of its own
    // capitalizes it.
    expect(rows()[0].querySelector(".field-row-description")?.textContent).toBe("Needs it");
    expect(rows()[1].querySelector(".field-row-title")?.textContent).toBe("Generate with AI");
    expect(rows()[0].querySelector("button")?.textContent).toBe("Revoke");
    expect(rows()[0].querySelector("button")?.className).toBe("btn large");
    expect(rows()[1].querySelector(".field-row-value")?.textContent).toBe("Not granted");

    rows()[0].querySelector("button")?.click();
    await tick();
    expect(deps.revoke).toHaveBeenCalledWith("flow", "a.flow.html", "readFile:n.md");
    expect(subject.grantedCapabilities.size).toBe(0);
    expect((panel() as HTMLElement).querySelectorAll(".field-row button")).toHaveLength(0);

    subject.grantedCapabilities.add("generateText");
    deps.revoke.mockRejectedValueOnce(new Error("nope"));
    permissions.showPanel(); // replaces the open panel
    expect(document.querySelectorAll(".dialog-panel")).toHaveLength(1);
    const revoke = rows()[1].querySelector("button") as HTMLButtonElement;
    revoke.click();
    await tick();
    expect(panel()?.querySelector(".inline-error")?.textContent).toBe("nope");
    expect(revoke.disabled).toBe(false);
    expect(subject.grantedCapabilities.has("generateText")).toBe(true);

    permissions.unmount();
    expect(panel()).toBeNull();
  });
});

// A document with no name of its own is called by its file name, as the
// editor's title calls it, never by a placeholder.
it("titles an unnamed document's panel with its file name", () => {
  const { permissions, host } = setup();
  permissions.mount(subjectOf({ name: "", path: "art/character-sheet.flow.html" }), host);
  permissions.showPanel();
  expect(panel()?.querySelector(".dialog-title")?.textContent).toBe("Permissions: character-sheet");
});

describe("the unattended row", () => {
  const row = () => [...(panel() as HTMLElement).querySelectorAll(".field-row")].at(-1) as HTMLElement;
  const title = () => row().querySelector(".field-row-title")?.textContent;
  const menu = () => document.querySelector<HTMLElement>(".context-menu");
  const choice = (label: string) => buttonNamed(menu() as HTMLElement, label);
  const dayLabel = (day: string) => parseLocalDay(day)?.toLocaleDateString(undefined, { dateStyle: "medium" });
  const inDays = (days: number) => localDayAfter(new Date(), days);

  function open(unattended: PermissionSubject["unattended"]): PermissionSubject {
    const { permissions, host } = setup();
    const subject = subjectOf({ unattended });
    permissions.mount(subject, host);
    permissions.showPanel();
    return subject;
  }

  it("appears only for a subject that carries the grant", () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    permissions.showPanel();
    expect((panel() as HTMLElement).textContent).not.toMatch(/Run unattended/);

    permissions.mount(subjectOf({ unattended: { granted: false, set: vi.fn() } }), host);
    permissions.showPanel();
    expect(title()).toBe("Run unattended");
    expect(row().classList.contains("permission-standing")).toBe(true);
  });

  // buttonNamed matches whole text, and a menu row's text runs its label
  // into its detail.
  it("allows it from a menu of how long, each choice naming its last day", async () => {
    const set = vi.fn(async () => undefined);
    const subject = open({ granted: false, set });
    const allow = buttonNamed(row(), "Allow");
    expect(allow.className).toBe("btn large primary dialog-primary danger permission-allow");
    expect(allow.getAttribute("aria-haspopup")).toBe("menu");

    allow.click();
    const rows = [...(menu() as HTMLElement).querySelectorAll("button")];
    expect(rows.map((item) => item.firstChild?.textContent)).toEqual(["1 day", "30 days", "90 days", "Until revoked"]);
    expect(rows.map((item) => item.querySelector(".context-menu-detail")?.textContent)).toEqual([
      `until ${dayLabel(inDays(1))}`,
      `until ${dayLabel(inDays(30))}`,
      `until ${dayLabel(inDays(90))}`,
      undefined,
    ]);

    rows[1].click();
    await tick();
    expect(set).toHaveBeenCalledWith(true, inDays(30));
    expect(subject.unattended).toMatchObject({ granted: true, until: inDays(30) });
    expect(title()).toBe(`Run unattended until ${dayLabel(inDays(30))}`);
    expect(row().querySelector(".permission-target")?.getAttribute("data-tooltip")).toBe("Through the end of that day");
    expect(buttonNamed(row(), "Revoke").className).toBe("btn large");
  });

  it("allows it until revoked with no last day", async () => {
    const set = vi.fn(async () => undefined);
    open({ granted: false, set });
    buttonNamed(row(), "Allow").click();
    choice("Until revoked").click();
    await tick();
    expect(set).toHaveBeenCalledWith(true, undefined);
    expect(title()).toBe("Run unattended");
    expect(buttonNamed(row(), "Revoke")).toBeTruthy();
  });

  // The file was read before the day ran out: the panel still says so.
  it("names the last day of one that expired, and offers Allow again", () => {
    open({ granted: true, until: "2020-01-31", set: vi.fn() });
    expect(title()).toBe(`Run unattended expired ${dayLabel("2020-01-31")}`);
    expect(row().querySelector(".permission-target")?.hasAttribute("data-tooltip")).toBe(false);
    expect(buttonNamed(row(), "Allow")).toBeTruthy();
  });

  it("revokes it, dropping its last day", async () => {
    const set = vi.fn(async () => undefined);
    const subject = open({ granted: true, until: inDays(5), set });
    buttonNamed(row(), "Revoke").click();
    await tick();
    expect(set).toHaveBeenCalledWith(false, undefined);
    expect(subject.unattended).toMatchObject({ granted: false, until: undefined });
    expect(title()).toBe("Run unattended");
  });

  it("shows a failed change inline and leaves the grant as it was", async () => {
    const subject = open({ granted: false, set: vi.fn(async () => Promise.reject(new Error("refused"))) });
    buttonNamed(row(), "Allow").click();
    choice("Until revoked").click();
    await tick();
    expect(panel()?.querySelector(".inline-error")?.textContent).toBe("refused");
    expect(subject.unattended?.granted).toBe(false);
    expect(buttonNamed(row(), "Allow").disabled).toBe(false);
  });

  it("closes the menu on Escape before the panel", () => {
    const { permissions, host, deps } = setup();
    permissions.mount(subjectOf({ unattended: { granted: false, set: vi.fn() } }), host);
    permissions.showPanel();
    buttonNamed(row(), "Allow").click();
    expect(menu()).not.toBeNull();

    deps.dialog.escape();
    expect(menu()).toBeNull();
    expect(panel()).not.toBeNull();
    deps.dialog.escape();
    expect(panel()).toBeNull();
  });
});

describe("ensureAll", () => {
  it("asks nothing when every grant is held, and a lone missing one in the first-use prompt", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf({ grantedCapabilities: new Set(["generateText"]) }), host);
    await expect(permissions.ensureAll([{ key: "generateText", type: "generateText" }])).resolves.toEqual({
      allowed: true,
      asked: [],
    });
    expect(panel()).toBeNull();

    const pending = permissions.ensureAll([
      { key: "generateText", type: "generateText" },
      { key: "readFile:n.md", type: "readFile", path: "n.md" },
    ]);
    await tick();
    expect(message()).toBe("Grant Hello permission to read:\nn.md");
    buttonNamed(panel() as HTMLElement, "Allow").click();
    await expect(pending).resolves.toEqual({ allowed: true, asked: ["readFile:n.md"] });
  });

  it("lists several in one dialog, each path first and its permission at the row's end, each note once", async () => {
    const { permissions, deps, host } = setup();
    const subject = subjectOf();
    permissions.mount(subject, host);
    const pending = permissions.ensureAll(
      [
        { key: "readFile:space:refs/kite-01.png", type: "readFile", path: "space:refs/kite-01.png" },
        { key: "generateVideo:space:renders", type: "generateVideo", path: "space:renders" },
        { key: "generateImage:space:stills", type: "generateImage", path: "space:stills" },
        { key: "generateText", type: "generateText" },
        { key: "readCurrentDocument", type: "readCurrentDocument" },
        { key: "readFile:space:refs/kite-01.png", type: "readFile", path: "space:refs/kite-01.png" },
      ],
      undefined,
      { folders: false },
    );
    await tick();

    expect(document.querySelectorAll(".dialog-panel")).toHaveLength(1);
    expect(panel()?.querySelector(".dialog-title")?.textContent).toBe("Flow permissions");
    expect(rowsOf(panel())).toEqual([
      ["refs/kite-01.png", "Read"],
      ["renders", "Generate Video"],
      ["stills", "Generate Image"],
      ["Text with AI", "Generate"],
      ["The open document", "Read"],
    ]);
    const paragraphs = [...(panel()?.querySelectorAll(".dialog-message") ?? [])].map((p) => p.textContent ?? "");
    expect(paragraphs[0]).toBe("Grant Hello these permissions:");
    expect(panel()?.querySelector(".dialog-message .permission-prompt-name")?.textContent).toBe("Hello");
    expect(paragraphs.filter((text) => text.startsWith("Each generation consumes AI credits"))).toHaveLength(1);
    expect(buttonNamed(panel() as HTMLElement, "Allow").classList.contains("danger")).toBe(true);

    buttonNamed(panel() as HTMLElement, "Allow").click();
    const asked = [
      "readFile:space:refs/kite-01.png",
      "generateVideo:space:renders",
      "generateImage:space:stills",
      "generateText",
      "readCurrentDocument",
    ];
    await expect(pending).resolves.toEqual({ allowed: true, asked });
    for (const key of asked) expect(deps.grant).toHaveBeenCalledWith("flow", "a.flow.html", key);
    expect([...subject.grantedCapabilities]).toEqual(asked);
    expect(panel()).toBeNull();
  });

  it("draws a column grant as one chip, the Table and then its column", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    void permissions.ensureAll([
      {
        key: "readColumn:space:shots.table.html#image",
        type: "readColumn",
        path: "space:shots.table.html",
        column: "image",
      },
      { key: "generateText", type: "generateText" },
    ]);
    await tick();
    const row = panel()?.querySelector(".run-permission-row");
    expect(row?.querySelectorAll(".path-label-box")).toHaveLength(1);
    expect(row?.querySelector(".run-permission-target")?.textContent).toBe("shots.table.html > image");
    expect(row?.querySelector(".run-permission-action")?.textContent).toBe("Read");
    buttonNamed(panel() as HTMLElement, "Deny").click();
  });

  it("names the column by its label and type where the asker read them", async () => {
    const { permissions, host } = setup();
    permissions.mount(subjectOf(), host);
    void permissions.ensureAll([
      {
        key: "readColumn:space:shots.table.html#image",
        type: "readColumn",
        path: "space:shots.table.html",
        column: "image",
        columnShown: { label: "Image", type: "media" },
      },
      { key: "generateText", type: "generateText" },
    ]);
    await tick();
    const target = panel()?.querySelector(".run-permission-row .run-permission-target");
    expect(target?.textContent).toBe("shots.table.html > Image");
    expect(target?.querySelector(".type-icon")?.getAttribute("data-field-type")).toBe("media");
    buttonNamed(panel() as HTMLElement, "Deny").click();
  });

  it("grants none of them on Deny", async () => {
    const { permissions, deps, host } = setup();
    permissions.mount(subjectOf(), host);
    const pending = permissions.ensureAll([
      { key: "readFile:n.md", type: "readFile", path: "n.md" },
      { key: "generateText", type: "generateText" },
    ]);
    await tick();
    buttonNamed(panel() as HTMLElement, "Deny").click();
    await expect(pending).resolves.toEqual({ allowed: false, asked: ["readFile:n.md", "generateText"] });
    expect(deps.grant).not.toHaveBeenCalled();
  });
});
