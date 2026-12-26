import { contentHashFor } from "../../src/protocol/appletFile.ts";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowGraph } from "../../src/protocol/types.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

const PORTS = { inputs: [{ id: "words", type: "text" }], outputs: [{ id: "loud", type: "text" }] };

const APPLET = `<!DOCTYPE html>
<html>
<head>
<script type="application/json" data-role="manifest">
${JSON.stringify({ version: "1.0", meta: { name: "Shout" }, ports: PORTS })}
</script>
</head>
<body>
<button>Louder</button>
<script>
  pragma.compute((inputs, state) => Promise.resolve({ loud: inputs.words.value.toUpperCase() + (state ?? "") }));
  document.querySelector("button").addEventListener("click", () => pragma.setState("!"));
</script>
</body>
</html>
`;

// Only a browser runs a script in a sandboxed frame: the unit suite's jsdom
// answers for the Applet instead.
test("an Applet works its output out from its input, live, in a run and behind a toolkit button", async ({
  page,
  request,
}) => {
  const stamp = Date.now();
  const create = async (name: string, content: string) => {
    const created = await request.post("/api/space/create", { data: { parentPath: "", name, type: "file", content } });
    expect(created.ok()).toBe(true);
  };
  const flow = (name: string, graph: FlowGraph) =>
    create(`${name}-${stamp}.flow.html`, serializeFlowFile({ version: "1.0", name, graph }));
  const shout = (x: number) => ({
    id: "shout",
    type: "applet",
    position: { x, y: 0 },
    config: { appletPath: `shout-${stamp}.applet.html`, appletHash: contentHashFor(APPLET), ports: PORTS },
  });
  await create(`shout-${stamp}.applet.html`, APPLET);
  await flow("live", {
    nodes: [
      { id: "words", type: "text", position: { x: 0, y: 0 }, config: { text: "hello" } },
      shout(300),
      { id: "show", type: "showText", position: { x: 860, y: 0 }, config: {} },
    ],
    edges: [
      { id: "e1", source: "words", sourcePort: "text", target: "shout", targetPort: "words" },
      { id: "e2", source: "shout", sourcePort: "loud", target: "show", targetPort: "text" },
    ],
    viewport: { x: 40, y: 90, zoom: 0.6 },
  });
  await flow("button", {
    nodes: [
      { id: "button", type: "button", position: { x: 0, y: 0 }, config: {}, buttonLabel: "Shout the path" },
      shout(300),
      { id: "result", type: "showResult", position: { x: 860, y: 0 }, config: {} },
    ],
    edges: [
      { id: "e1", source: "button", sourcePort: "path", target: "shout", targetPort: "words" },
      { id: "e2", source: "shout", sourcePort: "loud", target: "result", targetPort: "text" },
    ],
  });
  await create(`note-${stamp}.md`, `---\ntags: [shout${stamp}]\n---\n\nSome text.\n`);
  await create(
    `shout-${stamp}.class.html`,
    serializeClassFile({
      version: "1.0",
      filter: [{ property: "tags", test: "has", values: [`shout${stamp}`] }],
      fields: [],
      views: [],
      links: [`button-${stamp}.flow.html`],
    }),
  );

  await page.goto("/");
  await (await treeRow(page, `live-${stamp}.flow.html`)).click();
  const card = (id: string) => page.locator(`.flow-node[data-node-id="${id}"]:visible`);
  const shown = card("show").locator("textarea");
  await expect(shown).toHaveValue("HELLO");
  await card("shout").frameLocator("iframe").getByRole("button", { name: "Louder" }).click();
  await expect(shown).toHaveValue("HELLO!");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  await expect(shown).toHaveValue("HELLO!");
  await expect(card("shout").locator(".flow-node-result")).not.toContainText("Error");
  await page.locator(".editor-tab.active .editor-tab-close").click();

  await (await treeRow(page, `note-${stamp}.md`)).click();
  if (!(await page.locator("#right-sidebar").isVisible())) await page.locator("#header-right-sidebar-toggle").click();
  await page.locator("#inspector-tab-tools").click();
  await page.locator("#button-list .run-button", { hasText: "Shout the path" }).click();
  await expect(page.locator(".action-result")).toContainText(`NOTE-${stamp}.MD`);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});
