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
// Allow overshooting the grid to reach 0 or 255 without losing a point.
const DELETE_MARGIN = 24;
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

/** A segment for each of `keys`, in its channel's color and marked while
 * edited, with a button that resets them all. */
export function createCurveChannels<Channel extends CurveChannel>(
  label: string,
  keys: readonly Channel[],
  pick: (value: Channel) => void,
) {
  const channels = createSegmented<Channel>(
    label,
    keys.map((value) => ({ value, label: value.toUpperCase(), className: `canvas-curves-${value}` })),
    pick,
  );
  const buttons = channels.element.querySelectorAll("button");
  const element = el("div", "canvas-curves-toolbar");
  const resetAll = iconButton("canvas-slider-reset", "Reset all channels");
  resetAll.append(el("span", "canvas-slider-reset-glyph"));
  element.append(channels.element, resetAll);
  return {
    element,
    resetAll,
    setTooltip: channels.setTooltip,
    /** Without a `channel`, none is marked as chosen. */
    show(channel: Channel | undefined, edited: (key: Channel) => boolean, editable: boolean) {
      channels.select(channel);
      resetAll.disabled = !editable || !keys.some(edited);
      keys.forEach((key, i) => {
        buttons[i].classList.toggle("edited", edited(key));
      });
    },
    setDisabled(disabled: boolean) {
      for (const button of buttons) button.disabled = disabled;
    },
  };
}

export function createCurvesEditor(options: {
  preview(curves: Curves): void;
  change(curves: Curves): void;
  cancel(): void;
}) {
  let editable = false;
  let curves: Curves = {};
  let channel: CurveChannel = "rgb";
  let selected = -1;
  let typing = false;
  let draft: readonly CurvePoint[] | undefined;
  let drag: { id: number; dx: number; dy: number; previous: number; added: boolean; removing: boolean } | undefined;
  const points = () => draft ?? curves[channel] ?? IDENTITY_CURVE;
  const inputRange = {
    get min() {
      return selected > 0 ? points()[selected - 1][0] + 1 : 0;
    },
    get max() {
      return selected >= 0 && selected + 1 < points().length ? points()[selected + 1][0] - 1 : 255;
    },
  };
  const canAdd = () => editable && points().length < MAX_CURVE_POINTS;
  const interior = () => selected > 0 && selected < points().length - 1;
  const withoutPoint = () => points().toSpliced(selected, 1);
  // Keep the dragged point in the draft so it can return between the
  // same neighbors. Only the plotted line and image preview drop it.
  const plotted = () => (drag?.removing ? withoutPoint() : points());

  const element = el("div", "canvas-curves");
  const channels = createCurveChannels("Curve channel", CURVE_CHANNELS, (value) => {
    if (channel === value) return;
    if (drag || draft) cancel();
    channel = value;
    selected = -1;
    draw();
  });
  channels.resetAll.addEventListener("click", () => {
    if (!editable || drag) return;
    selected = -1;
    commit({});
    focusPoint();
  });

  const graph = el("div", "canvas-curves-graph");
  graph.tabIndex = -1;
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
  const reset = iconButton("canvas-slider-reset", "Reset point");
  const glyph = el("span", "canvas-slider-reset-glyph");
  reset.append(glyph);
  fields.append(input.element, output.element, reset);
  fields.addEventListener(
    "input",
    () => {
      typing = true;
    },
    true,
  );
  element.append(channels.element, graph, fields);

  function withPoints(next: readonly CurvePoint[]): Curves {
    const result = { ...curves };
    if (isDefaultCurve(next)) delete result[channel];
    else result[channel] = next;
    return result;
  }

  function move(x: number, y: number) {
    return points().with(selected, [clamp(x, inputRange.min, inputRange.max), clamp(y)]);
  }

  function resetLevel() {
    if (selected < 0) return;
    if (selected === 0) return 0;
    return interior() ? points()[selected][0] : 255;
  }

  function deletesPoint() {
    const point = points()[selected];
    return interior() && point[0] === point[1];
  }

  function preview(next: readonly CurvePoint[]) {
    draft = next;
    draw();
    options.preview(withPoints(plotted()));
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
    const restoreFocus = drag && graph.contains(document.activeElement);
    if (drag) selected = drag.previous;
    drag = undefined;
    const pending = draft;
    draft = undefined;
    draw();
    if (restoreFocus) focusPoint();
    if (pending) options.cancel();
  }

  function coordinate(label: string, axis: 0 | 1) {
    const edited = (value: number) => {
      const [x, y] = points()[selected];
      return axis === 0 ? move(value, y) : move(x, value);
    };
    const active = () => editable && selected >= 0 && (box === input || box === output);
    const box = createNumberBox({
      label,
      mark: { letter: label },
      filled: true,
      min: 0,
      max: 255,
      range: axis === 0 ? inputRange : undefined,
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
    button.setAttribute("aria-keyshortcuts", "Enter Delete Backspace Escape");
    button.addEventListener("focus", () => {
      if (drag || selected === index) return;
      selected = index;
      draw();
    });
    graph.append(button);
    return button;
  }

  function draw() {
    const list = points();
    const point = list[selected];
    graph.dataset.channel = channel;
    graph.setAttribute("aria-label", `${channel.toUpperCase()} curve`);
    graph.setAttribute("aria-disabled", String(!editable));
    graph.classList.toggle("removing", !!drag?.removing);
    const table = curveSamples(plotted());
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
      input.show(point?.[0]);
      output.show(point?.[1]);
    }
    input.setDisabled(!editable || !point);
    output.setDisabled(!editable || !point);
    const changed = (key: CurveChannel) => !isDefaultCurve(curves[key] ?? IDENTITY_CURVE);
    channels.show(channel, changed, editable);
    const level = resetLevel();
    const deleting = deletesPoint();
    glyph.classList.toggle("delete-point", deleting);
    reset.setAttribute("aria-label", deleting ? "Delete point" : "Reset point");
    reset.disabled = !editable || !point || (!deleting && point[0] === level && point[1] === level);
  }

  function inserted(point: CurvePoint) {
    const list = points();
    selected = list.filter(([x]) => x < point[0]).length;
    return list.toSpliced(selected, 0, point);
  }

  function focusPoint() {
    (handles[selected] ?? graph).focus({ preventScroll: true });
  }

  function removePoint() {
    const next = withoutPoint();
    selected = -1;
    commit(withPoints(next));
    focusPoint();
  }

  // Blurring a coordinate can switch Reset to Delete during the press.
  let pressedDelete = false;
  reset.addEventListener("pointerdown", () => {
    pressedDelete = deletesPoint();
  });
  reset.addEventListener("click", (event) => {
    if (drag || reset.disabled) return;
    const deleting = deletesPoint();
    if (event.detail && deleting !== pressedDelete) return;
    if (deleting) return removePoint();
    const level = resetLevel();
    if (level === undefined) return;
    commit(withPoints(points().with(selected, [level, level])));
    focusPoint();
  });

  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || selected < 0 || event.isComposing) return;
    // A number label can be mid-drag while the point still has focus.
    // Its pending value needs the same selection through release.
    if (draft && !drag) return;
    event.preventDefault();
    event.stopPropagation();
    if (drag) return cancel();
    selected = -1;
    draw();
    (channels.resetAll.disabled ? graph : channels.resetAll).focus({ preventScroll: true });
  });

  graph.addEventListener("keydown", (event) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      if (editable && !drag && interior()) removePoint();
    } else if (event.key === "Enter" && !drag && canAdd() && !event.repeat) {
      commit(withPoints(inserted(newPoint(points()))));
      focusPoint();
    } else if (editable && !drag && selected >= 0 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const [x, y] = points()[selected];
      const step = event.shiftKey ? 10 : 1;
      const dx = event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
      const dy = event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0;
      if (!dx && !dy) return;
      commit(withPoints(move(x + dx, y + dy)));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });

  function position(event: PointerEvent) {
    const box = graph.getBoundingClientRect();
    const { clientX, clientY } = event;
    const outside = Math.max(box.left - clientX, clientX - box.right, box.top - clientY, clientY - box.bottom);
    return {
      x: ((clientX - box.left) * 255) / box.width,
      y: ((box.bottom - clientY) * 255) / box.height,
      away: outside >= DELETE_MARGIN,
    };
  }

  graph.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    if (document.activeElement instanceof HTMLInputElement && fields.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    const { x, y } = position(event);
    const list = points();
    const handleIndex = event.target instanceof HTMLButtonElement ? handles.indexOf(event.target) : -1;
    const hit = handleIndex < 0 ? list.findIndex(([input]) => input === clamp(x)) : handleIndex;
    const previous = selected;
    if (hit >= 0) selected = hit;
    else if (!canAdd()) return;
    if (editable) {
      graph.setPointerCapture?.(event.pointerId);
      drag = {
        id: event.pointerId,
        dx: hit < 0 ? 0 : list[hit][0] - x,
        dy: hit < 0 ? 0 : list[hit][1] - y,
        previous,
        added: hit < 0,
        removing: false,
      };
    }
    if (hit < 0) preview(inserted([clamp(x), clamp(y)]));
    else draw();
    focusPoint();
  });
  function dragPoint(event: PointerEvent, release: boolean) {
    if (!drag || drag.id !== event.pointerId) return;
    const { x, y, away } = position(event);
    const removing = away && (drag.added || interior());
    if (!release) {
      if (removing && drag.removing) return;
      drag.removing = removing;
      preview(move(x + drag.dx, y + drag.dy));
      return;
    }
    if (removing && drag.added) return cancel();
    const { dx, dy } = drag;
    drag = undefined;
    if (removing) removePoint();
    else if (draft) commit(withPoints(move(x + dx, y + dy)));
  }
  graph.addEventListener("pointermove", (event) => dragPoint(event, false));
  graph.addEventListener("pointerup", (event) => dragPoint(event, true));
  const lost = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) cancel();
  };
  graph.addEventListener("pointercancel", lost);
  graph.addEventListener("lostpointercapture", lost);

  return {
    element,
    show(next: Curves, canEdit: boolean) {
      const stale = (!canEdit || next !== curves) && (drag || draft || typing);
      // Undo can put a different point at the selected index.
      if ((curves[channel] ?? IDENTITY_CURVE).length !== (next[channel] ?? IDENTITY_CURVE).length) {
        selected = -1;
        if (drag) drag.previous = -1;
        if (graph.contains(document.activeElement)) focusPoint();
      }
      curves = next;
      editable = canEdit;
      if (!stale) return draw();
      // Undo can replace the point under a pending number. Retire the
      // old boxes so blur or a delayed release can't write it back.
      if (!drag) {
        input = coordinate("Input", 0);
        output = coordinate("Output", 1);
        fields.replaceChildren(input.element, output.element, reset);
      }
      cancel();
    },
    dispose() {
      editable = false;
      if (drag || draft) cancel();
    },
  };
}
