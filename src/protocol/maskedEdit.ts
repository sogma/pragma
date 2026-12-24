// Masked edits. The provider package's image model refuses a mask;
// its Interactions model takes one, each picture told its part in the edit.
// So a call with a mask goes there, and any other goes as it always does.
import type { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { ImageCallOptions, ImageCallResult, ProviderImageModel } from "./imageGeneration.ts";

type InteractionsModel = ReturnType<ReturnType<typeof createGoogleGenerativeAI>["interactions"]>;
type CallFile = NonNullable<ImageCallOptions["files"]>[number];

/** `model`, with a call that carries a mask made through `interactions`. The
 * first of its files is the picture edited, and the rest are references. */
export function withMaskedEdits(model: ProviderImageModel, interactions: () => InteractionsModel): ProviderImageModel {
  return {
    specificationVersion: "v4",
    provider: model.provider,
    modelId: model.modelId,
    maxImagesPerCall: model.maxImagesPerCall,
    doGenerate: (options) => (options.mask ? maskedEdit(interactions(), options) : model.doGenerate(options)),
  };
}

function picture(file: CallFile, referenceType?: "base_image" | "mask") {
  if (file.type !== "file") throw new Error("A masked edit takes its pictures as bytes.");
  return {
    type: "file" as const,
    mediaType: file.mediaType,
    data: { type: "data" as const, data: file.data },
    ...(referenceType ? { providerOptions: { google: { referenceType } } } : {}),
  };
}

async function maskedEdit(model: InteractionsModel, options: ImageCallOptions): Promise<ImageCallResult> {
  const { prompt = "", files = [], mask, abortSignal, headers } = options;
  const [base, ...references] = files;
  if (!base || !mask) throw new Error("A masked edit needs a picture and its mask.");
  const timestamp = new Date();
  const result = await model.doGenerate({
    prompt: [
      {
        role: "user",
        content: [
          picture(base, "base_image"),
          picture(mask, "mask"),
          ...references.map((reference) => picture(reference)),
          { type: "text", text: prompt },
        ],
      },
    ],
    providerOptions: {
      google: {
        store: false,
        thinkingLevel: "medium",
        responseModalities: ["text", "image"],
        responseFormat: [{ type: "image", mimeType: "image/png", background: "opaque" }],
      },
    },
    headers,
    abortSignal,
  });
  // A model can draw drafts before the picture it settles on.
  const made = result.content.filter((part) => part.type === "file" && part.mediaType.startsWith("image/")).at(-1);
  if (made?.type !== "file" || made.data.type !== "data") throw new Error(whyNone(result));
  const { data } = made.data;
  return {
    images: typeof data === "string" ? [data] : [data],
    warnings: result.warnings,
    response: { timestamp, modelId: model.modelId, headers: result.response?.headers },
  };
}

// A refusal comes back as a finished call with no picture, with the model's
// own words for it when it gives any.
function whyNone({ content, finishReason }: Awaited<ReturnType<InteractionsModel["doGenerate"]>>): string {
  const said = content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join(" ")
    .trim();
  if (said) return `The model returned no picture: ${said.length > 300 ? `${said.slice(0, 300)}…` : said}`;
  return finishReason.unified === "content-filter"
    ? "The model refused this prompt."
    : "The model returned no picture.";
}
