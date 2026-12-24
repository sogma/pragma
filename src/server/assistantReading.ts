// What a turn of the built-in assistant reads with: the space's files, its
// skills and what the user attached. One set of readers, whether a turn's
// changes are cards or the host makes them, so neither turn can see a file the
// other is refused.
import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { formatSkillAddress, isSkillAddress, parseSkillAddress } from "../protocol/agentsAddress.ts";
import type { ChatAttachment, LibraryRow } from "../protocol/api.ts";
import { isChatTextFile } from "../protocol/chatFiles.ts";
import { attachmentMentions } from "../protocol/pictureRegions.ts";
import { parseRootedPath } from "../protocol/rootedPath.ts";
import type { ScopeFolders } from "../protocol/scopes.ts";
import { SKILL_FILE, skillsNamedIn } from "../protocol/skills.ts";
import { rasterImageMediaTypeForPath } from "../protocol/types.ts";
import { wikilinkFromRoot } from "../protocol/wikilink.ts";
import { type AssistantSkill, readSkillForAssistant } from "./assistantSkills.ts";
import { type AttachmentBlock, attachmentSections } from "./chatAttachments.ts";
import { type InlinePicture, imageProcessor, type NamedBox, type Picture, pictureForModel } from "./imageProcessor.ts";
import { readableLibraries } from "./libraries.ts";
import { isSpaceCanvas, type Looks, unshown } from "./shownPictures.ts";
import { readRasterImage } from "./spaceFiles.ts";
import { createSpaceReader, type SpaceReader } from "./spaceReader.ts";
import { attachedPdf, attachedText, inTheMessage, REGION_BOXES, regionsInWords } from "./threadLog.ts";
import type { ChatImages } from "./threads.ts";
import { scopesOnDisk } from "./tree.ts";
import type { Reading } from "./workArea/agentHost.ts";

/** The link the assistant copies to name an entry, a folder ending in `/`;
 * undefined for a path no root of the space holds. */
export type LinkTo = (rootedPath: string, folder?: boolean) => string | undefined;

/** Written as a document at the space root writes it, the way chat reads a
 * reply's paths (chat.ts): change one and the other breaks. The model is
 * handed links to copy, never the rule, so a change to the rule reaches the
 * links it writes too. A folder's scope is looked up once a turn. */
export function linksFrom(spaceRoot: string): LinkTo {
  const onDisk = scopesOnDisk(spaceRoot);
  const known = new Map<string, boolean>();
  const scopes: ScopeFolders = {
    has(folder) {
      const opens = known.get(folder) ?? onDisk.has(folder);
      known.set(folder, opens);
      return opens;
    },
  };
  return (rootedPath, folder = false) => {
    // No listing holds a skill's file, so no link finds one.
    if (isSkillAddress(rootedPath)) return undefined;
    try {
      return wikilinkFromRoot(parseRootedPath(rootedPath), scopes, folder);
    } catch {
      return undefined;
    }
  };
}

/** The sentence handing the model an entry's link, after the one naming it;
 * nothing for the space itself or a path outside it. */
export function itsLink(linkTo: LinkTo, rootedPath: string, folder = false): string {
  const link = rootedPath === "" ? undefined : linkTo(rootedPath, folder);
  return link ? ` Its link is ${link}.` : "";
}

/** What one list, search or file's links may hold, in characters. A search
 * shows so many lines, each held to a line. A whole-file read is never cut
 * because a replacement must account for everything it overwrites. */
export const CHAT_ANSWER_LIMIT = 20_000;
const CHAT_SEARCH_MATCHES = 50;
const CHAT_LINE_CHARS = 200;

export const SEARCH_GUIDE =
  "Use search_space_files for exact wording and search_space_passages for earlier decisions. " +
  "Check notes before calling ideas new. For focused questions prefer supplied text, sections or lines around matches.";

// Names no link syntax: the links given are the format's only source.
export const LINKS_GUIDE =
  "For space files and folders, use the link in this prompt or copy it exactly as a tool result gives it " +
  "after `link`. If absent, put the path in backticks. Never invent links.";

export const WEB_GUIDE = "If you rely on a page the user linked, read it with read_webpage before answering.";

/** The whole space, and each library the user lets the assistant see. */
export function assistantReader(
  spaceRoot: string,
  {
    libraries,
    linkTo,
    onList,
    onRead,
  }: { libraries: readonly LibraryRow[]; linkTo: LinkTo; onList?(): void; onRead?(): void },
): SpaceReader {
  return createSpaceReader({
    spaceRoot,
    scope: "",
    where: "the space",
    limits: { answer: CHAT_ANSWER_LIMIT, listPage: 6_000, matches: CHAT_SEARCH_MATCHES, line: CHAT_LINE_CHARS },
    compactTools: true,
    lineRanges: true,
    folders: true,
    descriptions: true,
    onList,
    onRead,
    linkTo,
    libraries: readableLibraries(libraries),
  });
}

export interface SkillReads {
  /** The skills read this turn, for the thread to show. */
  readonly used: readonly string[];
  /** The tool that reads one, `through` running each read. Empty when there is
   * no skill to read. */
  tools(through?: (read: () => Promise<Reading>) => Promise<string>): ToolSet;
  resolve(written: string): { skill: AssistantSkill; file?: string } | undefined;
  /** A skill's file by its address, answered as read_skill answers.
   * Undefined for any other path. */
  at(written: string): Promise<Reading | undefined>;
  /** Those the user named with `/name`, read before the turn starts, so the
   * model never has to choose to read one. */
  named(message: string): Promise<Reading[]>;
}

/** `onWhole` hears of each space skill's file read whole, which an edit to it
 * may be based on. A user's own skill is read-only, so it hears of none. */
export function createSkillReads(
  spaceRoot: string,
  skills: readonly AssistantSkill[],
  {
    onRead,
    onWhole,
  }: { onRead?(): void; onWhole?(address: string, file: { content: string; revision: string }): void } = {},
): SkillReads {
  const used: string[] = [];
  function resolve(written: string) {
    let parsed: ReturnType<typeof parseSkillAddress>;
    try {
      parsed = parseSkillAddress(written);
    } catch {
      return undefined;
    }
    const skill = skills.find((each) => each.folder === parsed.skill && each.user === parsed.user);
    if (!skill) return undefined;
    // The main file's address requests the skill with its file list.
    // An explicit file argument to the skill tool omits that list.
    const file = parsed.path === "" || parsed.path === SKILL_FILE ? undefined : parsed.path;
    return { skill, file };
  }

  async function read(skill: AssistantSkill, file?: string): Promise<Reading & { read: boolean }> {
    const { text, read, whole } = await readSkillForAssistant(spaceRoot, skill, file, CHAT_ANSWER_LIMIT);
    if (!read) return { text, read };
    onRead?.();
    if (!used.includes(skill.folder)) used.push(skill.folder);
    if (!whole || skill.user) return { text, read };
    const path = formatSkillAddress(skill.folder, file ?? SKILL_FILE);
    onWhole?.(path, whole);
    return { text, read, whole: { path, content: whole.content } };
  }
  const readSkill = (run: (read: () => Promise<Reading>) => Promise<string>) =>
    tool({
      description: "Read a matching skill before its task. Returns SKILL.md and a file list, or one listed file.",
      inputSchema: z.object({
        skill: z.enum(skills.map((each) => each.folder) as [string, ...string[]]).describe("Listed skill name"),
        file: z.string().optional().describe("Path from the skill's file list"),
      }),
      execute: async ({ skill, file }) => {
        const listed = skills.find((each) => each.folder === skill);
        if (!listed) return `There's no skill "${skill}".`;
        return run(() => read(listed, file));
      },
    });
  return {
    used,
    tools(through = async (read) => (await read()).text) {
      const tools: ToolSet = {};
      if (skills.length > 0) tools.read_skill = readSkill(through);
      return tools;
    },
    resolve,
    async at(written) {
      const target = resolve(written);
      if (target) return read(target.skill, target.file);
    },
    async named(message) {
      const reads: Reading[] = [];
      const folders = skills.map((each) => each.folder);
      for (const folder of skillsNamedIn(message, folders)) {
        const listed = skills.find((each) => each.folder === folder);
        const answer = listed && (await read(listed));
        if (answer?.read) reads.push(answer);
      }
      return reads;
    },
  };
}

export interface AttachedReads {
  spaceRoot: string;
  linkTo: LinkTo;
  /** Whether an address belongs to a library the assistant can't see. */
  closed(address: string): boolean;
  /** The two answers the model's own tools would give. */
  read(path: string): Promise<string>;
  list(folder: string): Promise<string>;
  /** Runs a read of the space over the files as this turn sees them. */
  viewing<T>(run: () => Promise<T>): Promise<T>;
  looks: Pick<Looks, "canvas" | "add">;
  chatImages?: Pick<ChatImages, "read">;
  fileText(name: string): string | undefined;
  /** Told of each picture the thread keeps that goes with the message. */
  onChatImage(name: string): void;
}

export interface CaptionedPicture {
  caption: string;
  mediaType: string;
  data: Uint8Array;
}

// Only names from the attachment reader grant access. The thread's file
// store also holds unsent uploads and web pages. Match longer names first
// so "last draft.md" cannot also pull in "draft.md".
function requestedAttachments(message: string, names: readonly string[], present: ReadonlySet<string>) {
  const named = new Map<string, Set<string> | "whole">();
  const candidates = [...names, ...present]
    .filter((name) => name && message.includes(name))
    .sort((a, b) => b.length - a.length);
  if (!candidates.length) return named;
  const quoted = /"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|“[^”\n]+”|‘[^’\n]+’/uy;
  const fragment = /#[\p{L}\p{N}-]+/uy;
  const end = /^(?:$|\s|[.,?!:;](?:\s|$))/u;
  for (let at = 0; at < message.length; at++) {
    const start = !at || /\s/u.test(message[at - 1]);
    quoted.lastIndex = at;
    const phrase = start ? quoted.exec(message)?.[0] : undefined;
    const match = phrase ?? candidates.find((name) => message.startsWith(name, at));
    if (!match) continue;
    fragment.lastIndex = at + match.length;
    const suffix = fragment.exec(message)?.[0] ?? "";
    at += match.length + suffix.length - 1;
    if (!start || !end.test(message.slice(at + 1))) continue;
    // A filename can contain #. Honor an exact name before splitting a
    // reference, whether the fragment was inside or outside the quotes.
    const reference = (phrase ? phrase.slice(1, -1) : match) + suffix;
    if (present.has(reference)) continue;
    const split = names.includes(reference) ? -1 : reference.lastIndexOf("#");
    if (split === reference.length - 1) continue;
    const name = split < 0 ? reference : reference.slice(0, split);
    if (!names.includes(name) || present.has(name)) continue;
    if (split < 0) {
      named.set(name, "whole");
      continue;
    }
    const anchors = named.get(name) ?? new Set<string>();
    if (anchors === "whole") continue;
    anchors.add(reference.slice(split + 1));
    named.set(name, anchors);
  }
  return named;
}

export function namedAttachmentTexts(
  message: string,
  names: readonly string[],
  fileText: AttachedReads["fileText"],
  present: ReadonlySet<string>,
): AttachmentBlock[] {
  const blocks: AttachmentBlock[] = [];
  for (const [name, anchors] of requestedAttachments(message, names, present)) {
    const body = fileText(name);
    if (body === undefined) return [];
    const sections = attachmentSections(name, body, anchors);
    if (!sections) return [];
    for (const { anchor, text, subsections } of sections) {
      const heading = anchor
        ? `Section #${anchor} of earlier thread attachment "${name}"`
        : `Earlier thread attachment "${name}"`;
      blocks.push({ name, section: anchor, body: text, subsections, text: attachedText(heading, text) });
    }
  }
  return blocks;
}

/** What the user added to the turn, read before it starts, so the model never
 * has to choose to: a document whole, as read_space_file reads it, which an
 * edit to it is then based on; a folder as its list; an image with the
 * message, as one the assistant looked at; a PDF as the text the thread keeps
 * of it. */
export async function readAttached(
  attached: readonly ChatAttachment[],
  { spaceRoot, linkTo, closed, read, list, viewing, looks, chatImages, fileText, onChatImage }: AttachedReads,
): Promise<{ texts: string[]; pictures: CaptionedPicture[] }> {
  const texts: string[] = [];
  const pictures: CaptionedPicture[] = [];
  const mentions = attachmentMentions(attached);
  const regionWords = regionsInWords(attached, mentions);
  for (const [at, each] of attached.entries()) {
    const inMessage = inTheMessage(mentions[at]);
    const addPicture = async (caption: string, picture: InlinePicture) =>
      pictures.push({ caption, ...(await pictureForModel(picture)) });
    const addImage = async (caption: string, image: InlinePicture) => {
      const regions = each.regions ?? [];
      if (regions.length === 0) return addPicture(caption, image);
      const named = regions.map((region, place) => ({ name: `@${mentions[at]?.regions[place]}`, box: region.box }));
      const marked = await markedRegions(image, named).catch(() => undefined);
      if (!marked) {
        await addPicture(`${caption} The user selected regions on it: ${regionWords[at]}.${REGION_BOXES}`, image);
        return;
      }
      const names = named.map((region) => region.name).join(", ");
      await addPicture(
        `${caption} The regions the user selected, ${names}, are drawn on it, each named under its box:`,
        marked.copy,
      );
      for (const [place, crop] of marked.crops.entries())
        await addPicture(`${named[place].name}, cut from it at full resolution:`, crop);
    };
    if ("file" in each) {
      const name = `"${each.file}"`;
      if (isChatTextFile(each.file)) {
        const text = fileText(each.file);
        texts.push(
          text === undefined
            ? `(The user added ${name}, which this thread doesn't keep.)`
            : attachedText(`The file ${name} the user added to this thread:`, text, each.file),
        );
        continue;
      }
      const image = await chatImages?.read(each.file).catch((error: Error) => error);
      if (!image || image instanceof Error) {
        const why = image ? `couldn't be read: ${image.message}` : "this thread doesn't keep";
        texts.push(`(The user added the image ${name}${inMessage}, which ${why}.)`);
        continue;
      }
      onChatImage(each.file);
      await addImage(`The image ${name} the user added to this thread${inMessage}:`, image);
      continue;
    }
    const link = itsLink(linkTo, each.path, each.folder);
    if (each.text !== undefined) {
      texts.push(attachedPdf(each.path, link, each.text, fileText(each.text)));
    } else if (each.folder) {
      const heading = `The user attached the folder \`${each.path}\`.${link} It holds:`;
      texts.push(attachedText(heading, await list(each.path)));
    } else if (isSpaceCanvas(each.path)) {
      const picture = await viewing(() => looks.canvas(each.path)).catch((error: Error) => error);
      if (picture instanceof Error) {
        texts.push(
          `(The user attached the canvas \`${each.path}\`${inMessage}, which can't be shown: ${unshown(picture)}.)`,
        );
        continue;
      }
      looks.add(each.path);
      const caption = `The user attached the canvas \`${each.path}\`${inMessage}, as its flattened picture.${link}`;
      await addImage(`${caption} Its file lists its layers, which read_space_file reads.`, picture);
    } else if (rasterImageMediaTypeForPath(each.path) && !closed(each.path)) {
      const image = await viewing(() => readRasterImage(spaceRoot, each.path)).catch(
        (error: NodeJS.ErrnoException) => error,
      );
      if (image instanceof Error) {
        const why = image.code === "ENOENT" ? "which isn't there" : `which couldn't be read: ${image.message}`;
        texts.push(`(The user attached the image \`${each.path}\`${inMessage}, ${why}.)`);
        continue;
      }
      looks.add(each.path);
      await addImage(`The user attached the image \`${each.path}\`${inMessage}.${link}`, image);
    } else {
      const heading = `The user attached \`${each.path}\`.${link}`;
      texts.push(attachedText(heading, await read(each.path)));
    }
  }
  return { texts, pictures };
}

// The longest side of the copy a picture's regions are drawn on: about as
// much of a picture as a model takes in, so the copy costs no more than the
// picture would.
const MARKED_LONGEST = 1568;

// A picture with its regions drawn and named on a copy, and each region cut
// from it whole. Rejects when the picture can't be worked on.
async function markedRegions(picture: Picture, named: readonly NamedBox[]) {
  const processor = imageProcessor();
  const copy = await processor.markBoxes(picture, named, MARKED_LONGEST);
  const crops = await Promise.all(named.map((region) => processor.crop(picture, region.box)));
  return { copy, crops };
}
