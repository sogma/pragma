// A `pragma` key in a folder's AGENTS.md opens a scope over that folder's
// tree, the folder itself included. Every rule about scopes is a function
// here: a host hands one the folders its scopes open over, and never
// restates it.
import { isNamed } from "./entryName.ts";
import { basenameOf, dirnameOf, formatRootedPath, parseRootedPath, type RootedPath, sameRoot } from "./rootedPath.ts";

/** Whether the document at `path` opens a scope: an `AGENTS.md`, its name in
 * any case, whose frontmatter holds a `pragma` key. The key's presence is
 * what counts, so a bare `pragma:` opens one with no directives.
 * `frontmatter` is read only for an AGENTS.md, since the key means nothing
 * in any other document. */
export function opensScope(path: string, frontmatter: () => Record<string, unknown>): boolean {
  return isAgentsFile(path) && Object.hasOwn(frontmatter(), "pragma");
}

/** Whether the AGENTS.md at `path`, from the space root, is its scope's own:
 * the space's always is, the space being the root scope whatever its
 * AGENTS.md holds, and any other where `opens` says its folder opens one. */
export function isScopeAgentsFile(path: string, opens: (folder: string) => boolean): boolean {
  if (!isAgentsFile(path)) return false;
  const folder = dirnameOf(path);
  return folder === "" || opens(folder);
}

/** Whether `path` names a folder's AGENTS.md, its name in any case. */
export function isAgentsFile(path: string): boolean {
  return isNamed(basenameOf(path), "AGENTS.md");
}

/** Whether `path` names a folder's README, its name in any case. */
export function isReadme(path: string): boolean {
  return isNamed(basenameOf(path), "README.md");
}

/** Which folders open a scope in one root, asked one folder at a time: a
 * listing's set answers, or a host that reads that folder's AGENTS.md. */
export interface ScopeFolders {
  has(folder: string): boolean;
}

/** The scope the entry at `path` sits in, given the folders scopes open over
 * in its root: the deepest one at or above it, a scope's own folder being in
 * it, and "" for the root's own scope when none is. */
export function scopeOf(scopes: ScopeFolders, path: string): string {
  for (let current = path; current !== ""; current = dirnameOf(current)) {
    if (scopes.has(current)) return current;
  }
  return "";
}

/** Every scope the entry at `path` sits in, given the folders scopes open
 * over in its root, outermost first: the root's own, "", then each one at or
 * above it, down to the one `scopeOf` gives. */
export function enclosingScopes(scopes: ScopeFolders, path: string): string[] {
  const inner: string[] = [];
  for (let current = path; current !== ""; current = dirnameOf(current)) {
    if (scopes.has(current)) inner.unshift(current);
  }
  return ["", ...inner];
}

/** The scope the entry at the rooted path `rooted` sits in, as that scope's
 * folder's rooted path: the deepest one at or above it, or its root's top.
 * `scopes` are the folders scopes open over in that path's own root, never
 * another's: the space's would scope a library's folders by the space's. */
export function rootedScopeOf(scopes: ScopeFolders, rooted: string): string {
  const { root, path } = parseRootedPath(rooted);
  return formatRootedPath({ root, path: scopeOf(scopes, path) });
}

/** Whether two entries sit in one scope, so a path between them is written
 * relative: the same root, and the same scope in it. `scopes` are the
 * folders scopes open over in that root. */
export function sameScope(scopes: ScopeFolders, a: RootedPath, b: RootedPath): boolean {
  return sameRoot(a.root, b.root) && scopeOf(scopes, a.path) === scopeOf(scopes, b.path);
}
