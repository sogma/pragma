// The space's skills (src/server/skills.ts), for the Skills section and the
// tabs their files open in. The space's trust comes with the list, since no
// space skill reaches a model in a space nobody trusted.
import { readFile } from "node:fs/promises";
import type { Hono } from "hono";
import { loadGlobalConfig, saveGlobalConfig, spaceTrust } from "../../config/loadConfig.ts";
import { formatSkillAddress, isUserSkillAddress } from "../../protocol/agentsAddress.ts";
import type {
  AdoptSkillRequest,
  CreateEntryResponse,
  DeleteSkillRequest,
  ImportSkillRequest,
  NewSkillFileRequest,
  NewSkillRequest,
  NewSkillResponse,
  PutFileRequestBody,
  PutFileResponse,
  RenameSkillRequest,
  RestoreSkillRequest,
  SkillFileResponse,
  SkillSettings,
  SkillsResponse,
} from "../../protocol/api.ts";
import { contentFiles } from "../contentFiles.ts";
import { noteKnown, savedBy, writeDocument } from "../history.ts";
import {
  addSkillFile,
  adoptSkill,
  createSkill,
  deleteSkill,
  importSkill,
  listSkills,
  renameSkill,
  restoreSkill,
  skillFilePath,
  skillsVersion,
} from "../skills.ts";
import { revisionOf } from "../spaceFiles.ts";
import { userSkillsFolder } from "../userSkills.ts";
import { editorSelection, saveEditorFile, writeKeptEntries } from "../workArea/editorSandbox.ts";
import { recordWrite } from "../writtenPaths.ts";
import type { Incoming, RouteContext } from "./shared.ts";

const isTrusted = (spaceRoot: string) => spaceTrust(loadGlobalConfig(), spaceRoot) === true;

// The trust is in the version, so a space trusted from Manage Spaces or
// Source Control shows in the section as an edit to a skill does.
const shownVersion = (files: string, trusted: boolean) => (trusted ? files : `${files}-untrusted`);

/** The version the change ask answers for the skills, the one their list
 * comes with. */
export async function skillsShownVersion(spaceRoot: string): Promise<string> {
  return shownVersion(await skillsVersion(spaceRoot), isTrusted(spaceRoot));
}

export function mountSkillRoutes(app: Hono, { spaceRoot, editorSandbox }: RouteContext): void {
  // Every change to a skill but a save of its text, which joins the thread
  // whose change waits there. Any other waits for the user to decide that
  // change first.
  const change = <T>(folders: readonly string[], write: () => Promise<T>) =>
    writeKeptEntries(
      editorSandbox,
      folders.map((folder) => formatSkillAddress(folder)),
      write,
    );
  app.all("/api/space/skills", async (c) => {
    if (c.req.method === "POST") {
      const body = (await c.req.json().catch(() => ({}))) as Incoming<NewSkillRequest>;
      const { name, description } = body;
      if (typeof name !== "string" || typeof description !== "string") {
        return c.text("A new skill takes a name and a description", 400);
      }
      const { address } = await change([name], () => createSkill(spaceRoot, name, description));
      return c.json<NewSkillResponse>({ address });
    }
    if (c.req.method !== "GET") return c.body(null, 405);
    const listed = await listSkills(spaceRoot);
    const trusted = isTrusted(spaceRoot);
    return c.json<SkillsResponse>({ ...listed, version: shownVersion(listed.version, trusted), trusted });
  });

  // Install-global, as the folder is: every browser on the host, and every
  // space, gets the same answer.
  app.all("/api/skill-settings", async (c) => {
    if (c.req.method === "GET") return c.json<SkillSettings>({ userSkills: loadGlobalConfig().userSkills === true });
    if (c.req.method !== "POST") return c.body(null, 405);
    const { userSkills } = (await c.req.json().catch(() => ({}))) as Partial<SkillSettings>;
    if (typeof userSkills !== "boolean") return c.text("userSkills must be true or false", 400);
    saveGlobalConfig({ ...loadGlobalConfig(), userSkills: userSkills || undefined });
    return c.body(null, 204);
  });

  app.all("/api/space/skills/rename", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json().catch(() => ({}))) as Incoming<RenameSkillRequest>;
    const { from, to } = body;
    if (typeof from !== "string" || typeof to !== "string") {
      return c.text("A rename takes the skill's folder and its new name", 400);
    }
    await change([from, to], () => renameSkill(spaceRoot, from, to));
    return c.body(null, 204);
  });

  // Into the trash unless the request says `false`: a missing field never
  // means a real removal.
  app.all("/api/space/skills/delete", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json().catch(() => ({}))) as Incoming<DeleteSkillRequest>;
    const { folder, trash } = body;
    if (typeof folder !== "string") return c.text("A delete takes the skill's folder", 400);
    await change([folder], () => deleteSkill(spaceRoot, folder, trash !== false));
    return c.body(null, 204);
  });

  app.all("/api/space/skills/restore", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json().catch(() => ({}))) as Incoming<RestoreSkillRequest>;
    const { entry, name } = body;
    if (typeof entry !== "string" || typeof name !== "string") {
      return c.text("A restore takes the trash entry and the skill's name", 400);
    }
    return c.json<NewSkillResponse>(await change([name], () => restoreSkill(spaceRoot, entry, name)));
  });

  app.all("/api/space/skills/adopt", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json().catch(() => ({}))) as Incoming<AdoptSkillRequest>;
    const { from, name } = body;
    if (typeof from !== "string" || typeof name !== "string") {
      return c.text("A move into the skills takes the space folder and the skill's name", 400);
    }
    const adopted = await writeKeptEntries(editorSandbox, [from, formatSkillAddress(name)], () =>
      adoptSkill(spaceRoot, from, name),
    );
    return c.json<NewSkillResponse>(adopted);
  });

  app.all("/api/space/skills/import", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);
    const body = (await c.req.json().catch(() => ({}))) as Incoming<ImportSkillRequest>;
    const { name } = body;
    const files = Array.isArray(body.files) ? body.files : undefined;
    const wellFormed = (file: unknown): file is { path: string; content: string } =>
      typeof file === "object" &&
      file !== null &&
      typeof (file as { path?: unknown }).path === "string" &&
      typeof (file as { content?: unknown }).content === "string";
    if (typeof name !== "string" || !files?.every(wellFormed)) {
      return c.text("A skill brought in takes its name and its files", 400);
    }
    const incoming = files.map(({ path, content }) => ({ path, content: Buffer.from(content, "base64") }));
    return c.json<NewSkillResponse>(await change([name], () => importSkill(spaceRoot, name, incoming)));
  });

  // A skill file saves through the one write that keeps the text it
  // replaces, naming its writer as a file's save does, or into the thread
  // whose change to it waits. A user skill's is only read, and keeps no
  // versions.
  app.all("/api/space/skills/file", async (c) => {
    const address = c.req.query("address") ?? "";
    if (c.req.method === "GET") {
      const filePath = skillFilePath(spaceRoot, address);
      const user = isUserSkillAddress(address);
      const pending = user ? undefined : editorSelection(c)?.revision(address);
      if (pending === null) return c.text("Not found", 404);
      const bytes = await (user ? readFile(filePath) : contentFiles.readBytes(filePath)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        },
      );
      // Nothing is known about the file while the folder it is under is away,
      // on an unplugged drive say, and a 404 would empty the tab showing it.
      const root = user ? userSkillsFolder() : spaceRoot;
      if (bytes === undefined && root !== undefined && !contentFiles.exists(root)) {
        return c.text(`${user ? "The user skills" : "This space's"} folder can't be reached right now.`, 503);
      }
      if (bytes === undefined) return c.text("Not found", 404);
      const content = bytes.toString("utf8");
      if (!user && pending === undefined) noteKnown(spaceRoot, filePath, content);
      return c.json<SkillFileResponse>({ address, content, revision: pending ?? revisionOf(bytes) });
    }
    if (c.req.method === "POST") {
      const { content } = (await c.req.json().catch(() => ({}))) as Incoming<NewSkillFileRequest>;
      if (typeof content !== "string") return c.text("A new skill file takes its content", 400);
      skillFilePath(spaceRoot, address, "write");
      const made = await writeKeptEntries(editorSandbox, [address], () => addSkillFile(spaceRoot, address, content));
      return c.json<CreateEntryResponse>({ path: made.address, type: "file" });
    }
    if (c.req.method !== "PUT") return c.body(null, 405);
    const filePath = skillFilePath(spaceRoot, address, "write");
    const body = (await c.req.json().catch(() => ({}))) as Incoming<PutFileRequestBody>;
    const { content, baseRevision } = body;
    if (typeof content !== "string" || (baseRevision !== undefined && typeof baseRevision !== "string")) {
      return c.text("A save takes the file's content", 400);
    }
    const rooted = { root: "space", path: address } as const;
    const saved = await saveEditorFile(editorSandbox, filePath, rooted, body as PutFileRequestBody, async () => {
      recordWrite(address, filePath);
      await writeDocument(spaceRoot, filePath, content, savedBy(body));
      return { revision: revisionOf(content) };
    });
    return c.json<PutFileResponse>(saved);
  });
}
