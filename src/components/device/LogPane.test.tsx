import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogLine } from "../../lib/device/state";
import {
  layoutStore,
  LOG_HEIGHT_DEFAULT,
  LOG_HEIGHT_MAX,
  LOG_HEIGHT_MIN,
  LOG_LINE,
} from "../../lib/layout";
import { LogPane } from "./LogPane";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const LOG: LogLine[] = [
  { id: 1, kind: "heading", text: "Read W25Q32BV" },
  { id: 2, kind: "command", text: "minipro -p W25Q32BV -r dump.bin" },
  { id: 3, kind: "output", text: "Reading Code: done in 12.3 s" },
];

const panel = () => screen.getByRole("region", { name: "Log" });
const handle = () => screen.getByRole("separator", { name: "Log height" });
// A press comes from the mouse, which is pointer 1. The handle captures the
// pointer it's pressed with, and jsdom (since 31.3) throws for any other id.
const MOUSE = { pointerId: 1 };
const lines = () => screen.getByRole("log");
/** The log panel's height: what the handle reports, and what the panel is given. */
function height(): number {
  const reported = Number(handle().getAttribute("aria-valuenow"));
  expect(panel().style.flexBasis).toBe(`${reported}px`);
  return reported;
}
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(handle(), { key, ...init });

/**
 * What the layout would answer when the log asks for all the room there is:
 * jsdom lays nothing out, so every element's height is 0 without this.
 */
function roomInTheColumn(pixels: number) {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(pixels);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the log's handle", () => {
  it("is a separator the keyboard can reach, saying what it sizes and how far it goes", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    expect(handle()).toHaveAttribute("tabindex", "0");
    expect(handle()).toHaveAttribute("aria-orientation", "horizontal");
    expect(handle()).toHaveAttribute("aria-controls", panel().id);
    expect(handle()).toHaveAttribute("aria-valuemin", String(LOG_HEIGHT_MIN));
    expect(handle()).toHaveAttribute("aria-valuemax", String(LOG_HEIGHT_MAX));
    expect(handle()).toHaveAttribute("aria-valuetext", `${LOG_HEIGHT_DEFAULT} pixels`);
    expect(handle()).toHaveAccessibleDescription(/arrow keys.*Enter/);
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
  });

  it("makes the log a line taller or shorter with the arrows, five with Page Up and Down", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    press("ArrowUp");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + LOG_LINE);
    press("ArrowUp");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 2 * LOG_LINE);
    press("ArrowDown");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + LOG_LINE);
    press("PageUp");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 6 * LOG_LINE);
    press("PageDown");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + LOG_LINE);
    expect(handle()).toHaveAttribute("aria-valuetext", `${LOG_HEIGHT_DEFAULT + LOG_LINE} pixels`);
  });

  it("stops at the smallest: Home goes there, and nothing goes under it", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    press("Home");
    expect(height()).toBe(LOG_HEIGHT_MIN);
    press("ArrowDown");
    press("PageDown");
    expect(height()).toBe(LOG_HEIGHT_MIN);
    // Still a log: the panel can't be squeezed under it either.
    expect(panel().style.minHeight).toBe(`${LOG_HEIGHT_MIN}px`);
  });

  it("stops at the largest: End goes there, and nothing goes over it", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    press("End");
    expect(height()).toBe(LOG_HEIGHT_MAX);
    press("ArrowUp");
    press("PageUp");
    expect(height()).toBe(LOG_HEIGHT_MAX);
  });

  it("stops where the panel above it would go under its own smallest", () => {
    // The column fits a 314px log and no more.
    roomInTheColumn(314);
    render(<LogPane log={LOG} onClear={() => {}} />);
    press("End");
    expect(height()).toBe(314);
    expect(handle()).toHaveAttribute("aria-valuemax", "314");
    press("ArrowUp");
    expect(height()).toBe(314);
    press("ArrowDown");
    expect(height()).toBe(314 - LOG_LINE);
    press("PageUp");
    expect(height()).toBe(314);
    // Asking the layout left the panel as it was.
    expect(panel().style.flexBasis).toBe("314px");
  });

  it("can always go back up to its usual height, in a window too small to fit it", () => {
    roomInTheColumn(90);
    render(<LogPane log={LOG} onClear={() => {}} />);
    press("Home");
    expect(height()).toBe(LOG_HEIGHT_MIN);
    press("End");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
    // It gives way to a small window as far as its usual height, no further.
    expect(panel().style.minHeight).toBe(`${LOG_HEIGHT_DEFAULT}px`);
  });

  it("says how much room there is as soon as it has the focus", () => {
    roomInTheColumn(314);
    render(<LogPane log={LOG} onClear={() => {}} />);
    fireEvent.focus(handle());
    expect(handle()).toHaveAttribute("aria-valuemax", "314");
  });

  it("leaves other keys, and the arrows with a modifier, alone", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    for (const key of ["a", "Tab", "Escape", " ", "ArrowLeft", "ArrowRight"]) {
      expect(press(key), key).toBe(true);
    }
    expect(press("ArrowUp", { metaKey: true })).toBe(true);
    expect(press("ArrowUp", { ctrlKey: true })).toBe(true);
    expect(press("ArrowUp", { altKey: true })).toBe(true);
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
    // The ones it takes don't also scroll the page.
    expect(press("ArrowUp")).toBe(false);
    expect(press("End")).toBe(false);
  });

  it("follows the pointer while it's dragged: up is taller", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 0, clientY: 500 });
    fireEvent.pointerMove(handle(), { clientY: 440 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 60);
    fireEvent.pointerMove(handle(), { clientY: 520 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT - 20);
    fireEvent.pointerMove(handle(), { clientY: 2000 });
    expect(height()).toBe(LOG_HEIGHT_MIN);
    fireEvent.pointerMove(handle(), { clientY: 460 });
    fireEvent.pointerUp(handle(), { clientY: 460 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 40);
    // Let go: the pointer moving over the handle isn't a drag.
    fireEvent.pointerMove(handle(), { clientY: 100 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 40);
  });

  it("stops a drag at the room there is", () => {
    roomInTheColumn(314);
    render(<LogPane log={LOG} onClear={() => {}} />);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 0, clientY: 500 });
    fireEvent.pointerMove(handle(), { clientY: 0 });
    expect(height()).toBe(314);
  });

  it("drags with the main button only", () => {
    render(<LogPane log={LOG} onClear={() => {}} />);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 2, clientY: 500 });
    fireEvent.pointerMove(handle(), { clientY: 300 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
  });
});

describe("the log's height", () => {
  it("is kept: a pane drawn later starts at the height the last one was left at", () => {
    const storage = memoryStorage();
    const first = render(<LogPane log={LOG} onClear={() => {}} layout={layoutStore(storage)} />);
    press("ArrowUp");
    press("ArrowUp");
    first.unmount();

    render(<LogPane log={LOG} onClear={() => {}} layout={layoutStore(storage)} />);
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 2 * LOG_LINE);
  });

  it("is kept after a drag, once the handle is let go", () => {
    const storage = memoryStorage();
    const store = layoutStore(storage);
    const first = render(<LogPane log={LOG} onClear={() => {}} layout={store} />);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 0, clientY: 500 });
    fireEvent.pointerMove(handle(), { clientY: 400 });
    expect(store.loadLogHeight()).toBeNull();
    fireEvent.pointerUp(handle(), { clientY: 400 });
    expect(store.loadLogHeight()).toBe(LOG_HEIGHT_DEFAULT + 100);
    first.unmount();

    render(<LogPane log={LOG} onClear={() => {}} layout={store} />);
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 100);
  });

  it("isn't written by a press that never moved", () => {
    const storage = memoryStorage();
    render(<LogPane log={LOG} onClear={() => {}} layout={layoutStore(storage)} />);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 0, clientY: 500 });
    fireEvent.pointerUp(handle(), { clientY: 500 });
    expect(storage.items.size).toBe(0);
  });

  it("goes back to the default with Enter, and that's remembered too", () => {
    const storage = memoryStorage();
    const store = layoutStore(storage);
    const first = render(<LogPane log={LOG} onClear={() => {}} layout={store} />);
    press("PageUp");
    expect(store.loadLogHeight()).toBe(LOG_HEIGHT_DEFAULT + 5 * LOG_LINE);
    press("Enter");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
    expect(storage.items.size).toBe(0);
    first.unmount();

    render(<LogPane log={LOG} onClear={() => {}} layout={store} />);
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
  });

  it("goes back to the default with a double-click", () => {
    const storage = memoryStorage();
    render(<LogPane log={LOG} onClear={() => {}} layout={layoutStore(storage)} />);
    press("Home");
    fireEvent.doubleClick(handle());
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
    expect(storage.items.size).toBe(0);
  });

  it("starts at the default, and lasts as long as the pane, with nowhere to keep it", () => {
    const first = render(<LogPane log={LOG} onClear={() => {}} />);
    press("ArrowUp");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + LOG_LINE);
    first.unmount();
    render(<LogPane log={LOG} onClear={() => {}} />);
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
  });
});

describe("a log that fills its column", () => {
  it("has no handle and takes the room that's left, from its usual height up", () => {
    render(<LogPane log={LOG} onClear={() => {}} fill />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(panel().style.flex).toBe(`1 0 ${LOG_HEIGHT_DEFAULT}px`);
  });
});

describe("the newest line", () => {
  /** Gives `box` a scroll position that behaves: it can't pass either end. */
  function scrollable(box: HTMLElement, size: { content: number; height: number }) {
    let top = 0;
    Object.defineProperties(box, {
      scrollHeight: { configurable: true, get: () => size.content },
      clientHeight: { configurable: true, get: () => size.height },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, size.content - size.height));
        },
      },
    });
  }

  /** Stands in for the browser's ResizeObserver; `resized()` is it firing. */
  function observeResizes() {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    return () => callbacks.forEach((callback) => callback());
  }

  function setup() {
    const resized = observeResizes();
    const view = render(<LogPane log={LOG} onClear={() => {}} />);
    const size = { content: 500, height: 100 };
    scrollable(lines(), size);
    const more = (id: number) =>
      view.rerender(
        <LogPane log={[...LOG, { id, kind: "output", text: `line ${id}` }]} onClear={() => {}} />,
      );
    return { resized, size, more };
  }

  it("is in view when it arrives", () => {
    const { more } = setup();
    more(4);
    expect(lines().scrollTop).toBe(400);
  });

  it("stays in view when the log is made shorter", () => {
    const { resized, size, more } = setup();
    more(4);
    // Two lines shorter: the box is cut at the bottom, the scroll stays put.
    press("ArrowDown");
    press("ArrowDown");
    size.height = 64;
    expect(lines().scrollTop).toBe(400);
    // The browser reports the scroll the measuring caused, late, with the
    // log where it was left. That's not the user leaving the bottom.
    fireEvent.scroll(lines());
    resized();
    expect(lines().scrollTop).toBe(436);
  });

  it("stays in view when new output arrives in the middle of a drag", () => {
    const { resized, size, more } = setup();
    more(4);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 0, clientY: 500 });
    fireEvent.pointerMove(handle(), { clientY: 520 });
    size.height = 80;
    resized();
    expect(lines().scrollTop).toBe(420);
    size.content = 518;
    more(5);
    expect(lines().scrollTop).toBe(438);
    fireEvent.pointerMove(handle(), { clientY: 540 });
    size.height = 60;
    resized();
    expect(lines().scrollTop).toBe(458);
  });

  it("is left alone when the user has scrolled up to read", () => {
    const { resized, size, more } = setup();
    more(4);
    lines().scrollTop = 40;
    fireEvent.scroll(lines());
    press("ArrowDown");
    size.height = 82;
    resized();
    expect(lines().scrollTop).toBe(40);
    // New output brings it back, as it always has.
    size.content = 518;
    more(5);
    expect(lines().scrollTop).toBe(436);
  });

  it("is followed again once the user scrolls back down to it", () => {
    const { resized, size, more } = setup();
    more(4);
    lines().scrollTop = 40;
    fireEvent.scroll(lines());
    lines().scrollTop = 400;
    fireEvent.scroll(lines());
    size.height = 64;
    resized();
    expect(lines().scrollTop).toBe(436);
  });

  it("keeps its place while the handle asks the layout how much room there is", () => {
    const { more } = setup();
    more(4);
    lines().scrollTop = 123;
    fireEvent.scroll(lines());
    roomInTheColumn(314);
    fireEvent.focus(handle());
    expect(lines().scrollTop).toBe(123);
  });
});

describe("the handle on the log's bottom edge", () => {
  // Where it goes when the log has been moved above the panel it trades
  // height with.
  it("says which edge it's on, the top unless told otherwise", () => {
    const view = render(<LogPane log={LOG} onClear={() => {}} />);
    expect(handle()).toHaveAttribute("data-edge", "top");
    view.rerender(<LogPane log={LOG} onClear={() => {}} handle="bottom" />);
    expect(handle()).toHaveAttribute("data-edge", "bottom");
  });

  it("goes down to make the log taller, from the keyboard", () => {
    render(<LogPane log={LOG} onClear={() => {}} handle="bottom" />);
    press("ArrowDown");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + LOG_LINE);
    press("PageDown");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 6 * LOG_LINE);
    press("ArrowUp");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 5 * LOG_LINE);
    press("PageUp");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
    // The ends are the log's smallest and largest, whichever edge it's on.
    press("Home");
    expect(height()).toBe(LOG_HEIGHT_MIN);
    press("End");
    expect(height()).toBe(LOG_HEIGHT_MAX);
    press("Enter");
    expect(height()).toBe(LOG_HEIGHT_DEFAULT);
  });

  it("goes down to make the log taller, by the pointer", () => {
    render(<LogPane log={LOG} onClear={() => {}} handle="bottom" />);
    fireEvent.pointerDown(handle(), { ...MOUSE, button: 0, clientY: 300 });
    fireEvent.pointerMove(handle(), { clientY: 360 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT + 60);
    fireEvent.pointerMove(handle(), { clientY: 280 });
    expect(height()).toBe(LOG_HEIGHT_DEFAULT - 20);
    fireEvent.pointerUp(handle(), { clientY: 280 });
  });
});

describe("the log's grip", () => {
  it("goes in front of its heading when it's given one", () => {
    const view = render(<LogPane log={LOG} onClear={() => {}} />);
    expect(screen.queryByRole("button", { name: "Move Log" })).toBeNull();
    view.rerender(
      <LogPane
        log={LOG}
        onClear={() => {}}
        grip={
          <button type="button" aria-label="Move Log">
            grip
          </button>
        }
      />,
    );
    const grip = screen.getByRole("button", { name: "Move Log" });
    const heading = screen.getByRole("heading", { name: "Log" });
    expect(panel()).toContainElement(grip);
    expect(grip.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The heading is still just the panel's name.
    expect(heading).not.toContainElement(grip);
  });
});
