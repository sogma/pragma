// @vitest-environment jsdom
import { expect, it } from "vitest";
import { must } from "../../../web/lib/dom.ts";
import { addSettingsPage } from "../../../web/settings/markup.ts";
import { settingsMarkup, settingsPage } from "../support/settingsMarkup.ts";

it("names switches from their rows and preserves label targets and rich descriptions", () => {
  const { panel } = settingsMarkup();
  for (const button of panel.querySelectorAll<HTMLButtonElement>('button[role="switch"]')) {
    const row = button.closest(".field-row");
    expect(button.type).toBe("button");
    expect(button.id).toBeTruthy();
    expect(button.getAttribute("aria-label")).toBe(row?.querySelector(".field-row-title")?.textContent);
    expect(button.getAttribute("aria-checked")).toMatch(/^(true|false)$/);
  }
  const skills = must("#setting-user-skills", panel);
  expect(skills.getAttribute("aria-describedby")).toBe("user-skills-description");
  expect(must("#user-skills-description code", panel).textContent).toBe("~/.agents/skills/");
  const flows = must<HTMLLabelElement>('label[for="mcp-form-flows"]', panel);
  expect(flows.control).toBe(must("#mcp-form-flows", panel));
  expect(must<HTMLElement>("#mcp-form-flows-row", panel).hidden).toBe(true);
});

it("mounts only the new category, leaving the previous controls and subpages intact", () => {
  const root = settingsPage("api");
  const readOnly = must("#api-token-read-only", root);
  const back = must(".settings-subpage-back", root);
  expect(readOnly.getAttribute("aria-checked")).toBe("true");
  expect(back.getAttribute("aria-label")).toBe("Back to Tokens");
  readOnly.setAttribute("aria-checked", "false");

  addSettingsPage(root, "models");
  expect(must("#api-token-read-only", root)).toBe(readOnly);
  expect(readOnly.getAttribute("aria-checked")).toBe("false");
  expect(must(".settings-subpage-back", root)).toBe(back);
  expect(must("#setting-default-model .model-picker-effort", root)).toBeTruthy();
  expect(must("#setting-default-video-model", root).querySelector(".model-picker-effort")).toBeNull();
});
