import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  movePanel,
  PANEL_ORDER,
  samePanelOrder,
  type LayoutStore,
  type PanelColumn,
  type PanelId,
} from "../../lib/layout";
import { PanelGrip } from "./PanelGrip";

export interface PanelOrder<Id extends string> {
  /** The column's panels, top to bottom. */
  order: readonly Id[];
  /**
   * Each panel's grip, to go in its header. The same elements from one
   * render to the next while the order holds, so a panel that's memoised
   * stays that way.
   */
  grips: Record<Id, ReactNode>;
  /** Whether the order is anything but the usual one. */
  moved: boolean;
  /** Back to the usual order. */
  reset: () => void;
}

/**
 * The order of one column's panels, and the grips that change it. It's
 * read from `layout` once and written back on every move; without a store
 * it lasts as long as the screen does. `names` is what each panel is called
 * out loud, and `say` is told about each move, for a live region.
 */
export function usePanelOrder<C extends PanelColumn>(
  layout: LayoutStore | undefined,
  column: C,
  names: Record<PanelId<C>, string>,
  say: (text: string) => void,
): PanelOrder<PanelId<C>> {
  type Id = PanelId<C>;
  const usual: readonly Id[] = PANEL_ORDER[column];
  const [order, setOrder] = useState<readonly Id[]>(
    () => layout?.loadPanelOrder(column) ?? usual,
  );
  // The order as it stands, for the callbacks, which outlive a render.
  const now = useRef(order);
  now.current = order;
  // The order a drag began with: where Escape goes back to.
  const grabbed = useRef<readonly Id[] | null>(null);

  const put = useCallback(
    (next: readonly Id[]) => {
      now.current = next;
      setOrder(next);
      layout?.savePanelOrder(column, next);
    },
    [layout, column],
  );

  const grips = useMemo(() => {
    const made = {} as Record<Id, ReactNode>;
    order.forEach((id, place) => {
      made[id] = (
        <PanelGrip
          panel={names[id]}
          place={place}
          count={order.length}
          onMove={(by) => {
            const next = movePanel(now.current, id, by);
            if (next === now.current) return;
            put(next);
            say(
              `${names[id]} moved ${by < 0 ? "up" : "down"}: ${next.indexOf(id) + 1} of ${next.length}.`,
            );
          }}
          onGrab={() => {
            grabbed.current = now.current;
          }}
          onCancel={() => {
            const back = grabbed.current;
            grabbed.current = null;
            if (!back || samePanelOrder(back, now.current)) return false;
            put(back);
            say(`${names[id]} is back where it was.`);
            return true;
          }}
        />
      );
    });
    return made;
    // `names` and `say` are the caller's constants.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, put]);

  const reset = useCallback(() => put(usual), [put, usual]);

  return { order, grips, moved: !samePanelOrder(order, usual), reset };
}

/**
 * The way back for a whole screen: every one of its `columns` in its usual
 * order again. The button that does it is only there while something has
 * moved, so it goes from under the focus; the focus is put on the screen's
 * first grip once the panels are back, not left nowhere. `screen` goes on
 * the element that holds the columns.
 */
export function usePanelReset(
  columns: readonly { reset: () => void }[],
  say: (text: string) => void,
) {
  const screen = useRef<HTMLDivElement>(null);
  const pending = useRef(false);

  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    screen.current?.querySelector<HTMLElement>(".panel-grip")?.focus();
  });

  function reset() {
    pending.current = true;
    columns.forEach((column) => column.reset());
    say("Panels are back in their usual order.");
  }

  return { screen, reset };
}
