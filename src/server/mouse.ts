import { measureElement, type DOMElement } from "ink";

// Ink discards mouse reports before useInput. Observe the same input bytes
// without reading them away from Ink, retaining incomplete SGR reports.
export function mouseInput(report: (button: number, x: number, y: number, released: boolean) => void) {
  let tail = "";
  let paste = false;
  return (chunk: string | Buffer) => {
    const data = tail + chunk.toString();
    const reports = /\x1b\[(?:<(\d+);(\d+);(\d+)([Mm])|(20[01])~)/g;
    for (const [, button, x, y, end, marker] of data.matchAll(reports)) {
      if (marker) paste = marker === "200";
      else if (!paste) report(Number(button), Number(x) - 1, Number(y) - 1, end === "m");
    }
    tail = data.slice(-40).match(/\x1b(?:\[(?:<[\d;]*|\d*)?)?$/)?.[0] ?? "";
  };
}

type Action = (button: number, offset: number, width: number) => void;

export function terminalMouse(scroll: (delta: number) => void) {
  const targets = new Map<DOMElement, { action: Action; draggable: boolean }>();
  let drag: ((x: number) => void) | undefined;
  const cancelDrag = () => { drag = undefined; };
  const input = mouseInput((button, x, y, released) => {
    // SGR adds 32 for button motion. Keep the original slider even when
    // the pointer crosses another row or Ink renders a fresh set of refs.
    if (released) {
      if ((button & 3) === 0) {
        drag?.(x);
        cancelDrag();
      }
      return;
    }
    if (button & 32) {
      if ((button & 3) === 0) drag?.(x);
      return;
    }
    if (button === 64 || button === 65) return scroll(button === 64 ? -1 : 1);
    if (button !== 0 && button !== 2) return;
    cancelDrag();
    target: for (const [node, { action, draggable }] of targets) {
      const rect = measureElement(node);
      if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height) continue;
      // The panel clips rows when the terminal gets very short.
      for (let parent = node.parentNode; parent; parent = parent.parentNode) {
        if (parent.style.overflow !== "hidden") continue;
        const bounds = measureElement(parent);
        const top = bounds.y + (bounds.height - bounds.clientHeight) / 2;
        if (y < top || y >= top + bounds.clientHeight) continue target;
      }
      if (draggable && button === 0) {
        drag = column => action(0, Math.max(0, Math.min(rect.width - 1, column - rect.x)), rect.width);
      }
      action(button, x - rect.x, rect.width);
      return;
    }
  });
  return {
    cancelDrag,
    target(action: Action, draggable = false) {
      return (node: DOMElement | null) => {
        if (!node) return;
        targets.set(node, { action, draggable });
        return () => { targets.delete(node); };
      };
    },
    enable() {
      const disable = () => process.stdout.write("\x1b[?1006l\x1b[?1002l");
      process.stdout.on("resize", cancelDrag);
      process.stdin.on("data", input);
      process.stdout.write("\x1b[?1002h\x1b[?1006h");
      process.once("exit", disable);
      return () => {
        cancelDrag();
        process.stdout.off("resize", cancelDrag);
        process.stdin.off("data", input);
        process.off("exit", disable);
        disable();
      };
    },
  };
}
