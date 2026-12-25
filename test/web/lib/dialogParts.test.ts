// @vitest-environment jsdom
import { expect, it } from "vitest";
import { createDialogDetails, dialogActions, dialogButton } from "../../../web/lib/dialogParts.ts";

it("keeps the default action independent of which action is destructive", () => {
  const cancel = dialogButton("Cancel");
  const keep = dialogButton("Keep both", { primary: true });
  const replace = dialogButton("Replace", { danger: true });
  const actions = dialogActions(cancel, keep, replace);
  expect([...actions.querySelectorAll("button[type=button].btn.btn-large")]).toEqual([cancel, keep, replace]);
  expect([...actions.querySelectorAll(".primary.dialog-primary")]).toEqual([keep]);
  expect([...actions.querySelectorAll(".danger")]).toEqual([replace]);
});

it("pairs each term with its plain text value, including markup in a file name", () => {
  const facts = createDialogDetails();
  facts.add("Path", "photos/<b>cover</b>.png");
  facts.add("Size", "5 MB");
  expect([...facts.element.children].map((node) => [node.localName, node.textContent])).toEqual([
    ["dt", "Path"],
    ["dd", "photos/<b>cover</b>.png"],
    ["dt", "Size"],
    ["dd", "5 MB"],
  ]);
});
