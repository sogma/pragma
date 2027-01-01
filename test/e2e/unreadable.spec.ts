import sharp from "sharp";
import { playableWebm } from "../support/videoFixtures.ts";
import { wavBytes } from "../support/wavFile.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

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
