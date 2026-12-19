// What the user has resized, kept between runs in the webview's
// localStorage like the app's other settings. Today that's one thing: the
// log's height, shared by both benches because they share the log pane.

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

/** Where the layout the user chose is read from and written to. */
export interface LayoutStore {
  /** The log's height, or `null` when it's the default. */
  loadLogHeight(): number | null;
  /** Remember it; `null` forgets it, which is the default again. */
  saveLogHeight(height: number | null): void;
}

const KEY = "burnwright.layout";

/**
 * A store over `storage` (the browser's `localStorage`). Anything it can't
 * make sense of reads as the default, and a height from a build with other
 * limits is held to this one's. A storage that throws (private mode, a full
 * disk) just means nothing is remembered.
 */
export function layoutStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): LayoutStore {
  return {
    loadLogHeight() {
      try {
        const stored: unknown = JSON.parse(storage.getItem(KEY) ?? "null");
        if (typeof stored !== "object" || stored === null) return null;
        const { logHeight } = stored as Record<string, unknown>;
        if (typeof logHeight !== "number" || !Number.isFinite(logHeight)) return null;
        return clampLogHeight(logHeight);
      } catch {
        return null;
      }
    },
    saveLogHeight(height) {
      try {
        if (height === null) storage.removeItem(KEY);
        else storage.setItem(KEY, JSON.stringify({ logHeight: clampLogHeight(height) }));
      } catch {
        // Not worth interrupting anyone for.
      }
    },
  };
}
