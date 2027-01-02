import { describe, expect, it, vi } from "vitest";
import {
  createFakeEngine,
  FAKE_BACKUPS,
  fakeChip,
  type FakeChip,
  type FakeEngineOptions,
  type FakeSocket,
} from "../../dev/fakeEngine";
import type { DeviceInfo, Diagnosis, FuseStep } from "../engine";
import { DeviceController } from "./controller";
import { confirmCopy } from "./messages";
import { recentStore } from "./recent";
import { settingsStore, type SettingsStore } from "./settings";
import {
  activeProgrammer,
  attachedLabel,
  bufferSizeCheck,
  logText,
  lookupFor,
  NO_OVERRIDES,
  operationAvailability,
  programmerAmongSeveral,
  selectedInfo,
  selectedLookup,
  spiSpeedFor,
  unsavedBuffer,
} from "./state";

// Small chips, so the tests move bytes, not megabytes.
const CHIPS: FakeChip[] = [
  // A parallel EEPROM, so no SPI speed goes with it.
  { info: fakeChip("EEPROM16", 16, { protocol: 7 }) },
  { info: fakeChip("FLASH32@SOIC8", 32), id: "0xEF4016" },
  { info: fakeChip("OTHER32@SOIC8", 32), id: "0xC22016" },
  { info: fakeChip("T56ONLY", 16, { available_on: ["t56"] }) },
  {
    info: fakeChip("NAND@SOP16", 0, {
      memory: { size: 0, unit: "bytes", bytes: null, data_sizes: [64] },
    }),
  },
  {
    info: fakeChip("GAL16V8D", 0, {
      memory: { size: 2194, unit: "bits", bytes: null, data_sizes: [] },
    }),
  },
  { info: fakeChip("AT28C256E", 16), unreadable: true },
  {
    info: {
      ...fakeChip("7400", 0),
      kind: "logic",
      available_on: [],
      memory: null,
    },
  },
];

/** `vi.waitFor`, polling often: the fake answers within a few microtasks. */
const soon = (assertion: () => void) => vi.waitFor(assertion, { interval: 2 });
const bytes = (...values: number[]) => Uint8Array.from(values);
const last = <T>(items: readonly T[]): T | undefined => items[items.length - 1];
const ramp = (length: number, from = 0) =>
  Uint8Array.from({ length }, (_, i) => (from + i) & 0xff);

function socketWith(chip: string, memory: Uint8Array): FakeSocket {
  return { chip, memory };
}

function setup(options: FakeEngineOptions = {}, settings?: SettingsStore) {
  const fake = createFakeEngine({ chips: CHIPS, ...options });
  const dialogs = {
    open: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
    save: vi.fn<(suggested: string) => Promise<string | null>>().mockResolvedValue(null),
    openAlgorithms: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
  };
  const closeWindow = vi.fn<() => void>();
  const controller = new DeviceController({ engine: fake, dialogs, closeWindow, settings });
  const state = () => controller.getState();
  /** Wait for the running operation to end. */
  const idle = () => soon(() => expect(state().running).toBeNull());
  /** Detect, pick `chip` and wait for its details. */
  const ready = async (chip: string) => {
    await controller.detect();
    controller.selectChip({ name: chip, package: null });
    await soon(() => expect(selectedLookup(state())?.status).not.toBe("loading"));
  };
  const commands = () => fake.calls.map((call) => call.command);
  return { fake, dialogs, closeWindow, controller, state, idle, ready, commands };
}

describe("what's inside the buffer", () => {
  const GZIP = [0x1f, 0x8b, 0x08, 0x00];
  /** 64 erased bytes with a gzip header at 16. */
  const image = () => {
    const data = new Uint8Array(64).fill(0xff);
    data.set(GZIP, 16);
    return data;
  };

  async function withFile(options: FakeEngineOptions = {}) {
    const rig = setup({ files: { "/img.bin": image() }, ...options });
    rig.dialogs.open.mockResolvedValue("/img.bin");
    await rig.controller.openFile();
    return rig;
  }

  it("does nothing without a buffer", async () => {
    const { controller, fake, state } = setup();
    await controller.inspect();
    expect(state().inspect).toBeNull();
    expect(fake.calls.some((c) => c.command === "inspectBuffer")).toBe(false);
  });

  it("scans the buffer and keeps the report", async () => {
    const { controller, state } = await withFile();
    const scan = controller.inspect();
    expect(state().inspect).toEqual({ status: "scanning", bytes: 64 });
    await scan;
    expect(state().inspect).toMatchObject({
      status: "done",
      stale: false,
      report: { len: 64, findings: [{ offset: 16, kind: "gzip" }] },
    });
  });

  it("scans the edited bytes, not the ones that were loaded", async () => {
    const { controller, fake, state } = await withFile();
    const seen: Uint8Array[] = [];
    fake.scan = (data) => {
      seen.push(data);
      return {
        len: data.length,
        findings: [],
        entropy: { block: 256, millibits: [] },
        strings: { min_chars: 4, total: 0, cut: false, found: [] },
      };
    };
    const edited = image();
    edited[0] = 0x00;
    controller.editBuffer(edited, true);
    await controller.inspect();
    expect(seen).toEqual([edited]);
    expect(state().inspect).toMatchObject({ status: "done", stale: false });
  });

  it("runs one scan at a time", async () => {
    const { controller, fake, state } = await withFile();
    fake.hold();
    const first = controller.inspect();
    const second = controller.inspect();
    fake.release();
    await Promise.all([first, second]);
    expect(fake.calls.filter((c) => c.command === "inspectBuffer")).toHaveLength(1);
    expect(state().inspect).toMatchObject({ status: "done" });
  });

  it("says a scan that died failed, and doesn't call it an empty report", async () => {
    const { controller, fake, state } = await withFile();
    fake.scan = () => {
      throw {
        kind: "scan_failed",
        message: "the scan stopped without a result: signal: 6 (SIGABRT)",
        device_state: null,
      };
    };
    await controller.inspect();
    expect(state().inspect).toEqual({
      status: "failed",
      message: "the scan stopped without a result: signal: 6 (SIGABRT)",
    });
    // And the next one gets its turn.
    fake.scan = (data) => ({
      len: data.length,
      findings: [],
      entropy: { block: 256, millibits: [] },
      strings: { min_chars: 4, total: 0, cut: false, found: [] },
    });
    await controller.inspect();
    expect(state().inspect).toMatchObject({ status: "done", report: { findings: [] } });
  });

  it("stops a running scan when asked", async () => {
    const { controller, fake, state } = await withFile();
    fake.hold();
    const scan = controller.inspect();
    controller.cancelInspect();
    fake.release();
    await scan;
    expect(state().inspect).toEqual({ status: "cancelled" });
  });

  it("marks the report stale when the buffer was edited while it ran", async () => {
    const { controller, fake, state } = await withFile();
    fake.hold();
    const scan = controller.inspect();
    const edited = image();
    edited[40] = 0x00;
    controller.editBuffer(edited, true);
    fake.release();
    await scan;
    expect(state().inspect).toMatchObject({ status: "done", stale: true });
  });

  it("marks the report stale when the buffer is edited afterwards", async () => {
    const { controller, state } = await withFile();
    await controller.inspect();
    const edited = image();
    edited[40] = 0x00;
    controller.editBuffer(edited, true);
    expect(state().inspect).toMatchObject({ status: "done", stale: true });
  });

  it("stops the scan and drops its report when another file is opened", async () => {
    const { controller, fake, dialogs, state } = await withFile({
      files: { "/img.bin": image(), "/other.bin": bytes(1, 2, 3) },
    });
    fake.hold();
    const scan = controller.inspect();
    dialogs.open.mockResolvedValue("/other.bin");
    const opening = controller.openFile();
    fake.release();
    await Promise.all([scan, opening]);
    expect(state().buffer?.bytes).toEqual(bytes(1, 2, 3));
    // Not "cancelled", and not the old file's report: nothing.
    expect(state().inspect).toBeNull();
  });

  it("puts the report away, and stops a scan that's still running", async () => {
    const { controller, fake, state } = await withFile();
    await controller.inspect();
    controller.closeInspect();
    expect(state().inspect).toBeNull();

    fake.hold();
    const scan = controller.inspect();
    controller.closeInspect();
    fake.release();
    await scan;
    expect(state().inspect).toBeNull();
  });

  it("scans beside a running operation", async () => {
    const { controller, fake, state, ready } = await withFile({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    fake.hold();
    controller.run("blank_check");
    await soon(() => expect(state().running).not.toBeNull());
    const scan = controller.inspect();
    fake.release();
    await scan;
    expect(state().inspect).toMatchObject({ status: "done" });
  });
});

describe("programmer", () => {
  it("finds the programmer and searches its chip list", async () => {
    const { controller, state } = setup();
    expect(state().programmer.status).toBe("unknown");
    await controller.detect();
    expect(state().programmer.status).toBe("found");
    expect(state().programmer.device?.programmer).toBe("T48");
    expect(activeProgrammer(state())).toBe("t48");
  });

  it("asks the OS why when there is no programmer", async () => {
    const diagnosis: Diagnosis = { os: "macos", programmers: [], probe_error: null };
    const { controller, state, commands } = setup({ programmer: null, diagnosis });
    await controller.detect();
    expect(state().programmer.status).toBe("none");
    expect(state().programmer.diagnosis).toEqual(diagnosis);
    expect(state().programmer.diagnosing).toBe(false);
    expect(commands()).toEqual(["detect", "diagnoseProgrammer"]);
  });

  it("still says there's no programmer when the diagnosis call fails", async () => {
    const { controller, state, fake } = setup({ programmer: null });
    fake.diagnoseProgrammer = () => Promise.reject(new Error("ipc down"));
    await controller.detect();
    expect(state().programmer.status).toBe("none");
    expect(state().programmer.diagnosis).toBeNull();
  });

  it("reports a detect that fails for another reason", async () => {
    const { controller, state, fake } = setup();
    fake.detect = () =>
      Promise.reject({
        kind: "minipro_not_found",
        message: "minipro isn't installed",
        device_state: null,
      });
    await controller.detect();
    expect(state().programmer.status).toBe("error");
    expect(state().programmer.error).toBe("minipro isn't installed");
  });

  it("lets the user choose a model while nothing is plugged in", async () => {
    const { controller, state, fake } = setup({ programmer: null });
    await controller.detect();
    expect(activeProgrammer(state())).toBe("t48");
    const searchChips = vi.spyOn(fake, "searchChips");
    controller.chooseProgrammer("t76");
    expect(activeProgrammer(state())).toBe("t76");
    controller.setQuery("flash");
    expect(searchChips).toHaveBeenLastCalledWith("t76", "flash", 30);
  });

  it("goes by the detected programmer, not the one chosen by hand", async () => {
    const { controller, state } = setup();
    controller.chooseProgrammer("tl866a");
    expect(activeProgrammer(state())).toBe("tl866a");
    await controller.detect();
    expect(activeProgrammer(state())).toBe("t48");
  });

  it("keeps the picker on the last detected model after it's unplugged", async () => {
    const { controller, state, fake } = setup({
      programmer: {
        programmer: "T76",
        firmware: "00.1.17",
        chip: null,
        firmware_status: null,
        firmware_expected: null,
        support_warning: null,
      },
    });
    await controller.detect();
    expect(activeProgrammer(state())).toBe("t76");
    fake.programmer = null;
    await controller.detect();
    expect(state().programmer.status).toBe("none");
    expect(activeProgrammer(state())).toBe("t76");
  });

  it("searches again and looks the chip up again when the list changes", async () => {
    const { controller, state, fake } = setup({ programmer: null });
    await controller.detect();
    controller.selectChip({ name: "EEPROM16", package: null });
    controller.setQuery("flash");
    await soon(() => expect(state().chip.search.status).toBe("ready"));
    const searchChips = vi.spyOn(fake, "searchChips");
    const chipInfo = vi.spyOn(fake, "chipInfo");
    controller.chooseProgrammer("tl866a");
    expect(state().chip.search.status).toBe("loading");
    expect(searchChips).toHaveBeenCalledWith("tl866a", "flash", 30);
    expect(chipInfo).toHaveBeenCalledWith("tl866a", "EEPROM16");
    await soon(() => expect(selectedInfo(state())?.name).toBe("EEPROM16"));
  });
});

const T76: DeviceInfo = {
  programmer: "T76",
  firmware: "00.1.17",
  chip: null,
  firmware_status: null,
  firmware_expected: null,
  support_warning: "T76 support is experimental!",
};
describe("more than one programmer", () => {
  const T48_USB = "a466:0a53@1-1";
  const T76_USB = "a466:1a86@1-2";
  const memory = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    };
  };

  it("uses the first until another is picked, and remembers the pick", async () => {
    const storage = memory();
    const first = setup({ alsoPlugged: [T76] }, settingsStore(storage));
    await first.controller.detect();
    expect(first.fake.usb).toBe(T48_USB);
    expect(first.state().programmer.device?.programmer).toBe("T48");
    expect(logText(first.state().log)).toContain(
      "2 programmers plugged in: T48, T76. Using the T48.",
    );
    await first.controller.pickProgrammer(T76_USB);
    expect(first.fake.usb).toBe(T76_USB);
    expect(first.state().programmer.device?.programmer).toBe("T76");
    expect(programmerAmongSeveral(first.state())).toBe("T76");

    const next = setup({ alsoPlugged: [T76] }, settingsStore(storage));
    await next.controller.detect();
    expect(next.state().programmer.device?.programmer).toBe("T76");
  });

  it("remembers a chip carried over to the other programmer", async () => {
    const storage = memory();
    const first = setup({ alsoPlugged: [T76] }, settingsStore(storage));
    await first.ready("FLASH32@SOIC8");
    await first.controller.pickProgrammer(T76_USB);
    await soon(() =>
      expect(settingsStore(storage).loadLastChip("t76")?.name).toBe("FLASH32@SOIC8"),
    );
    expect(first.state().chip.recent.map((r) => r.programmer)).toEqual(["t76", "t48"]);

    const next = setup({ alsoPlugged: [T76] }, settingsStore(storage));
    await next.controller.detect();
    expect(next.state().programmer.device?.programmer).toBe("T76");
    expect(next.state().chip.selected?.name).toBe("FLASH32@SOIC8");

    // Cleared, it's gone from both: it was one choice.
    first.controller.clearChip();
    expect(settingsStore(storage).loadLastChip("t76")).toBeNull();
    expect(settingsStore(storage).loadLastChip("t48")).toBeNull();
  });

  it("doesn't remember a carried-over chip the other programmer hasn't got", async () => {
    const storage = memory();
    settingsStore(storage).saveLastChip("t76", { name: "EEPROM16", package: null });
    const { controller, fake, state, ready } = setup({ alsoPlugged: [T76] }, settingsStore(storage));
    await ready("FLASH32@SOIC8");
    vi.spyOn(fake, "chipInfo").mockRejectedValue({ kind: "unknown_chip", message: "unknown chip" });
    await controller.pickProgrammer(T76_USB);
    await soon(() => expect(selectedLookup(state())?.status).toBe("error"));
    expect(settingsStore(storage).loadLastChip("t76")?.name).toBe("EEPROM16");
    expect(settingsStore(storage).loadLastChip("t48")?.name).toBe("FLASH32@SOIC8");
    expect(state().chip.recent.map((r) => r.programmer)).toEqual(["t48"]);
  });

  it("doesn't remember a carried-over chip that was cleared before the lookup answered", async () => {
    const storage = memory();
    const { controller, fake, ready } = setup({ alsoPlugged: [T76] }, settingsStore(storage));
    await ready("FLASH32@SOIC8");
    const original = fake.chipInfo.bind(fake);
    let answer = () => {};
    fake.chipInfo = (programmer, name) =>
      new Promise((resolve, reject) => {
        answer = () => void original(programmer, name).then(resolve, reject);
      });
    await controller.pickProgrammer(T76_USB);
    controller.clearChip();
    answer();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settingsStore(storage).loadLastChip("t76")).toBeNull();
    expect(settingsStore(storage).loadLastChip("t48")).toBeNull();
  });

  it("goes back to the one that's there when the picked one is gone", async () => {
    const { controller, fake, state } = setup({ alsoPlugged: [T76] });
    await controller.detect();
    await controller.pickProgrammer(T76_USB);
    const both = fake.bus;
    fake.bus = both.slice(0, 1);
    await controller.detect();
    expect(state().programmer.device?.programmer).toBe("T48");
    expect(programmerAmongSeveral(state())).toBeNull();
    // Plugged back in, it's the pick again.
    fake.bus = both;
    await controller.detect();
    expect(state().programmer.device?.programmer).toBe("T76");
  });

  it("won't switch while an operation runs, or to one that isn't listed", async () => {
    const { controller, fake, state, ready, idle } = setup({
      alsoPlugged: [T76],
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    await controller.pickProgrammer("a466:1a86@9-9");
    expect(fake.usb).toBe(T48_USB);
    fake.hold();
    controller.run("blank_check");
    await controller.pickProgrammer(T76_USB);
    expect(fake.usb).toBe(T48_USB);
    fake.release();
    await idle();
    expect(state().programmer.device?.programmer).toBe("T48");
  });

  it("leaves the choice to minipro when nothing can be listed", async () => {
    const { controller, fake, state } = setup();
    fake.listProgrammers = () => Promise.reject(new Error("not this minipro"));
    await controller.detect();
    expect(fake.usb).toBeNull();
    expect(state().programmer.device?.programmer).toBe("T48");
    expect(programmerAmongSeveral(state())).toBeNull();
  });

  it("tells two of the same model apart by port", () => {
    const twin = (port: string) => ({ id: `x@${port}`, port, model: "T48", models: "" });
    const all = [twin("1-1"), twin("1-2"), { ...twin("1-3"), model: null, models: "T76" }];
    expect(all.map((p) => attachedLabel(p, all))).toEqual([
      "T48 (USB port 1-1)",
      "T48 (USB port 1-2)",
      "T76",
    ]);
  });
});

const DEFAULT_ALGORITHMS = "/usr/local/share/minipro/algorithm.xml";
const MY_ALGORITHMS = "/home/me/xgecu/algorithm.xml";

/** A localStorage stand-in. */
function memoryStorage() {
  const stored = new Map<string, string>();
  return {
    stored,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
}

describe("a 24-series EEPROM", () => {
  const I2C = "24LC256";
  const on = async (programmer: DeviceInfo | undefined, memory: Uint8Array) => {
    const rig = setup({
      ...(programmer && { programmer }),
      chips: [{ info: fakeChip(I2C, 16, { protocol: 1 }) }],
      socket: socketWith(I2C, memory),
      algorithmFiles: [MY_ALGORITHMS],
      algorithmFile: MY_ALGORITHMS,
    });
    await rig.ready(I2C);
    rig.controller.run("read");
    await rig.idle();
    return rig;
  };
  const BLANK = new Uint8Array(16).fill(0xff);

  it("is never called a good read on a T76 when it comes back blank", async () => {
    const { state } = await on(T76, BLANK);
    expect(state().outcome).toMatchObject({
      tone: "warning",
      title: `Don't trust this read of ${I2C}`,
    });
    for (const op of ["write", "erase", "verify", "blank_check"] as const) {
      const { enabled, reason } = operationAvailability(state(), op);
      expect(enabled).toBe(false);
      expect(reason).toContain("reads 24-series EEPROMs as blank on a T76");
    }
    expect(operationAvailability(state(), "check").enabled).toBe(true);
  });

  it("gets an ordinary read on a T76 if bytes do come back", async () => {
    const { state } = await on(T76, ramp(16));
    expect(state().outcome).toMatchObject({ tone: "ok", title: `Read ${I2C}` });
  });

  it("is like any other chip on a T48", async () => {
    const { state } = await on(undefined, BLANK);
    expect(state().outcome?.tone).toBe("ok");
    expect(operationAvailability(state(), "erase").enabled).toBe(true);
  });
});

describe("algorithm file", () => {
  const t76 = (options: FakeEngineOptions = {}) => ({
    programmer: T76,
    socket: socketWith("FLASH32@SOIC8", ramp(32)),
    algorithmFiles: [MY_ALGORITHMS],
    ...options,
  });

  it("looks for a T76's algorithm file at detect, and for no other programmer's", async () => {
    const { controller, state, commands } = setup(t76());
    expect(state().algorithms.t76).toBeNull();
    await controller.detect();
    expect(commands()).toEqual(["detect", "algorithmFile"]);
    expect(state().algorithms.t76).toEqual({
      configured: null,
      found: null,
      default_path: DEFAULT_ALGORITHMS,
    });

    const t48 = setup();
    await t48.controller.detect();
    expect(t48.commands()).toEqual(["detect"]);
    expect(t48.state().algorithms.t76).toBeNull();
  });

  it("never asks a T76 for a pin check: its minipro fails every pin", async () => {
    const { controller, state, ready, idle, fake } = setup(
      t76({ algorithmFile: MY_ALGORITHMS }),
    );
    await ready("FLASH32@SOIC8");
    controller.run("check");
    await idle();
    expect(last(fake.calls)).toMatchObject({ command: "checkChip", pinCheck: false });
    expect(state().outcome?.title).toBe("Chip check passed");
  });

  it("says in plain words why a T76 operation failed without the file", async () => {
    const { controller, state, ready, idle } = setup(t76());
    await ready("FLASH32@SOIC8");
    controller.run("check");
    await idle();
    expect(state().outcome).toEqual({
      op: "check",
      chip: "FLASH32@SOIC8",
      tone: "error",
      title: "No algorithm file for the T76",
      details: [
        `minipro can't open the algorithm file: ${DEFAULT_ALGORITHMS}: No such file or directory.`,
        "The T76 needs XGecu's algorithm.xml, a file from the Xgpro package, before it can work on a chip. burnwright doesn't ship or download it.",
        "minipro stopped before any read or write: nothing on the chip changed.",
        'Pick your own copy with "Choose file…" under Algorithm file in the Programmer panel, or put it at the path above.',
      ],
      retry: null,
    });
    // minipro's own lines are in the log, and so is the explanation.
    const log = logText(state().log);
    expect(log).toContain(`${DEFAULT_ALGORITHMS}: No such file or directory`);
    expect(log).toContain("An error occurred while sending bitstream.");
    expect(log).toContain("No algorithm file for the T76: minipro can't open");
  });

  it("fails every operation the same way, and changes nothing on the chip", async () => {
    const { controller, state, fake, ready, idle, dialogs } = setup(
      t76({ files: { "/image.bin": ramp(32, 100) } }),
    );
    await ready("FLASH32@SOIC8");
    const before = Array.from(fake.socket?.memory ?? []);
    for (const op of ["read", "blank_check"] as const) {
      controller.run(op);
      await idle();
      expect(state().outcome?.title, op).toBe("No algorithm file for the T76");
    }
    expect(state().buffer).toBeNull();
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    for (const op of ["verify", "erase", "write"] as const) {
      controller.run(op);
      if (state().confirm) controller.confirm();
      await idle();
      expect(state().outcome?.title, op).toBe("No algorithm file for the T76");
      expect(state().outcome?.retry, op).toBeNull();
    }
    expect(Array.from(fake.socket?.memory ?? [])).toEqual(before);
  });

  it("passes the file the user chooses, and the operation then runs", async () => {
    const storage = memoryStorage();
    const { controller, state, fake, dialogs, ready, idle } = setup(
      t76(),
      settingsStore(storage),
    );
    await ready("FLASH32@SOIC8");
    dialogs.openAlgorithms.mockResolvedValue(MY_ALGORITHMS);
    await controller.chooseAlgorithmFile();
    expect(fake.algorithmPaths.t76).toBe(MY_ALGORITHMS);
    expect(state().algorithms.t76).toEqual({
      configured: MY_ALGORITHMS,
      found: MY_ALGORITHMS,
      default_path: DEFAULT_ALGORITHMS,
    });
    expect(storage.stored.get("burnwright.algorithmPath")).toBe(MY_ALGORITHMS);
    expect(logText(state().log)).toContain(`Algorithm file set to ${MY_ALGORITHMS}.`);

    controller.run("check");
    await idle();
    expect(state().outcome?.title).toBe("Chip check passed");
  });

  it("leaves things alone when the file panel is dismissed", async () => {
    const { controller, state, fake, commands } = setup(t76());
    await controller.detect();
    await controller.chooseAlgorithmFile();
    expect(fake.algorithmPaths.t76).toBeNull();
    expect(commands()).not.toContain("setAlgorithmPath");
    expect(state().algorithms.t76?.configured).toBeNull();
  });

  it("hands the remembered file back to the engine before the first detect", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveAlgorithmPath("t76", MY_ALGORITHMS);
    const { controller, state, fake, commands } = setup(t76(), settingsStore(storage));
    await controller.detect();
    expect(commands()).toEqual(["setAlgorithmPath", "detect", "algorithmFile"]);
    expect(fake.algorithmPaths.t76).toBe(MY_ALGORITHMS);
    expect(state().algorithms.t76?.found).toBe(MY_ALGORITHMS);
  });

  it("names a chosen file that has gone missing", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveAlgorithmPath("t76", "/gone/algorithm.xml");
    const { controller, state, ready, idle } = setup(t76(), settingsStore(storage));
    await ready("FLASH32@SOIC8");
    expect(state().algorithms.t76).toEqual({
      configured: "/gone/algorithm.xml",
      found: null,
      default_path: DEFAULT_ALGORITHMS,
    });
    controller.run("check");
    await idle();
    expect(state().outcome?.details[0]).toBe(
      "minipro can't open the algorithm file: /gone/algorithm.xml: No such file or directory.",
    );
  });

  it("keeps operations and the other file panels out while the file is being chosen", async () => {
    const { controller, state, fake, dialogs, ready, commands } = setup(t76());
    await ready("FLASH32@SOIC8");
    let pick: (path: string | null) => void = () => {};
    dialogs.openAlgorithms.mockReturnValue(
      new Promise<string | null>((resolve) => {
        pick = resolve;
      }),
    );

    const choosing = controller.chooseAlgorithmFile();
    expect(state().fileBusy).toBe("choosing_algorithms");
    expect(operationAvailability(state(), "check")).toEqual({
      enabled: false,
      reason: "The algorithm file is being chosen.",
    });
    // No operation starts under the panel...
    controller.run("check");
    expect(state().running).toBeNull();
    // ...no second panel opens over it, of either kind...
    await controller.openFile();
    expect(dialogs.open).not.toHaveBeenCalled();
    await controller.chooseAlgorithmFile();
    expect(dialogs.openAlgorithms).toHaveBeenCalledTimes(1);
    // ...and the choice can't be cleared from under it.
    await controller.clearAlgorithmFile();
    expect(commands()).not.toContain("setAlgorithmPath");

    pick(MY_ALGORITHMS);
    await choosing;
    expect(state().fileBusy).toBeNull();
    expect(fake.algorithmPaths.t76).toBe(MY_ALGORITHMS);
    expect(operationAvailability(state(), "check").enabled).toBe(true);
  });

  it("lets go of the screen when the panel is dismissed or can't be shown", async () => {
    const { controller, state, dialogs, ready } = setup(t76());
    await ready("FLASH32@SOIC8");
    await controller.chooseAlgorithmFile();
    expect(state().fileBusy).toBeNull();

    dialogs.openAlgorithms.mockRejectedValue(new Error("no dialog here"));
    await controller.chooseAlgorithmFile();
    expect(state().fileBusy).toBeNull();
    expect(logText(state().log)).toContain("Couldn't show the open dialog: no dialog here");
  });

  it("won't choose a file while another file is being opened or saved", async () => {
    const { controller, state, dialogs, ready } = setup(
      t76({ files: { "/a.bin": ramp(32) } }),
    );
    await ready("FLASH32@SOIC8");
    let pick: (path: string | null) => void = () => {};
    dialogs.open.mockReturnValue(
      new Promise<string | null>((resolve) => {
        pick = resolve;
      }),
    );
    const opening = controller.openFile();
    expect(state().fileBusy).toBe("opening");
    await controller.chooseAlgorithmFile();
    expect(dialogs.openAlgorithms).not.toHaveBeenCalled();
    pick(null);
    await opening;
  });

  it("says so when the remembered file can't be handed back, and tries again at the next detect", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveAlgorithmPath("t76", MY_ALGORITHMS);
    const fake = createFakeEngine({ chips: CHIPS, ...t76() });
    const real = fake.setAlgorithmPath;
    let failures = 2;
    fake.setAlgorithmPath = (programmer, path) =>
      failures-- > 0 ? Promise.reject(new Error("the engine isn't answering")) : real(programmer, path);
    const dialogs = {
      open: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
      save: vi.fn<(suggested: string) => Promise<string | null>>().mockResolvedValue(null),
      openAlgorithms: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
    };
    const controller = new DeviceController({
      engine: fake,
      dialogs,
      settings: settingsStore(storage),
    });
    const state = () => controller.getState();
    const said =
      `burnwright couldn't apply the T76's algorithm file remembered from last time (${MY_ALGORITHMS}): the engine isn't answering. Until it's chosen again, minipro looks for algorithm.xml in its own places.`;

    // Startup: the engine didn't take it, and that's on screen and in the log.
    await soon(() => expect(state().algorithmsRestoreError.t76).toBe(said));
    expect(fake.algorithmPaths.t76).toBeNull();
    expect(logText(state().log)).toContain(said);
    // The choice is still remembered.
    expect(storage.stored.get("burnwright.algorithmPath")).toBe(MY_ALGORITHMS);

    // A detect asks again. Still failing: the panel keeps saying it, the
    // log doesn't repeat itself.
    await controller.detect();
    expect(state().algorithmsRestoreError.t76).toBe(said);
    expect(logText(state().log).split(said)).toHaveLength(2);

    // The next detect gets through.
    await controller.detect();
    expect(state().algorithmsRestoreError.t76).toBeNull();
    expect(fake.algorithmPaths.t76).toBe(MY_ALGORITHMS);
    expect(state().algorithms.t76?.found).toBe(MY_ALGORITHMS);
  });

  it("drops a failed restore once a file is chosen by hand", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveAlgorithmPath("t76", "/old/algorithm.xml");
    const fake = createFakeEngine({ chips: CHIPS, ...t76() });
    const real = fake.setAlgorithmPath;
    let failures = 2;
    fake.setAlgorithmPath = (programmer, path) =>
      failures-- > 0 ? Promise.reject(new Error("ipc down")) : real(programmer, path);
    const dialogs = {
      open: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
      save: vi.fn<(suggested: string) => Promise<string | null>>().mockResolvedValue(null),
      openAlgorithms: vi.fn<() => Promise<string | null>>().mockResolvedValue(MY_ALGORITHMS),
    };
    const controller = new DeviceController({
      engine: fake,
      dialogs,
      settings: settingsStore(storage),
    });
    const state = () => controller.getState();
    await controller.detect();
    expect(state().algorithmsRestoreError.t76).not.toBeNull();

    await controller.chooseAlgorithmFile();
    expect(state().algorithmsRestoreError.t76).toBeNull();
    expect(fake.algorithmPaths.t76).toBe(MY_ALGORITHMS);
    // The old path isn't tried again behind the user's back.
    await controller.detect();
    expect(fake.algorithmPaths.t76).toBe(MY_ALGORITHMS);
    expect(storage.stored.get("burnwright.algorithmPath")).toBe(MY_ALGORITHMS);
  });

  it("keeps the T56's file and the T76's apart", async () => {
    const T56_FILE = "/home/me/xgecu/t56.xml";
    const T76_FILE = "/home/me/xgecu/t76.xml";
    const storage = memoryStorage();
    const both = t76({ algorithmFiles: [T56_FILE, T76_FILE] });
    const { controller, state, fake, dialogs, ready, idle } = setup(both, settingsStore(storage));
    const T76 = fake.programmer!;
    const T56 = { ...T76, programmer: "T56" };

    await ready("FLASH32@SOIC8");
    dialogs.openAlgorithms.mockResolvedValue(T76_FILE);
    await controller.chooseAlgorithmFile();
    expect(dialogs.openAlgorithms).toHaveBeenLastCalledWith("t76");

    // A T56 in its place has no file, whatever the T76 was given.
    fake.programmer = T56;
    await ready("FLASH32@SOIC8");
    expect(state().algorithms.t56?.configured).toBeNull();
    controller.run("check");
    await idle();
    expect(state().outcome?.title).toBe("No algorithm file for the T56");

    dialogs.openAlgorithms.mockResolvedValue(T56_FILE);
    await controller.chooseAlgorithmFile();
    expect(dialogs.openAlgorithms).toHaveBeenLastCalledWith("t56");
    expect(logText(state().log)).toContain("T56 operations pass it to minipro.");
    controller.run("check");
    await idle();
    expect(state().outcome?.title).toBe("Chip check passed");
    expect(fake.algorithmPaths).toEqual({ t56: T56_FILE, t76: T76_FILE });

    // The next run hands both back.
    const next = setup(both, settingsStore(storage));
    await next.controller.detect();
    expect(next.fake.algorithmPaths).toEqual({ t56: T56_FILE, t76: T76_FILE });

    // Clearing one leaves the other.
    await controller.clearAlgorithmFile();
    expect(fake.algorithmPaths).toEqual({ t56: null, t76: T76_FILE });
    expect(settingsStore(storage).loadAlgorithmPath("t56")).toBeNull();
    expect(settingsStore(storage).loadAlgorithmPath("t76")).toBe(T76_FILE);
  });

  it("has nothing to choose for a programmer that carries its own", async () => {
    const { controller, dialogs, commands } = setup();
    await controller.detect();
    await controller.chooseAlgorithmFile();
    await controller.clearAlgorithmFile();
    expect(dialogs.openAlgorithms).not.toHaveBeenCalled();
    expect(commands()).toEqual(["detect"]);
  });

  it("clears the choice and forgets it", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveAlgorithmPath("t76", MY_ALGORITHMS);
    const { controller, state, fake } = setup(t76(), settingsStore(storage));
    await controller.detect();
    await controller.clearAlgorithmFile();
    expect(fake.algorithmPaths.t76).toBeNull();
    expect(storage.stored.has("burnwright.algorithmPath")).toBe(false);
    expect(state().algorithms.t76).toEqual({
      configured: null,
      found: null,
      default_path: DEFAULT_ALGORITHMS,
    });
    expect(logText(state().log)).toContain("Algorithm file choice for the T76 cleared.");
  });

  it("doesn't change the file while an operation runs", async () => {
    const { controller, fake, dialogs, ready, idle } = setup(
      t76({ algorithmFile: DEFAULT_ALGORITHMS }),
    );
    await ready("FLASH32@SOIC8");
    fake.hold();
    controller.run("read");
    dialogs.openAlgorithms.mockResolvedValue(MY_ALGORITHMS);
    await controller.chooseAlgorithmFile();
    await controller.clearAlgorithmFile();
    expect(dialogs.openAlgorithms).not.toHaveBeenCalled();
    expect(fake.algorithmPaths.t76).toBeNull();
    fake.release();
    await idle();
  });

  it("says when the file opened and has nothing for the chip", async () => {
    const { controller, state, fake, ready, idle } = setup(
      t76({ algorithmFile: DEFAULT_ALGORITHMS }),
    );
    await ready("FLASH32@SOIC8");
    fake.failNext({
      kind: "unusable_algorithms",
      message: "minipro can't use the algorithm file: No algorithm SPI25F11 was found.",
      device_state: null,
    });
    controller.run("read");
    await idle();
    expect(state().outcome).toEqual({
      op: "read",
      chip: "FLASH32@SOIC8",
      tone: "error",
      title: "minipro can't use the algorithm file",
      details: [
        "minipro can't use the algorithm file: No algorithm SPI25F11 was found.",
        "The file opened, but minipro couldn't get what FLASH32@SOIC8 needs from it. It may come from a different Xgpro version than this T76's firmware goes with, be made for another programmer, be damaged, or not be an algorithm.xml at all.",
        "minipro stopped before any read or write: nothing on the chip changed.",
        'Pick another file with "Choose file…" under Algorithm file in the Programmer panel.',
      ],
      retry: null,
    });
  });

  it("points a T56 at the same control as a T76", async () => {
    const { controller, state, fake, ready, idle } = setup({
      programmer: { ...T76, programmer: "T56", support_warning: null },
      socket: socketWith("FLASH32@SOIC8", ramp(32)),
    });
    await ready("FLASH32@SOIC8");
    fake.failNext({
      kind: "missing_algorithms",
      message: `minipro can't open the algorithm file: ${DEFAULT_ALGORITHMS}: No such file or directory`,
      device_state: null,
    });
    controller.run("read");
    await idle();
    expect(state().outcome?.title).toBe("No algorithm file for the T56");
    expect(last(state().outcome?.details ?? [])).toBe(
      'Pick your own copy with "Choose file…" under Algorithm file in the Programmer panel, or put it at the path above.',
    );
  });
});

describe("chip picker", () => {
  it("searches as the user types and fills in each result's size", async () => {
    const { controller, state } = setup();
    controller.setQuery("32");
    expect(state().chip.search.status).toBe("loading");
    await soon(() => expect(state().chip.search.status).toBe("ready"));
    expect(state().chip.search.results.map((c) => c.name)).toEqual([
      "FLASH32@SOIC8",
      "OTHER32@SOIC8",
    ]);
    expect(state().chip.search.total).toBe(2);
    await soon(() =>
      expect(lookupFor(state(), "OTHER32@SOIC8")?.status).toBe("ready"),
    );
    expect(lookupFor(state(), "FLASH32@SOIC8")).toMatchObject({
      status: "ready",
      info: { memory: { bytes: 32 } },
    });
  });

  it("doesn't look a chip up twice", async () => {
    const { controller, state, fake } = setup();
    controller.setQuery("flash");
    await soon(() =>
      expect(lookupFor(state(), "FLASH32@SOIC8")?.status).toBe("ready"),
    );
    controller.setQuery("flash3");
    await soon(() => expect(state().chip.search.query).toBe("flash3"));
    await Promise.resolve();
    expect(fake.calls.filter((c) => c.command === "chipInfo")).toHaveLength(1);
  });

  it("drops the answer to a query that has changed since", async () => {
    const { controller, state, fake } = setup();
    let answerFirst: (value: { total: number; chips: [] }) => void = () => {};
    const real = fake.searchChips;
    fake.searchChips = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerFirst = resolve;
          }),
      )
      .mockImplementation(real);
    controller.setQuery("fla");
    controller.setQuery("eeprom");
    await soon(() => expect(state().chip.search.status).toBe("ready"));
    answerFirst({ total: 0, chips: [] });
    await Promise.resolve();
    expect(state().chip.search.results.map((c) => c.name)).toEqual(["EEPROM16"]);
  });

  it("clears the results when the box is emptied", async () => {
    const { controller, state } = setup();
    controller.setQuery("flash");
    await soon(() => expect(state().chip.search.status).toBe("ready"));
    controller.setQuery("  ");
    expect(state().chip.search).toMatchObject({ status: "idle", results: [] });
  });

  it("reports a search that fails", async () => {
    const { controller, state, fake } = setup();
    fake.searchChips = () =>
      Promise.reject({
        kind: "missing_database",
        message: "minipro can't read its chip database: /x/infoic.xml: No such file",
        device_state: null,
      });
    controller.setQuery("flash");
    await soon(() => expect(state().chip.search.status).toBe("error"));
    expect(state().chip.search.error).toContain("/x/infoic.xml");
  });

  it("selects a chip, loads its details and remembers it", async () => {
    const { controller, state } = setup();
    controller.setQuery("flash");
    controller.selectChip({ name: "FLASH32@SOIC8", package: "SOIC8" });
    expect(state().chip.selected).toEqual({ name: "FLASH32@SOIC8", package: "SOIC8" });
    expect(state().chip.query).toBe("");
    expect(selectedLookup(state())).toEqual({ status: "loading" });
    await soon(() => expect(selectedInfo(state())?.name).toBe("FLASH32@SOIC8"));
    expect(state().chip.recent).toEqual([
      { name: "FLASH32@SOIC8", package: "SOIC8", programmer: "t48" },
    ]);
  });

  it("keeps recent chips newest first, once each, across runs", () => {
    const stored = new Map<string, string>();
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    };
    const first = new DeviceController({
      engine: createFakeEngine({ chips: CHIPS }),
      dialogs: { open: async () => null, save: async () => null, openAlgorithms: async () => null },
      recent: recentStore(storage),
    });
    first.selectChip({ name: "EEPROM16", package: null });
    first.selectChip({ name: "FLASH32@SOIC8", package: "SOIC8" });
    first.selectChip({ name: "EEPROM16", package: null });
    const second = new DeviceController({
      engine: createFakeEngine({ chips: CHIPS }),
      dialogs: { open: async () => null, save: async () => null, openAlgorithms: async () => null },
      recent: recentStore(storage),
    });
    expect(second.getState().chip.recent.map((c) => c.name)).toEqual([
      "EEPROM16",
      "FLASH32@SOIC8",
    ]);
  });

  it("shows minipro's message for an entry it can't read", async () => {
    const { ready, state } = setup();
    await ready("AT28C256E");
    expect(selectedLookup(state())).toEqual({
      status: "error",
      kind: "minipro",
      message:
        "minipro can't read its database entry for AT28C256E: An error occurred while parsing XML database.",
    });
    expect(operationAvailability(state(), "read")).toEqual({
      enabled: false,
      reason: "burnwright has no details for AT28C256E, so it can't work on it.",
    });
  });

  it("turns the memory operations off for a logic IC, and says why", async () => {
    const { ready, state, controller, commands } = setup({
      socket: socketWith("7400", bytes()),
    });
    await ready("7400");
    for (const op of ["read", "verify", "blank_check", "erase", "write", "check"] as const) {
      const availability = operationAvailability(state(), op);
      expect(availability.enabled).toBe(false);
      expect(availability.reason).toMatch(/7400 is a logic IC/);
      controller.run(op);
    }
    expect(state().running).toBeNull();
    expect(state().confirm).toBeNull();
    expect(commands()).not.toContain("read");
  });

  it("tests a logic IC, and names the pins that got it wrong", async () => {
    const good = setup({ socket: socketWith("7400", bytes()) });
    await good.ready("7400");
    good.controller.run("test");
    await good.idle();
    expect(good.state().outcome).toMatchObject({ op: "test", tone: "ok", title: "7400 passed" });
    expect(good.state().logicTest?.vectors).toHaveLength(4);
    // It's of the chip that was selected.
    await good.ready("EEPROM16");
    expect(good.state().logicTest).toBeNull();
    expect(operationAvailability(good.state(), "test").enabled).toBe(false);

    const bad = setup({ socket: { chip: "7400", memory: bytes(), deadPins: [3, 6] } });
    await bad.ready("7400");
    bad.controller.run("test");
    await bad.idle();
    expect(bad.state().outcome).toMatchObject({ tone: "error", title: "7400 failed" });
    expect(bad.state().outcome?.details).toEqual(["Pins 3 and 6 got it wrong, in 4 of 4 steps."]);
  });

  it("asks about the socket when every output is wrong, or the test didn't run", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: { chip: "7400", memory: bytes(), deadPins: [3, 6, 8, 11] },
    });
    await ready("7400");
    controller.run("test");
    await idle();
    expect(state().outcome?.details.join(" ")).toContain("check there's a chip in the socket");
    fake.failNext({ kind: "minipro", message: "Overcurrent protection!", device_state: null });
    controller.run("test");
    await idle();
    expect(state().outcome).toMatchObject({ tone: "error", title: "Test failed" });
    expect(state().logicTest).toBeNull();
  });
});

describe("buffer", () => {
  it("opens a file into the buffer", async () => {
    const { controller, state, dialogs } = setup({
      files: { "/tmp/image.bin": ramp(16) },
    });
    dialogs.open.mockResolvedValue("/tmp/image.bin");
    await controller.openFile();
    expect(state().buffer).toMatchObject({
      bytes: ramp(16),
      edited: false,
      source: { kind: "file", path: "/tmp/image.bin" },
      path: "/tmp/image.bin",
    });
    expect(unsavedBuffer(state().buffer)).toBeNull();
  });

  it("leaves the buffer alone when the open dialog is dismissed", async () => {
    const { controller, state, commands } = setup();
    await controller.openFile();
    expect(state().buffer).toBeNull();
    expect(commands()).not.toContain("loadImage");
  });

  it("says why a file wouldn't open, and keeps the buffer", async () => {
    const { controller, state, dialogs } = setup({ files: { "/a.bin": ramp(4) } });
    dialogs.open.mockResolvedValueOnce("/a.bin").mockResolvedValueOnce("/nope/b.hex");
    await controller.openFile();
    await controller.openFile();
    expect(state().fileError).toBe(
      "Couldn't open b.hex: /nope/b.hex: No such file or directory (os error 2)",
    );
    expect(state().buffer?.bytes).toEqual(ramp(4));
  });

  it("saves to the open file, and asks where for a read", async () => {
    const { controller, state, dialogs, fake, ready, idle } = setup({
      files: { "/a.bin": ramp(4) },
      socket: socketWith("EEPROM16", ramp(16, 0x40)),
    });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    controller.editBuffer(bytes(9, 1, 2, 3), true);
    expect(unsavedBuffer(state().buffer)).toBe("edits");
    await controller.save();
    expect(dialogs.save).not.toHaveBeenCalled();
    expect(fake.saved["/a.bin"]).toEqual(bytes(9, 1, 2, 3));
    expect(unsavedBuffer(state().buffer)).toBeNull();

    await ready("EEPROM16");
    controller.run("read");
    await idle();
    dialogs.save.mockResolvedValue("/out/dump.bin");
    await controller.save();
    expect(dialogs.save).toHaveBeenCalledWith("EEPROM16.bin");
    expect(fake.saved["/out/dump.bin"]).toEqual(ramp(16, 0x40));
    expect(state().buffer?.path).toBe("/out/dump.bin");
  });

  it("saves under a new name with Save as", async () => {
    const { controller, state, dialogs, fake } = setup({ files: { "/a.bin": ramp(4) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    dialogs.save.mockResolvedValue("/b.hex");
    await controller.saveAs();
    expect(dialogs.save).toHaveBeenCalledWith("/a.bin");
    expect(fake.saved["/b.hex"]).toEqual(ramp(4));
    expect(state().buffer?.path).toBe("/b.hex");
  });

  it("saves part of the buffer as a file of its own, raw, next to the buffer's file", async () => {
    const { controller, state, dialogs, fake } = setup({ files: { "/dumps/router.bin": ramp(64) } });
    dialogs.open.mockResolvedValue("/dumps/router.bin");
    await controller.openFile();
    dialogs.save.mockResolvedValue("/dumps/kernel.gz");
    await controller.saveRegion(16, 8, "gzip");
    expect(dialogs.save).toHaveBeenCalledExactlyOnceWith("/dumps/router-0x10-gzip.bin", "region");
    expect(fake.saved["/dumps/kernel.gz"]).toEqual(ramp(8, 16));
    expect(last(fake.calls)).toEqual({ command: "saveImage", path: "/dumps/kernel.gz", format: "bin" });
    expect(last(state().log)).toMatchObject({
      kind: "note",
      text: "Saved 8 bytes from 0x00000010 (gzip) to /dumps/kernel.gz.",
    });
    // The buffer is still router.bin, and still saved.
    expect(state().buffer?.path).toBe("/dumps/router.bin");
    expect(unsavedBuffer(state().buffer)).toBeNull();
    expect(state().fileBusy).toBeNull();
  });

  it("names a region after the chip when the buffer has no file", async () => {
    const { controller, dialogs, ready, idle } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    await controller.saveRegion(4, 4, "uimage");
    expect(dialogs.save).toHaveBeenCalledExactlyOnceWith("EEPROM16-0x4-uimage.bin", "region");
  });

  it("leaves a chip read unsaved after part of it is saved", async () => {
    const { controller, state, dialogs, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    dialogs.save.mockResolvedValue("/out/part.bin");
    await controller.saveRegion(0, 16, "uimage");
    expect(fake.saved["/out/part.bin"]).toEqual(ramp(16));
    expect(state().buffer?.path).toBeNull();
    expect(unsavedBuffer(state().buffer)).toBe("read");
  });

  it("saves nothing when the region's save panel is backed out of", async () => {
    const { controller, state, dialogs, fake } = setup({ files: { "/a.bin": ramp(32) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    await controller.saveRegion(0, 8, "gzip");
    expect(dialogs.save).toHaveBeenCalledOnce();
    expect(fake.saved).toEqual({});
    expect(state().fileError).toBeNull();
    expect(state().fileBusy).toBeNull();
  });

  it("refuses a region that runs past the end of the buffer", async () => {
    const { controller, state, dialogs, fake } = setup({ files: { "/a.bin": ramp(32) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    for (const [offset, size] of [[24, 9], [32, 1], [0, 0], [-1, 4], [0, 1.5]]) {
      await controller.saveRegion(offset, size, "gzip");
    }
    expect(dialogs.save).not.toHaveBeenCalled();
    expect(fake.saved).toEqual({});
    expect(state().fileError).toMatch(/^Couldn't save that region: /);
    // Right up to the last byte is fine.
    dialogs.save.mockResolvedValue("/tail.bin");
    await controller.saveRegion(24, 8, "gzip");
    expect(fake.saved["/tail.bin"]).toEqual(ramp(8, 24));
    expect(state().fileError).toBeNull();
  });

  it("says so when a region can't be written, and the buffer is as it was", async () => {
    const { controller, state, dialogs, fake } = setup({ files: { "/a.bin": ramp(32) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    dialogs.save.mockResolvedValue("/readonly/part.bin");
    fake.saveImage = async () => {
      throw new Error("/readonly/part.bin: Permission denied (os error 13)");
    };
    await controller.saveRegion(0, 8, "gzip");
    expect(state().fileError).toBe(
      "Couldn't save part.bin: /readonly/part.bin: Permission denied (os error 13)",
    );
    expect(state().buffer?.path).toBe("/a.bin");
    expect(state().fileBusy).toBeNull();
  });

  it("counts edits undone after a save as unsaved again", async () => {
    const { controller, state, dialogs } = setup({ files: { "/a.bin": ramp(4) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    controller.editBuffer(bytes(9, 1, 2, 3), true);
    await controller.save();
    // Undo: the bytes are the originals again, which the file no longer holds.
    controller.editBuffer(ramp(4), false);
    expect(unsavedBuffer(state().buffer)).toBe("edits");
  });

  it("asks before a file replaces unsaved edits", async () => {
    const { controller, state, dialogs } = setup({
      files: { "/a.bin": ramp(4), "/b.bin": ramp(8) },
    });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    controller.editBuffer(bytes(9, 1, 2, 3), true);
    dialogs.open.mockClear();
    dialogs.open.mockResolvedValue("/b.bin");

    await controller.openFile();
    expect(state().confirm).toMatchObject({ kind: "replace_buffer", by: "file" });
    expect(dialogs.open).not.toHaveBeenCalled();
    controller.dismissConfirm();
    expect(state().buffer?.bytes).toEqual(bytes(9, 1, 2, 3));

    await controller.openFile();
    controller.confirm();
    await soon(() => expect(state().buffer?.bytes).toEqual(ramp(8)));
  });
});

describe("operations", () => {
  it("reads, edits, writes and verifies", async () => {
    const chip = ramp(16, 0x10);
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", chip),
    });
    await ready("EEPROM16");

    controller.run("read");
    expect(state().running).toMatchObject({ op: "read", chip: "EEPROM16" });
    await idle();
    expect(state().buffer?.bytes).toEqual(ramp(16, 0x10));
    expect(state().buffer?.source).toEqual({ kind: "chip", chip: "EEPROM16" });
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Read EEPROM16" });
    expect(bufferSizeCheck(state())).toEqual({ status: "match", bytes: 16 });

    const edited = ramp(16, 0x10);
    edited[3] = 0xaa;
    controller.editBuffer(edited, true);

    controller.run("write");
    // Nothing happens to the chip until the user says so.
    expect(state().confirm).toEqual({
      kind: "write",
      chip: "EEPROM16",
      region: "code",
      overrides: { ignoreChipId: false, ignoreSize: false },
      backup: "last_read",
    });
    expect(state().running).toBeNull();
    expect(fake.calls.some((c) => c.command === "write")).toBe(false);
    controller.confirm();
    expect(state().confirm).toBeNull();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Wrote EEPROM16" });
    expect(fake.socket?.memory).toEqual(edited);
    expect(last(fake.calls)).toEqual({
      command: "write",
      part: "EEPROM16",
      kind: "code",
      options: { ignoreChipId: false, ignoreSize: false },
      backup: "last_read",
    });

    controller.run("verify");
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Verify passed" });
    expect(state().diff).toBeNull();
  });

  it("backs out of a write when the confirmation is dismissed", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    controller.run("write");
    controller.dismissConfirm();
    expect(state().confirm).toBeNull();
    expect(state().running).toBeNull();
    expect(fake.calls.some((c) => c.command === "write")).toBe(false);
  });

  it("reports progress while an operation runs", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
      steps: 4,
    });
    await ready("EEPROM16");
    fake.hold();
    controller.run("read");
    await soon(() => expect(state().running?.stage).toBe("Reading Code"));
    expect(state().running?.percent).toBeNull();
    fake.release();
    await idle();
    expect(logText(state().log)).toContain("Reading Code: done in 0.5 s");
  });

  it("needs a buffer for verify and write, a chip for everything, a programmer first", async () => {
    const { controller, state } = setup({ socket: socketWith("EEPROM16", ramp(16)) });
    expect(operationAvailability(state(), "read").reason).toBe("No programmer detected.");
    await controller.detect();
    expect(operationAvailability(state(), "read").reason).toBe("Pick a chip first.");
    controller.selectChip({ name: "EEPROM16", package: null });
    expect(operationAvailability(state(), "read").reason).toBe(
      "Loading the chip's details.",
    );
    await soon(() => expect(selectedInfo(state())).not.toBeNull());
    expect(operationAvailability(state(), "read").enabled).toBe(true);
    expect(operationAvailability(state(), "erase").enabled).toBe(true);
    expect(operationAvailability(state(), "write").reason).toBe(
      "Open a file or read a chip first: the buffer is empty.",
    );
    controller.run("write");
    expect(state().confirm).toBeNull();
  });

  it("runs one operation at a time", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    fake.hold();
    controller.run("read");
    expect(operationAvailability(state(), "blank_check").reason).toBe(
      "Another operation is running.",
    );
    controller.run("blank_check");
    controller.selectChip({ name: "FLASH32@SOIC8", package: "SOIC8" });
    await controller.detect();
    expect(state().chip.selected?.name).toBe("EEPROM16");
    fake.release();
    await idle();
    expect(fake.calls.map((c) => c.command).filter((c) => c !== "chipInfo")).toEqual([
      "detect",
      "read",
    ]);
  });

  it("blank-checks and erases, asking before the erase", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("blank_check");
    await idle();
    expect(state().outcome).toMatchObject({ tone: "warning", title: "Chip is not blank" });

    controller.run("erase");
    expect(state().confirm).toMatchObject({ kind: "erase", chip: "EEPROM16" });
    expect(fake.calls.some((c) => c.command === "erase")).toBe(false);
    controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Erased EEPROM16" });
    expect(fake.socket?.memory.every((b) => b === 0xff)).toBe(true);

    controller.run("blank_check");
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Chip is blank" });
  });

  it("logs the command line and minipro's output for each operation", async () => {
    const { controller, state, ready, idle } = setup({
      socket: socketWith("FLASH32@SOIC8", ramp(32)),
    });
    await ready("FLASH32@SOIC8");
    controller.run("read");
    await idle();
    const text = logText(state().log);
    expect(text).toContain("== Detect programmer ==\n$ minipro -k");
    expect(text).toContain(
      "== Read FLASH32@SOIC8 ==\n$ minipro -p FLASH32@SOIC8 -o speed=7.5 -c code -r -\nFound T48 01.1.32\nChip ID: 0xEF4016  OK\nReading Code...",
    );
    expect(text).toContain("Read FLASH32@SOIC8: 32 bytes from the chip are in the buffer.");
    controller.clearLog();
    expect(state().log).toEqual([]);
  });

  it("marks the programmer as gone when an operation finds none", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    fake.programmer = null;
    controller.run("read");
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "error",
      title: "The programmer didn't answer",
    });
    await soon(() => expect(state().programmer.status).toBe("none"));
    expect(operationAvailability(state(), "read").reason).toBe("No programmer detected.");
  });

  it("reports any other failure with minipro's words", async () => {
    const { controller, state, ready, idle } = setup({ socket: null });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "error",
      title: "Read failed",
      details: ["Overcurrent protection!"],
      retry: null,
    });
    expect(state().buffer).toBeNull();
  });
});

describe("size mismatches", () => {
  async function withBuffer(length: number, chip = "EEPROM16") {
    const context = setup({
      files: { "/image.bin": ramp(length, 0x80) },
      socket: socketWith(chip, new Uint8Array(16).fill(0xff)),
    });
    context.dialogs.open.mockResolvedValue("/image.bin");
    await context.controller.openFile();
    await context.ready(chip);
    return context;
  }

  const copyFor = (state: ReturnType<DeviceController["getState"]>) => {
    if (!state.confirm) throw new Error("no confirmation is open");
    return confirmCopy(state.confirm, {
      size: bufferSizeCheck(state),
      bufferLength: state.buffer?.bytes.length ?? null,
      availability: null,
    });
  };

  it("shows a short buffer before the write and sends it as it is", async () => {
    const { controller, state, idle, fake } = await withBuffer(10);
    expect(bufferSizeCheck(state())).toEqual({ status: "short", buffer: 10, chip: 16 });
    controller.run("write");
    const copy = copyFor(state());
    expect(copy.title).toBe("Write to EEPROM16?");
    expect(copy.paragraphs.join(" ")).toContain(
      "The buffer is 10 bytes and the chip holds 16 bytes: 6 bytes short. burnwright won't pad it.",
    );
    expect(copy.confirm).toBe("Write EEPROM16 anyway");
    expect(fake.calls.some((c) => c.command === "write")).toBe(false);

    controller.confirm();
    await idle();
    expect(last(fake.calls)).toMatchObject({
      command: "write",
      options: { ignoreSize: true },
    });
    // The 10 bytes went on; the buffer itself is still 10 bytes.
    expect(Array.from(fake.socket?.memory ?? [])).toEqual([
      ...ramp(10, 0x80),
      ...new Array(6).fill(0xff),
    ]);
    expect(state().buffer?.bytes).toEqual(ramp(10, 0x80));
    expect(state().outcome?.details.join(" ")).toContain("The size check was off");
  });

  it("shows a long buffer before the write and never cuts it down", async () => {
    const { controller, state, idle, fake } = await withBuffer(20);
    expect(bufferSizeCheck(state())).toEqual({ status: "long", buffer: 20, chip: 16 });
    controller.run("write");
    expect(copyFor(state()).paragraphs.join(" ")).toContain(
      "4 bytes too many. burnwright won't cut it down.",
    );
    controller.dismissConfirm();
    expect(fake.calls.some((c) => c.command === "write")).toBe(false);

    controller.run("write");
    controller.confirm();
    await idle();
    expect(fake.socket?.memory).toEqual(ramp(16, 0x80));
    expect(state().buffer?.bytes).toEqual(ramp(20, 0x80));
  });

  it("asks before verifying a buffer of the wrong size", async () => {
    const { controller, state, idle, fake } = await withBuffer(10);
    fake.socket?.memory.set(ramp(10, 0x80));
    controller.run("verify");
    expect(state().confirm).toMatchObject({ kind: "verify_size" });
    expect(copyFor(state()).paragraphs[0]).toContain(
      "the last 6 bytes of the chip are not checked",
    );
    expect(fake.calls.some((c) => c.command === "verify")).toBe(false);
    controller.confirm();
    await idle();
    expect(last(fake.calls)).toMatchObject({
      command: "verify",
      options: { ignoreSize: true },
    });
    expect(state().outcome?.details[0]).toContain("over the bytes both have");
  });

  it("says plainly when there is no size to check, and doesn't turn minipro's check off", async () => {
    for (const [chip, why] of [
      ["NAND@SOP16", "not_given"],
      ["GAL16V8D", "bits"],
    ] as const) {
      const { controller, state, idle, fake } = await withBuffer(10, chip);
      expect(bufferSizeCheck(state())).toEqual({ status: "unknown", why });
      expect(operationAvailability(state(), "write").enabled).toBe(true);
      controller.run("write");
      const copy = copyFor(state());
      expect(copy.paragraphs.join(" ")).toContain(
        "burnwright hasn't checked the buffer against it",
      );
      expect(copy.confirm).toBe(`Write ${chip}`);
      controller.confirm();
      await idle();
      expect(last(fake.calls)).toMatchObject({
        command: "write",
        options: { ignoreSize: false },
      });
    }
  });

  it("offers minipro's own override when minipro rejects the size", async () => {
    const { controller, state, idle, fake } = await withBuffer(10, "NAND@SOP16");
    fake.failNext({
      kind: "size_mismatch",
      message: "the image is 10 bytes and the chip takes 64",
      device_state: null,
    });
    controller.run("write");
    controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "error",
      title: "Buffer is the wrong size",
      retry: {
        label: "Write anyway, ignoring the size",
        overrides: { ignoreChipId: false, ignoreSize: true },
      },
    });
    expect(state().outcome?.details[0]).toBe(
      "The image is 10 bytes and the chip takes 64.",
    );

    controller.retry();
    // Still a write: it asks again.
    expect(state().confirm).toMatchObject({
      kind: "write",
      overrides: { ignoreSize: true },
    });
    // And the dialog says what will happen now, not what would have.
    const copy = copyFor(state());
    expect(copy.paragraphs.join(" ")).toContain("minipro is told to ignore the size");
    expect(copy.paragraphs.join(" ")).not.toContain("stops if the size is wrong");
    expect(copy.confirm).toBe("Write NAND@SOP16 anyway");
    controller.confirm();
    await idle();
    expect(last(fake.calls)).toMatchObject({
      command: "write",
      options: { ignoreSize: true },
    });
  });
});

describe("chip ID and pin contact", () => {
  it("clocks an SPI flash on a T48 at 7.5 MHz until told otherwise, and remembers", async () => {
    const storage = memoryStorage();
    const { controller, state, ready, idle, fake } = setup(
      { socket: socketWith("FLASH32@SOIC8", ramp(32)) },
      settingsStore(storage),
    );
    await ready("FLASH32@SOIC8");
    expect(spiSpeedFor(state())).toBe("7.5");
    controller.run("read");
    await idle();
    expect(last(fake.calls)).toMatchObject({ command: "read", options: { spiSpeed: "7.5" } });

    controller.setSpiSpeed("30");
    controller.run("blank_check");
    await idle();
    expect(last(fake.calls)).toMatchObject({
      command: "blankCheck",
      options: { spiSpeed: "30" },
    });
    expect(settingsStore(storage).loadSpiSpeed()).toBe("30");
    const next = setup({}, settingsStore(storage));
    expect(next.state().chip.spiSpeed).toBe("30");
  });

  it("sends no SPI speed for a chip that isn't an SPI flash", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    expect(spiSpeedFor(state())).toBeNull();
    controller.run("read");
    await idle();
    expect(last(fake.calls)?.command).toBe("read");
    expect(last(fake.calls)?.options).not.toHaveProperty("spiSpeed");
  });

  it("reports a chip ID mismatch as its own error and can read past it", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("OTHER32@SOIC8", ramp(32)),
    });
    await ready("FLASH32@SOIC8");
    controller.run("read");
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "error",
      title: "Chip ID mismatch",
      retry: {
        label: "Read anyway, ignoring the chip ID",
        overrides: { ignoreChipId: true, ignoreSize: false },
      },
    });
    expect(state().outcome?.details[0]).toBe(
      "Expected 0xEF4016, found 0xC22016 (OTHER32@SOIC8).",
    );
    expect(state().buffer).toBeNull();

    controller.retry();
    await idle();
    expect(last(fake.calls)).toMatchObject({
      command: "read",
      options: { ignoreChipId: true },
    });
    expect(state().buffer?.bytes).toEqual(ramp(32));
  });

  it("asks again before writing past a chip ID mismatch", async () => {
    const { controller, state, ready, idle, fake, dialogs } = setup({
      files: { "/image.bin": ramp(32, 5) },
      socket: socketWith("OTHER32@SOIC8", new Uint8Array(32)),
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("FLASH32@SOIC8");
    controller.run("write");
    controller.confirm();
    await idle();
    expect(state().outcome?.title).toBe("Chip ID mismatch");
    expect(fake.socket?.memory).toEqual(new Uint8Array(32));

    controller.retry();
    expect(state().confirm).toEqual({
      kind: "write",
      chip: "FLASH32@SOIC8",
      region: "code",
      overrides: { ignoreChipId: true, ignoreSize: false },
      backup: "read",
    });
    const copy = confirmCopy(state().confirm!, {
      size: bufferSizeCheck(state()),
      bufferLength: 32,
      availability: null,
    });
    expect(copy.paragraphs.join(" ")).toContain("the chip's ID doesn't match");
    expect(copy.confirm).toBe("Write FLASH32@SOIC8 anyway");
    expect(fake.calls.filter((c) => c.command === "write")).toHaveLength(1);

    controller.confirm();
    await idle();
    expect(fake.socket?.memory).toEqual(ramp(32, 5));
  });

  it("checks the chip's ID without touching its memory", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("FLASH32@SOIC8", ramp(32)),
    });
    await ready("FLASH32@SOIC8");
    controller.run("check");
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "ok",
      title: "Chip check passed",
      details: ["The chip ID is 0xEF4016, as FLASH32@SOIC8 should have."],
    });
    // The T48 can't test pin contact, so it isn't asked to.
    expect(last(fake.calls)).toMatchObject({ command: "checkChip", pinCheck: false });

    fake.socket = socketWith("OTHER32@SOIC8", ramp(32));
    controller.run("check");
    await idle();
    expect(state().outcome).toMatchObject({ tone: "error", title: "Chip ID mismatch" });
    expect(state().outcome?.details[0]).toBe(
      "FLASH32@SOIC8 should answer with ID 0xEF4016. The chip in the socket answers 0xC22016, which minipro knows as OTHER32@SOIC8.",
    );
  });

  it("reports bad pin contact on a TL866II+", async () => {
    const { controller, state, ready, idle, fake } = setup({
      programmer: {
        programmer: "TL866II+",
        firmware: "04.2.132",
        chip: null,
        firmware_status: null,
        firmware_expected: null,
        support_warning: null,
      },
      socket: { chip: "FLASH32@SOIC8", memory: ramp(32), badPins: [3, 17] },
    });
    await ready("FLASH32@SOIC8");
    controller.run("check");
    await idle();
    expect(last(fake.calls)).toMatchObject({ command: "checkChip", pinCheck: true });
    expect(state().outcome).toMatchObject({ tone: "error", title: "Bad pin contact" });
    expect(state().outcome?.details[0]).toBe(
      "Pins 3 and 17 of the socket don't make contact. Reseat the chip, check that it's the right way round, and check again.",
    );
  });

  it("says when a chip has no ID to check", async () => {
    const { controller, state, ready, idle } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("check");
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Nothing to check" });
  });
});

describe("cancelling", () => {
  it("stops a read straight away: nothing on the chip changes", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    fake.hold();
    controller.run("read");
    controller.requestCancel();
    expect(state().confirm).toBeNull();
    expect(state().running?.cancelling).toBe(true);
    fake.release();
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "warning",
      title: "Read cancelled",
      details: ["Nothing on the chip changed."],
    });
    expect(state().buffer).toBeNull();
  });

  it("asks before stopping a write, and warns that the chip is half-programmed", async () => {
    const { controller, state, ready, idle, fake, dialogs } = setup({
      files: { "/image.bin": ramp(16, 0x20) },
      socket: socketWith("EEPROM16", new Uint8Array(16)),
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("EEPROM16");
    fake.hold();
    controller.run("write");
    controller.confirmWithoutBackup();
    expect(state().running?.op).toBe("write");

    controller.requestCancel();
    expect(state().confirm).toEqual({ kind: "cancel", op: "write", chip: "EEPROM16", region: "code" });
    expect(state().running?.cancelling).toBe(false);
    // "Keep writing": the write goes on.
    controller.dismissConfirm();
    expect(state().running?.cancelling).toBe(false);

    controller.requestCancel();
    controller.confirm();
    expect(state().confirm).toBeNull();
    expect(state().running?.cancelling).toBe(true);
    fake.release();
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "error",
      title: "Write cancelled",
      details: [
        "EEPROM16 may be half-programmed. Erase it or write it again before trusting what's on it.",
      ],
    });
  });

  it("asks before stopping an erase", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    fake.hold();
    controller.run("erase");
    controller.confirmWithoutBackup();
    controller.requestCancel();
    expect(state().confirm).toEqual({ kind: "cancel", op: "erase", chip: "EEPROM16", region: "code" });
    controller.confirm();
    fake.release();
    await idle();
    expect(state().outcome?.details[0]).toContain("may be half-erased");
  });

  it("drops the question when the write finishes first", async () => {
    const { controller, state, ready, idle, fake, dialogs } = setup({
      files: { "/image.bin": ramp(16) },
      socket: socketWith("EEPROM16", new Uint8Array(16)),
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("EEPROM16");
    fake.hold();
    controller.run("write");
    controller.confirmWithoutBackup();
    controller.requestCancel();
    fake.release();
    await idle();
    expect(state().confirm).toBeNull();
    expect(state().outcome?.title).toBe("Wrote EEPROM16");
    // A late "stop" has nothing to stop.
    controller.confirm();
    expect(state().outcome?.title).toBe("Wrote EEPROM16");
  });
});

describe("differences", () => {
  it("opens the diff against the buffer when a verify fails", async () => {
    const onChip = ramp(16);
    onChip[5] = 0xee;
    const { controller, state, ready, idle, dialogs, commands } = setup({
      files: { "/image.bin": ramp(16) },
      socket: socketWith("EEPROM16", onChip),
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("EEPROM16");
    const phases = new Set<string>();
    controller.subscribe(() => {
      const running = state().running;
      if (running) phases.add(running.phase);
    });
    controller.run("verify");
    await idle();
    expect([...phases]).toEqual(["main", "readback"]);
    expect(state().outcome).toMatchObject({ tone: "error", title: "Verify failed" });
    expect(state().outcome?.details).toEqual([
      "Verification failed at address 0x0005: File=0x05, Device=0xEE.",
      "EEPROM16 doesn't match the buffer.",
      "The differences are shown under the buffer.",
    ]);
    expect(state().diff).toEqual({ chip: "EEPROM16", read: onChip, after: "verify" });
    expect(commands().slice(-2)).toEqual(["verify", "read"]);

    controller.closeDiff();
    expect(state().diff).toBeNull();
  });

  it("opens the diff when a write doesn't take", async () => {
    const { controller, state, ready, idle, dialogs, fake } = setup({
      files: { "/image.bin": ramp(16, 1) },
      socket: {
        chip: "EEPROM16",
        memory: new Uint8Array(16).fill(0xff),
        writeProtected: true,
      },
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("EEPROM16");
    controller.run("write");
    controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({
      tone: "error",
      title: "Write failed verification",
    });
    expect(state().diff).toMatchObject({ chip: "EEPROM16", after: "write" });
    expect(state().diff?.read).toEqual(new Uint8Array(16).fill(0xff));
    expect(last(fake.calls)?.command).toBe("read");
  });

  it("says so when the read-back is cancelled or fails", async () => {
    const onChip = ramp(16);
    onChip[0] = 0xee;
    const { controller, state, ready, idle, dialogs, fake } = setup({
      files: { "/image.bin": ramp(16) },
      socket: socketWith("EEPROM16", onChip),
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("EEPROM16");

    // Stop the fake as the read-back starts, so the cancel lands inside it.
    const unsubscribe = controller.subscribe(() => {
      if (state().running?.phase === "readback") fake.hold();
    });
    controller.run("verify");
    await soon(() => expect(state().running?.phase).toBe("readback"));
    unsubscribe();
    controller.requestCancel();
    // A read-back is a read: no question asked.
    expect(state().confirm).toBeNull();
    fake.release();
    await idle();
    expect(state().diff).toBeNull();
    expect(state().outcome?.title).toBe("Verify failed");
    expect(last(state().outcome?.details ?? [])).toBe(
      "The read-back was cancelled, so the differences aren't shown.",
    );

    const read = fake.read;
    fake.read = () =>
      Promise.reject({ kind: "minipro", message: "minipro error: IO error", device_state: null });
    controller.run("verify");
    await idle();
    expect(last(state().outcome?.details ?? [])).toBe(
      "burnwright couldn't read the chip back to show the differences: IO error",
    );
    fake.read = read;
  });

  it("closes the diff when another operation starts or the chip changes", async () => {
    const onChip = ramp(16);
    onChip[5] = 0xee;
    const { controller, state, ready, idle, dialogs } = setup({
      files: { "/image.bin": ramp(16) },
      socket: socketWith("EEPROM16", onChip),
    });
    dialogs.open.mockResolvedValue("/image.bin");
    await controller.openFile();
    await ready("EEPROM16");
    controller.run("verify");
    await idle();
    expect(state().diff).not.toBeNull();
    controller.run("blank_check");
    expect(state().diff).toBeNull();
    await idle();

    controller.run("verify");
    await idle();
    expect(state().diff).not.toBeNull();
    controller.selectChip({ name: "FLASH32@SOIC8", package: "SOIC8" });
    expect(state().diff).toBeNull();
    expect(state().outcome).toBeNull();
  });
});

describe("reading over edits", () => {
  it("asks before a read replaces unsaved edits", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    const edited = ramp(16);
    edited[0] = 0x99;
    controller.editBuffer(edited, true);

    controller.run("read");
    expect(state().confirm).toMatchObject({ kind: "replace_buffer", by: "read" });
    expect(state().running).toBeNull();
    controller.dismissConfirm();
    expect(state().buffer?.bytes).toEqual(edited);
    expect(fake.calls.filter((c) => c.command === "read")).toHaveLength(1);

    controller.run("read");
    controller.confirm();
    await idle();
    expect(state().buffer?.bytes).toEqual(ramp(16));
    expect(unsavedBuffer(state().buffer)).toBe("read");
  });
});

describe("files and operations keep out of each other's way", () => {
  /** A promise the test settles by hand. */
  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it("starts no operation while a file is being picked or loaded", async () => {
    const { controller, state, ready, idle, fake, dialogs } = setup({
      files: { "/full.bin": ramp(16), "/short.bin": ramp(10, 0x80) },
      socket: socketWith("EEPROM16", ramp(16)),
    });
    dialogs.open.mockResolvedValue("/full.bin");
    await controller.openFile();
    await ready("EEPROM16");

    // The panel is up, and then the load is on its way.
    const picked = deferred<string | null>();
    dialogs.open.mockReturnValue(picked.promise);
    const opening = controller.openFile();
    expect(state().fileBusy).toBe("opening");
    for (const op of ["read", "verify", "blank_check", "erase", "write", "check"] as const) {
      expect(operationAvailability(state(), op)).toEqual({
        enabled: false,
        reason: "A file is being opened.",
      });
      controller.run(op);
    }
    expect(state().confirm).toBeNull();
    expect(state().running).toBeNull();
    // A second Open doesn't stack up behind the first.
    await controller.openFile();
    expect(dialogs.open).toHaveBeenCalledTimes(2);

    picked.resolve("/short.bin");
    await opening;
    expect(state().fileBusy).toBeNull();
    expect(state().buffer?.bytes).toEqual(ramp(10, 0x80));

    // Now the write is asked about the buffer that will be written.
    controller.run("write");
    expect(bufferSizeCheck(state())).toEqual({ status: "short", buffer: 10, chip: 16 });
    controller.dismissConfirm();
    expect(fake.calls.some((c) => c.command === "write")).toBe(false);
    await idle();
  });

  it("frees the screen again when the open panel is dismissed or the load fails", async () => {
    const { controller, state, dialogs } = setup();
    dialogs.open.mockResolvedValueOnce(null);
    await controller.openFile();
    expect(state().fileBusy).toBeNull();
    dialogs.open.mockResolvedValueOnce("/nope.bin");
    await controller.openFile();
    expect(state().fileBusy).toBeNull();
    expect(state().fileError).toContain("Couldn't open nope.bin");
    dialogs.open.mockRejectedValueOnce(new Error("no window"));
    await controller.openFile();
    expect(state().fileBusy).toBeNull();
    expect(state().fileError).toBe("Couldn't show the open dialog: no window");
  });

  it("doesn't open or save a file under a running operation", async () => {
    const { controller, state, ready, idle, fake, dialogs } = setup({
      files: { "/a.bin": ramp(16, 3) },
      socket: socketWith("EEPROM16", ramp(16)),
    });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    await ready("EEPROM16");
    dialogs.open.mockClear();
    fake.hold();
    controller.run("read");
    await controller.openFile();
    await controller.save();
    await controller.saveAs();
    await controller.saveRegion(0, 4, "gzip");
    expect(dialogs.open).not.toHaveBeenCalled();
    expect(dialogs.save).not.toHaveBeenCalled();
    expect(fake.saved).toEqual({});
    fake.release();
    await idle();
    // The read is what it says it is: from the chip, with no file's name on it.
    expect(state().buffer?.source).toEqual({ kind: "chip", chip: "EEPROM16" });
    expect(state().buffer?.path).toBeNull();
  });

  it("saves the region's bytes as they were when it was asked for", async () => {
    const { controller, dialogs, fake } = setup({ files: { "/a.bin": ramp(32) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    const where = deferred<string | null>();
    dialogs.save.mockReturnValue(where.promise);
    const saving = controller.saveRegion(8, 4, "gzip");
    // An edit made while the panel is up isn't what the row described.
    controller.editBuffer(new Uint8Array(32), true);
    where.resolve("/part.bin");
    await saving;
    expect(fake.saved["/part.bin"]).toEqual(ramp(4, 8));
  });

  it("starts no operation while the buffer is being saved, and saves the bytes as they are then", async () => {
    const { controller, state, ready, fake, dialogs } = setup({
      files: { "/a.bin": ramp(16) },
      socket: socketWith("EEPROM16", ramp(16, 0x40)),
    });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    await ready("EEPROM16");
    const where = deferred<string | null>();
    dialogs.save.mockReturnValue(where.promise);
    const saving = controller.saveAs();
    expect(state().fileBusy).toBe("saving");
    expect(operationAvailability(state(), "read").reason).toBe("The buffer is being saved.");
    controller.run("read");
    expect(state().running).toBeNull();
    // An edit made while the panel is up goes into the file.
    const edited = ramp(16);
    edited[0] = 0x77;
    controller.editBuffer(edited, true);
    where.resolve("/b.bin");
    await saving;
    expect(fake.saved["/b.bin"]).toEqual(edited);
    expect(state().fileBusy).toBeNull();
    expect(unsavedBuffer(state().buffer)).toBeNull();
    expect(fake.calls.some((c) => c.command === "read")).toBe(false);
  });

  it("drops the last outcome, and its override, when the buffer changes", async () => {
    const { controller, state, ready, idle, fake, dialogs } = setup({
      files: { "/a.bin": ramp(16), "/short.bin": ramp(10) },
      socket: socketWith("EEPROM16", ramp(16)),
    });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    await ready("EEPROM16");
    fake.failNext({
      kind: "size_mismatch",
      message: "the image is 16 bytes and the chip takes 32",
      device_state: null,
    });
    controller.run("verify");
    await idle();
    expect(state().outcome?.retry).not.toBeNull();

    // Another file: the offer to ignore the size was about the old one.
    dialogs.open.mockResolvedValue("/short.bin");
    await controller.openFile();
    expect(state().outcome).toBeNull();
    controller.retry();
    expect(state().running).toBeNull();
    expect(fake.calls.filter((c) => c.command === "verify")).toHaveLength(1);
    // Verifying the new buffer asks about its own mismatch.
    controller.run("verify");
    expect(state().confirm).toMatchObject({ kind: "verify_size" });
    controller.dismissConfirm();

    // An edit clears a "passed" that no longer describes the buffer.
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    controller.run("verify");
    await idle();
    expect(state().outcome?.title).toBe("Verify passed");
    // The editor handing back the bytes it was given isn't an edit.
    controller.editBuffer(state().buffer!.bytes, false);
    expect(state().outcome?.title).toBe("Verify passed");
    const edited = ramp(16);
    edited[1] = 0x55;
    controller.editBuffer(edited, true);
    expect(state().outcome).toBeNull();
  });
});

describe("a chip read that isn't in a file", () => {
  const context = { size: { status: "none" } as const, bufferLength: 16, availability: null };

  it("asks before another read replaces it, edited or not", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    expect(unsavedBuffer(state().buffer)).toBe("read");

    controller.run("read");
    expect(state().running).toBeNull();
    expect(state().confirm).toEqual({
      kind: "replace_buffer",
      by: "read",
      unsaved: "read",
      overrides: { ignoreChipId: false, ignoreSize: false },
    });
    expect(confirmCopy(state().confirm!, context).paragraphs).toEqual([
      "The buffer holds a chip read that hasn't been saved to a file. Reading the chip replaces it.",
    ]);
    controller.dismissConfirm();
    expect(fake.calls.filter((c) => c.command === "read")).toHaveLength(1);

    // Edits on top of it don't make it any more saved.
    const edited = ramp(16);
    edited[3] = 0x11;
    controller.editBuffer(edited, true);
    expect(unsavedBuffer(state().buffer)).toBe("read");
    controller.run("read");
    controller.confirm();
    await idle();
    expect(fake.calls.filter((c) => c.command === "read")).toHaveLength(2);
    expect(state().buffer?.bytes).toEqual(ramp(16));
  });

  it("asks before a file replaces it", async () => {
    const { controller, state, ready, idle, dialogs } = setup({
      files: { "/a.bin": ramp(4) },
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    dialogs.open.mockResolvedValue("/a.bin");

    await controller.openFile();
    expect(dialogs.open).not.toHaveBeenCalled();
    expect(state().confirm).toMatchObject({ kind: "replace_buffer", by: "file", unsaved: "read" });
    expect(confirmCopy(state().confirm!, context).paragraphs).toEqual([
      "The buffer holds a chip read that hasn't been saved to a file. Opening a file replaces it.",
    ]);
    controller.dismissConfirm();
    expect(state().buffer?.bytes).toEqual(ramp(16));

    await controller.openFile();
    controller.confirm();
    await soon(() => expect(state().buffer?.bytes).toEqual(ramp(4)));
  });

  it("stops asking once the read is saved", async () => {
    const { controller, state, ready, idle, dialogs, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    dialogs.save.mockResolvedValue("/out/dump.bin");
    await controller.save();
    expect(unsavedBuffer(state().buffer)).toBeNull();

    controller.run("read");
    expect(state().confirm).toBeNull();
    await idle();
    expect(fake.calls.filter((c) => c.command === "read")).toHaveLength(2);
    // The new read is a new buffer, and isn't in dump.bin.
    expect(state().buffer?.path).toBeNull();
    expect(unsavedBuffer(state().buffer)).toBe("read");
  });
});

describe("closing the window", () => {
  const context = { size: { status: "none" } as const, bufferLength: 16, availability: null };

  /** A write of a saved file to EEPROM16, past any backup, held before it finishes. */
  async function heldWrite() {
    const made = setup({
      files: { "/image.bin": ramp(16, 0x20) },
      socket: socketWith("EEPROM16", new Uint8Array(16)),
    });
    made.dialogs.open.mockResolvedValue("/image.bin");
    await made.controller.openFile();
    await made.ready("EEPROM16");
    made.fake.hold();
    made.controller.run("write");
    made.controller.confirmWithoutBackup();
    expect(made.state().running?.op).toBe("write");
    return made;
  }

  it("closes at once when there is nothing to lose", async () => {
    const { controller, state, dialogs, closeWindow } = setup({
      files: { "/a.bin": ramp(4) },
    });
    expect(controller.requestClose()).toBe(true);
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    expect(controller.requestClose()).toBe(true);
    expect(state().confirm).toBeNull();
    // The window closes itself when it's told it may.
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("asks before closing over a chip read that isn't saved", async () => {
    const { controller, state, ready, idle, closeWindow } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();

    expect(controller.requestClose()).toBe(false);
    expect(state().confirm).toEqual({ kind: "close", stop: null, unsaved: "read" });
    expect(confirmCopy(state().confirm!, context)).toEqual({
      title: "Close without saving?",
      paragraphs: [
        "The buffer holds a chip read that hasn't been saved to a file. Closing loses it.",
      ],
      confirm: "Close without saving",
      cancel: "Keep burnwright open",
    });
    controller.dismissConfirm();
    expect(closeWindow).not.toHaveBeenCalled();

    expect(controller.requestClose()).toBe(false);
    controller.confirm();
    expect(state().confirm).toBeNull();
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it("asks before closing over edits that aren't saved", async () => {
    const { controller, state, dialogs, closeWindow } = setup({ files: { "/a.bin": ramp(4) } });
    dialogs.open.mockResolvedValue("/a.bin");
    await controller.openFile();
    controller.editBuffer(bytes(9, 1, 2, 3), true);

    expect(controller.requestClose()).toBe(false);
    expect(state().confirm).toEqual({ kind: "close", stop: null, unsaved: "edits" });
    expect(confirmCopy(state().confirm!, context).paragraphs).toEqual([
      "The buffer has edits that haven't been saved to a file. Closing loses them.",
    ]);
    controller.dismissConfirm();
    await controller.save();
    expect(controller.requestClose()).toBe(true);
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it("asks before stopping a write, stops it, and only then closes", async () => {
    const { controller, state, fake, closeWindow } = await heldWrite();

    expect(controller.requestClose()).toBe(false);
    expect(state().confirm).toEqual({
      kind: "close",
      stop: { op: "write", chip: "EEPROM16", region: "code" },
      unsaved: null,
    });
    expect(confirmCopy(state().confirm!, context)).toEqual({
      title: "Stop the write and close?",
      paragraphs: [
        "A write to EEPROM16 is running. Closing stops it and leaves EEPROM16 half-programmed: it will need erasing or writing again before it's any use.",
      ],
      confirm: "Stop the write and close",
      cancel: "Keep writing",
    });
    // "Keep writing": the write goes on and the window stays.
    controller.dismissConfirm();
    expect(state().running?.cancelling).toBe(false);

    expect(controller.requestClose()).toBe(false);
    controller.confirm();
    expect(state().confirm).toBeNull();
    expect(state().running?.cancelling).toBe(true);
    // Not before minipro has stopped.
    expect(closeWindow).not.toHaveBeenCalled();
    fake.release();
    await soon(() => expect(closeWindow).toHaveBeenCalledTimes(1));
    expect(state().running).toBeNull();
    expect(state().outcome?.title).toBe("Write cancelled");
  });

  it("names an erase, and the unsaved buffer with it", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    fake.hold();
    controller.run("erase");
    controller.confirmWithoutBackup();

    expect(controller.requestClose()).toBe(false);
    expect(confirmCopy(state().confirm!, context)).toEqual({
      title: "Stop the erase and close?",
      paragraphs: [
        "An erase of EEPROM16 is running. Closing stops it and leaves EEPROM16 half-erased: it will need erasing again before it's any use.",
        "The buffer holds a chip read that hasn't been saved to a file. Closing loses it.",
      ],
      confirm: "Stop the erase and close",
      cancel: "Keep erasing",
    });
    controller.dismissConfirm();
    fake.release();
    await idle();
  });

  it("stops a read without asking, then closes", async () => {
    const { controller, state, ready, fake, closeWindow } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    fake.hold();
    controller.run("read");

    expect(controller.requestClose()).toBe(false);
    expect(state().confirm).toBeNull();
    expect(state().running?.cancelling).toBe(true);
    expect(closeWindow).not.toHaveBeenCalled();
    fake.release();
    await soon(() => expect(closeWindow).toHaveBeenCalledTimes(1));
  });

  it("lets a second close through when the operation won't stop", async () => {
    const { controller, fake, closeWindow } = await heldWrite();
    expect(controller.requestClose()).toBe(false);
    controller.confirm();
    // Still held: minipro hasn't stopped. The user must be able to leave.
    expect(controller.requestClose()).toBe(true);
    expect(closeWindow).not.toHaveBeenCalled();
    fake.release();
  });

  it("drops the question when the write finishes while it's up", async () => {
    const { controller, state, idle, fake, closeWindow } = await heldWrite();
    expect(controller.requestClose()).toBe(false);
    expect(state().confirm?.kind).toBe("close");
    fake.release();
    await idle();
    expect(state().outcome?.title).toBe("Wrote EEPROM16");
    // The write is done and the buffer is in its file: nothing left to ask.
    expect(state().confirm).toBeNull();
    expect(closeWindow).not.toHaveBeenCalled();
    expect(controller.requestClose()).toBe(true);
  });

  it("asks only about the buffer once a write it would have stopped is over", async () => {
    const { controller, state, ready, idle, fake } = setup({
      socket: socketWith("EEPROM16", ramp(16)),
    });
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    fake.hold();
    controller.run("write");
    controller.confirm();
    expect(controller.requestClose()).toBe(false);
    expect(state().confirm).toMatchObject({ kind: "close", stop: { op: "write" } });
    fake.release();
    await idle();
    expect(state().confirm).toEqual({ kind: "close", stop: null, unsaved: "read" });
  });
});

describe("what comes back on the next run", () => {
  /** A run of burnwright over `storage`, and the files on disk. */
  function run(storage: ReturnType<typeof memoryStorage>, options: FakeEngineOptions = {}) {
    return setup(options, settingsStore(storage));
  }
  const notes = (state: ReturnType<ReturnType<typeof setup>["state"]>) => logText(state.log);

  it("selects last run's chip again at detect, and does nothing to it", async () => {
    const storage = memoryStorage();
    const first = run(storage);
    await first.ready("FLASH32@SOIC8");

    const { controller, state, commands } = run(storage);
    expect(state().chip.selected).toBeNull();
    await controller.detect();
    expect(state().chip.selected).toEqual({ name: "FLASH32@SOIC8", package: null });
    expect(selectedLookup(state())?.status).toBe("ready");
    expect(notes(state())).toContain("Selected FLASH32@SOIC8 again");
    expect(commands()).toEqual(["detect", "chipInfo"]);
  });

  it("leaves a chip alone that was picked before the detect finished", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveLastChip("t48", { name: "FLASH32@SOIC8", package: null });
    const { controller, state } = run(storage);
    controller.selectChip({ name: "EEPROM16", package: null });
    await controller.detect();
    expect(state().chip.selected?.name).toBe("EEPROM16");
  });

  /** Hold `chipInfo` answers until the returned function is called. */
  function holdLookups(fake: ReturnType<typeof setup>["fake"]) {
    const original = fake.chipInfo.bind(fake);
    const waiting: (() => void)[] = [];
    fake.chipInfo = (programmer, name) =>
      new Promise((resolve, reject) => {
        waiting.push(() => original(programmer, name).then(resolve, reject));
      });
    return () => waiting.splice(0).forEach((go) => go());
  }

  it("doesn't end Auto, or arm an operation beside it, while the lookup was out", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveLastChip("t48", { name: "FLASH32@SOIC8", package: null });
    const { controller, state, fake } = run(storage, {
      socket: socketWith("FLASH32@SOIC8", ramp(32)),
    });
    const release = holdLookups(fake);
    const detecting = controller.detect();
    await soon(() => expect(state().programmer.status).toBe("found"));
    fake.hold();
    void controller.autoDetect(8);
    expect(state().chip.auto?.status).toBe("running");
    release();
    await detecting;
    expect(state().chip.selected).toBeNull();
    expect(state().chip.auto?.status).toBe("running");
    expect(operationAvailability(state(), "read").enabled).toBe(false);
    fake.release();
  });

  it("doesn't undo a pick and clear made while the lookup was out", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveLastChip("t48", { name: "FLASH32@SOIC8", package: null });
    const { controller, state, fake } = run(storage);
    const release = holdLookups(fake);
    const detecting = controller.detect();
    await soon(() => expect(state().programmer.status).toBe("found"));
    controller.selectChip({ name: "EEPROM16", package: null });
    controller.clearChip();
    release();
    await detecting;
    expect(state().chip.selected).toBeNull();
  });

  it("forgets the chip when it's cleared", async () => {
    const storage = memoryStorage();
    const first = run(storage);
    await first.ready("FLASH32@SOIC8");
    first.controller.clearChip();

    const { controller, state } = run(storage);
    await controller.detect();
    expect(state().chip.selected).toBeNull();
  });

  it("only brings a chip back on the programmer it was picked on", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveLastChip("t56", { name: "T56ONLY", package: null });
    const { controller, state } = run(storage);
    await controller.detect();
    expect(state().chip.selected).toBeNull();
  });

  it("says so, and forgets it, when minipro no longer knows the chip", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveLastChip("t48", { name: "GONE@SOIC8", package: null });
    const { controller, state } = run(storage);
    await controller.detect();
    expect(state().chip.selected).toBeNull();
    expect(notes(state())).toContain("GONE@SOIC8, selected on the T48 last time, isn't in its chip list");
    expect(settingsStore(storage).loadLastChip("t48")).toBeNull();
  });

  it("reopens last run's file before anything else happens", async () => {
    const storage = memoryStorage();
    const files = { "/a.bin": bytes(1, 2, 3, 4) };
    const first = run(storage, { files });
    first.dialogs.open.mockResolvedValue("/a.bin");
    await first.controller.openFile();

    const { controller, state, dialogs } = run(storage, { files });
    expect(state().fileBusy).toBe("opening");
    await controller.bufferRestored;
    expect(state().fileBusy).toBeNull();
    expect(state().buffer?.bytes).toEqual(bytes(1, 2, 3, 4));
    expect(state().buffer?.path).toBe("/a.bin");
    expect(unsavedBuffer(state().buffer)).toBeNull();
    expect(dialogs.open).not.toHaveBeenCalled();
    expect(notes(state())).toContain("Reopened /a.bin from last time: 4 bytes.");
  });

  it("reopens the file the buffer was last saved to", async () => {
    const storage = memoryStorage();
    const first = run(storage, { socket: socketWith("EEPROM16", ramp(16, 0x40)) });
    await first.ready("EEPROM16");
    first.controller.run("read");
    await first.idle();
    first.dialogs.save.mockResolvedValue("/out/dump.bin");
    await first.controller.save();

    const { controller, state } = run(storage, { files: { ...first.fake.saved } });
    await controller.bufferRestored;
    expect(state().buffer?.bytes).toEqual(ramp(16, 0x40));
    expect(state().buffer?.path).toBe("/out/dump.bin");
  });

  it("doesn't reopen a file that changed since, and says why", async () => {
    const storage = memoryStorage();
    const files = { "/a.bin": bytes(1, 2, 3, 4) };
    const first = run(storage, { files });
    first.dialogs.open.mockResolvedValue("/a.bin");
    await first.controller.openFile();
    files["/a.bin"] = bytes(1, 2, 3, 5);

    const { controller, state } = run(storage, { files });
    await controller.bufferRestored;
    expect(state().buffer).toBeNull();
    expect(notes(state())).toContain("/a.bin has changed since burnwright last had it open");
    expect(settingsStore(storage).loadLastBuffer()).toBeNull();
  });

  it("says so when last run's file is gone", async () => {
    const storage = memoryStorage();
    settingsStore(storage).saveLastBuffer({
      kind: "file",
      path: "/gone.bin",
      size: 4,
      fingerprint: "0123456789abcdef",
    });
    const { controller, state } = run(storage);
    await controller.bufferRestored;
    expect(state().buffer).toBeNull();
    expect(state().fileBusy).toBeNull();
    expect(notes(state())).toContain("Couldn't reopen /gone.bin from last time");
    // Kept: a drive that wasn't mounted yet may be back next time.
    expect(settingsStore(storage).loadLastBuffer()?.kind).toBe("file");
  });

  it("says the edits weren't kept when the file had unsaved ones, and only once", async () => {
    const storage = memoryStorage();
    const files = { "/a.bin": bytes(1, 2, 3, 4) };
    const first = run(storage, { files });
    first.dialogs.open.mockResolvedValue("/a.bin");
    await first.controller.openFile();
    first.controller.editBuffer(bytes(9, 2, 3, 4), true);

    const second = run(storage, { files });
    await second.controller.bufferRestored;
    expect(second.state().buffer?.bytes).toEqual(bytes(1, 2, 3, 4));
    expect(notes(second.state())).toContain("Edits made after that weren't saved");

    const third = run(storage, { files });
    await third.controller.bufferRestored;
    expect(notes(third.state())).toContain("Reopened /a.bin from last time: 4 bytes.");
    expect(notes(third.state())).not.toContain("Edits made after");
  });

  it("doesn't mention edits that were saved, or undone", async () => {
    const storage = memoryStorage();
    const files = { "/a.bin": bytes(1, 2, 3, 4) };
    const first = run(storage, { files });
    first.dialogs.open.mockResolvedValue("/a.bin");
    await first.controller.openFile();
    first.controller.editBuffer(bytes(9, 2, 3, 4), true);
    first.controller.editBuffer(bytes(1, 2, 3, 4), false);
    const second = run(storage, { files });
    await second.controller.bufferRestored;
    expect(notes(second.state())).not.toContain("Edits made after");

    second.controller.editBuffer(bytes(7, 2, 3, 4), true);
    await second.controller.save();
    const third = run(storage, { files: { ...files, ...second.fake.saved } });
    await third.controller.bufferRestored;
    expect(third.state().buffer?.bytes).toEqual(bytes(7, 2, 3, 4));
    expect(notes(third.state())).not.toContain("Edits made after");
  });

  it("can't bring back a read that was never saved, and says so once", async () => {
    const storage = memoryStorage();
    const files = { "/a.bin": bytes(1, 2, 3, 4) };
    const first = run(storage, { files, socket: socketWith("EEPROM16", ramp(16)) });
    first.dialogs.open.mockResolvedValue("/a.bin");
    await first.controller.openFile();
    await first.ready("EEPROM16");
    first.controller.run("read");
    await first.idle();

    const second = run(storage, { files });
    await second.controller.bufferRestored;
    // Not /a.bin: that isn't what was on screen any more.
    expect(second.state().buffer).toBeNull();
    expect(notes(second.state())).toContain(
      "The buffer last time was a read of EEPROM16 that was never saved to a file",
    );

    const third = run(storage, { files });
    await third.controller.bufferRestored;
    expect(notes(third.state())).not.toContain("never saved");
  });
});

describe("the backup before a write or erase", () => {
  const OLD = ramp(16, 0x40);

  /** EEPROM16 in the socket holding `OLD`, and a file to write to it. */
  async function rig(options: FakeEngineOptions = {}) {
    const made = setup({
      files: { "/image.bin": ramp(16) },
      socket: socketWith("EEPROM16", OLD.slice()),
      ...options,
    });
    made.dialogs.open.mockResolvedValue("/image.bin");
    await made.controller.openFile();
    await made.ready("EEPROM16");
    const plan = () => {
      const confirm = made.state().confirm;
      return confirm && "backup" in confirm ? confirm.backup : null;
    };
    /** What a write asked for now would do about a backup. */
    const planned = () => {
      made.controller.run("write");
      const found = plan();
      made.controller.dismissConfirm();
      return found;
    };
    const read = async () => {
      made.controller.run("read");
      made.controller.confirm();
      await made.idle();
    };
    const go = async (op: "write" | "erase") => {
      made.controller.run(op);
      made.controller.confirm();
      await made.idle();
    };
    const backups = () => Object.values(made.fake.saved);
    const said = () => made.state().outcome?.details.join(" ") ?? "";
    return { ...made, planned, read, go, backups, said };
  }

  it("saves what was on the chip, and says where", async () => {
    const { go, backups, said, state, fake } = await rig();
    await go("write");
    expect(state().outcome?.title).toBe("Wrote EEPROM16");
    expect(fake.socket?.memory).toEqual(ramp(16));
    expect(backups()).toEqual([OLD]);
    expect(said()).toMatch(/backup folder, as chip-EEPROM16-\S+\.bin\.$/);
    expect(logText(state().log)).toContain(`Backup saved to ${FAKE_BACKUPS}/chip-EEPROM16-`);
    await go("erase");
    expect(backups()).toEqual([OLD, ramp(16)]);
  });

  it("counts a read just done, and saves the chip's bytes and not the edits", async () => {
    const { go, read, planned, backups, controller, state } = await rig();
    expect(planned()).toBe("read");
    await read();
    expect(planned()).toBe("last_read");
    const edited = OLD.slice();
    edited[0] = 0;
    controller.editBuffer(edited, true);
    controller.run("write");
    expect(
      confirmCopy(state().confirm!, {
        size: bufferSizeCheck(state()),
        bufferLength: 16,
        availability: null,
      }).paragraphs.join(" "),
    ).toContain("If you've swapped the chip since, back out and read this one.");
    controller.dismissConfirm();

    const before = logText(state().log).split("-r -").length;
    await go("write");
    expect(logText(state().log).split("-r -").length).toBe(before);
    expect(backups()).toEqual([OLD]);
    // It isn't what's on the chip any more.
    expect(planned()).toBe("read");
  });

  it("stops counting the read once the chip may be another one", async () => {
    const { controller, read, planned, ready, idle, fake } = await rig();
    await read();
    await controller.detect();
    expect(planned()).toBe("read");

    await read();
    await controller.autoDetect(8);
    controller.closeAuto();
    expect(planned()).toBe("read");

    await read();
    controller.selectChip({ name: "EEPROM16", package: null });
    expect(planned()).toBe("last_read");
    await ready("FLASH32@SOIC8");
    await ready("EEPROM16");
    expect(planned()).toBe("read");

    await read();
    fake.failNext({ kind: "chip_id_mismatch", message: "x", device_state: null });
    controller.run("verify");
    await idle();
    expect(planned()).toBe("read");

    // Checks that leave the chip as it was don't matter.
    await read();
    controller.run("blank_check");
    await idle();
    expect(planned()).toBe("last_read");
  });

  it("goes without one only when told to, and only that once", async () => {
    const { controller, idle, planned, backups, fake, state, said } = await rig();
    controller.run("write");
    controller.confirmWithoutBackup();
    await idle();
    expect(last(fake.calls)).toMatchObject({ command: "write", backup: "skip" });
    expect(backups()).toEqual([]);
    expect(said()).not.toContain("backup");
    expect(logText(state().log)).toContain("No backup: you chose to go without.");
    expect(planned()).toBe("read");
  });

  it("skips nothing but a write's or an erase's backup", async () => {
    const { controller, state } = await rig();
    controller.confirmWithoutBackup();
    expect(state().running).toBeNull();
  });

  it("writes nothing when the backup fails, and says how to go on", async () => {
    const { go, said, state, fake } = await rig();
    for (const [op, title] of [
      ["write", "No backup, so nothing was written"],
      ["erase", "No backup, so nothing was erased"],
    ] as const) {
      fake.failBackup({ kind: "minipro", message: "minipro error: Read failed", device_state: null });
      await go(op);
      expect(state().outcome).toMatchObject({ tone: "error", title });
      expect(said()).toContain("Read failed.");
      expect(said()).toContain("without a backup");
      expect(fake.socket?.memory).toEqual(OLD);
    }
  });

  it("stops the backup without asking: the chip hasn't been touched", async () => {
    const { controller, state, idle, fake, said } = await rig();
    fake.hold();
    controller.run("write");
    controller.confirm();
    await soon(() => expect(state().running?.stage).toBe("Reading Code"));
    expect(state().running?.phase).toBe("backup");
    controller.requestCancel();
    expect(state().confirm).toBeNull();
    fake.release();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "warning", title: "Write cancelled" });
    expect(said()).toBe("Nothing on the chip changed.");
    expect(fake.socket?.memory).toEqual(OLD);
  });

  it("names the backup when the write goes wrong after it", async () => {
    const { go, said, state, fake, backups } = await rig();
    fake.socket!.writeProtected = true;
    await go("write");
    expect(state().outcome?.title).toBe("Write failed verification");
    expect(said()).toContain("What was on the chip before is in burnwright's backup folder");
    expect(backups()).toEqual([OLD]);
  });

  it("makes no file of a blank chip", async () => {
    const { go, said, backups } = await rig({
      socket: socketWith("EEPROM16", new Uint8Array(16).fill(0xff)),
    });
    await go("write");
    expect(backups()).toEqual([]);
    expect(said()).toContain("EEPROM16 read as blank before, so there's no backup file.");
  });

  it("never says a locked chip is backed up or blank", async () => {
    const { go, controller, idle, said, state, fake, backups } = await rig();
    fake.socket!.locked = true;
    for (const [op, title] of [
      ["write", "No backup, so nothing was written"],
      ["erase", "No backup, so nothing was erased"],
    ] as const) {
      await go(op);
      expect(state().outcome).toMatchObject({ tone: "error", title });
      expect(said()).toContain("is locked or code-protected, so it can't be read");
      expect(fake.socket?.memory).toEqual(OLD);
    }
    expect(backups()).toEqual([]);

    controller.run("blank_check");
    await idle();
    expect(state().outcome?.title).toBe("Can't tell if the chip is blank");

    controller.run("erase");
    controller.confirmWithoutBackup();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: "Erased EEPROM16" });
    controller.run("blank_check");
    await idle();
    expect(state().outcome?.title).toBe("Chip is blank");
  });

  it("says so when a read came back blank off a locked chip", async () => {
    const { controller, idle, state } = await rig({
      socket: { ...socketWith("EEPROM16", OLD), locked: true },
    });
    controller.run("read");
    if (state().confirm) controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "warning", title: "EEPROM16 is locked" });
  });

  describe("on a PIC", () => {
    const PIC = "PIC16F628A@DIP18";
    const pic = (eeprom: number[], locked = false): FakeEngineOptions => ({
      chips: [{ info: fakeChip(PIC, 16, { eeprom: 4, fuses: "pic" }) }],
      socket: { chip: PIC, memory: OLD.slice(), eeprom: Uint8Array.from(eeprom), locked },
    });
    const on = async (options: FakeEngineOptions) => {
      const made = setup({ files: { "/image.bin": ramp(16) }, ...options });
      made.dialogs.open.mockResolvedValue("/image.bin");
      await made.controller.openFile();
      await made.ready(PIC);
      const run = async (op: "read" | "erase") => {
        made.controller.run(op);
        if (made.state().confirm) made.controller.confirm();
        await made.idle();
        return made.state().outcome;
      };
      return { ...made, run };
    };

    it("never says a protected one is backed up", async () => {
      const { run, controller, fake } = await on(pic([1, 2, 3, 4], true));
      expect(await run("erase")).toMatchObject({ title: "No backup, so nothing was erased" });
      expect(fake.saved).toEqual({});

      const program = await run("read");
      expect(program).toMatchObject({ tone: "warning", title: `${PIC} is locked` });
      expect(program?.details.join(" ")).toContain("every byte came back 00");
      controller.chooseRegion("data");
      expect(await run("read")).toMatchObject({
        tone: "warning",
        title: `${PIC}'s EEPROM may be protected`,
      });
    });

    it("backs up an EEPROM of zeros, and says it may not be real", async () => {
      const { run, fake } = await on(pic([0, 0, 0, 0]));
      expect(await run("erase")).toMatchObject({
        tone: "warning",
        title: `Erased ${PIC}, but the EEPROM backup may be worthless`,
      });
      expect(Object.values(fake.saved)).toHaveLength(2);
    });
  });

  it("opens a backup from its folder and never saves over it", async () => {
    const { go, controller, dialogs, fake, state } = await rig();
    await go("write");
    const [path] = Object.keys(fake.saved);
    dialogs.open.mockResolvedValue(path);
    await controller.openBackup();
    expect(dialogs.open).toHaveBeenLastCalledWith(FAKE_BACKUPS);
    expect(state().buffer).toMatchObject({ bytes: OLD, path: null, source: { kind: "backup", path } });
    expect(unsavedBuffer(state().buffer)).toBeNull();

    // However it was opened.
    await controller.openFile();
    expect(state().buffer?.source.kind).toBe("backup");
    controller.editBuffer(ramp(16, 7), true);
    dialogs.save.mockResolvedValue("/mine.bin");
    await controller.save();
    expect(dialogs.save).toHaveBeenCalledTimes(1);
    expect(fake.saved[path]).toEqual(OLD);
    expect(state().buffer?.path).toBe("/mine.bin");
  });

  it("asks before a backup replaces something unsaved", async () => {
    const { read, controller, state, dialogs } = await rig();
    await read();
    dialogs.open.mockClear();
    await controller.openBackup();
    expect(state().confirm).toMatchObject({ kind: "replace_buffer", by: "backup" });
    controller.confirm();
    await soon(() => expect(dialogs.open).toHaveBeenCalledWith(FAKE_BACKUPS));
  });
});

describe("a microcontroller's EEPROM", () => {
  const MCU = "ATMEGA328P@DIP28";
  const PROGRAM = ramp(16, 1);
  const KEYS = ramp(4, 0x40);
  const chips: FakeChip[] = [
    ...CHIPS,
    {
      info: fakeChip(MCU, 16, {
        protocol: 29,
        memory: { size: 16, unit: "bytes", bytes: 16, data_sizes: [4] },
        eeprom: 4,
      }),
    },
    // Registers a write can't be undone in. Not EEPROM.
    {
      info: fakeChip("FLASH(OTP)", 16, {
        memory: { size: 16, unit: "bytes", bytes: 16, data_sizes: [8] },
      }),
    },
  ];

  async function rig(options: FakeEngineOptions = {}, settings?: SettingsStore) {
    const made = setup(
      {
        chips,
        socket: { chip: MCU, memory: PROGRAM.slice(), eeprom: KEYS.slice() },
        files: { "/keys.bin": ramp(4, 0x70), "/prog.bin": ramp(16, 9) },
        ...options,
      },
      settings,
    );
    await made.ready(MCU);
    const open = async (path: string) => {
      made.dialogs.open.mockResolvedValue(path);
      await made.controller.openFile();
    };
    const go = async (op: "read" | "verify" | "write" | "erase") => {
      made.controller.run(op);
      if (made.state().confirm) made.controller.confirm();
      await made.idle();
    };
    const planned = (op: "write" | "erase") => {
      made.controller.run(op);
      const confirm = made.state().confirm;
      made.controller.dismissConfirm();
      return confirm?.kind === op ? confirm.backup : null;
    };
    return { ...made, open, go, planned };
  }

  it("reads, writes and verifies it, and leaves the program alone", async () => {
    const { controller, state, fake, go, open } = await rig();
    controller.chooseRegion("data");
    await go("read");
    expect(state().buffer?.bytes).toEqual(KEYS);
    expect(state().outcome?.title).toContain("EEPROM");
    expect(bufferSizeCheck(state()).status).toBe("match");
    controller.chooseRegion("code");
    expect(state().buffer).toBeNull();
    controller.chooseRegion("data");
    expect(state().buffer?.bytes).toEqual(KEYS);

    await open("/keys.bin");
    controller.confirm();
    await soon(() => expect(state().buffer?.bytes).toEqual(ramp(4, 0x70)));
    await go("write");
    expect(state().outcome?.title).toBe(`Wrote ${MCU}'s EEPROM`);
    expect(fake.socket?.eeprom).toEqual(ramp(4, 0x70));
    expect(fake.socket?.memory).toEqual(PROGRAM);
    // Only what it replaced was backed up.
    expect(Object.values(fake.saved)).toEqual([KEYS]);
    await go("verify");
    expect(state().outcome?.title).toBe("Verify passed");
    expect(fake.calls.filter((c) => c.kind === "code")).toEqual([]);
  });

  it("backs up both when writing the program or erasing takes the EEPROM", async () => {
    const { state, fake, go, open } = await rig();
    await open("/prog.bin");
    await go("write");
    expect(fake.socket?.memory).toEqual(ramp(16, 9));
    expect(fake.socket?.eeprom).toEqual(new Uint8Array(4).fill(0xff));
    expect(Object.values(fake.saved)).toEqual([PROGRAM, KEYS]);
    expect(state().outcome?.details.join(" ")).toMatch(/\.bin and \S+-data\.bin \(the EEPROM\)\.$/);
    expect(logText(state().log)).toContain("EEPROM backup saved to");
  });

  it("counts earlier reads only when they cover what's at risk", async () => {
    const { controller, go, planned, fake, idle } = await rig();
    await go("read");
    expect(planned("erase")).toBe("read");
    controller.chooseRegion("data");
    await go("read");
    expect(planned("erase")).toBe("last_read");
    expect(planned("write")).toBe("last_read");
    controller.chooseRegion("code");
    expect(planned("write")).toBe("last_read");
    // One failed read, and none of them count.
    fake.failNext({ kind: "minipro", message: "x", device_state: null });
    controller.run("read");
    controller.confirm();
    await idle();
    expect(planned("erase")).toBe("read");
  });

  it("goes back to the program on a chip with no EEPROM, and loses nothing", async () => {
    const { controller, state, go, ready } = await rig();
    controller.chooseRegion("data");
    await go("read");
    for (const chip of ["EEPROM16", "FLASH(OTP)"]) {
      await ready(chip);
      expect(state().region, chip).toBe("code");
      expect(state().buffer, chip).toBeNull();
      controller.chooseRegion("data");
      expect(state().region, chip).toBe("code");
    }
    await ready(MCU);
    controller.chooseRegion("data");
    expect(state().buffer?.bytes).toEqual(KEYS);
  });

  it("asks about either buffer before closing", async () => {
    const { controller, state, go } = await rig();
    controller.chooseRegion("data");
    await go("read");
    controller.chooseRegion("code");
    expect(controller.requestClose()).toBe(false);
    expect(state().confirm).toEqual({ kind: "close", stop: null, unsaved: null, eeprom: "read" });
  });

  it("saves under a name of its own, and isn't what the next run reopens", async () => {
    const storage = memoryStorage();
    const { controller, dialogs, go, open } = await rig({}, settingsStore(storage));
    await open("/prog.bin");
    const before = settingsStore(storage).loadLastBuffer();
    controller.chooseRegion("data");
    await go("read");
    dialogs.save.mockResolvedValue("/mine.bin");
    await controller.save();
    expect(dialogs.save).toHaveBeenLastCalledWith("ATMEGA328P_DIP28-eeprom.bin");
    expect(settingsStore(storage).loadLastBuffer()).toEqual(before);
  });

  it("doesn't switch memory under a running operation", async () => {
    const { controller, state, fake, idle } = await rig();
    fake.hold();
    controller.run("read");
    controller.chooseRegion("data");
    expect(state().region).toBe("code");
    fake.release();
    await idle();
    expect(state().buffer?.bytes).toEqual(PROGRAM);
  });
});

describe("fuses and lock bits", () => {
  const MCU = "ATMEGA328P@DIP28";
  const byte = (name: string, value: number) => ({ name, value, digits: 2 });
  const chips: FakeChip[] = [
    ...CHIPS,
    { info: fakeChip(MCU, 16, { protocol: 29, fuses: "avr" }), id: "0x1E950F" },
    { info: fakeChip("PIC16F628A", 16, { protocol: 24, fuses: "pic" }) },
  ];
  const held = () => ({
    fuses: [byte("lfuse", 0x62), byte("hfuse", 0xd9)],
    user_id: [],
    lock: [byte("lock", 0xff)],
  });

  async function rig(options: FakeEngineOptions = {}) {
    const made = setup({
      chips,
      socket: { chip: MCU, memory: ramp(16), fuses: held() },
      ...options,
    });
    await made.ready(MCU);
    const wrote = () => made.fake.calls.filter((c) => c.command === "writeFuses");
    return { ...made, wrote };
  }
  const NEW = [byte("lfuse", 0xe2), byte("hfuse", 0xd9)];

  it("reads them, asks, and writes only the section that was changed", async () => {
    const { controller, state, fake, idle, wrote } = await rig();
    await controller.readFuses();
    expect(state().fuses).toEqual(held());

    controller.requestFuses("fuses", held().fuses);
    expect(state().confirm).toBeNull();
    controller.requestFuses("fuses", NEW);
    const copy = confirmCopy(state().confirm!, {
      size: { status: "none" },
      bufferLength: null,
      availability: null,
    });
    expect(copy.paragraphs[0]).toBe(
      "This changes lfuse from 0x62 to 0xE2. Nothing else on the chip is written.",
    );
    expect(copy.alternative).toBeUndefined();
    expect(wrote()).toEqual([]);
    controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "ok", title: `Wrote ${MCU}'s fuses` });
    expect(state().outcome?.details.join(" ")).toMatch(/-fuses\.txt \(the fuses\)\.$/);
    expect(fake.socket?.fuses).toEqual({ ...held(), fuses: NEW });
    expect(state().fuses?.fuses).toEqual(NEW);
  });

  it("says what lock bits do before it writes them", async () => {
    const { controller, state, fake, idle } = await rig();
    await controller.readFuses();
    controller.requestFuses("lock", [byte("lock", 0xfc)]);
    const copy = confirmCopy(state().confirm!, {
      size: { status: "none" },
      bufferLength: null,
      availability: null,
    });
    expect(copy.title).toBe(`Write ${MCU}'s lock bits?`);
    expect(copy.paragraphs.join(" ")).toContain("it can't be read back or changed");
    controller.dismissConfirm();
    expect(fake.socket?.fuses).toEqual(held());
    controller.requestFuses("lock", [byte("lock", 0xfc)]);
    controller.confirm();
    await idle();
    expect(fake.socket?.fuses?.lock[0].value).toBe(0xfc);
    expect(fake.socket?.fuses?.fuses).toEqual(held().fuses);
  });

  it("never offers to write them past a chip ID mismatch", async () => {
    const { controller, state, fake, idle } = await rig();
    await controller.readFuses();
    fake.failNext({
      kind: "chip_id_mismatch",
      message: "chip ID mismatch: expected 0x1E950F, found 0x1E9406",
      device_state: null,
    });
    controller.requestFuses("fuses", NEW);
    controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({ title: "Chip ID mismatch", retry: null });
    expect(state().outcome?.details.join(" ")).not.toContain("can carry on");
    expect(fake.socket?.fuses).toEqual(held());
  });

  it("says when they didn't take", async () => {
    const { controller, state, idle } = await rig({
      socket: { chip: MCU, memory: ramp(16), fuses: held(), writeProtected: true },
    });
    await controller.readFuses();
    controller.requestFuses("fuses", NEW);
    controller.confirm();
    await idle();
    expect(state().outcome).toMatchObject({ tone: "error", title: "Fuses didn't take" });
    expect(state().outcome?.details.join(" ")).toContain("backup folder");
    // They could be anything now.
    expect(state().fuses).toBeNull();
  });

  it("forgets them when the chip could be another one", async () => {
    const { controller, state, ready } = await rig();
    await controller.readFuses();
    await ready("EEPROM16");
    expect(state().fuses).toBeNull();
    await ready(MCU);
    await controller.readFuses();
    await controller.detect();
    expect(state().fuses).toBeNull();
  });

  it("leaves them alone on a T76", async () => {
    const { controller, state, fake } = await rig({
      programmer: {
        programmer: "T76",
        firmware: "00.1.17",
        chip: null,
        firmware_status: null,
        firmware_expected: null,
        support_warning: null,
      },
    });
    await controller.readFuses();
    expect(fake.calls.some((c) => c.command === "readFuses")).toBe(false);
    expect(state().fuses).toBeNull();
  });

  describe("after an erase", () => {
    const was = held().fuses;
    const became = [byte("lfuse", 0x62), byte("hfuse", 0xdf)];
    const after = (afterErase: FuseStep, more: Partial<FakeSocket> = {}) =>
      rig({
        files: { "/new.bin": ramp(16, 5) },
        socket: { chip: MCU, memory: ramp(16), fuses: held(), afterErase, ...more },
      });

    it("says it put back the ones that changed, and only those", async () => {
      const { controller, state, idle } = await after({ step: "restored", was, became });
      controller.run("erase");
      controller.confirm();
      await idle();
      expect(state().outcome).toMatchObject({ tone: "ok", title: `Erased ${MCU}` });
      expect(last(state().outcome!.details)).toBe(
        "The erase changed the chip's fuses, so burnwright put them back: hfuse 0xD9.",
      );
    });

    it("isn't green when they wouldn't go back, and says what they were", async () => {
      const { controller, state, idle } = await after({
        step: "changed",
        was,
        became,
        why: "verification failed",
      });
      controller.run("erase");
      controller.confirm();
      await idle();
      expect(state().outcome).toMatchObject({
        tone: "error",
        title: `Erased ${MCU}, but its fuses changed`,
      });
      const text = state().outcome!.details.join(" ");
      expect(text).toContain("to lfuse 0x62 and hfuse 0xDF, and they wouldn't go back: Verification failed.");
      expect(text).toContain("They were lfuse 0x62 and hfuse 0xD9.");
    });

    it("warns when they couldn't be checked", async () => {
      for (const before of [was, null]) {
        const { controller, state, idle } = await after({ step: "unchecked", was: before });
        controller.run("erase");
        controller.confirm();
        await idle();
        expect(state().outcome).toMatchObject({
          tone: "warning",
          title: `Erased ${MCU}, but its fuses weren't checked`,
        });
        expect(state().outcome!.details[0].includes("hfuse 0xD9")).toBe(before !== null);
      }
    });

    it("keeps a failed write's own words, and adds the fuses", async () => {
      const { controller, state, dialogs, idle } = await after(
        { step: "restored", was, became },
        { writeProtected: true },
      );
      dialogs.open.mockResolvedValue("/new.bin");
      await controller.openFile();
      controller.run("write");
      controller.confirm();
      await idle();
      expect(state().outcome?.tone).toBe("error");
      expect(state().outcome?.title).not.toContain("fuses");
      expect(state().outcome?.details.join(" ")).toContain("burnwright put them back: hfuse 0xD9.");
    });
  });

  it("warns that writing or erasing a PIC resets its configuration words", async () => {
    for (const fuses of ["pic", "avr"] as const) {
      const text = confirmCopy(
        { kind: "erase", chip: "X", overrides: NO_OVERRIDES, backup: "read" },
        { size: { status: "none" }, bufferLength: null, availability: null, fuses },
      ).paragraphs.join(" ");
      expect(text.includes("resets a PIC's configuration words"), fuses).toBe(fuses === "pic");
    }
  });
});

describe("comparing the buffer with a second file", () => {
  const files = { "/dump.bin": ramp(16), "/good.bin": ramp(20, 1) };
  async function rig(options: FakeEngineOptions = {}) {
    const made = setup({ files, socket: socketWith("EEPROM16", ramp(16, 5)), ...options });
    const pick = (path: string | null) => made.dialogs.open.mockResolvedValue(path);
    pick("/dump.bin");
    await made.controller.openFile();
    return { ...made, pick };
  }

  it("shows the file, and changes neither", async () => {
    const { controller, state, fake, pick } = await rig();
    const before = state().buffer;
    pick("/good.bin");
    await controller.compareFile();
    expect(state().diff).toEqual({ path: "/good.bin", read: ramp(20, 1) });
    expect(state().buffer).toBe(before);
    expect(fake.saved).toEqual({});
    controller.closeDiff();
    expect(state().diff).toBeNull();
  });

  it("holds the next dump against the same file, until a failed verify needs the space", async () => {
    const { controller, state, pick, ready, idle } = await rig();
    pick("/good.bin");
    await controller.compareFile();
    await ready("EEPROM16");
    controller.run("read");
    await idle();
    expect(state().buffer?.bytes).toEqual(ramp(16, 5));
    expect(state().diff).toMatchObject({ path: "/good.bin" });
    controller.editBuffer(ramp(16, 9), true);
    controller.run("verify");
    await idle();
    expect(state().diff).toMatchObject({ chip: "EEPROM16", after: "verify" });
  });

  it("does nothing without a buffer, a file, or a free moment", async () => {
    const empty = setup({ files });
    await empty.controller.compareFile();
    expect(empty.dialogs.open).not.toHaveBeenCalled();

    const { controller, state, pick, fake, ready, idle } = await rig();
    pick(null);
    await controller.compareFile();
    expect(state().diff).toBeNull();
    pick("/nope.bin");
    await controller.compareFile();
    expect(state().fileError).toContain("Couldn't open nope.bin");
    expect(state().diff).toBeNull();
    await ready("EEPROM16");
    fake.hold();
    controller.run("blank_check");
    pick("/good.bin");
    await controller.compareFile();
    expect(state().diff).toBeNull();
    fake.release();
    await idle();
  });
});
