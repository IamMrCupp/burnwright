import { memo, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

export interface PanelGripProps {
  /** The panel's name, as its heading reads: "Log". */
  panel: string;
  /** Where the panel is in its column, from 0 at the top. */
  place: number;
  /** How many panels the column has. */
  count: number;
  /** Move the panel one place up (-1) or down (+1). */
  onMove: (by: -1 | 1) => void;
  /** A drag began: the order as it stands is the one Escape goes back to. */
  onGrab: () => void;
  /**
   * Escape, mid-drag: back to the order the drag began with. Says whether
   * that moved anything.
   */
  onCancel: () => boolean;
}

/** The column a grip's panel is in, and the grips of that column's panels. */
function columnOf(grip: HTMLElement) {
  const column = grip.closest<HTMLElement>("[data-panel-column]");
  const grips = column ? [...column.querySelectorAll<HTMLElement>(".panel-grip")] : [grip];
  return { column, grips };
}

function panelOf(grip: HTMLElement): HTMLElement {
  return grip.closest<HTMLElement>(".panel") ?? grip;
}

/** Where everything in `column` that's scrolled is scrolled to. */
function scrolled(column: HTMLElement | null): [HTMLElement, number, number][] {
  if (!column) return [];
  return [...column.querySelectorAll<HTMLElement>("*")]
    .filter((element) => element.scrollTop !== 0 || element.scrollLeft !== 0)
    .map((element) => [element, element.scrollTop, element.scrollLeft]);
}

interface Drag {
  /** From the panel's top edge down to where it was grabbed. */
  offset: number;
  /** Where the pointer was last seen. */
  y: number;
  /** How far the panel is drawn from where it sits. */
  shift: number;
}

/**
 * The handle a panel is moved by, in its header. Drag it and the panel
 * follows the pointer, trading places with a neighbour once it's half way
 * across it. From the keyboard, Up and Down move the panel a place. A panel
 * stays in its own column.
 */
export const PanelGrip = memo(function PanelGrip({
  panel,
  place,
  count,
  onMove,
  onGrab,
  onCancel,
}: PanelGripProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  // What a move would lose, noted just before it: React puts a panel in its
  // new place by taking it out of the page and putting it back, which
  // scrolls everything inside it to the top. (It drops the keyboard focus
  // too. React puts that back itself.)
  const keep = useRef<[HTMLElement, number, number][] | null>(null);
  const stop = useRef<(() => void) | null>(null);

  function move(by: -1 | 1) {
    const grip = ref.current;
    if (!grip || place + by < 0 || place + by >= count) return;
    keep.current = scrolled(columnOf(grip).column);
    onMove(by);
  }

  /** Draw the dragged panel under the pointer, held inside its column. */
  function follow(from: Drag) {
    const grip = ref.current;
    if (!grip) return;
    const panelEl = panelOf(grip);
    const { grips } = columnOf(grip);
    const box = panelEl.getBoundingClientRect();
    const sits = box.top - from.shift;
    const first = panelOf(grips[0]).getBoundingClientRect();
    const last = panelOf(grips[grips.length - 1]).getBoundingClientRect();
    // The column's own top and bottom, with this panel's shift taken out.
    const top = grips[0] === grip ? sits : first.top;
    const bottom = grips[grips.length - 1] === grip ? sits + box.height : last.bottom;
    const wanted = from.y - from.offset;
    const held = Math.min(Math.max(wanted, top), Math.max(top, bottom - box.height));
    from.shift = Math.round(held - sits);
    panelEl.style.transform = from.shift === 0 ? "" : `translateY(${from.shift}px)`;
  }

  /** Trade places with a neighbour the dragged panel is half way across. */
  function trade() {
    const grip = ref.current;
    if (!grip) return;
    const { grips } = columnOf(grip);
    const at = grips.indexOf(grip);
    const box = panelOf(grip).getBoundingClientRect();
    const middle = (of: HTMLElement) => {
      const rect = panelOf(of).getBoundingClientRect();
      return rect.top + rect.height / 2;
    };
    if (at > 0 && box.top < middle(grips[at - 1])) move(-1);
    else if (at >= 0 && at < grips.length - 1 && box.bottom > middle(grips[at + 1])) move(1);
  }

  function endDrag() {
    stop.current?.();
    stop.current = null;
    drag.current = null;
    const grip = ref.current;
    if (!grip) return;
    const panelEl = panelOf(grip);
    panelEl.style.transform = "";
    delete panelEl.dataset.moving;
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || drag.current) return;
    const grip = event.currentTarget;
    const panelEl = panelOf(grip);
    const from: Drag = {
      offset: event.clientY - panelEl.getBoundingClientRect().top,
      y: event.clientY,
      shift: 0,
    };
    drag.current = from;
    panelEl.dataset.moving = "";
    // The app's WebKit doesn't focus a button for being clicked. Without
    // this, clicking the grip and reaching for the arrow keys does nothing.
    grip.focus({ preventScroll: true });
    onGrab();

    // On the window, not the grip: a panel that trades places is taken out
    // of the page for a moment, and a captured pointer doesn't survive that.
    const onPointerMove = (moved: globalThis.PointerEvent) => {
      from.y = moved.clientY;
      follow(from);
      trade();
    };
    const onKey = (pressed: globalThis.KeyboardEvent) => {
      if (pressed.key !== "Escape") return;
      pressed.preventDefault();
      const gripNow = ref.current;
      keep.current = gripNow ? scrolled(columnOf(gripNow).column) : null;
      endDrag();
      // Nothing had moved: there's no new place to give anything back in.
      if (!onCancel()) keep.current = null;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("blur", endDrag);
    window.addEventListener("keydown", onKey, true);
    stop.current = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("blur", endDrag);
      window.removeEventListener("keydown", onKey, true);
    };
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    move(event.key === "ArrowUp" ? -1 : 1);
  }

  // The panel is in its new place: give back what the move took, before the
  // paint, and keep a dragged panel under the pointer.
  useLayoutEffect(() => {
    const kept = keep.current;
    keep.current = null;
    for (const [element, top, left] of kept ?? []) {
      if (element.scrollTop !== top) element.scrollTop = top;
      if (element.scrollLeft !== left) element.scrollLeft = left;
    }
    if (drag.current && ref.current) {
      // The mark went with the old place's element if React made a new one.
      panelOf(ref.current).dataset.moving = "";
      drag.current.shift = 0;
      panelOf(ref.current).style.transform = "";
      follow(drag.current);
      // A pointer that went a long way in one go has more places to cross.
      trade();
    }
    // Only a new place is its business.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place]);

  // A grip that goes away mid-drag takes its listeners with it.
  useEffect(() => () => stop.current?.(), []);

  return (
    <button
      ref={ref}
      type="button"
      className="panel-grip"
      // Said outright, so Tab stops here in the app's WebKit as well, which
      // otherwise passes over buttons unless the system is set not to.
      tabIndex={0}
      aria-label={`Move ${panel}`}
      title={`Drag to move ${panel} up or down in its column. Or focus this and press the Up or Down arrow.`}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
});
