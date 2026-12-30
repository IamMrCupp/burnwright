// Settings kept between runs in the webview's localStorage. The Rust side
// holds them for the session only, so the controller hands them back at
// startup.
import { PROGRAMMERS, type AlgorithmUser, type Programmer, type SpiSpeed } from "../engine";
import { SPI_SPEEDS, type ChipRef } from "./state";

/**
 * What the buffer held when burnwright last had it. A file is kept as its
 * path and a fingerprint of the bytes it had then, never the bytes: a
 * 16 MiB image doesn't belong in localStorage, and the file is the user's.
 * A chip read that was never saved can't come back; it's only remembered
 * so the next run can say so.
 */
export type LastBuffer =
  | {
      kind: "file";
      path: string;
      size: number;
      fingerprint: string;
      /** The buffer had edits that weren't in the file. They aren't kept. */
      edited?: boolean;
    }
  | { kind: "unsaved_read"; chip: string };

/** Where the device screen's settings are read from and written to. */
export interface SettingsStore {
  /** The `algorithm.xml` the user chose for `programmer`, if any. */
  loadAlgorithmPath(programmer: AlgorithmUser): string | null;
  /** Remember it; `null` forgets it. */
  saveAlgorithmPath(programmer: AlgorithmUser, path: string | null): void;
  /** Which programmer the user picked when more than one was plugged in, by its USB id. */
  loadProgrammerPick(): string | null;
  saveProgrammerPick(id: string): void;
  /** The chip last selected on `programmer`, if any. */
  loadLastChip(programmer: Programmer): ChipRef | null;
  /** Remember it; `null` forgets it. */
  saveLastChip(programmer: Programmer, chip: ChipRef | null): void;
  /** What the buffer last held, if anything worth mentioning. */
  loadLastBuffer(): LastBuffer | null;
  /** Remember it; `null` forgets it. */
  saveLastBuffer(last: LastBuffer | null): void;
  /** The SPI speed the user chose, if they ever did. */
  loadSpiSpeed(): SpiSpeed | null;
  saveSpiSpeed(speed: SpiSpeed): void;
}

/** The T76's came first, and keeps the key it was stored under then. */
const ALGORITHM_KEYS: Record<AlgorithmUser, string> = {
  t56: "burnwright.algorithmPath.t56",
  t76: "burnwright.algorithmPath",
};
const PICK_KEY = "burnwright.programmerPick";
const CHIPS_KEY = "burnwright.lastChips";
const BUFFER_KEY = "burnwright.lastBuffer";
const SPI_SPEED_KEY = "burnwright.spiSpeed";

function isChipRef(value: unknown): value is ChipRef {
  if (typeof value !== "object" || value === null) return false;
  const chip = value as Partial<ChipRef>;
  return (
    typeof chip.name === "string" &&
    chip.name !== "" &&
    (chip.package === null || typeof chip.package === "string")
  );
}

function isLastBuffer(value: unknown): value is LastBuffer {
  if (typeof value !== "object" || value === null) return false;
  const last = value as Record<string, unknown>;
  if (last.kind === "file") {
    return (
      typeof last.path === "string" &&
      last.path.trim() !== "" &&
      typeof last.size === "number" &&
      Number.isInteger(last.size) &&
      last.size >= 0 &&
      typeof last.fingerprint === "string" &&
      last.fingerprint !== "" &&
      (last.edited === undefined || typeof last.edited === "boolean")
    );
  }
  return last.kind === "unsaved_read" && typeof last.chip === "string" && last.chip !== "";
}

/**
 * A store over `storage` (the browser's `localStorage`). Only the path is
 * kept: the file stays where the user put it. A storage that throws
 * (private mode, a full disk) just means nothing is remembered.
 */
export function settingsStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): SettingsStore {
  const readJson = (key: string): unknown => {
    try {
      const raw = storage.getItem(key);
      return raw === null ? null : (JSON.parse(raw) as unknown);
    } catch {
      return null;
    }
  };
  const write = (key: string, value: unknown): void => {
    try {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(value));
    } catch {
      // Not worth interrupting anyone for.
    }
  };
  /** The remembered chips, by programmer, with anything malformed left out. */
  const chips = (): Partial<Record<Programmer, ChipRef>> => {
    const parsed = readJson(CHIPS_KEY);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Partial<Record<Programmer, ChipRef>> = {};
    for (const { id } of PROGRAMMERS) {
      const chip = (parsed as Record<string, unknown>)[id];
      if (isChipRef(chip)) out[id] = { name: chip.name, package: chip.package };
    }
    return out;
  };
  return {
    loadAlgorithmPath(programmer) {
      try {
        const path = storage.getItem(ALGORITHM_KEYS[programmer]);
        return path && path.trim() !== "" ? path : null;
      } catch {
        return null;
      }
    },
    saveAlgorithmPath(programmer, path) {
      const key = ALGORITHM_KEYS[programmer];
      try {
        if (path === null) storage.removeItem(key);
        else storage.setItem(key, path);
      } catch {
        // Not worth interrupting anyone for.
      }
    },
    loadProgrammerPick() {
      const id = readJson(PICK_KEY);
      return typeof id === "string" && id !== "" ? id : null;
    },
    saveProgrammerPick(id) {
      write(PICK_KEY, id);
    },
    loadLastChip(programmer) {
      return chips()[programmer] ?? null;
    },
    saveLastChip(programmer, chip) {
      const all = chips();
      if (chip === null) delete all[programmer];
      else all[programmer] = { name: chip.name, package: chip.package };
      write(CHIPS_KEY, Object.keys(all).length === 0 ? null : all);
    },
    loadLastBuffer() {
      const parsed = readJson(BUFFER_KEY);
      return isLastBuffer(parsed) ? parsed : null;
    },
    saveLastBuffer(last) {
      write(BUFFER_KEY, last);
    },
    loadSpiSpeed() {
      const saved = readJson(SPI_SPEED_KEY);
      return SPI_SPEEDS.find((speed) => speed === saved) ?? null;
    },
    saveSpiSpeed(speed) {
      write(SPI_SPEED_KEY, speed);
    },
  };
}
