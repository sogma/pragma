import sharp from "sharp";
import { playableWebm } from "../support/videoFixtures.ts";
import { wavBytes } from "../support/wavFile.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

test("a note clicked while Pragma isn't answering opens on the reason, and shows once it can be read", async ({
  page,
  request,
}) => {
  const names = ["one", "two"].map((name) => `unreadable-${Date.now()}-${name}`);
  const [one, two] = names.map((name) => `${name}.md`);
  for (const name of [one, two]) {
    const data = { parentPath: "", name, type: "file", content: `# Note\n\nThe text of ${name}\n` };
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }
  const alerts: string[] = [];
  page.on("dialog", (dialog) => {
    alerts.push(dialog.message());
    void dialog.dismiss();
  });
  let away = true;
  await page.route("**/api/file?*", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return away && path === two ? route.abort() : route.fallback();
  });
  await page.goto("/");
  await (await treeRow(page, one)).click();
  const text = (name: string) => page.locator(".cm-line", { hasText: `The text of ${name}` });
  await expect(text(one)).toBeVisible();

  await (await treeRow(page, two)).click();
  const message = page.locator("#editor-groups .inline-error");
  await expect(message).toContainText(`Couldn't open “${names[1]}”. Trying again…`);
  await expect(message).toContainText("Pragma isn't answering.");
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(names[1]);
  await expect(text(one)).toHaveCount(0);

  away = false;
  await expect(text(two)).toBeVisible();
  await expect(message).toHaveCount(0);
  expect(alerts).toEqual([]);
});

// The element itself fails alike whatever is wrong, so what it is said to be
// has to be asked of the server.
test("a picture, a clip and a sound that don't show say why", async ({ page, request }) => {
  const size = { width: 64, height: 36 };
  const drawn = sharp({ create: { ...size, channels: 3, background: "#3b82f6" } });
  const stamp = Date.now();
  const files: { name: string; bytes: Buffer; shows?: string; says?: string }[] = [
    { name: `art-${stamp}.png`, bytes: await drawn.clone().png().toBuffer(), shows: ".editor-image img" },
    {
      name: `clip-${stamp}.webm`,
      bytes: playableWebm(Array(10).fill(await drawn.clone().webp().toBuffer()), size),
      shows: ".editor-video video",
    },
    { name: `tone-${stamp}.wav`, bytes: wavBytes(8000, 1, 8000, () => 0), shows: ".editor-audio audio" },
    {
      name: `torn-${stamp}.png`,
      bytes: Buffer.from("not a picture"),
      says: "This browser can't show this image. The file may be damaged, or not the format its name says.",
    },
  ];
  for (const { name, bytes } of files) {
    const upload = `/api/space/upload?dir=&name=${name}`;
    expect((await request.post(upload, { data: bytes })).ok()).toBe(true);
  }
  let away = true;
  await page.route("**/api/file/raw?*", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return away ? route.fulfill({ status: 503, body: `The folder of ${path} is away.` }) : route.fallback();
  });
  await page.goto("/");
  const message = page.locator("#editor-groups .inline-error");
  for (const { name } of files) {
    await (await treeRow(page, name)).click();
    await expect(message).toHaveText(`The folder of ${name} is away.`);
  }

  away = false;
  for (const { name, shows, says } of files) {
    await (await treeRow(page, name)).click();
    await expect(page.locator(".editor-tab.active")).toContainText(name.split(".")[0]);
    if (says) await expect(message).toHaveText(says);
    if (!shows) continue;
    const loaded = () =>
      page
        .locator(shows)
        .evaluate((media: HTMLImageElement | HTMLMediaElement) =>
          "naturalWidth" in media ? media.naturalWidth > 0 : media.readyState > 0,
        );
    await expect.poll(loaded).toBe(true);
    await expect(message).toHaveCount(0);
  }
});
