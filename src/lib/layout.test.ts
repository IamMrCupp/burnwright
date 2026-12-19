import { describe, expect, it } from "vitest";
import {
  clampLogHeight,
  cleanPanelOrder,
  layoutStore,
  LOG_HEIGHT_DEFAULT,
  LOG_HEIGHT_MAX,
  LOG_HEIGHT_MIN,
  LOG_LINE,
  movePanel,
  PANEL_ORDER,
  samePanelOrder,
} from "./layout";

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe("the log's limits", () => {
  it("start it between them, a whole number of lines above the smallest", () => {
    expect(LOG_HEIGHT_MIN).toBeLessThan(LOG_HEIGHT_DEFAULT);
    expect(LOG_HEIGHT_DEFAULT).toBeLessThan(LOG_HEIGHT_MAX);
    // Three lines and the panel's bar: under that there's nothing to read.
    expect(LOG_HEIGHT_MIN).toBeGreaterThan(3 * LOG_LINE);
  });
});

describe("clampLogHeight", () => {
  it("leaves a height inside the limits alone", () => {
    expect(clampLogHeight(LOG_HEIGHT_DEFAULT)).toBe(LOG_HEIGHT_DEFAULT);
    expect(clampLogHeight(400)).toBe(400);
  });

  it("stops at the smallest and the largest", () => {
    expect(clampLogHeight(0)).toBe(LOG_HEIGHT_MIN);
    expect(clampLogHeight(-500)).toBe(LOG_HEIGHT_MIN);
    expect(clampLogHeight(LOG_HEIGHT_MIN - 1)).toBe(LOG_HEIGHT_MIN);
    expect(clampLogHeight(LOG_HEIGHT_MAX + 1)).toBe(LOG_HEIGHT_MAX);
    expect(clampLogHeight(Infinity)).toBe(LOG_HEIGHT_MAX);
  });

  it("stops at the room there is, when that's less than the largest", () => {
    expect(clampLogHeight(500, 314)).toBe(314);
    expect(clampLogHeight(200, 314)).toBe(200);
    // More room than the largest is still the largest.
    expect(clampLogHeight(5000, 9000)).toBe(LOG_HEIGHT_MAX);
  });

  it("never goes under the smallest, however little room there is", () => {
    expect(clampLogHeight(300, 40)).toBe(LOG_HEIGHT_MIN);
    expect(clampLogHeight(10, 0)).toBe(LOG_HEIGHT_MIN);
  });

  it("gives whole pixels", () => {
    expect(clampLogHeight(200.4)).toBe(200);
    expect(clampLogHeight(200.6)).toBe(201);
  });
});

describe("layoutStore", () => {
  it("has no height until one is saved", () => {
    expect(layoutStore(memoryStorage()).loadLogHeight()).toBeNull();
  });

  it("hands back the height it was given, to a store made later", () => {
    const storage = memoryStorage();
    layoutStore(storage).saveLogHeight(300);
    expect(layoutStore(storage).loadLogHeight()).toBe(300);
    expect(storage.items.get("burnwright.layout")).toBe('{"logHeight":300}');
  });

  it("forgets the height when it's set back to the default", () => {
    const storage = memoryStorage();
    const store = layoutStore(storage);
    store.saveLogHeight(300);
    store.saveLogHeight(null);
    expect(store.loadLogHeight()).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it("holds a height from outside the limits to them", () => {
    const stored = (logHeight: unknown) =>
      layoutStore(memoryStorage({ "burnwright.layout": JSON.stringify({ logHeight }) }));
    expect(stored(5).loadLogHeight()).toBe(LOG_HEIGHT_MIN);
    expect(stored(99999).loadLogHeight()).toBe(LOG_HEIGHT_MAX);
    const storage = memoryStorage();
    layoutStore(storage).saveLogHeight(99999);
    expect(layoutStore(storage).loadLogHeight()).toBe(LOG_HEIGHT_MAX);
  });

  it("reads anything it can't make sense of as the default", () => {
    for (const value of ["", "not json", "null", "[]", "300", '{"logHeight":"300"}', '{"logHeight":null}', "{}"]) {
      const store = layoutStore(memoryStorage({ "burnwright.layout": value }));
      expect(store.loadLogHeight(), value).toBeNull();
    }
  });

  it("survives a storage that throws", () => {
    const fail = () => {
      throw new Error("no storage");
    };
    const store = layoutStore({ getItem: fail, setItem: fail, removeItem: fail });
    expect(store.loadLogHeight()).toBeNull();
    expect(() => store.saveLogHeight(300)).not.toThrow();
    expect(() => store.saveLogHeight(null)).not.toThrow();
  });
});

describe("movePanel", () => {
  const order = ["operations", "buffer", "log"] as const;

  it("moves a panel one place up or down", () => {
    expect(movePanel(order, "log", -1)).toEqual(["operations", "log", "buffer"]);
    expect(movePanel(order, "operations", 1)).toEqual(["buffer", "operations", "log"]);
  });

  it("hands the same order back at either end, and for a panel that isn't there", () => {
    expect(movePanel(order, "operations", -1)).toBe(order);
    expect(movePanel(order, "log", 1)).toBe(order);
    expect(movePanel<string>(order, "wiring", 1)).toBe(order);
  });

  it("leaves the order it was given alone", () => {
    movePanel(order, "buffer", 1);
    expect(order).toEqual(["operations", "buffer", "log"]);
  });
});

describe("cleanPanelOrder", () => {
  const usual = ["operations", "buffer", "log"] as const;

  it("keeps an order of the column's own panels", () => {
    expect(cleanPanelOrder(["log", "operations", "buffer"], usual)).toEqual([
      "log",
      "operations",
      "buffer",
    ]);
  });

  it("drops panels the column doesn't have, and ones named twice", () => {
    expect(cleanPanelOrder(["log", "wiring", "log", "buffer", 7, "operations"], usual)).toEqual([
      "log",
      "buffer",
      "operations",
    ]);
  });

  it("puts a panel the order left out at the bottom", () => {
    // What a build with a new panel makes of an order saved before it.
    expect(cleanPanelOrder(["log", "operations"], usual)).toEqual(["log", "operations", "buffer"]);
  });

  it("reads anything that isn't a list as the usual order", () => {
    for (const stored of [null, undefined, "log", 3, { log: 0 }]) {
      expect(cleanPanelOrder(stored, usual)).toEqual([...usual]);
    }
  });
});

describe("samePanelOrder", () => {
  it("tells one order from another", () => {
    expect(samePanelOrder(["a", "b"], ["a", "b"])).toBe(true);
    expect(samePanelOrder(["a", "b"], ["b", "a"])).toBe(false);
    expect(samePanelOrder(["a", "b"], ["a"])).toBe(false);
  });
});

describe("layoutStore, on the order of the panels", () => {
  it("has no order until one is saved", () => {
    const store = layoutStore(memoryStorage());
    for (const column of Object.keys(PANEL_ORDER) as (keyof typeof PANEL_ORDER)[]) {
      expect(store.loadPanelOrder(column)).toBeNull();
    }
  });

  it("hands back the order it was given, to a store made later, a column at a time", () => {
    const storage = memoryStorage();
    layoutStore(storage).savePanelOrder("programmer.main", ["log", "operations", "buffer"]);
    layoutStore(storage).savePanelOrder("ec.side", ["programmer", "chip", "flashrom"]);
    const later = layoutStore(storage);
    expect(later.loadPanelOrder("programmer.main")).toEqual(["log", "operations", "buffer"]);
    expect(later.loadPanelOrder("ec.side")).toEqual(["programmer", "chip", "flashrom"]);
    expect(later.loadPanelOrder("programmer.side")).toBeNull();
    expect(later.loadPanelOrder("ec.main")).toBeNull();
  });

  it("forgets an order that's set back to the usual one, by name or by `null`", () => {
    const storage = memoryStorage();
    const store = layoutStore(storage);
    store.savePanelOrder("programmer.main", ["log", "operations", "buffer"]);
    store.savePanelOrder("programmer.side", ["chip", "programmer"]);
    store.savePanelOrder("programmer.main", ["operations", "buffer", "log"]);
    expect(store.loadPanelOrder("programmer.main")).toBeNull();
    expect(store.loadPanelOrder("programmer.side")).toEqual(["chip", "programmer"]);
    store.savePanelOrder("programmer.side", null);
    // Nothing left to keep: the key goes with it.
    expect(storage.items.size).toBe(0);
  });

  it("keeps the log's height and the order apart: forgetting one leaves the other", () => {
    const storage = memoryStorage();
    const store = layoutStore(storage);
    store.saveLogHeight(300);
    store.savePanelOrder("programmer.main", ["log", "operations", "buffer"]);
    expect(store.loadLogHeight()).toBe(300);
    expect(store.loadPanelOrder("programmer.main")).toEqual(["log", "operations", "buffer"]);

    store.saveLogHeight(null);
    expect(store.loadLogHeight()).toBeNull();
    expect(store.loadPanelOrder("programmer.main")).toEqual(["log", "operations", "buffer"]);

    store.saveLogHeight(250);
    store.savePanelOrder("programmer.main", null);
    expect(store.loadLogHeight()).toBe(250);
    expect(store.loadPanelOrder("programmer.main")).toBeNull();
  });

  it("makes the best of an order it can't take whole", () => {
    const stored = (panels: unknown) =>
      layoutStore(memoryStorage({ "burnwright.layout": JSON.stringify({ panels }) }));
    // A panel that's gone, and one that's new since.
    expect(
      stored({ "programmer.main": ["log", "strings", "operations"] }).loadPanelOrder(
        "programmer.main",
      ),
    ).toEqual(["log", "operations", "buffer"]);
    // The usual order, the long way round, is still the usual order.
    expect(
      stored({ "programmer.main": ["operations", "buffer", "log"] }).loadPanelOrder(
        "programmer.main",
      ),
    ).toBeNull();
    for (const panels of [null, "log", 3, [], { "programmer.main": "log" }]) {
      expect(stored(panels).loadPanelOrder("programmer.main")).toBeNull();
    }
  });

  it("survives a storage that throws", () => {
    const store = layoutStore({
      getItem: () => {
        throw new Error("no storage");
      },
      setItem: () => {
        throw new Error("no storage");
      },
      removeItem: () => {
        throw new Error("no storage");
      },
    });
    expect(store.loadPanelOrder("ec.main")).toBeNull();
    expect(() => store.savePanelOrder("ec.main", ["log", "wiring", "backup"])).not.toThrow();
  });
});
