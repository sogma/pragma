#!/usr/bin/env node
// Lists the dependency updates old enough to take (patch and minor releases a
// week old, majors two weeks old, action pins a week old) in one open issue.
// The body always holds the whole list; a comment goes out only when a package
// newly becomes due, because editing an issue's body notifies no one.
//
//   node scripts/dependency-report.mjs --dry-run   prints the body and what it would post

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const DAY = 86_400_000;
const MARKER = "<!-- dependency-report";
const TITLE = "Dependency updates due";
const dryRun = process.argv.includes("--dry-run");
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY ?? "sogma/pragma";
const assignee = process.env.ASSIGNEE || undefined;

const dateDaysAgo = (days) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

const versionParts = (v) => v.replace(/^v/, "").split(/[.+-]/).slice(0, 3).map(Number);

function compareVersions(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

async function api(route, init = {}) {
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (init.body) headers["content-type"] = "application/json";
  const res = await fetch(`https://api.github.com/${route}`, { ...init, headers });
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${route}: ${res.status} ${await res.text()}`);
  return res.json();
}

const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const ranges = { ...manifest.dependencies, ...manifest.devDependencies };

// Read from the registry, never from `npm outdated`: without node_modules that
// leaves out every development package, and it drops a package without a word
// when no release its range allows is old enough.
async function installedPackage([name, range]) {
  const res = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`);
  if (!res.ok) throw new Error(`GET ${name} from the registry: ${res.status}`);
  const { time, versions, "dist-tags": tags } = await res.json();
  const releases = Object.keys(versions)
    .filter((v) => !v.includes("-") && !versions[v].deprecated && compareVersions(v, tags.latest) <= 0)
    .map((version) => ({ version, published: Date.parse(time[version]) }))
    .sort((a, b) => compareVersions(b.version, a.version));
  return { name, pinned: /^\d/.test(range), current: lock.packages[`node_modules/${name}`].version, releases };
}

// What a caret range allows: below 1.0.0 a minor release can break too.
function sameLine(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  return x[0] === y[0] && (x[0] > 0 || x[1] === y[1]);
}

function due(packages, before, major) {
  return packages.flatMap(({ name, pinned, current, releases }) => {
    const best = releases.find((r) => r.published <= Date.parse(before) && sameLine(r.version, current) !== major);
    return best && compareVersions(best.version, current) > 0 ? [{ name, pinned, current, to: best.version }] : [];
  });
}

async function dueActions(maxPublished) {
  const pins = new Map();
  const dir = path.join(root, ".github/workflows");
  for (const file of readdirSync(dir)) {
    const text = readFileSync(path.join(dir, file), "utf8");
    for (const [, name, version] of text.matchAll(/uses: ([\w.-]+\/[\w.-]+)[^@\s]*@[0-9a-f]{40} # (v[\d.]+)/g)) {
      const pinned = pins.get(name);
      if (!pinned || compareVersions(version, pinned) < 0) pins.set(name, version);
    }
  }
  const due = [];
  for (const [name, current] of pins) {
    const releases = await api(`repos/${name}/releases?per_page=50`);
    const [best] = releases
      .filter((r) => !r.draft && !r.prerelease && /^v?\d+\.\d+\.\d+$/.test(r.tag_name))
      .filter((r) => Date.parse(r.published_at) <= maxPublished)
      .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
    if (best && compareVersions(best.tag_name, current) > 0) {
      const { sha } = await api(`repos/${name}/commits/${best.tag_name}`);
      due.push({ name, current, to: best.tag_name, sha });
    }
  }
  return due;
}

function table(header, rows) {
  const lines = [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`];
  for (const row of rows) lines.push(`| ${row.join(" | ")} |`);
  return lines.join("\n");
}

const weekCutoff = dateDaysAgo(7);
const twoWeekCutoff = dateDaysAgo(14);
const packages = await Promise.all(Object.entries(ranges).map(installedPackage));
const releases = due(packages, weekCutoff, false);
const majors = due(packages, twoWeekCutoff, true);
const actions = await dueActions(Date.now() - 7 * DAY);

// A package stays one entry however many releases it moves through, so a
// comment means something newly due, not a newer patch of the same update.
const entries = [
  ...releases.map((u) => ({ key: `npm:${u.name}`, line: `${u.name} ${u.current} to ${u.to}` })),
  ...majors.map((u) => ({
    key: `major:${u.name}@${versionParts(u.to)[0]}`,
    line: `${u.name} ${u.current} to ${u.to} (major)`,
  })),
  ...actions.map((u) => ({ key: `action:${u.name}`, line: `${u.name} ${u.current} to ${u.to} (action pin)` })),
];
const keys = entries.map((e) => e.key);

const sections = [
  `${MARKER} ${JSON.stringify(keys)} -->`,
  `Dependency updates old enough to take, checked ${new Date().toISOString().slice(0, 10)}. ` +
    "Patch and minor releases wait a week, majors two weeks. This issue is rewritten every Monday; " +
    "a comment means something new is due.",
];
if (entries.length === 0) sections.push("Nothing is due.");
if (releases.length) {
  const ranged = releases.filter((u) => !u.pinned).map((u) => u.name);
  const pinned = releases.filter((u) => u.pinned).map((u) => u.name);
  sections.push(
    "### Patch and minor releases a week old",
    ...(ranged.length ? [`\`npm update --save --before=${weekCutoff} ${ranged.join(" ")}\` takes them.`] : []),
    ...(pinned.length ? [`Pinned in package.json, so raised by hand: ${pinned.join(", ")}.`] : []),
    table(
      ["Package", "Now", "Due"],
      releases.map((u) => [u.name, u.current, u.to]),
    ),
  );
}
if (majors.length) {
  sections.push(
    "### Majors two weeks old",
    "Each one's breaking changes need reading against Pragma's uses before it is taken.",
    table(
      ["Package", "Now", "Latest"],
      majors.map((u) => [u.name, u.current, u.to]),
    ),
  );
}
if (actions.length) {
  sections.push(
    "### Action pins",
    "Move both the pinned commit and its version comment.",
    table(
      ["Action", "Now", "Due", "Commit"],
      actions.map((u) => [u.name, u.current, u.to, `\`${u.sha}\``]),
    ),
  );
}
const body = sections.join("\n\n");

const openIssues = await api(`repos/${repo}/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100`);
const issue = openIssues.find((i) => i.body?.startsWith(MARKER));
const previousKeys = new Set(issue ? JSON.parse(issue.body.slice(MARKER.length, issue.body.indexOf("-->"))) : []);
const fresh = issue ? entries.filter((e) => !previousKeys.has(e.key)) : [];
const comment = fresh.length ? `Newly due:\n\n${fresh.map((e) => `- ${e.line}`).join("\n")}` : undefined;

if (dryRun) {
  console.log(body);
  console.log(`\n--- would ${issue ? `update #${issue.number}` : "open a new issue"}`);
  console.log(comment ? `--- and comment:\n${comment}` : "--- with no comment");
} else if (!issue) {
  const created = await api(`repos/${repo}/issues`, {
    method: "POST",
    body: JSON.stringify({ title: TITLE, body, assignees: assignee ? [assignee] : [] }),
  });
  console.log(`Opened #${created.number}`);
} else {
  if (issue.body !== body) {
    await api(`repos/${repo}/issues/${issue.number}`, { method: "PATCH", body: JSON.stringify({ body }) });
  }
  if (assignee && !issue.assignees.some((a) => a.login === assignee)) {
    await api(`repos/${repo}/issues/${issue.number}/assignees`, {
      method: "POST",
      body: JSON.stringify({ assignees: [assignee] }),
    });
  }
  if (comment) {
    await api(`repos/${repo}/issues/${issue.number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: comment }),
    });
  }
  console.log(`Updated #${issue.number}${comment ? `, ${fresh.length} newly due` : ""}`);
}
