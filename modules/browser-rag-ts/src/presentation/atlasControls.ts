type Point = { x: number; y: number };

export type CameraMove = {
  yaw?: number; pitch?: number; zoom?: number; panX?: number; panY?: number;
};

/** Input on the graph only. Clicks and taps still belong to the graph's node picker. */
export function bindAtlasCamera(canvas: HTMLCanvasElement, move: (input: CameraMove) => void, reset: () => void) {
  const controller = new AbortController();
  const capture = { signal: controller.signal, capture: true };
  const pointers = new Map<number, Point>();
  let moved = false;
  let pan = false;

  canvas.addEventListener("pointerdown", event => {
    if (!pointers.size) {
      moved = false;
      pan = event.button !== 0 || event.shiftKey;
    } else moved = true;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (canvas.hasPointerCapture(event.pointerId) || !event.isTrusted) return;
    canvas.setPointerCapture(event.pointerId);
  }, capture);

  canvas.addEventListener("pointermove", event => {
    const prior = pointers.get(event.pointerId);
    if (!prior) return;
    const x = event.clientX, y = event.clientY;
    const dx = x - prior.x, dy = y - prior.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    pointers.set(event.pointerId, { x, y });
    canvas.dataset.dragging = "true";
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const last = Math.hypot(prior.x - other.x, prior.y - other.y);
      const next = Math.hypot(x - other.x, y - other.y);
      move({ zoom: last > 8 && next > 8 ? last / next : 1, panX: -dx / 2, panY: dy / 2 });
    } else if (pan || event.shiftKey) {
      move({ panX: -dx, panY: dy });
    } else {
      const rate = Math.PI / Math.max(320, canvas.clientHeight);
      move({ yaw: -dx * rate, pitch: dy * rate });
    }
  }, capture);

  const release = (event: PointerEvent) => {
    pointers.delete(event.pointerId);
    if (!pointers.size) delete canvas.dataset.dragging;
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    canvas.addEventListener(type, release, capture);
  }
  canvas.addEventListener("contextmenu", event => event.preventDefault(), capture);
  canvas.addEventListener("wheel", event => {
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
    move({ zoom: Math.exp(Math.max(-.6, Math.min(.6, pixels * .0017))) });
  }, { ...capture, passive: false });
  canvas.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const controls: Record<string, CameraMove> = {
      ArrowLeft: event.shiftKey ? { panX: -40 } : { yaw: -.15 },
      ArrowRight: event.shiftKey ? { panX: 40 } : { yaw: .15 },
      ArrowUp: event.shiftKey ? { panY: 40 } : { pitch: .12 },
      ArrowDown: event.shiftKey ? { panY: -40 } : { pitch: -.12 },
      "+": { zoom: .8 }, "=": { zoom: .8 }, "-": { zoom: 1.25 },
    };
    const input = controls[event.key];
    if (event.key === "Home") reset();
    else if (input) move(input);
    else return;
    event.preventDefault();
  }, capture);
  return {
    dragged: () => moved,
    dispose() {
      controller.abort();
      for (const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      pointers.clear();
      delete canvas.dataset.dragging;
    },
  };
}
