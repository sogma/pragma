import {
  CURVE_CHANNELS,
  type CurveChannel,
  type CurvePoint,
  type Curves,
  curveSamples,
  IDENTITY_CURVE,
  isDefaultCurve,
  MAX_CURVE_POINTS,
  sampleCurve,
} from "../../src/protocol/curves.ts";
import { el, iconButton } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";
import { createSegmented } from "./segmented.ts";

const SVG = "http://www.w3.org/2000/svg";
const clamp = (n: number, min = 0, max = 255) => Math.max(min, Math.min(max, Math.round(n)));

// For the keyboard, add a point on the line in the widest gap, including
// the flat stretch outside either end when an endpoint has moved inward.
function newPoint(points: readonly CurvePoint[]): CurvePoint {
  let gap = 0;
  let x = 0;
  let left = 0;
  for (const right of [...points.map(([input]) => input), 255]) {
    if (right - left > gap) {
      gap = right - left;
      x = Math.round((left + right) / 2);
    }
    left = right;
  }
  return [x, sampleCurve(points)[x]];
}

export function createCurvesEditor(options: {
  preview(curves: Curves): void;
  change(curves: Curves): void;
  cancel(): void;
}) {
  let editable = false;
  let curves: Curves = {};
  let channel: CurveChannel = "rgb";
  let selected = 0;
  let typing = false;
  let draft: readonly CurvePoint[] | undefined;
  let drag: { id: number; dx: number; dy: number; previous: number } | undefined;
  const points = () => draft ?? curves[channel] ?? IDENTITY_CURVE;

  const element = el("div", "canvas-curves");
  const toolbar = el("div", "canvas-curves-toolbar");
  const channels = createSegmented<CurveChannel>(
    "Curve channel",
    CURVE_CHANNELS.map((value) => ({ value, label: value.toUpperCase(), className: `canvas-curves-${value}` })),
    (value) => {
      if (channel === value) return;
      if (drag || draft) cancel();
      channel = value;
      selected = 0;
      draw();
    },
  );
  const add = iconButton("canvas-curves-add", "Add point");
  const remove = iconButton("canvas-curves-remove", "Delete point");
  const buttons = channels.element.querySelectorAll("button");
  toolbar.append(channels.element, add, remove);

  const graph = el("div", "canvas-curves-graph");
  graph.setAttribute("role", "group");
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 255 255");
  svg.setAttribute("aria-hidden", "true");
  const diagonal = document.createElementNS(SVG, "path");
  diagonal.setAttribute("d", "M0 255L255 0");
  const line = document.createElementNS(SVG, "path");
  svg.append(diagonal, line);
  graph.append(svg);
  const handles: HTMLButtonElement[] = [];
  const fields = el("div", "canvas-curves-fields");
  let input = coordinate("Input", 0);
  let output = coordinate("Output", 1);
  const resets = el("div", "canvas-curves-resets");
  const reset = el("button", "btn", "Reset channel");
  const resetAll = el("button", "btn", "Reset all");
  reset.type = resetAll.type = "button";
  resets.append(reset, resetAll);
  fields.append(input.element, output.element);
  fields.addEventListener(
    "input",
    () => {
      typing = true;
    },
    true,
  );
  element.append(toolbar, graph, fields, resets);

  function withPoints(next: readonly CurvePoint[]): Curves {
    const result = { ...curves };
    if (isDefaultCurve(next)) delete result[channel];
    else result[channel] = next;
    return result;
  }

  function move(x: number, y: number) {
    const list = points();
    const min = selected ? list[selected - 1][0] + 1 : 0;
    const max = selected + 1 < list.length ? list[selected + 1][0] - 1 : 255;
    return list.with(selected, [clamp(x, min, max), clamp(y)]);
  }

  function preview(next: readonly CurvePoint[]) {
    draft = next;
    draw();
    options.preview(withPoints(next));
  }

  function commit(next: Curves) {
    typing = false;
    draft = undefined;
    curves = next;
    draw();
    options.change(next);
  }

  function cancel() {
    typing = false;
    if (drag) selected = drag.previous;
    drag = undefined;
    const pending = draft;
    draft = undefined;
    draw();
    if (pending) options.cancel();
  }

  function coordinate(label: string, axis: 0 | 1) {
    const edited = (value: number) => {
      const [x, y] = points()[selected];
      return axis === 0 ? move(value, y) : move(x, value);
    };
    const active = () => editable && (box === input || box === output);
    const box = createNumberBox({
      label,
      mark: { letter: label },
      min: 0,
      max: 255,
      step: 1,
      preview: (value) => {
        if (active()) preview(edited(value));
      },
      change: (value) => {
        if (active() && value !== undefined) commit(withPoints(edited(value)));
      },
      cancel: () => {
        if (active()) cancel();
      },
    });
    return box;
  }

  function handle(index: number) {
    const button = el("button", "canvas-curves-point");
    button.type = "button";
    button.addEventListener("focus", () => {
      if (selected === index) return;
      selected = index;
      draw();
    });
    graph.append(button);
    return button;
  }

  function draw() {
    const list = points();
    selected = Math.min(selected, list.length - 1);
    channels.select(channel);
    graph.dataset.channel = channel;
    graph.setAttribute("aria-label", `${channel.toUpperCase()} curve`);
    graph.setAttribute("aria-disabled", String(!editable));
    const table = curveSamples(list);
    line.setAttribute("d", `M${Array.from(table, (y, x) => `${x},${(255 - y).toFixed(2)}`).join(" ")}`);
    while (handles.length > list.length) handles.pop()?.remove();
    list.forEach(([x, y], i) => {
      handles[i] ??= handle(i);
      const button = handles[i];
      button.style.left = `${(x / 255) * 100}%`;
      button.style.bottom = `${(y / 255) * 100}%`;
      button.setAttribute("aria-label", `Point ${i + 1}, Input ${x}, Output ${y}`);
      button.setAttribute("aria-pressed", String(i === selected));
    });
    // A number box keeps the value its drag or arrow steps started from.
    if (!draft || drag) {
      input.show(list[selected][0]);
      output.show(list[selected][1]);
    }
    input.setDisabled(!editable);
    output.setDisabled(!editable);
    add.disabled = !editable || list.length >= MAX_CURVE_POINTS;
    remove.disabled = !editable || selected === 0 || selected === list.length - 1;
    const changed = (key: CurveChannel) => !isDefaultCurve(curves[key] ?? IDENTITY_CURVE);
    CURVE_CHANNELS.forEach((key, i) => {
      buttons[i].classList.toggle("edited", changed(key));
    });
    reset.disabled = !editable || !changed(channel);
    resetAll.disabled = !editable || !CURVE_CHANNELS.some(changed);
  }

  function inserted(point: CurvePoint) {
    const list = points();
    selected = list.filter(([x]) => x < point[0]).length;
    return list.toSpliced(selected, 0, point);
  }

  function focusPoint() {
    handles[selected].focus({ preventScroll: true });
  }

  add.addEventListener("click", () => {
    commit(withPoints(inserted(newPoint(points()))));
    focusPoint();
  });
  const deletePoint = () => {
    if (remove.disabled) return;
    commit(withPoints(points().toSpliced(selected, 1)));
    focusPoint();
  };
  remove.addEventListener("click", deletePoint);
  reset.addEventListener("click", () => commit(withPoints(IDENTITY_CURVE)));
  resetAll.addEventListener("click", () => commit({}));

  graph.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 10 : 1;
    const [x, y] = points()[selected];
    if (event.key === "Escape" && drag) {
      cancel();
      focusPoint();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      if (!drag) deletePoint();
    } else if (editable && !drag && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
      const dy = event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0;
      if (!dx && !dy) return;
      commit(withPoints(move(x + dx, y + dy)));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });

  function position(event: PointerEvent): CurvePoint {
    const box = graph.getBoundingClientRect();
    return [((event.clientX - box.left) * 255) / box.width, ((box.bottom - event.clientY) * 255) / box.height];
  }

  graph.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    if (document.activeElement instanceof HTMLInputElement && fields.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    const [x, y] = position(event);
    const list = points();
    const handleIndex = event.target instanceof HTMLButtonElement ? handles.indexOf(event.target) : -1;
    const hit = handleIndex < 0 ? list.findIndex(([input]) => input === clamp(x)) : handleIndex;
    const previous = selected;
    if (hit >= 0) selected = hit;
    else if (add.disabled) return;
    if (editable) {
      graph.setPointerCapture?.(event.pointerId);
      drag = {
        id: event.pointerId,
        dx: hit < 0 ? 0 : list[hit][0] - x,
        dy: hit < 0 ? 0 : list[hit][1] - y,
        previous,
      };
    }
    if (hit < 0) preview(inserted([clamp(x), clamp(y)]));
    else draw();
    focusPoint();
  });
  graph.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const [x, y] = position(event);
    preview(move(x + drag.dx, y + drag.dy));
  });
  graph.addEventListener("pointerup", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    drag = undefined;
    if (draft) commit(withPoints(draft));
  });
  const lost = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) cancel();
  };
  graph.addEventListener("pointercancel", lost);
  graph.addEventListener("lostpointercapture", lost);

  return {
    element,
    show(next: Curves, canEdit: boolean) {
      const stale = (!canEdit || next !== curves) && (drag || draft || typing);
      curves = next;
      editable = canEdit;
      if (!stale) return draw();
      // Undo can replace the point under a pending number. Retire the
      // old boxes so blur or a delayed release can't write it back.
      if (!drag) {
        input = coordinate("Input", 0);
        output = coordinate("Output", 1);
        fields.replaceChildren(input.element, output.element);
      }
      cancel();
    },
    dispose() {
      editable = false;
      if (drag || draft) cancel();
    },
  };
}
