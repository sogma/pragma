import { expect, test } from "./fixtures.ts";

test("a shared provider is listed before the first chat asks for access in this space", async ({ page }) => {
  const modelList = {
    models: [
      { id: "example", name: "Example model" },
      { id: "disabled", name: "Disabled model" },
    ],
    enabled: ["example"],
  };
  const space = "second-space";
  const connections: unknown[] = [];
  const messages: unknown[] = [];
  await page.route("**/api/space/changes*", async (route) => {
    const response = await route.fetch();
    const access = connections.length
      ? { sandbox: "default", reviews: [], codex: true, flowAgents: ["codex"] }
      : { pendingAgents: ["codex"] };
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        agentSpace: space,
        agentSetup: true,
        agentModels: { codex: modelList },
        ...access,
      },
    });
  });
  await page.route("**/api/agents", (route) => {
    if (route.request().method() === "POST") {
      connections.push(route.request().postDataJSON());
      return route.fulfill({ json: { phase: "done" } });
    }
    const access = connections.length ? { state: "connected" } : { state: "available", approval: "approval" };
    return route.fulfill({
      json: {
        space,
        sandbox: !!connections.length,
        agents: {
          claude: { state: "missing" },
          codex: { configured: "provider", modelList, ...access },
          antigravity: { state: "missing" },
        },
      },
    });
  });
  await page.route(/\/api\/chat(\?|$)/, (route) => {
    messages.push(route.request().postDataJSON());
    return route.fulfill({ json: { reply: `Reply ${messages.length}` } });
  });

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator("#rail-settings").click();
  await page.locator("#settings-nav").getByRole("button", { name: "AI Models" }).click();
  const row = page.locator('#agents-list [data-agent="codex"]');
  await expect(row).toContainText("Needs permission in this space");
  await row.click();
  await expect(page.locator("#agent-models-list button[aria-pressed=true]")).toHaveText("Example model");
  await expect(page.locator("#agents-connect")).toBeVisible();
  await expect(page.locator("#agents-disconnect")).toBeHidden();
  await expect(page.locator("#agents-remove")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings-panel")).toBeHidden();

  await page.locator("#chat-model-button").click();
  const menu = page.locator(".context-menu");
  await expect(menu).not.toContainText("Disabled model");
  await menu.locator("button", { hasText: "Example model" }).click();
  const input = page.locator("#chat-input");
  await input.fill("What is in this space?");
  await input.press("Enter");
  const dialog = page.locator(".dialog-panel");
  await expect(dialog).toContainText("Connect Codex in this space?");
  await expect(dialog).toContainText("permanently enables the review sandbox");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("What is in this space?");
  expect(connections).toHaveLength(0);
  expect(messages).toHaveLength(0);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 860, height: 640 });
  await input.press("Enter");
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Trust and connect" }).click();
  const replies = page.locator(".chat-message.assistant");
  await expect(replies).toContainText("Reply 1");
  expect(messages).toMatchObject([{ agent: "codex", agentModel: "example", message: "What is in this space?" }]);
  await input.fill("Anything else?");
  await input.press("Enter");
  await expect(replies.last()).toContainText("Reply 2");
  expect(connections).toEqual([{ action: "connect", space, agent: "codex", approval: "approval", firstUse: true }]);

  await page.locator("#rail-settings").click();
  await expect(row).toContainText("Connected in this space");
  await row.click();
  await expect(page.locator("#agents-connect")).toBeHidden();
  await expect(page.locator("#agents-disconnect")).toBeVisible();
  await expect(page.locator("#agents-remove")).toBeVisible();
});
