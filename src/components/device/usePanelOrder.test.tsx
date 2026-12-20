import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { layoutStore, type LayoutStore } from "../../lib/layout";
import { usePanelOrder } from "./usePanelOrder";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const NAMES = { operations: "Operations", buffer: "Buffer", log: "Log" } as const;

/** A column of three panels, each with its grip and something to focus. */
function Column({ layout }: { layout?: LayoutStore }) {
  const [said, setSaid] = useState("");
  const { order, grips, moved, reset } = usePanelOrder(layout, "programmer.main", NAMES, setSaid);
  return (
    <>
      <div data-panel-column>
        {order.map((id) => (
          <section key={id} className="panel" aria-label={NAMES[id]}>
            {grips[id]}
            <input aria-label={`${NAMES[id]} field`} />
          </section>
        ))}
      </div>
      <p role="status">{said}</p>
      {moved && (
        <button type="button" onClick={reset}>
          Reset panel order
        </button>
      )}
    </>
  );
}

const grip = (panel: string) => screen.getByRole("button", { name: `Move ${panel}` });
const panel = (name: string) => screen.getByRole("region", { name });
const order = () => screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
const said = () => screen.getByRole("status").textContent;
const press = (name: string, key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(grip(name), { key, ...init });

/**
 * A layout for the column: jsdom has none. Each panel is 100px tall and
 * they're stacked from the top of the page with no gap, so the first is at
 * 0, the second at 100. A panel that's being dragged is drawn where its
 * `transform` puts it, as a browser would.
 */
function stackPanels(heights: Record<string, number> = {}) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const panels = [...document.querySelectorAll<HTMLElement>(".panel")];
    const at = panels.indexOf(this);
    if (at < 0) return new DOMRect(0, 0, 0, 0);
    const tall = (el: HTMLElement) => heights[el.getAttribute("aria-label") ?? ""] ?? 100;
    const top = panels.slice(0, at).reduce((sum, el) => sum + tall(el), 0);
    const shift = Number(/translateY\((-?\d+)px\)/.exec(this.style.transform)?.[1] ?? 0);
    return new DOMRect(0, top + shift, 400, tall(this));
  });
}

/**
 * What a browser does to a panel React takes out of the page and puts back
 * to move it, and jsdom doesn't: whatever in it had the focus loses it, and
 * everything in it that was scrolled is at the top again.
 */
function asInABrowser() {
  function takenOut(node: Node) {
    if (!(node instanceof HTMLElement) || !node.isConnected) return;
    if (node.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    node.querySelectorAll<HTMLElement>("*").forEach((inside) => (inside.scrollTop = 0));
  }
  const insertBefore = Node.prototype.insertBefore;
  vi.spyOn(Node.prototype, "insertBefore").mockImplementation(function (
    this: Node,
    node: Node,
    before: Node | null,
  ) {
    takenOut(node);
    return insertBefore.call(this, node, before);
  } as typeof Node.prototype.insertBefore);
  const appendChild = Node.prototype.appendChild;
  vi.spyOn(Node.prototype, "appendChild").mockImplementation(function (this: Node, node: Node) {
    takenOut(node);
    return appendChild.call(this, node);
  } as typeof Node.prototype.appendChild);
}

const pointer = (type: "pointerMove" | "pointerUp" | "pointerCancel", clientY: number) =>
  act(() => void fireEvent[type](window, { clientY }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a panel's grip", () => {
  it("is a button that says which panel it moves, and how", () => {
    render(<Column />);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    for (const name of ["Operations", "Buffer", "Log"]) {
      expect(panel(name)).toContainElement(grip(name));
      expect(grip(name)).toHaveAttribute("type", "button");
      // Tab reaches it where buttons are otherwise passed over.
      expect(grip(name)).toHaveAttribute("tabindex", "0");
      expect(grip(name)).toHaveAccessibleDescription(/Drag to move .* Up or Down arrow/);
    }
  });

  it("moves its panel a place with Up and Down, and says where it went", () => {
    render(<Column />);
    press("Log", "ArrowUp");
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    expect(said()).toBe("Log moved up: 2 of 3.");
    press("Log", "ArrowUp");
    expect(order()).toEqual(["Log", "Operations", "Buffer"]);
    expect(said()).toBe("Log moved up: 1 of 3.");
    press("Operations", "ArrowDown");
    expect(order()).toEqual(["Log", "Buffer", "Operations"]);
    expect(said()).toBe("Operations moved down: 3 of 3.");
  });

  it("stops at the top and the bottom of its column", () => {
    render(<Column />);
    press("Operations", "ArrowUp");
    press("Log", "ArrowDown");
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    expect(said()).toBe("");
  });

  it("leaves other keys, and arrows with a modifier, to do what they do", () => {
    render(<Column />);
    for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      expect(press("Log", "ArrowUp", init)).toBe(true);
    }
    expect(press("Log", "Enter")).toBe(true);
    expect(press("Log", "Home")).toBe(true);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    // The ones it takes don't also scroll the column.
    expect(press("Log", "ArrowUp")).toBe(false);
  });

  // React's doing, not the grip's. Here so it's noticed if that changes.
  it("keeps the keyboard focus through a move, so the next arrow moves it again", () => {
    render(<Column />);
    asInABrowser();
    grip("Log").focus();
    press("Log", "ArrowUp");
    expect(grip("Log")).toHaveFocus();
    press("Log", "ArrowUp");
    expect(grip("Log")).toHaveFocus();
    press("Log", "ArrowDown");
    expect(grip("Log")).toHaveFocus();
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
  });

  it("doesn't take the focus from wherever else it is when its panel is moved past", () => {
    render(<Column />);
    screen.getByRole("textbox", { name: "Buffer field" }).focus();
    press("Log", "ArrowUp");
    expect(grip("Log")).not.toHaveFocus();
    expect(grip("Buffer")).not.toHaveFocus();
  });

  it("puts what was scrolled back where it was after a move", () => {
    render(<Column />);
    screen.getByRole("textbox", { name: "Buffer field" }).scrollTop = 120;
    asInABrowser();
    press("Buffer", "ArrowDown");
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    press("Buffer", "ArrowUp");
    expect(screen.getByRole("textbox", { name: "Buffer field" }).scrollTop).toBe(120);
  });
});

describe("dragging a panel", () => {
  it("follows the pointer, and trades places once it's half way across a neighbour", async () => {
    stackPanels();
    render(<Column />);
    // Grabbed 10px down the log, which sits at 200.
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    expect(panel("Log")).toHaveAttribute("data-moving");

    await pointer("pointerMove", 170);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    expect(panel("Log").style.transform).toBe("translateY(-40px)");

    // Its top edge is at 140: past the middle of the buffer, at 150.
    await pointer("pointerMove", 150);
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    // Still under the pointer, from its new place at 100.
    expect(panel("Log").style.transform).toBe("translateY(40px)");
    expect(panel("Log")).toHaveAttribute("data-moving");

    await pointer("pointerMove", 55);
    expect(order()).toEqual(["Log", "Operations", "Buffer"]);
    expect(said()).toBe("Log moved up: 1 of 3.");

    await pointer("pointerUp", 55);
    expect(panel("Log").style.transform).toBe("");
    expect(panel("Log")).not.toHaveAttribute("data-moving");
    // Let go: the pointer moving isn't a drag any more.
    await pointer("pointerMove", 290);
    expect(order()).toEqual(["Log", "Operations", "Buffer"]);
  });

  it("goes down as well as up, by the dragged panel's bottom edge", async () => {
    stackPanels();
    render(<Column />);
    fireEvent.pointerDown(grip("Operations"), { button: 0, clientY: 10 });
    // Bottom edge at 149: not yet half way down the buffer.
    await pointer("pointerMove", 59);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    await pointer("pointerMove", 61);
    expect(order()).toEqual(["Buffer", "Operations", "Log"]);
    await pointer("pointerMove", 165);
    expect(order()).toEqual(["Buffer", "Log", "Operations"]);
    await pointer("pointerUp", 165);
  });

  it("doesn't trade back and forth with a neighbour of another height", async () => {
    stackPanels({ Buffer: 400 });
    render(<Column />);
    // The log sits at 500, under a buffer from 100 to 500.
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 510 });
    await pointer("pointerMove", 305);
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    // Nothing more happens for staying put, or for a pixel either way.
    await pointer("pointerMove", 305);
    await pointer("pointerMove", 306);
    await pointer("pointerMove", 304);
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    await pointer("pointerUp", 304);
  });

  it("holds the panel inside its column, however far the pointer goes", async () => {
    stackPanels();
    render(<Column />);
    fireEvent.pointerDown(grip("Buffer"), { button: 0, clientY: 110 });
    await pointer("pointerMove", -900);
    expect(order()).toEqual(["Buffer", "Operations", "Log"]);
    expect(panel("Buffer").style.transform).toBe("");
    await pointer("pointerMove", 5000);
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    expect(panel("Buffer").style.transform).toBe("");
    await pointer("pointerUp", 5000);
  });

  it("goes back to where the drag began on Escape", async () => {
    stackPanels();
    const storage = memoryStorage();
    render(<Column layout={layoutStore(storage)} />);
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    await pointer("pointerMove", 40);
    expect(order()).toEqual(["Log", "Operations", "Buffer"]);

    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    expect(said()).toBe("Log is back where it was.");
    expect(panel("Log").style.transform).toBe("");
    expect(panel("Log")).not.toHaveAttribute("data-moving");
    expect(storage.items.size).toBe(0);
    // And the drag is over.
    await pointer("pointerMove", 40);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
  });

  it("takes Escape for a drag that hasn't moved anything too, and other keys not at all", async () => {
    stackPanels();
    render(<Column />);
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    await pointer("pointerMove", 190);
    act(() => void fireEvent.keyDown(window, { key: "a" }));
    expect(panel("Log")).toHaveAttribute("data-moving");
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(panel("Log")).not.toHaveAttribute("data-moving");
    expect(panel("Log").style.transform).toBe("");
    expect(said()).toBe("");
  });

  it("doesn't take a later move, by another grip, for its own after an Escape", async () => {
    stackPanels();
    render(<Column />);
    const field = screen.getByRole("textbox", { name: "Operations field" });
    field.scrollTop = 30;
    fireEvent.pointerDown(grip("Buffer"), { button: 0, clientY: 110 });
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    // It's been scrolled since, and then the buffer is moved past: where
    // it was when the drag was dropped isn't where it goes back to.
    field.scrollTop = 75;
    press("Log", "ArrowUp");
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
    expect(field.scrollTop).toBe(75);
  });

  it("takes the keyboard focus when it's pressed, so the arrow keys work after a click", async () => {
    stackPanels();
    render(<Column />);
    screen.getByRole("textbox", { name: "Buffer field" }).focus();
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    expect(grip("Log")).toHaveFocus();
    await pointer("pointerUp", 210);
    expect(grip("Log")).toHaveFocus();
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
  });

  it("is the main button's alone", async () => {
    stackPanels();
    render(<Column />);
    fireEvent.pointerDown(grip("Log"), { button: 2, clientY: 210 });
    expect(panel("Log")).not.toHaveAttribute("data-moving");
    await pointer("pointerMove", 40);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
  });

  it("ends when the pointer is taken away, or the window loses the focus", async () => {
    stackPanels();
    render(<Column />);
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    await pointer("pointerCancel", 210);
    expect(panel("Log")).not.toHaveAttribute("data-moving");

    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    act(() => void fireEvent.blur(window));
    expect(panel("Log")).not.toHaveAttribute("data-moving");
    await pointer("pointerMove", 40);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
  });

  it("stops listening when its panel goes away mid-drag", async () => {
    stackPanels();
    const view = render(<Column />);
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    view.unmount();
    expect(() => fireEvent.pointerMove(window, { clientY: 40 })).not.toThrow();
  });
});

describe("the order of a column", () => {
  it("is kept where it's told to, and is there again for a column made later", () => {
    const storage = memoryStorage();
    const view = render(<Column layout={layoutStore(storage)} />);
    press("Log", "ArrowUp");
    expect(layoutStore(storage).loadPanelOrder("programmer.main")).toEqual([
      "operations",
      "log",
      "buffer",
    ]);
    view.unmount();

    render(<Column layout={layoutStore(storage)} />);
    expect(order()).toEqual(["Operations", "Log", "Buffer"]);
  });

  it("keeps a dragged order too, as it goes", async () => {
    stackPanels();
    const storage = memoryStorage();
    render(<Column layout={layoutStore(storage)} />);
    fireEvent.pointerDown(grip("Log"), { button: 0, clientY: 210 });
    await pointer("pointerMove", 40);
    await pointer("pointerUp", 40);
    expect(layoutStore(storage).loadPanelOrder("programmer.main")).toEqual([
      "log",
      "operations",
      "buffer",
    ]);
  });

  it("can be put back the way it came, which forgets it", () => {
    const storage = memoryStorage();
    render(<Column layout={layoutStore(storage)} />);
    expect(screen.queryByRole("button", { name: "Reset panel order" })).toBeNull();
    press("Log", "ArrowUp");
    press("Log", "ArrowUp");
    fireEvent.click(screen.getByRole("button", { name: "Reset panel order" }));
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
    expect(screen.queryByRole("button", { name: "Reset panel order" })).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it("isn't moved by an order that's back where it started", () => {
    render(<Column />);
    press("Log", "ArrowUp");
    press("Log", "ArrowDown");
    expect(screen.queryByRole("button", { name: "Reset panel order" })).toBeNull();
  });

  it("lasts as long as the column does with nowhere to keep it", () => {
    const view = render(<Column />);
    press("Log", "ArrowUp");
    view.unmount();
    render(<Column />);
    expect(order()).toEqual(["Operations", "Buffer", "Log"]);
  });
});
