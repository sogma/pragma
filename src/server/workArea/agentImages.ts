import { z } from "zod";
import type { ChatAttachment, ChatRequestBody } from "../../protocol/api.ts";
import { CHAT_ATTACHMENTS_MAX, CHAT_IMAGE_MAX_BYTES, chatTurnImageMaxBytes } from "../../protocol/chatFiles.ts";
import { attachmentMentions, isPictureRegions, type PictureRegion } from "../../protocol/pictureRegions.ts";
import { isBase64, type RasterImageMediaType, rasterImageMediaTypeForPath } from "../../protocol/types.ts";
import { bytesReader } from "../headerReader.ts";
import { rasterTypeOf, readImageDimensions } from "../imageHeader.ts";
import { imageProcessor, inlinePicture, pictureForModel } from "../imageProcessor.ts";
import { REGION_BOXES, regionsInWords } from "../threadLog.ts";
import { isChatImageName } from "../threadStore.ts";
import type { AgentImage } from "./agentHost.ts";
import { assertSandboxPath } from "./sandboxStore.ts";
import { WorkAreaError } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";

const invalid = "Attach a valid PNG, JPEG, GIF, WebP or AVIF image up to 20 MB.";
const snapshots = z
  .array(
    z.strictObject({
      name: z.string().refine(isChatImageName),
      data: z.string(),
      regions: z.custom<PictureRegion[]>(isPictureRegions).optional(),
    }),
  )
  .min(1)
  .max(CHAT_ATTACHMENTS_MAX);

export function checkAgentImageBudget(images: readonly { data: string }[], agent?: ChatRequestBody["agent"]) {
  const total = images.reduce((sum, image) => sum + Buffer.byteLength(image.data, "base64"), 0);
  const limit = chatTurnImageMaxBytes(agent);
  check(total <= limit, "invalid", `Attach at most ${limit / (1024 * 1024)} MB of images per prompt.`);
}

async function prepare(label: string, mediaType: RasterImageMediaType, encoded: string) {
  check(encoded.length <= Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4 && isBase64(encoded), "invalid", invalid);
  const data = Buffer.from(encoded, "base64");
  check(
    data.length <= CHAT_IMAGE_MAX_BYTES && data.toString("base64") === encoded && rasterTypeOf(data) === mediaType,
    "invalid",
    invalid,
  );
  const original = { mediaType, data };
  try {
    const processor = imageProcessor();
    if (processor.inspectImage) await processor.inspectImage(original);
    else await readImageDimensions(bytesReader(data));
    const picture = await pictureForModel(await inlinePicture(original));
    const image: AgentImage = {
      label,
      mediaType: picture.mediaType,
      data: picture.data === data ? encoded : Buffer.from(picture.data).toString("base64"),
    };
    return { data, image };
  } catch {
    throw new WorkAreaError("invalid", invalid);
  }
}

export async function agentImage(label: string, mediaType: RasterImageMediaType, data: string): Promise<AgentImage> {
  return (await prepare(label, mediaType, data)).image;
}

export interface AgentSnapshot {
  name: string;
  data: Uint8Array;
  regions?: PictureRegion[];
  image: AgentImage;
}

// The host accepts bytes, never a path for the agent to open. Only generated
// mention names and box coordinates accompany the pixels in the prompt.
export async function agentSnapshots(
  value: unknown,
  signal: AbortSignal,
  agent?: ChatRequestBody["agent"],
): Promise<AgentSnapshot[]> {
  const parsed = snapshots.safeParse(value);
  check(parsed.success, "invalid", invalid);
  checkAgentImageBudget(parsed.data, agent);
  const attached: ChatAttachment[] = parsed.data.map(({ name, regions }) => ({ file: name, regions }));
  const mentions = attachmentMentions(attached);
  const boxes = regionsInWords(attached, mentions);
  const pictures: AgentSnapshot[] = [];
  for (const [at, { name, regions, data }] of parsed.data.entries()) {
    signal.throwIfAborted();
    assertSandboxPath(name);
    // Leave room for the duplicate counter and the atomic write suffix.
    check(Buffer.byteLength(name) <= 215, "invalid", "Choose an image with a shorter filename.");
    const mediaType = rasterImageMediaTypeForPath(name);
    const mention = mentions[at];
    check(mention && mediaType, "invalid", invalid);
    const selected = boxes[at] ? `\nSelected regions: ${boxes[at]}.${REGION_BOXES}` : "";
    const picture = await prepare(`@${mention.image}${selected}`, mediaType, data);
    pictures.push({ name, ...picture, ...(regions?.length && { regions }) });
  }
  if (agent === "antigravity")
    checkAgentImageBudget(
      pictures.map(({ image }) => image),
      agent,
    );
  return pictures;
}
