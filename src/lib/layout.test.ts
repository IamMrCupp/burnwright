import { describe, expect, it } from "vitest";
import {
  clampLogHeight,
  layoutStore,
  LOG_HEIGHT_DEFAULT,
  LOG_HEIGHT_MAX,
  LOG_HEIGHT_MIN,
  LOG_LINE,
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
