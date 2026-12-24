import { vi } from "vitest";
import type { CanvasFillResponse, ImageModelsResponse } from "../../../src/protocol/api.ts";
import type { CanvasFillDeps } from "../../../web/canvasFill.ts";
import type { postCanvasFill } from "../../../web/core/apiClient.ts";
import { createCanvasFills } from "../../../web/services/canvasFills.ts";
import { memorySetting } from "./editorLayout.ts";
import { stubPictures } from "./jobPictures.ts";

/** Two image models of one provider, of which only the second can fill. */
export const FILL_MODELS: ImageModelsResponse = {
  models: [
    { id: "studio/plain", label: "Studio · Plain", provider: "studio", model: "Plain" },
    {
      id: "studio/painter",
      label: "Studio · Painter",
      provider: "studio",
      model: "Painter",
      fills: true,
      references: { image: 4 },
    },
  ],
  providers: [{ id: "studio", label: "Studio" }],
  defaultModel: "studio/plain",
  failures: [],
};

/** What a canvas pane's Generative fill takes, with fills of its own: `answer`
 * settles the latest request sent. */
export function fakeCanvasFill(list: ImageModelsResponse | undefined = FILL_MODELS) {
  const sent: PromiseWithResolvers<CanvasFillResponse>[] = [];
  const request = vi.fn<typeof postCanvasFill>((_body, signal) => {
    const answer = Promise.withResolvers<CanvasFillResponse>();
    sent.push(answer);
    signal.addEventListener("abort", () => answer.reject(signal.reason));
    return answer.promise;
  });
  const deps = {
    models: {
      get: ((kind: string) => (kind === "image" ? list : undefined)) as CanvasFillDeps["models"]["get"],
      load: vi.fn(),
      defaultOf: () => list?.defaultModel ?? "",
      subscribe: (listener: () => void) => {
        listener();
        return () => {};
      },
    },
    model: memorySetting(""),
    pickImage: vi.fn<CanvasFillDeps["pickImage"]>(),
    request,
    fills: createCanvasFills(),
    pictures: stubPictures(),
  };
  return { deps, request, sent, answer: () => sent[sent.length - 1] };
}
