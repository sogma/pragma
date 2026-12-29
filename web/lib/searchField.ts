// A search box with its magnifier, for a surface to place and size.
import { el } from "./dom.ts";

export function createSearchField(label: string, placeholder = label) {
  const element = el("label", "search-field");
  const input = el("input", "form-input search-field-input");
  input.placeholder = placeholder;
  input.setAttribute("aria-label", label);
  element.append(el("span", "search-field-icon"), input);
  return { element, input };
}
