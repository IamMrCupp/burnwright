import { describe, expect, it } from "vitest";
import { settingsStore } from "./settings";

function memoryStorage() {
  const stored = new Map<string, string>();
  return {
    stored,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
}

describe("settingsStore", () => {
  it("remembers the algorithm file's path, and nothing when there is none", () => {
    const storage = memoryStorage();
    const settings = settingsStore(storage);
    expect(settings.loadAlgorithmPath("t76")).toBeNull();
    settings.saveAlgorithmPath("t76", "/home/me/xgecu/algorithm.xml");
    expect(settingsStore(storage).loadAlgorithmPath("t76")).toBe("/home/me/xgecu/algorithm.xml");
    // Only the path is kept.
    expect([...storage.stored.values()]).toEqual(["/home/me/xgecu/algorithm.xml"]);
    settings.saveAlgorithmPath("t76", null);
    expect(settings.loadAlgorithmPath("t76")).toBeNull();
    expect(storage.stored.size).toBe(0);
  });

  it("keeps one algorithm file for the T56 and one for the T76", () => {
    const storage = memoryStorage();
    // What a burnwright from before the T56 had one left behind: the T76's.
    storage.setItem("burnwright.algorithmPath", "/t76.xml");
    const settings = settingsStore(storage);
    expect(settings.loadAlgorithmPath("t76")).toBe("/t76.xml");
    expect(settings.loadAlgorithmPath("t56")).toBeNull();
    settings.saveAlgorithmPath("t56", "/t56.xml");
    settings.saveAlgorithmPath("t76", null);
    expect(settings.loadAlgorithmPath("t56")).toBe("/t56.xml");
    expect(settings.loadAlgorithmPath("t76")).toBeNull();
  });

  it("treats a blank value as no setting", () => {
    const storage = memoryStorage();
    storage.setItem("burnwright.algorithmPath", "  ");
    expect(settingsStore(storage).loadAlgorithmPath("t76")).toBeNull();
  });

  it("carries on when the storage throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const settings = settingsStore(broken);
    expect(settings.loadAlgorithmPath("t76")).toBeNull();
    expect(() => settings.saveAlgorithmPath("t76", "/x")).not.toThrow();
    expect(() => settings.saveAlgorithmPath("t76", null)).not.toThrow();
    expect(settings.loadLastChip("t48")).toBeNull();
    expect(() => settings.saveLastChip("t48", { name: "X", package: null })).not.toThrow();
    expect(settings.loadLastBuffer()).toBeNull();
    expect(() => settings.saveLastBuffer({ kind: "unsaved_read", chip: "X" })).not.toThrow();
  });

  it("remembers a chip per programmer, and forgets one without the others", () => {
    const storage = memoryStorage();
    const settings = settingsStore(storage);
    expect(settings.loadLastChip("t48")).toBeNull();
    settings.saveLastChip("t48", { name: "W25Q128JV@SOIC8", package: "SOIC8" });
    settings.saveLastChip("tl866ii", { name: "AT28C256", package: null });
    const again = settingsStore(storage);
    expect(again.loadLastChip("t48")).toEqual({ name: "W25Q128JV@SOIC8", package: "SOIC8" });
    expect(again.loadLastChip("tl866ii")).toEqual({ name: "AT28C256", package: null });
    expect(again.loadLastChip("t56")).toBeNull();
    again.saveLastChip("t48", null);
    expect(again.loadLastChip("t48")).toBeNull();
    expect(again.loadLastChip("tl866ii")?.name).toBe("AT28C256");
    again.saveLastChip("tl866ii", null);
    expect(storage.stored.has("burnwright.lastChips")).toBe(false);
  });

  it("remembers the SPI speed, and only one minipro has", () => {
    const storage = memoryStorage();
    const settings = settingsStore(storage);
    expect(settings.loadSpiSpeed()).toBeNull();
    settings.saveSpiSpeed("15");
    expect(settingsStore(storage).loadSpiSpeed()).toBe("15");
    storage.setItem("burnwright.spiSpeed", JSON.stringify("8"));
    expect(settings.loadSpiSpeed()).toBeNull();
  });

  it("ignores remembered chips that don't make sense", () => {
    const storage = memoryStorage();
    storage.setItem(
      "burnwright.lastChips",
      JSON.stringify({ t48: { name: "" , package: null }, t56: "W25Q", nope: { name: "X", package: null } }),
    );
    const settings = settingsStore(storage);
    expect(settings.loadLastChip("t48")).toBeNull();
    expect(settings.loadLastChip("t56")).toBeNull();
    storage.setItem("burnwright.lastChips", "{not json");
    expect(settings.loadLastChip("t48")).toBeNull();
  });

  it("remembers what the buffer held: a file's path and fingerprint, never its bytes", () => {
    const storage = memoryStorage();
    const settings = settingsStore(storage);
    const file = { kind: "file", path: "/fw/a.bin", size: 16777216, fingerprint: "00ff00ff00ff00ff" } as const;
    settings.saveLastBuffer(file);
    expect(settingsStore(storage).loadLastBuffer()).toEqual(file);
    settings.saveLastBuffer({ kind: "unsaved_read", chip: "W25Q128JV@SOIC8" });
    expect(settings.loadLastBuffer()).toEqual({ kind: "unsaved_read", chip: "W25Q128JV@SOIC8" });
    settings.saveLastBuffer(null);
    expect(settings.loadLastBuffer()).toBeNull();
    expect(storage.stored.has("burnwright.lastBuffer")).toBe(false);
  });

  it("ignores a remembered buffer that doesn't make sense", () => {
    const storage = memoryStorage();
    const settings = settingsStore(storage);
    for (const bad of [
      { kind: "file", path: " ", size: 4, fingerprint: "ab" },
      { kind: "file", path: "/a.bin", size: -1, fingerprint: "ab" },
      { kind: "file", path: "/a.bin", size: 4 },
      { kind: "unsaved_read", chip: "" },
      { kind: "bytes", data: [1, 2] },
    ]) {
      storage.setItem("burnwright.lastBuffer", JSON.stringify(bad));
      expect(settings.loadLastBuffer(), JSON.stringify(bad)).toBeNull();
    }
  });
});
