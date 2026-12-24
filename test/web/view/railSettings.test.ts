// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { createBooleanSetting } from "../../../web/services/settings.ts";
import type { RegisteredApp } from "../../../web/services/sidebarViews.ts";
import { wireRailSettings } from "../../../web/view/railSettings.ts";

beforeEach(() => localStorage.clear());

const app = (id: string, label: string): RegisteredApp => ({
  id,
  label,
  icon: `<svg data-glyph="${id}"></svg>`,
  panel: document.createElement("section"),
  app: {
    onScreen: { get: () => false, onChange: () => () => {} },
    always: createBooleanSetting(`test:${id}`, (stored) => stored !== "false"),
    description: `Show even when no ${id} is open.`,
  },
});

it("gives each app a row with its glyph and name, and a switch of its own", () => {
  const card = document.createElement("div");
  const apps = [app("canvas", "Canvas"), app("flow", "Flow")];
  wireRailSettings(card, apps);
  const rows = [...card.querySelectorAll(".field-row")];
  expect(rows.map((row) => row.querySelector(".field-row-title")?.textContent)).toEqual(["Canvas", "Flow"]);
  expect(rows.map((row) => row.querySelector(".field-row-description")?.textContent)).toEqual([
    "Show even when no canvas is open.",
    "Show even when no flow is open.",
  ]);
  expect(rows[0].querySelector('[data-glyph="canvas"]')).not.toBeNull();

  const switches = [...card.querySelectorAll<HTMLElement>('[role="switch"]')];
  const states = () => switches.map((each) => each.getAttribute("aria-checked"));
  expect(switches.map((each) => each.getAttribute("aria-label"))).toEqual(["Canvas on the rail", "Flow on the rail"]);
  expect(states()).toEqual(["true", "true"]);
  switches[0].click();
  expect(states()).toEqual(["false", "true"]);
  expect(apps.map((each) => each.app.always.get())).toEqual([false, true]);
});
