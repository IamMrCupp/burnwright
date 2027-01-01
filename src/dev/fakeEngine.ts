// A pretend minipro for the device screen: a programmer, a chip database
// and a chip in the socket, all in memory. The Vitest flow tests run
// against it, and `pnpm dev` in a plain browser (no Tauri) uses it so the
// screen can be worked on with no hardware. It is never part of a release
// build.
//
// It answers the way the real engine does, as far as the screen can tell:
// the same progress events, the same error kinds and messages, the size
// and chip ID checks minipro makes, and a write that leaves the chip
// half-done when it's cancelled.
import type {
  AlgorithmFile,
  AlgorithmUser,
  BackupChoice,
  ChangeOptions,
  ChipCheck,
  ChipEntry,
  ChipInfo,
  ChipSearch,
  DeviceInfo,
  Diagnosis,
  EngineError,
  FuseSection,
  FuseSet,
  FuseStep,
  InspectEntropy,
  InspectFinding,
  InspectReport,
  InspectStrings,
  MemoryKind,
  InspectText,
  OperationOptions,
  Programmer,
  SpiDetect,
} from "../lib/engine";
import { algorithmUser, programmerFromModel } from "../lib/engine";
import type { DeviceEngine } from "../lib/device/controller";

/** A chip in the fake database. */
export interface FakeChip {
  info: ChipInfo;
  /** Its chip ID, e.g. "0xEF4016". Without one, minipro can't check it. */
  id?: string;
  /** Listed, but `chipInfo` fails the way minipro does on an entry it can't parse. */
  unreadable?: boolean;
}

/** What's in the socket. */
export interface FakeSocket {
  /** The database name of the chip that is really there. */
  chip: string;
  memory: Uint8Array;
  /** The EEPROM, for a chip that has one. Default: blank. */
  eeprom?: Uint8Array;
  /** Its fuses. Without them, reading fails as for a chip minipro has none for. */
  fuses?: FuseSet;
  /** What's said about the fuses after an erase, or the one before a write. */
  afterErase?: FuseStep;
  /**
   * It can't be read: every byte comes back `FF`, as off an AVR, or `00` if
   * it's a PIC. An erase unlocks it.
   */
  locked?: boolean;
  /** Writes and erases don't take: the read-back then fails. */
  writeProtected?: boolean;
  /** Pins that get a logic test wrong, for a logic chip. */
  deadPins?: number[];
  /** Socket pins that don't make contact, for the pin test. */
  badPins?: number[];
}

export interface FakeEngineOptions {
  /** The programmer on USB; `null` for none. Default: a T48. */
  programmer?: DeviceInfo | null;
  /** More programmers on USB beside `programmer`, which can then be picked between. */
  alsoPlugged?: DeviceInfo[];
  /** The chip database. Default: `FAKE_CHIPS`. */
  chips?: FakeChip[];
  /** The chip in the socket; `null` for an empty socket. */
  socket?: FakeSocket | null;
  /** What `diagnoseProgrammer` answers. */
  diagnosis?: Diagnosis;
  /**
   * An `algorithm.xml` that exists where minipro looks on its own. Default:
   * none, as on a machine where nobody has installed one. Only a T56 or T76
   * cares, and they look in the same place.
   */
  algorithmFile?: string | null;
  /** Paths that hold a usable algorithm file, for `setAlgorithmPath`. */
  algorithmFiles?: string[];
  /** Files `loadImage` can open, by path. */
  files?: Record<string, Uint8Array>;
  /** Milliseconds between progress steps. Default 0: as fast as the event loop. */
  stepMs?: number;
  /** Progress steps per stage. Default 4. */
  steps?: number;
}

/** One call the fake received, for tests to assert on. */
export interface FakeCall {
  /** Whose algorithm file, for the two commands that ask. */
  programmer?: AlgorithmUser;
  command: string;
  /** The memory a read, write or verify was for. */
  kind?: MemoryKind;
  /** The section `writeFuses` was for. */
  section?: FuseSection;
  part?: string;
  options?: Pick<OperationOptions, "ignoreChipId" | "ignoreSize" | "spiSpeed">;
  pinCheck?: boolean;
  path?: string;
  /** The format `saveImage` was told to write, when it was told. */
  format?: string;
  /** The pin count `detectSpi` was asked for. */
  pins?: number;
  /** What a write or erase was told to do about a backup. */
  backup?: BackupChoice;
}

export interface FakeEngine extends DeviceEngine {
  /** Every call so far, in order. */
  calls: FakeCall[];
  /** The programmer on USB, or the one in use of several. Assign to plug one in or pull it. */
  programmer: DeviceInfo | null;
  /** What's on USB when there's more than one, by id. Assign to pull one. */
  bus: { id: string; device: DeviceInfo }[];
  /** The `usb` the last `detect` was given. */
  usb: string | null;
  /** The chip in the socket. Assign to swap it. */
  socket: FakeSocket | null;
  /** Files written by `saveImage`, by path. */
  saved: Record<string, Uint8Array>;
  /** Make running operations wait at their next progress step. */
  hold(): void;
  /** Let held operations go on. */
  release(): void;
  /** Fail the next device operation with `error`, before it touches the chip. */
  failNext(error: EngineError): void;
  /** Fail the next backup with `error`: the write or erase it's for never starts. */
  failBackup(error: EngineError): void;
  /** The algorithm files chosen with `setAlgorithmPath`. */
  algorithmPaths: Record<AlgorithmUser, string | null>;
  /**
   * What a scan of the buffer reports. Assign to change it, or to throw the
   * way a scan that died does. Default: `fakeScan`.
   */
  scan: (bytes: Uint8Array) => InspectReport;
}

/** Where backups go. */
export const FAKE_BACKUPS = "/Users/you/Library/Application Support/burnwright/backups";

/** Where the bundled T76 minipro looks when no file is chosen. */
export const FAKE_ALGORITHM_DEFAULT = "/usr/local/share/minipro/algorithm.xml";

const T48: DeviceInfo = {
  programmer: "T48",
  firmware: "01.1.32",
  chip: null,
  firmware_status: null,
  firmware_expected: null,
  support_warning: "T48 support is not yet complete!",
};

/** The pins a part sits in: its DIP count, or the number in its package name ("SOIC8"). */
function pinCount(info: ChipInfo): number | null {
  const digits = info.package?.match(/(\d+)$/);
  if (digits) return Number(digits[1]);
  const socket = info.socket;
  return socket?.kind === "dip" ? socket.pins : null;
}

/** A database entry for a memory chip of `bytes` bytes; `extra` overrides any field. */
export function fakeChip(
  name: string,
  bytes: number,
  extra: Partial<ChipInfo> = {},
): ChipInfo {
  const pkg = name.includes("@") ? name.slice(name.indexOf("@") + 1) : null;
  return {
    name,
    package: pkg,
    kind: "programmable",
    available_on: ["tl866ii", "t48", "t56"],
    memory: { size: bytes, unit: "bytes", bytes, data_sizes: [] },
    eeprom: null,
    fuses: null,
    socket: { kind: "dip", pins: 8 },
    icsp: null,
    protocol: 3,
    read_buffer_size: 4096,
    write_buffer_size: 256,
    details: [],
    ...extra,
  };
}

/**
 * A small database with one of each kind of chip the screen treats
 * differently. The entries follow what minipro 0.7.4 prints for the real
 * parts (see `crates/engine/fixtures/minipro/chips`).
 */
export const FAKE_CHIPS: FakeChip[] = [
  { info: fakeChip("W25Q32BV@SOIC8", 4_194_304, { icsp: "ICP009.JPG", available_on: ["tl866ii", "t48", "t56", "t76"] }), id: "0xEF4016" },
  { info: fakeChip("W25Q32BV", 4_194_304, { icsp: "ICP009.JPG" }), id: "0xEF4016" },
  { info: fakeChip("W25Q64BV@SOIC8", 8_388_608, { icsp: "ICP009.JPG" }), id: "0xEF4017" },
  { info: fakeChip("MX25L3206E@SOP8", 4_194_304, { icsp: "ICP009.JPG" }), id: "0xC22016" },
  { info: fakeChip("AT24C02", 256, { protocol: 1, read_buffer_size: 256, write_buffer_size: 8 }) },
  {
    info: fakeChip("AT28C256", 32_768, {
      socket: { kind: "dip", pins: 28 },
      protocol: 6,
      read_buffer_size: 1024,
      write_buffer_size: 64,
    }),
  },
  { info: fakeChip("AT28C256E", 32_768), unreadable: true },
  {
    info: fakeChip("M27C256B@DIP28", 32_768, {
      socket: { kind: "dip", pins: 28 },
      protocol: 7,
      read_buffer_size: 1024,
      write_buffer_size: 128,
      details: [
        { label: "VPP programming voltage", value: "13V" },
        { label: "VDD write voltage", value: "6.5V" },
        { label: "VCC verify voltage", value: "5V" },
        { label: "Pulse delay", value: "100us" },
      ],
    }),
  },
  {
    info: fakeChip("ATMEGA328P@DIP28", 32_768, {
      memory: { size: 32_768, unit: "bytes", bytes: 32_768, data_sizes: [1024] },
      eeprom: 1024,
      fuses: "avr",
      socket: { kind: "dip", pins: 28 },
      icsp: "ICP007.JPG",
      protocol: 29,
      read_buffer_size: 256,
      write_buffer_size: 128,
    }),
    id: "0x1E950F",
  },
  {
    info: fakeChip("TC58DVG02D5TAI0@TSOP48", 138_412_032, {
      socket: { kind: "adapter", image: "Adapter008.JPG" },
      protocol: 45,
      read_buffer_size: 8448,
      write_buffer_size: 2112,
    }),
  },
  {
    info: fakeChip("DS35M2GB(x4)@SOP16", 0, {
      available_on: ["t56"],
      memory: { size: 0, unit: "bytes", bytes: null, data_sizes: [131_102] },
      socket: { kind: "dip", pins: 16 },
      protocol: 45,
      read_buffer_size: 8704,
      write_buffer_size: 2176,
    }),
  },
  {
    info: fakeChip("GAL16V8D", 0, {
      memory: { size: 2194, unit: "bits", bytes: null, data_sizes: [] },
      socket: { kind: "dip", pins: 20 },
      protocol: 42,
      read_buffer_size: 0,
      write_buffer_size: 0,
      details: [{ label: "VPP programming voltage", value: "16V" }],
    }),
  },
  {
    info: {
      name: "7400",
      package: null,
      kind: "logic",
      available_on: [],
      memory: null,
      eeprom: null,
      fuses: null,
      socket: { kind: "dip", pins: 14 },
      icsp: null,
      protocol: null,
      read_buffer_size: null,
      write_buffer_size: null,
      details: [
        { label: "VCC voltage", value: "5V" },
        { label: "Vector count", value: "4" },
      ],
    },
  },
];

function entryOf(chip: FakeChip): ChipEntry {
  return { name: chip.info.name, package: chip.info.package, custom: chip.unreadable ?? false };
}

function hex(value: number, digits: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
}

function engineError(
  kind: EngineError["kind"],
  message: string,
  device_state: EngineError["device_state"] = null,
): EngineError {
  return { kind, message, device_state };
}

/** The formats the pretend scanner knows, by the bytes each starts with. */
const FAKE_SIGNATURES: readonly {
  magic: readonly number[];
  kind: string;
  description: string;
  /** How long the pretend finding is; `null` for one the scanner can't size. */
  size: number | null;
}[] = [
  {
    magic: [0x27, 0x05, 0x19, 0x56],
    kind: "uimage",
    description: "uImage firmware image, header size: 64 bytes, OS: Linux, CPU: MIPS32",
    size: 64,
  },
  {
    magic: [0x1f, 0x8b, 0x08],
    kind: "gzip",
    description: "gzip compressed data, operating system: Unix",
    size: null,
  },
  {
    magic: [0x68, 0x73, 0x71, 0x73],
    kind: "squashfs",
    description:
      "SquashFS file system, little endian, version: 4.0, compression: xz, image size: 1048576 bytes",
    size: 0x100000,
  },
];

/**
 * A pretend scan: finds the few formats in `FAKE_SIGNATURES` by their first
 * bytes and reports them the way the real scanner words its findings. It
 * checks nothing past those bytes, which the real one does.
 */
export function fakeScan(bytes: Uint8Array): InspectReport {
  const findings: InspectFinding[] = [];
  for (let offset = 0; offset < bytes.length; offset++) {
    const found = FAKE_SIGNATURES.find((signature) =>
      signature.magic.every((byte, i) => bytes[offset + i] === byte),
    );
    if (!found) continue;
    const fits = found.size !== null && offset + found.size <= bytes.length;
    findings.push({
      offset,
      size: fits ? found.size : null,
      kind: found.kind,
      description: found.description,
      confidence: found.kind === "gzip" ? "medium" : "high",
    });
    offset += found.magic.length - 1;
  }
  return { len: bytes.length, findings, entropy: entropyOf(bytes), strings: stringsOf(bytes) };
}

/**
 * Each block's entropy, by the sum the real scanner does
 * (`inspect::entropy`): at most 1,024 blocks of at least 256 bytes, a power
 * of two each, in thousandths of a bit. The findings here are pretend; this
 * isn't, so the strip in the preview is the strip the app would draw.
 */
export function entropyOf(bytes: Uint8Array): InspectEntropy {
  let block = 256;
  while (block * 1024 < bytes.length) block *= 2;
  const millibits: number[] = [];
  const counts = new Uint32Array(256);
  for (let start = 0; start < bytes.length; start += block) {
    const end = Math.min(start + block, bytes.length);
    counts.fill(0);
    for (let i = start; i < end; i++) counts[bytes[i]]++;
    let bits = 0;
    for (const count of counts) {
      if (count === 0) continue;
      const p = count / (end - start);
      bits -= p * Math.log2(p);
    }
    millibits.push(Math.min(8000, Math.max(0, Math.round(bits * 1000))));
  }
  return { block, millibits };
}

/** What counts as a character: printable ASCII, space included, and tab. */
function printable(byte: number): boolean {
  return (byte >= 0x20 && byte <= 0x7e) || byte === 0x09;
}

/**
 * The strings in `bytes`, by the search the real scanner does
 * (`inspect::strings`): runs of four or more printable characters, one byte
 * each or two with a zero after, in offset order. At most `limit` are
 * listed; past that the shortest go first, up to 16 characters, and then the
 * list is cut. Like the entropy, this part of the preview isn't pretend.
 */
export function stringsOf(bytes: Uint8Array, limit = 20_000): InspectStrings {
  const runs: { offset: number; chars: number; wide: boolean }[] = [];
  for (let at = 0; at < bytes.length; ) {
    if (!printable(bytes[at])) {
      at++;
      continue;
    }
    const start = at;
    while (at < bytes.length && printable(bytes[at])) at++;
    if (at - start >= 4) runs.push({ offset: start, chars: at - start, wide: false });
  }
  const wide = (at: number) => at + 1 < bytes.length && printable(bytes[at]) && bytes[at + 1] === 0;
  for (let at = 0; at + 1 < bytes.length; ) {
    if (!wide(at)) {
      at++;
      continue;
    }
    const start = at;
    while (wide(at)) at += 2;
    if ((at - start) / 2 >= 4) runs.push({ offset: start, chars: (at - start) / 2, wide: true });
  }
  // One list in offset order; where both kinds start on a byte, the
  // one-byte string comes first.
  runs.sort((a, b) => a.offset - b.offset || Number(a.wide) - Number(b.wide));

  let minChars = 4;
  let cut = false;
  let found: InspectText[] = [];
  for (const run of runs) {
    if (run.chars < minChars) continue;
    while (found.length >= limit && minChars < 16) {
      minChars++;
      found = found.filter((text) => text.chars >= minChars);
    }
    if (run.chars < minChars) continue;
    if (found.length >= limit) {
      cut = true;
      continue;
    }
    const step = run.wide ? 2 : 1;
    let text = "";
    for (let i = 0; i < Math.min(run.chars, 120); i++) {
      text += String.fromCharCode(bytes[run.offset + i * step]);
    }
    found.push({
      offset: run.offset,
      chars: run.chars,
      encoding: run.wide ? "utf16le" : "ascii",
      text,
    });
  }
  return { min_chars: minChars, total: runs.length, cut, found };
}

export function createFakeEngine(options: FakeEngineOptions = {}): FakeEngine {
  const chips = options.chips ?? FAKE_CHIPS;
  const files = options.files ?? {};
  const stepMs = options.stepMs ?? 0;
  const steps = Math.max(1, options.steps ?? 4);
  const diagnosis: Diagnosis = options.diagnosis ?? {
    os: "macos",
    programmers: [],
    probe_error: null,
  };

  let held: Promise<void> | null = null;
  let letGo: () => void = () => {};
  let nextFailure: EngineError | null = null;
  let backupFailure: EngineError | null = null;
  /** The last read of a chip, until something could have changed or swapped it. */
  let lastReads: { part: string; kind: MemoryKind; data: Uint8Array }[] = [];
  let backups = 0;

  const find = (name: string) => chips.find((c) => c.info.name === name);

  const algorithmFiles = new Set(options.algorithmFiles ?? []);
  const installed = options.algorithmFile ?? null;
  if (installed !== null) algorithmFiles.add(installed);

  function algorithmStatus(user: AlgorithmUser): AlgorithmFile {
    const configured = fake.algorithmPaths[user];
    if (configured !== null) {
      return {
        configured,
        found: algorithmFiles.has(configured) ? configured : null,
        default_path: FAKE_ALGORITHM_DEFAULT,
      };
    }
    return { configured: null, found: installed, default_path: FAKE_ALGORITHM_DEFAULT };
  }

  /**
   * A T56 or T76 loads a bitstream from its algorithm file before anything
   * else, and stops there without one. The lines are minipro's.
   */
  function loadAlgorithm(programmer: DeviceInfo, opts: OperationOptions) {
    const user = algorithmUser(programmerFromModel(programmer.programmer));
    if (!user) return;
    const status = algorithmStatus(user);
    if (status.found !== null) return;
    const lines =
      status.configured !== null
        ? [`${status.configured}: No such file or directory`]
        : [
            `${FAKE_ALGORITHM_DEFAULT}: No such file or directory`,
            "algorithm.xml: No such file or directory",
          ];
    for (const message of lines) opts.onProgress?.({ type: "info", message });
    opts.onProgress?.({ type: "info", message: "An error occurred while sending bitstream." });
    throw engineError(
      "missing_algorithms",
      `minipro can't open the algorithm file: ${lines[0]}`,
    );
  }

  /** One progress step: wait if held, wait `stepMs`, then stop if cancelled. */
  async function step(operation: string, mutates: boolean, signal?: AbortSignal) {
    if (held) await held;
    if (stepMs > 0) await new Promise((resolve) => setTimeout(resolve, stepMs));
    else await Promise.resolve();
    if (signal?.aborted) {
      throw engineError(
        "cancelled",
        mutates
          ? `${operation} cancelled: the device may be in an inconsistent state`
          : `${operation} cancelled`,
        mutates ? "may_be_inconsistent" : "unchanged",
      );
    }
  }

  /** A stage with a percentage, calling `at` after each step with the fraction done. */
  async function stage(
    name: "read" | "write" | "verify" | "blank_check" | "erase",
    label: string,
    operation: string,
    mutates: boolean,
    opts: OperationOptions,
    at?: (fraction: number) => void,
  ) {
    opts.onProgress?.({ type: "stage_started", stage: name, label });
    for (let i = 1; i <= steps; i++) {
      await step(operation, mutates, opts.signal);
      at?.(i / steps);
      opts.onProgress?.({
        type: "progress",
        stage: name,
        percent: Math.round((i / steps) * 100),
      });
    }
    opts.onProgress?.({ type: "stage_finished", stage: name, seconds: 0.5 });
  }

  /**
   * What every operation on the chip starts with: the command line, the
   * programmer, then minipro's chip ID check. Returns the selected part and
   * the socket.
   */
  function open(part: string, flags: string, opts: OperationOptions) {
    const speed = opts.spiSpeed ? ` -o speed=${opts.spiSpeed}` : "";
    const overrides = `${speed}${opts.ignoreChipId ? " -y" : ""}${opts.ignoreSize ? " -s" : ""}`;
    opts.onProgress?.({
      type: "command",
      line: `minipro -p ${/^[\w@.+-]+$/.test(part) ? part : `'${part}'`}${overrides} ${flags}`,
    });
    if (nextFailure) {
      const failure = nextFailure;
      nextFailure = null;
      opts.onProgress?.({ type: "error", message: failure.message });
      throw failure;
    }
    const programmer = fake.programmer;
    if (!programmer) {
      opts.onProgress?.({ type: "error", message: "No programmer found." });
      throw engineError("no_programmer", "no programmer detected");
    }
    opts.onProgress?.({
      type: "info",
      message: `Found ${programmer.programmer} ${programmer.firmware ?? ""}`.trim(),
    });
    const selected = find(part);
    if (!selected || selected.unreadable) {
      const message = `Device ${part} not found!`;
      opts.onProgress?.({ type: "error", message });
      throw engineError("minipro", message);
    }
    loadAlgorithm(programmer, opts);
    const socket = fake.socket;
    if (!socket) {
      const message = "Overcurrent protection!";
      opts.onProgress?.({ type: "error", message });
      throw engineError("minipro", message);
    }
    const inSocket = find(socket.chip);
    if (selected.id && inSocket?.id && selected.id !== inSocket.id) {
      if (!opts.ignoreChipId) {
        opts.onProgress?.({
          type: "error",
          message: `Invalid Chip ID: expected ${selected.id}, got ${inSocket.id} (${inSocket.info.name})`,
        });
        throw engineError(
          "chip_id_mismatch",
          `chip ID mismatch: expected ${selected.id}, found ${inSocket.id} (${inSocket.info.name})`,
        );
      }
      opts.onProgress?.({
        type: "warning",
        message: `WARNING: Chip ID mismatch: expected ${selected.id}, got ${inSocket.id} (${inSocket.info.name})`,
      });
    } else if (selected.id) {
      opts.onProgress?.({ type: "info", message: `Chip ID: ${selected.id}  OK` });
    }
    return { selected, socket };
  }

  /** The bytes behind one of the socketed chip's memories. */
  function memoryOf(socket: FakeSocket, selected: FakeChip, kind: MemoryKind): Uint8Array {
    if (kind !== "data") return socket.memory;
    return (socket.eeprom ??= new Uint8Array(selected.info.eeprom ?? 0).fill(0xff));
  }

  /** What a locked `part` answers a read with. */
  const lockedByte = (part: string) => (find(part)?.info.fuses === "pic" ? 0 : 0xff);

  /** All of one memory, as a read gives it. */
  async function readChip(
    part: string,
    kind: MemoryKind,
    opts: OperationOptions,
  ): Promise<Uint8Array> {
    const { selected, socket } = open(part, `-c ${kind} -r -`, opts);
    await stage("read", kind === "data" ? "Reading Data" : "Reading Code", "read", false, opts);
    const memory = memoryOf(socket, selected, kind);
    const size = kind === "data" ? selected.info.eeprom : selected.info.memory?.bytes;
    const data = new Uint8Array(size ?? memory.length).fill(
      socket.locked ? lockedByte(part) : 0xff,
    );
    if (!socket.locked) data.set(memory.subarray(0, data.length));
    return data;
  }

  /**
   * What `engine::Bench` does before a write or erase, for the memories it
   * puts at risk. Uses up the last reads.
   */
  async function backUp(part: string, change: MemoryKind | "erase", opts: ChangeOptions) {
    const kept = lastReads;
    lastReads = [];
    if (opts.backup === "skip") return;
    opts.onProgress?.({ type: "backup", step: "started" });
    if (backupFailure) {
      const failure = backupFailure;
      backupFailure = null;
      opts.onProgress?.({ type: "error", message: failure.message });
      throw failure;
    }
    if (fake.socket?.locked) {
      throw engineError("chip_locked", `${part} is locked, so what's on it can't be read`);
    }
    // `failNext` is about the operation, not its backup.
    const failure = nextFailure;
    nextFailure = null;
    const regions: MemoryKind[] =
      change === "data" ? ["data"] : find(part)?.info.eeprom ? ["code", "data"] : ["code"];
    const images: { region: MemoryKind; data: Uint8Array }[] = [];
    for (const region of regions) {
      const read = kept.find((k) => k.part === part && k.kind === region);
      const data =
        opts.backup === "last_read" && read
          ? read.data
          : await readChip(part, region, { ...opts, ignoreSize: false });
      if (!data.every((byte) => byte === 0xff)) images.push({ region, data });
    }
    nextFailure = failure;
    if (images.length === 0) {
      opts.onProgress?.({ type: "backup", step: "blank" });
      return;
    }
    const name = part.replace(/[^A-Za-z0-9._@-]/g, "_");
    for (const { region, data } of images) {
      backups += 1;
      const suffix = region === "data" ? "-data" : "";
      const path = `${FAKE_BACKUPS}/chip-${name}-20261229T08000${backups}Z${suffix}.bin`;
      fake.saved[path] = Uint8Array.from(data);
      opts.onProgress?.({ type: "backup", step: "saved", path, region });
      if (region === "data" && lockedByte(part) === 0 && data.every((byte) => byte === 0)) {
        opts.onProgress?.({ type: "read_locked", reads_as: 0, sure: false });
      }
    }
  }

  /** minipro's image size check. Returns how many bytes it works on. */
  function checkImage(
    selected: FakeChip,
    kind: MemoryKind,
    data: ArrayLike<number>,
    opts: OperationOptions,
  ) {
    const size =
      (kind === "data" ? selected.info.eeprom : selected.info.memory?.bytes) ?? data.length;
    if (data.length === size) return size;
    if (!opts.ignoreSize) {
      opts.onProgress?.({
        type: "error",
        message: `Incorrect file size: ${data.length} (needed ${size}, use -s/S to ignore)`,
      });
      throw engineError(
        "size_mismatch",
        `the image is ${data.length} bytes and the chip takes ${size}`,
      );
    }
    opts.onProgress?.({
      type: "warning",
      message: `Warning: Incorrect file size: ${data.length} (needed ${size})`,
    });
    return Math.min(data.length, size);
  }

  /** Compare the chip with `data` over `length` bytes, the way minipro reports it. */
  function compare(memory: Uint8Array, data: ArrayLike<number>, length: number, opts: OperationOptions) {
    for (let i = 0; i < length; i++) {
      const device = memory[i] ?? 0xff;
      if (device !== data[i]) {
        const message = `Verification failed at address ${hex(i, 4)}: File=${hex(data[i], 2)}, Device=${hex(device, 2)}`;
        opts.onProgress?.({ type: "error", message });
        throw engineError("verify_failed", message);
      }
    }
    opts.onProgress?.({ type: "info", message: "Verification OK" });
  }

  const onUsb = options.programmer === undefined ? T48 : options.programmer;
  const fake: FakeEngine = {
    calls: [],
    programmer: onUsb,
    bus:
      onUsb && options.alsoPlugged
        ? [onUsb, ...options.alsoPlugged].map((device, i) => ({
            id: `a466:${device.programmer === "T76" ? "1a86" : "0a53"}@1-${i + 1}`,
            device,
          }))
        : [],
    usb: null,
    socket: options.socket === undefined ? null : options.socket,
    saved: {},
    hold() {
      if (!held) {
        held = new Promise((resolve) => {
          letGo = resolve;
        });
      }
    },
    release() {
      held = null;
      letGo();
    },
    failNext(error) {
      nextFailure = error;
    },
    failBackup(error) {
      backupFailure = error;
    },
    algorithmPaths: { t56: null, t76: null },

    async algorithmFile(programmer) {
      fake.calls.push({ command: "algorithmFile", programmer });
      return algorithmStatus(programmer);
    },

    async setAlgorithmPath(programmer, path) {
      fake.calls.push({ command: "setAlgorithmPath", programmer, path: path ?? undefined });
      fake.algorithmPaths[programmer] = path === null || path === "" ? null : path;
      return algorithmStatus(programmer);
    },

    // Not in `calls`: it's part of every detect.
    async listProgrammers() {
      return fake.bus.map(({ id, device }) => ({
        id,
        port: id.split("@")[1],
        model: fake.bus.length > 1 ? device.programmer : null,
        models: device.programmer === "T76" ? "T76" : "TL866II+ / T48 / T56",
      }));
    },

    async detect(usb = null, opts = {}) {
      fake.calls.push({ command: "detect" });
      lastReads = [];
      fake.usb = usb;
      if (usb !== null) fake.programmer = fake.bus.find((p) => p.id === usb)?.device ?? null;
      opts.onProgress?.({ type: "command", line: "minipro -k" });
      await step("operation", false, opts.signal);
      const programmer = fake.programmer;
      if (!programmer) {
        opts.onProgress?.({ type: "info", message: "[No programmer found]" });
        throw engineError("no_programmer", "no programmer detected");
      }
      opts.onProgress?.({
        type: "info",
        message: `${programmer.programmer.toLowerCase()}: ${programmer.programmer}`,
      });
      opts.onProgress?.({ type: "command", line: "minipro -V" });
      opts.onProgress?.({
        type: "info",
        message: `Found ${programmer.programmer} ${programmer.firmware ?? ""}`.trim(),
      });
      return programmer;
    },

    async diagnoseProgrammer() {
      fake.calls.push({ command: "diagnoseProgrammer" });
      return diagnosis;
    },

    async searchChips(_programmer: Programmer, query: string, limit = 50): Promise<ChipSearch> {
      fake.calls.push({ command: "searchChips" });
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      const first = words[0] ?? "";
      const rank = (name: string) => {
        const lower = name.toLowerCase();
        if (lower === query.trim().toLowerCase()) return 0;
        return lower.startsWith(first) ? 1 : 2;
      };
      const matches = chips
        .map(entryOf)
        .filter((entry) => words.every((w) => entry.name.toLowerCase().includes(w)))
        .map((entry, order) => ({ entry, order }))
        .sort((a, b) => rank(a.entry.name) - rank(b.entry.name) || a.order - b.order)
        .map(({ entry }) => entry);
      return { total: matches.length, chips: matches.slice(0, limit) };
    },

    async chipInfo(_programmer: Programmer, name: string): Promise<ChipInfo> {
      fake.calls.push({ command: "chipInfo", part: name });
      const chip = find(name);
      if (!chip) throw engineError("unknown_chip", `minipro has no chip called ${name}`);
      if (chip.unreadable) {
        throw engineError(
          "minipro",
          `minipro error: minipro can't read its database entry for ${name}: An error occurred while parsing XML database.`,
        );
      }
      return chip.info;
    },

    async checkChip(part, pinCheck = false, opts = {}): Promise<ChipCheck> {
      fake.calls.push({ command: "checkChip", part, pinCheck });
      // `-D` reports a mismatch as a result, not as a failure.
      const { selected, socket } = open(part, pinCheck ? "-D -z" : "-D", {
        ...opts,
        ignoreChipId: true,
        onProgress: (event) => {
          if (event.type !== "warning") opts.onProgress?.(event);
        },
      });
      await step("operation", false, opts.signal);
      const device = { ...(fake.programmer as DeviceInfo), chip: part };
      const bad = socket.badPins ?? [];
      if (pinCheck && bad.length > 0) {
        for (const pin of bad) {
          opts.onProgress?.({ type: "error", message: `Bad contact on pin:${pin}` });
        }
        return { device, chip_id: null, pins: { status: "bad_contact", pins: bad } };
      }
      const pins = pinCheck ? ({ status: "passed" } as const) : null;
      const inSocket = find(socket.chip);
      if (!selected.id) return { device, chip_id: { status: "no_chip_id" }, pins };
      if (inSocket?.id && inSocket.id !== selected.id) {
        return {
          device,
          chip_id: {
            status: "mismatch",
            expected: selected.id,
            found: inSocket.id,
            detected: inSocket.info.name,
          },
          pins,
        };
      }
      return { device, chip_id: { status: "match", id: selected.id }, pins };
    },

    async detectSpi(pins, opts = {}): Promise<SpiDetect> {
      fake.calls.push({ command: "detectSpi", pins });
      lastReads = [];
      opts.onProgress?.({ type: "command", line: `minipro -a ${pins}` });
      if (nextFailure) {
        const failure = nextFailure;
        nextFailure = null;
        opts.onProgress?.({ type: "error", message: failure.message });
        throw failure;
      }
      const programmer = fake.programmer;
      if (!programmer) {
        opts.onProgress?.({ type: "error", message: "No programmer found." });
        throw engineError("no_programmer", "no programmer detected");
      }
      opts.onProgress?.({
        type: "info",
        message: `Found ${programmer.programmer} ${programmer.firmware ?? ""}`.trim(),
      });
      loadAlgorithm(programmer, opts);
      await step("operation", false, opts.signal);
      // A 25-series flash answers in a layout of its own pin count; anything
      // else, or nothing, reads back as all ones.
      const inSocket = fake.socket ? find(fake.socket.chip) : undefined;
      const id =
        inSocket?.id && pinCount(inSocket.info) === pins ? inSocket.id : "0xFFFFFF";
      opts.onProgress?.({ type: "info", message: `Autodetecting device (ID:${id})` });
      const found = chips
        .filter((c) => c.id === id && pinCount(c.info) === pins)
        .map(entryOf);
      opts.onProgress?.({ type: "info", message: `${found.length} device(s) found.` });
      return { device: { ...programmer, chip: null }, id, chips: found };
    },

    async logicTest(part, opts = {}) {
      fake.calls.push({ command: "logicTest", part });
      lastReads = [];
      const { socket } = open(part, "-T", opts);
      await step("operation", false, opts.signal);
      const dead = socket.deadPins ?? [];
      // A 7400: four NAND gates, inputs then output.
      const vectors = [
        ["0", "0", "H"],
        ["0", "1", "H"],
        ["1", "0", "H"],
        ["1", "1", "L"],
      ].map(([a, b, y]) => {
        const expected = `${a}${b}${y}${a}${b}${y}G${y}${a}${b}${y}${a}${b}V`;
        return { expected, wrong: dead.filter((pin) => "HLZ".includes(expected[pin - 1])) };
      });
      const errors = vectors.reduce((sum, v) => sum + v.wrong.length, 0);
      opts.onProgress?.(
        errors > 0
          ? { type: "error", message: `Logic test failed: ${errors} errors encountered.` }
          : { type: "info", message: "Logic test successful." },
      );
      return { pins: 14, vectors };
    },

    async read(part, kind, opts = {}) {
      fake.calls.push({ command: "read", part, kind, options: pick(opts) });
      const earlier = lastReads.filter((k) => k.part === part && k.kind !== kind);
      lastReads = [];
      const data = await readChip(part, kind, opts);
      const reads_as = lockedByte(part);
      if (fake.socket?.locked) {
        opts.onProgress?.({
          type: "read_locked",
          reads_as,
          sure: reads_as === 0xff || kind === "code",
        });
      }
      lastReads = [...earlier, { part, kind, data }];
      return Array.from(data);
    },

    async write(part, kind, data, opts = {}) {
      fake.calls.push({ command: "write", part, kind, options: pick(opts), backup: opts.backup });
      await backUp(part, kind, opts);
      const eeprom = kind === "data";
      const { selected, socket } = open(part, `-c ${kind}${eeprom ? " -e" : ""} -w -`, opts);
      const length = checkImage(selected, kind, data, opts);
      const live = !socket.writeProtected;
      const memory = memoryOf(socket, selected, kind);
      // The whole chip goes first, unless minipro is told to leave it (`-e`).
      if (!eeprom) {
        await stage("erase", "Erasing", "write", true, opts, () => {
          if (!live) return;
          socket.memory.fill(0xff);
          socket.eeprom?.fill(0xff);
          socket.locked = false;
        });
        if (socket.afterErase) opts.onProgress?.({ type: "fuses", ...socket.afterErase });
      }
      let written = 0;
      await stage("write", eeprom ? "Writing Data" : "Writing Code", "write", true, opts, (fraction) => {
        const upTo = Math.min(Math.round(length * fraction), memory.length);
        if (live) for (; written < upTo; written++) memory[written] = data[written];
      });
      await stage("verify", eeprom ? "Reading Data" : "Reading Code", "write", true, opts);
      compare(memory, data, Math.min(length, memory.length), opts);
    },

    async verify(part, kind, data, opts = {}) {
      fake.calls.push({ command: "verify", part, kind, options: pick(opts) });
      const { selected, socket } = open(part, `-c ${kind} -m -`, opts);
      const length = checkImage(selected, kind, data, opts);
      await stage("verify", kind === "data" ? "Reading Data" : "Reading Code", "verify", false, opts);
      const memory = memoryOf(socket, selected, kind);
      compare(memory, data, Math.min(length, memory.length), opts);
    },

    async blankCheck(part, opts = {}) {
      fake.calls.push({ command: "blankCheck", part, options: pick(opts) });
      const { socket } = open(part, "-b", opts);
      await stage("blank_check", "Reading Code", "blank check", false, opts);
      const locked = socket.locked ?? false;
      const memory =
        locked ||
        [socket.memory, socket.eeprom ?? []].every((m) => m.every((byte) => byte === 0xff));
      return { memory, lock_set: locked, settings_changed: false };
    },

    async erase(part, opts = {}) {
      fake.calls.push({ command: "erase", part, options: pick(opts), backup: opts.backup });
      await backUp(part, "erase", opts);
      const { socket } = open(part, "-E", opts);
      await stage("erase", "Erasing", "erase", true, opts, (fraction) => {
        if (socket.writeProtected) return;
        for (const memory of [socket.memory, socket.eeprom]) {
          memory?.fill(0xff, 0, Math.round(memory.length * fraction));
        }
        if (fraction === 1) socket.locked = false;
      });
      if (socket.afterErase) opts.onProgress?.({ type: "fuses", ...socket.afterErase });
    },

    async readFuses(part, opts = {}) {
      fake.calls.push({ command: "readFuses", part });
      const { socket } = open(part, "-c config -r -", opts);
      await step("read", false, opts.signal);
      if (!socket.fuses) {
        throw engineError("unsupported", "minipro doesn't know this chip's fuses");
      }
      return structuredClone(socket.fuses);
    },

    async writeFuses(part, section, values, opts = {}) {
      fake.calls.push({ command: "writeFuses", part, section });
      const { socket } = open(part, "-c config -r -", opts);
      if (!socket.fuses) {
        throw engineError("unsupported", "minipro doesn't know this chip's fuses");
      }
      opts.onProgress?.({ type: "backup", step: "started" });
      backups += 1;
      const path = `${FAKE_BACKUPS}/chip-${part}-20261229T08000${backups}Z-fuses.txt`;
      const { fuses, user_id, lock } = socket.fuses;
      const text = [...fuses, ...user_id, ...lock]
        .map((f) => `${f.name} = 0x${f.value.toString(16).padStart(f.digits, "0")}\n`)
        .join("");
      fake.saved[path] = new TextEncoder().encode(text);
      opts.onProgress?.({ type: "backup", step: "saved", path, region: "config" });
      const flag = section === "lock" ? "--lock" : "--fuses";
      open(part, `-c config ${flag} -w -`, opts);
      await step("write", true, opts.signal);
      if (socket.writeProtected) {
        throw engineError("verify_failed", "Fuse bits verification error!");
      }
      socket.fuses[section] = structuredClone(values);
      return { now: structuredClone(socket.fuses), checked: true };
    },

    // Not in `calls`: it's part of every open.
    async backupFolder() {
      return FAKE_BACKUPS;
    },

    async loadImage(path) {
      fake.calls.push({ command: "loadImage", path });
      const file = files[path] ?? fake.saved[path];
      if (!file) throw `${path}: No such file or directory (os error 2)`;
      return Array.from(file);
    },

    async saveImage(path, data, format) {
      fake.calls.push({ command: "saveImage", path, ...(format ? { format } : {}) });
      fake.saved[path] = Uint8Array.from(data);
    },

    scan: fakeScan,

    async inspectBuffer(data, opts = {}) {
      fake.calls.push({ command: "inspectBuffer" });
      if (held) await held;
      if (stepMs > 0) await new Promise((resolve) => setTimeout(resolve, stepMs * 4));
      else await Promise.resolve();
      if (opts.signal?.aborted) {
        throw engineError("cancelled", "the scan was cancelled", "unchanged");
      }
      return fake.scan(data);
    },

    // Not in `calls`: the buffer panel asks whenever the buffer changes.
    async hashBuffer(data) {
      const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(data));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    },
  };

  return fake;
}

function pick(opts: OperationOptions): FakeCall["options"] {
  return {
    ignoreChipId: opts.ignoreChipId ?? false,
    ignoreSize: opts.ignoreSize ?? false,
    ...(opts.spiSpeed && { spiSpeed: opts.spiSpeed }),
  };
}
