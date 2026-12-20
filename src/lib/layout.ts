// What the user has resized or moved, kept between runs in the webview's
// localStorage like the app's other settings: the log's height, shared by
// both benches because they share the log pane, and the order of the panels
// in each bench's two columns.

/** One line of the log: 12px type at a line height of 1.5. */
export const LOG_LINE = 18;

/** The log panel's height before anyone has touched it, in CSS pixels. */
export const LOG_HEIGHT_DEFAULT = 178;

/** Three lines of log under the panel's bar. Any less isn't a log. */
export const LOG_HEIGHT_MIN = 128;

/**
 * As tall as the log is ever asked to be. The layout stops it sooner: at
 * what the column can fit beside the panels above it.
 */
export const LOG_HEIGHT_MAX = 1600;

/**
 * `height` held between the smallest the log goes and `room`, the tallest
 * it can be right now. A `room` under the minimum still leaves the minimum.
 */
export function clampLogHeight(height: number, room: number = LOG_HEIGHT_MAX): number {
  const most = Math.max(LOG_HEIGHT_MIN, Math.min(room, LOG_HEIGHT_MAX));
  return Math.round(Math.min(Math.max(height, LOG_HEIGHT_MIN), most));
}

/**
 * The columns whose panels can be put in another order, each with its
 * panels as they come: top to bottom. A panel stays in its column.
 */
export const PANEL_ORDER = {
  "programmer.side": ["programmer", "chip"],
  "programmer.main": ["operations", "buffer", "log"],
  "ec.side": ["chip", "flashrom", "programmer"],
  "ec.main": ["wiring", "backup", "log"],
} as const;

export type PanelColumn = keyof typeof PANEL_ORDER;

/** A panel of `C`. */
export type PanelId<C extends PanelColumn> = (typeof PANEL_ORDER)[C][number];

/**
 * `stored` as an order of `usual`'s panels: the ones it names that exist,
 * once each, then any it left out, in their usual order. So a panel added
 * in a later build turns up at the bottom, and one that's gone is dropped.
 */
export function cleanPanelOrder<Id extends string>(stored: unknown, usual: readonly Id[]): Id[] {
  const named = Array.isArray(stored) ? stored : [];
  const order = usual.filter((id) => named.includes(id));
  order.sort((a, b) => named.indexOf(a) - named.indexOf(b));
  return [...order, ...usual.filter((id) => !order.includes(id))];
}

/** Whether two orders are the same one. */
export function samePanelOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, at) => id === b[at]);
}

/**
 * `order` with `id` one place up (`by` -1) or down (+1). The same array
 * back when it's already at that end, or isn't there.
 */
export function movePanel<Id extends string>(order: readonly Id[], id: Id, by: -1 | 1): readonly Id[] {
  const from = order.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= order.length) return order;
  const next = [...order];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Where the layout the user chose is read from and written to. */
export interface LayoutStore {
  /** The log's height, or `null` when it's the default. */
  loadLogHeight(): number | null;
  /** Remember it; `null` forgets it, which is the default again. */
  saveLogHeight(height: number | null): void;
  /** The order of `column`'s panels, or `null` when it's the usual one. */
  loadPanelOrder<C extends PanelColumn>(column: C): PanelId<C>[] | null;
  /** Remember it; `null`, or the usual order, forgets it. */
  savePanelOrder<C extends PanelColumn>(column: C, order: readonly PanelId<C>[] | null): void;
}

const KEY = "burnwright.layout";

type Stored = Record<string, unknown>;

function isRecord(value: unknown): value is Stored {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A store over `storage` (the browser's `localStorage`). Anything it can't
 * make sense of reads as the default, and a height from a build with other
 * limits is held to this one's. A storage that throws (private mode, a full
 * disk) just means nothing is remembered.
 */
export function layoutStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): LayoutStore {
  /** Everything that's kept, or nothing when it can't be read. */
  function read(): Stored {
    try {
      const stored: unknown = JSON.parse(storage.getItem(KEY) ?? "null");
      return isRecord(stored) ? stored : {};
    } catch {
      return {};
    }
  }

  /** Keep `next`. With nothing left in it, the key goes too. */
  function write(next: Stored) {
    try {
      if (Object.keys(next).length === 0) storage.removeItem(KEY);
      else storage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Not worth interrupting anyone for.
    }
  }

  return {
    loadLogHeight() {
      const { logHeight } = read();
      if (typeof logHeight !== "number" || !Number.isFinite(logHeight)) return null;
      return clampLogHeight(logHeight);
    },
    saveLogHeight(height) {
      const rest = read();
      delete rest.logHeight;
      write(height === null ? rest : { logHeight: clampLogHeight(height), ...rest });
    },
    loadPanelOrder(column) {
      const { panels } = read();
      if (!isRecord(panels) || !Array.isArray(panels[column])) return null;
      const usual = PANEL_ORDER[column];
      const order = cleanPanelOrder(panels[column], usual);
      return samePanelOrder(order, usual) ? null : order;
    },
    savePanelOrder(column, order) {
      const { panels: was, ...rest } = read();
      const panels: Stored = isRecord(was) ? { ...was } : {};
      const usual = PANEL_ORDER[column];
      const next = order === null ? usual : cleanPanelOrder(order, usual);
      if (samePanelOrder(next, usual)) delete panels[column];
      else panels[column] = next;
      write(Object.keys(panels).length === 0 ? rest : { ...rest, panels });
    },
  };
}
