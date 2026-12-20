// The Text size choice: how big everything in the window is drawn, from
// the usual size up to double. It's for a window that's on a stream or
// across a room — on a 1080p stream the usual size is too small to read.
//
// The whole page is zoomed (the webview's own zoom in the app), so text,
// buttons, the hex view and the gaps between them all grow together and
// nothing has to be laid out twice.

/** The sizes offered, as zoom factors, smallest first. 1 is the usual size. */
export const TEXT_SIZES: readonly number[] = [1, 1.25, 1.5, 1.75, 2];

const TEXT_SIZE_KEY = "burnwright.textSize";

/** `value` as one of `TEXT_SIZES`; anything that isn't one is the usual size. */
export function parseTextSize(value: unknown): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return TEXT_SIZES.find((size) => size === n) ?? 1;
}

/** The size one step bigger (`1`) or smaller (`-1`) than `size`, stopping at the ends. */
export function stepTextSize(size: number, direction: 1 | -1): number {
  const at = TEXT_SIZES.indexOf(parseTextSize(size));
  const next = Math.min(TEXT_SIZES.length - 1, Math.max(0, at + direction));
  return TEXT_SIZES[next];
}

/** A size as the picker shows it: `150%`. */
export function textSizeLabel(size: number): string {
  return `${Math.round(size * 100)}%`;
}

export interface TextSizeDeps {
  /** Where the choice is kept between runs (the browser's `localStorage`). */
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** Draws the page at `size`. A failure leaves the page as it was. */
  apply: (size: number) => Promise<void> | void;
}

type Listener = () => void;

/**
 * Holds the Text size choice: reads it at start, draws the page at it, and
 * keeps it for the next run. The usual size is stored as nothing at all. A
 * storage that throws just means the choice lasts until the app closes.
 */
export class TextSizeController {
  private size = 1;
  private readonly listeners = new Set<Listener>();

  constructor(private readonly deps: TextSizeDeps) {}

  /** Reads the kept choice and draws the page at it. */
  start(): void {
    try {
      this.size = parseTextSize(this.deps.storage.getItem(TEXT_SIZE_KEY));
    } catch {
      this.size = 1;
    }
    if (this.size !== 1) this.draw();
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): number => this.size;

  /** Use `size` (one of `TEXT_SIZES`; anything else is the usual size). */
  choose(size: number): void {
    const next = parseTextSize(size);
    if (next === this.size) return;
    this.size = next;
    try {
      if (next === 1) this.deps.storage.removeItem(TEXT_SIZE_KEY);
      else this.deps.storage.setItem(TEXT_SIZE_KEY, String(next));
    } catch {
      // Kept until the app closes, then.
    }
    this.draw();
    for (const listener of this.listeners) listener();
  }

  /** One size bigger or smaller. */
  step(direction: 1 | -1): void {
    this.choose(stepTextSize(this.size, direction));
  }

  private draw(): void {
    try {
      void Promise.resolve(this.deps.apply(this.size)).catch(() => {});
    } catch {
      // The page stays as it was.
    }
  }
}

/**
 * Ctrl (⌘ on a Mac) with `=` or `+` makes everything bigger, with `-`
 * smaller, and with `0` back to the usual size — what a browser does.
 * Returns a function that takes the keys away again.
 */
export function bindTextSizeKeys(
  controller: Pick<TextSizeController, "step" | "choose">,
  target: Pick<Window, "addEventListener" | "removeEventListener">,
): () => void {
  const onKey = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.key === "=" || event.key === "+") controller.step(1);
    else if (event.key === "-" || event.key === "_") controller.step(-1);
    else if (event.key === "0") controller.choose(1);
    else return;
    event.preventDefault();
  };
  target.addEventListener("keydown", onKey as EventListener);
  return () => target.removeEventListener("keydown", onKey as EventListener);
}

/**
 * Outside the app (`pnpm dev` in a browser), the page zooms itself with CSS:
 * close enough to see what a size looks like.
 */
export function cssZoom(root: HTMLElement): (size: number) => void {
  return (size) => {
    root.style.setProperty("zoom", size === 1 ? "" : String(size));
  };
}
