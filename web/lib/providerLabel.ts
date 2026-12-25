import type { ProviderConnection } from "../../src/protocol/api.ts";
import { PROVIDER_PRESETS } from "../core/providerPresets.ts";
import { el, labelPill } from "./dom.ts";

type Connection = ProviderConnection | "acp";
const connectionLabels = { api: "API", subscription: "Subscription", local: "Local", acp: "ACP" };

export function providerLabel(name: string, connection?: Connection) {
  const plan = connection === "subscription" && name === PROVIDER_PRESETS.chatgpt.label;
  return { label: plan ? "ChatGPT" : name, pill: connection && connectionLabels[connection] };
}

export function providerLead(
  name: string,
  vendor: string | undefined,
  connection: Connection | undefined,
  sub: HTMLElement,
) {
  const { label, pill } = providerLabel(name, connection);
  const lead = el("span", "providers-row-lead");
  const mark = el("span", "provider-mark");
  mark.dataset.vendor = vendor ?? "";
  mark.setAttribute("aria-hidden", "true");
  const meta = el("span", "providers-row-meta");
  const heading = el("span", "providers-row-heading");
  heading.append(el("span", "ellipsis providers-row-name", label));
  if (pill) heading.append(labelPill(pill));
  meta.append(heading, sub);
  lead.append(mark, meta);
  return lead;
}
