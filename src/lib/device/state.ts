// The device screen's state and its reducer. Everything here is pure: the
// controller (`controller.ts`) talks to the engine and dispatches the
// results, and the components render what the selectors return.
import {
  programmerFromModel,
  algorithmUser,
  type AlgorithmFile,
  type AlgorithmUser,
  type AttachedProgrammer,
  type BackupChoice,
  type ChipEntry,
  type ChipInfo,
  type ChipSearch,
  type DeviceInfo,
  type Diagnosis,
  type Fuse,
  type FuseFamily,
  type FuseSection,
  type FuseSet,
  type LogicTest,
  type EngineErrorKind,
  type InspectReport,
  type Programmer,
  type ProgressEvent,
  type SpiPins,
  type SpiSpeed,
} from "../engine";
import {
  checkSize,
  chipListOf,
  readsAsBlank,
  T76_PLACEMENT,
  type Region,
  type SizeCheck,
  type Target,
} from "./chip";

/**
 * What the screen can do to a chip. `check` is the ID and pin-contact test,
 * and `test` is for a logic chip, which has none of the others.
 */
export type OpKind = "read" | "verify" | "blank_check" | "erase" | "write" | "check" | "test";

/** The name each operation goes by in buttons, headings and messages. */
export const OP_LABELS: Record<OpKind, string> = {
  read: "Read",
  verify: "Verify",
  blank_check: "Blank check",
  erase: "Erase",
  write: "Write",
  check: "Check chip",
  test: "Test",
};

/** minipro's checks the user has turned off for one run. */
export interface Overrides {
  ignoreChipId: boolean;
  ignoreSize: boolean;
}

export const NO_OVERRIDES: Overrides = { ignoreChipId: false, ignoreSize: false };

/** The speeds a T48 can clock an SPI flash at, slowest first. */
export const SPI_SPEEDS: readonly SpiSpeed[] = ["3", "7.5", "15", "30"];

/** About what later minipro defaults to. 0.7.4, left alone, runs at 3 MHz. */
export const DEFAULT_SPI_SPEED: SpiSpeed = "7.5";

/** minipro's protocol ids for 25-series SPI flash. */
const SPI_FLASH_PROTOCOLS: readonly number[] = [0x03, 0x0f];

/** A chip by name, as the picker and the recent list hold it. */
export interface ChipRef {
  name: string;
  package: string | null;
}

/** A chip the user picked before, and the programmer whose list it came from. */
export interface RecentChip extends ChipRef {
  programmer: Programmer;
}

/** How many recent chips are kept. */
export const RECENT_LIMIT = 8;

/** Where a `chipInfo` request stands. */
export type ChipLookup =
  | { status: "loading" }
  | { status: "ready"; info: ChipInfo }
  /** `kind` is the engine's, or `other` for a failure that wasn't an EngineError. */
  | { status: "error"; kind: EngineErrorKind | "other"; message: string };

export type ProgrammerStatus =
  /** No detect has run yet. */
  | "unknown"
  | "detecting"
  | "found"
  /** minipro found no programmer. */
  | "none"
  /** Detect failed for another reason. */
  | "error";

export interface ProgrammerState {
  status: ProgrammerStatus;
  /** The programmer, when `status` is `found`. */
  device: DeviceInfo | null;
  /** Why there's no programmer, once the OS has been asked. */
  diagnosis: Diagnosis | null;
  /** The OS is being asked why. */
  diagnosing: boolean;
  /** Why detect failed, when `status` is `error`. */
  error: string | null;
  /** Every programmer on USB at the last detect. Empty when minipro can't list them. */
  attached: AttachedProgrammer[];
  /** The one detect asked, by its `id`. `null` when minipro chose. */
  usb: string | null;
  /**
   * The model whose chip list is searched while no programmer is detected
   * (or the detected one has no list of its own): the last one detected,
   * or the one the user chose.
   */
  manual: Programmer;
}

export interface SearchState {
  status: "idle" | "loading" | "ready" | "error";
  /** The query these results answer. */
  query: string;
  results: ChipEntry[];
  /** How many chips matched, which can be more than `results` holds. */
  total: number;
  error: string | null;
}

/** Auto: the ID a 25-series SPI flash answered with, and the parts that answer with it. */
export type AutoDetectState =
  | { status: "running"; pins: SpiPins }
  | { status: "done"; pins: SpiPins; id: string | null; chips: ChipEntry[] }
  | { status: "failed"; pins: SpiPins; message: string };

/** IDs a socket reads back when nothing answers: no chip, the wrong way round, or a bad contact. */
export const NO_ANSWER_IDS: readonly string[] = ["0xFFFFFF", "0x000000"];

/** What Auto found, in a sentence: for the log, and over the list in the Chip panel. */
export function autoSummary(
  id: string | null,
  count: number,
  programmer: Programmer | null = null,
): string {
  if (id === null) return "minipro didn't say what ID the chip answered with.";
  if (NO_ANSWER_IDS.includes(id)) {
    const text = `Nothing answered: the ID reads ${id}. Check the chip is in the socket or adapter the right way round, and that it's a 25-series SPI flash.`;
    return programmer === "t76" ? `${text} ${T76_PLACEMENT}` : text;
  }
  if (count === 0) {
    return `The chip answers ${id}, and nothing in minipro's list does. Look it up by the marking on the chip instead.`;
  }
  if (count === 1) return `The chip answers ${id}. One part in minipro's list does.`;
  return `The chip answers ${id}. ${count} parts in minipro's list do: pick the one marked on the chip.`;
}

export interface ChipState {
  /** What's typed in the search box. */
  query: string;
  search: SearchState;
  selected: ChipRef | null;
  /** The last Auto, until a part is picked from it or it's closed. */
  auto: AutoDetectState | null;
  /** Every `chipInfo` answer so far, by `lookupKey`. */
  lookups: Record<string, ChipLookup>;
  recent: RecentChip[];
  /** How fast to clock an SPI flash. Only counts when `spiSpeedFor` says so. */
  spiSpeed: SpiSpeed;
}

/** Where the buffer's bytes came from. */
export type BufferSource =
  | { kind: "file"; path: string }
  /** A file in the backup folder. Save asks where to, so it's never written over. */
  | { kind: "backup"; path: string }
  | { kind: "chip"; chip: string };

export interface BufferState {
  /** The bytes as loaded or read: what the hex editor is given. */
  original: Uint8Array;
  /** The bytes with the user's edits: what is written, verified and saved. */
  bytes: Uint8Array;
  /** Whether `bytes` differs from `original`. */
  edited: boolean;
  /** `bytes` as of the last load, read or save. */
  saved: Uint8Array;
  source: BufferSource;
  /** The file Save writes to: the one opened or last saved. */
  path: string | null;
}

export interface RunningOp {
  op: OpKind;
  chip: string;
  /**
   * `backup`: a write or erase is saving what's on the chip, and hasn't
   * touched it yet. `readback`: the operation failed verification and the
   * chip is being read again to show the differences.
   */
  phase: "backup" | "main" | "readback";
  /** minipro's name for the current stage, e.g. "Writing Code". */
  stage: string | null;
  /** What a read, verify or write is on. */
  region: Target;
  /** 0 to 100, or `null` when minipro hasn't said. */
  percent: number | null;
  /** A cancel has been sent and the operation hasn't stopped yet. */
  cancelling: boolean;
}

/** How the last operation ended, as the screen words it. */
export interface Outcome {
  op: OpKind;
  chip: string;
  tone: "ok" | "warning" | "error";
  title: string;
  /** Paragraphs under the title. */
  details: string[];
  /** A check of minipro's the user can turn off to run the operation again. */
  retry: { label: string; overrides: Overrides } | null;
}

/** Where the backup before a write or erase comes from, unless the user skips it. */
export type BackupPlan = Exclude<BackupChoice, "skip">;

/** A question the user has to answer before something happens. */
export type Confirm =
  | { kind: "write"; chip: string; region: Region; overrides: Overrides; backup: BackupPlan }
  | { kind: "erase"; chip: string; overrides: Overrides; backup: BackupPlan }
  /** Verify, with a buffer that isn't the chip's size. */
  | { kind: "verify_size"; chip: string; region: Region; overrides: Overrides }
  /** Stop a running write or erase. */
  | { kind: "cancel"; op: "write" | "erase"; chip: string; region: Target }
  /** Write one section of the fuses. `values` is all of it, `from` what the chip holds. */
  | {
      kind: "fuses";
      chip: string;
      family: FuseFamily;
      section: FuseSection;
      from: Fuse[];
      values: Fuse[];
    }
  /** Replace a buffer that holds something no file has. */
  | { kind: "replace_buffer"; by: "read" | "file" | "backup"; unsaved: Unsaved; overrides: Overrides }
  /**
   * Close the window. `stop` is the write or erase that closing would cut
   * short; `unsaved` is what the program's buffer would lose, and `eeprom`
   * what the EEPROM's would. At least one is set.
   */
  | {
      kind: "close";
      stop: Mutating | null;
      unsaved: Unsaved | null;
      eeprom?: Unsaved;
    };

/** A running write or erase. */
export interface Mutating {
  op: "write" | "erase";
  chip: string;
  region: Target;
}

/**
 * What the buffer holds that isn't in any file: a chip read that was never
 * saved, or edits made since the last load or save.
 */
export type Unsaved = "read" | "edits";

/** The chip's contents, read back after a failed verify, to diff against the buffer. */
export interface ChipDiff {
  chip: string;
  /** What the chip holds. */
  read: Uint8Array;
  /** What failed: a verify, or the verify at the end of a write. */
  after: "verify" | "write";
}

/** A second file the user is comparing the buffer with. It's only ever read. */
export interface FileDiff {
  path: string;
  /** What the file held when it was picked. */
  read: Uint8Array;
}

/** What's shown against the buffer, byte by byte. */
export type DiffState = ChipDiff | FileDiff;

export function isFileDiff(diff: DiffState): diff is FileDiff {
  return "path" in diff;
}

/**
 * What's left of `diff` once the buffer or the chip changes. A read-back was
 * about the ones before. A file still stands, so several dumps can be held
 * against one known-good file.
 */
function lastingDiff(diff: DiffState | null): DiffState | null {
  return diff && isFileDiff(diff) ? diff : null;
}

/**
 * A scan of the buffer for known formats, and what came of it. `null` in the
 * state means nobody has asked for one, or the panel was closed.
 */
export type InspectState =
  /** The scan is running on `bytes` bytes. */
  | { status: "scanning"; bytes: number }
  /**
   * The report. `stale` once the buffer has been edited since: an offset
   * may no longer hold what its row says.
   */
  | { status: "done"; report: InspectReport; stale: boolean }
  /** The user stopped it. */
  | { status: "cancelled" }
  /** The scan gave no report. Not the same as a report with nothing in it. */
  | { status: "failed"; message: string };

export type LogKind =
  /** The start of an operation. */
  | "heading"
  /** A minipro command line. */
  | "command"
  /** A line minipro printed. */
  | "output"
  | "warning"
  | "error"
  /** A line of burnwright's own. */
  | "note";

export interface LogLine {
  id: number;
  kind: LogKind;
  text: string;
}

/** Which file panel is up, or which file work is under way. */
export type FileBusy = "opening" | "saving" | "choosing_algorithms";

/** How many log lines are kept; the oldest go first. */
export const LOG_LIMIT = 2000;

export interface DeviceState {
  programmer: ProgrammerState;
  /**
   * Where the `algorithm.xml` of each programmer that takes one stands, once
   * the engine has been asked. See `detectedAlgorithmUser` for the one that
   * matters now.
   */
  algorithms: Record<AlgorithmUser, AlgorithmFile | null>;
  /**
   * Why the algorithm file remembered from the last run couldn't be handed
   * to the engine, when it couldn't. Until that works, operations on that
   * programmer run without it.
   */
  algorithmsRestoreError: Record<AlgorithmUser, string | null>;
  chip: ChipState;
  /**
   * Which of the chip's memories the buffer is for. `data` only while the
   * selected chip has EEPROM: see `settled`.
   */
  region: Region;
  buffer: BufferState | null;
  /** The buffer of the memory that isn't being shown. */
  parked: BufferState | null;
  /** The selected chip's fuses as last read. Gone once they could differ. */
  fuses: FuseSet | null;
  /** The selected logic chip's last test. */
  logicTest: LogicTest | null;
  /** Why the last open or save failed. */
  fileError: string | null;
  /**
   * A file is being picked and opened, the buffer is being saved, or the
   * programmer's algorithm file is being picked. Until it's done no operation
   * starts and no other file panel opens: the buffer an operation works on,
   * and the one its confirmation described, must be the one on screen, and
   * an operation must run with the algorithm file the screen names.
   */
  fileBusy: FileBusy | null;
  running: RunningOp | null;
  /**
   * The chip the last reads were of and which of its memories they cover,
   * while they can stand as its backup: same chip, and no detect, Auto,
   * write or erase since. The engine keeps the bytes, and reads the chip
   * again if it has let them go.
   */
  lastRead: { chip: string; regions: Region[] } | null;
  outcome: Outcome | null;
  confirm: Confirm | null;
  diff: DiffState | null;
  inspect: InspectState | null;
  log: LogLine[];
  nextLogId: number;
}

const IDLE_SEARCH: SearchState = {
  status: "idle",
  query: "",
  results: [],
  total: 0,
  error: null,
};

export function initialState(
  recent: RecentChip[] = [],
  spiSpeed: SpiSpeed = DEFAULT_SPI_SPEED,
): DeviceState {
  return {
    programmer: {
      status: "unknown",
      device: null,
      diagnosis: null,
      diagnosing: false,
      error: null,
      attached: [],
      usb: null,
      manual: "t48",
    },
    algorithms: { t56: null, t76: null },
    algorithmsRestoreError: { t56: null, t76: null },
    chip: {
      query: "",
      search: IDLE_SEARCH,
      selected: null,
      auto: null,
      lookups: {},
      recent,
      spiSpeed,
    },
    region: "code",
    buffer: null,
    parked: null,
    fuses: null,
    logicTest: null,
    fileError: null,
    fileBusy: null,
    running: null,
    outcome: null,
    confirm: null,
    lastRead: null,
    diff: null,
    inspect: null,
    log: [],
    nextLogId: 1,
  };
}

export type Action =
  | { type: "detect_started" }
  | { type: "programmers_listed"; attached: AttachedProgrammer[]; usb: string | null }
  | { type: "detect_found"; device: DeviceInfo }
  | { type: "detect_none" }
  | { type: "diagnosed"; diagnosis: Diagnosis | null }
  | { type: "detect_failed"; message: string }
  | { type: "programmer_chosen"; programmer: Programmer }
  | { type: "algorithms_checked"; programmer: AlgorithmUser; algorithms: AlgorithmFile | null }
  | { type: "algorithms_restore"; programmer: AlgorithmUser; error: string | null }
  | { type: "query_changed"; query: string }
  | { type: "search_done"; query: string; result: ChipSearch }
  | { type: "search_failed"; query: string; message: string }
  | { type: "lookup"; key: string; lookup: ChipLookup }
  | { type: "chip_selected"; chip: ChipRef; programmer: Programmer }
  | { type: "chip_carried_over"; chip: ChipRef; programmer: Programmer }
  | { type: "chip_cleared" }
  | { type: "spi_speed_chosen"; speed: SpiSpeed }
  | { type: "auto_started"; pins: SpiPins }
  | { type: "auto_done"; pins: SpiPins; id: string | null; chips: ChipEntry[] }
  | { type: "auto_failed"; pins: SpiPins; message: string }
  | { type: "auto_closed" }
  /** Show the buffer of another of the chip's memories. */
  | { type: "region_chosen"; region: Region }
  | { type: "buffer_loaded"; bytes: Uint8Array; source: BufferSource }
  | { type: "buffer_edited"; bytes: Uint8Array; edited: boolean }
  | { type: "buffer_saved"; path: string; bytes: Uint8Array }
  /** Part of the buffer went to a file of its own. The buffer's file is as it was. */
  | { type: "region_saved" }
  | { type: "file_failed"; message: string }
  | { type: "file_started"; what: FileBusy }
  | { type: "file_finished" }
  | { type: "confirm_opened"; confirm: Confirm }
  | { type: "confirm_closed" }
  /** `backup`: the operation starts with one. */
  | {
      type: "op_started";
      op: OpKind;
      chip: string;
      region: Target;
      heading: string;
      backup?: boolean;
    }
  /** The chip in the socket may not be the one that was read. */
  | { type: "last_read_forgotten" }
  | { type: "fuses_read"; fuses: FuseSet }
  | { type: "logic_tested"; test: LogicTest }
  | { type: "op_readback" }
  | { type: "op_cancelling" }
  | { type: "op_finished"; outcome: Outcome }
  | { type: "progress"; event: ProgressEvent }
  | { type: "diff_opened"; diff: ChipDiff }
  | { type: "file_compared"; diff: FileDiff }
  | { type: "diff_closed" }
  | { type: "inspect_started"; bytes: number }
  | { type: "inspect_done"; report: InspectReport; stale: boolean }
  | { type: "inspect_cancelled" }
  | { type: "inspect_failed"; message: string }
  | { type: "inspect_closed" }
  | { type: "logged"; kind: LogKind; text: string }
  | { type: "log_cleared" };

export function reducer(state: DeviceState, action: Action): DeviceState {
  return settled(reduce(state, action));
}

/**
 * Back on the program when the selected chip has no EEPROM. Not while an
 * operation or a file is under way: what it brings in is for the buffer that
 * was up when it started.
 */
function settled(state: DeviceState): DeviceState {
  if (state.region === "code" || state.running || state.fileBusy) return state;
  return selectedEeprom(state) === null ? onRegion(state, "code") : state;
}

/** Swap the two memories' buffers. What was said about the other one goes. */
function onRegion(state: DeviceState, region: Region): DeviceState {
  if (state.region === region) return state;
  return {
    ...state,
    region,
    buffer: state.parked,
    parked: state.buffer,
    fileError: null,
    outcome: null,
    diff: null,
    inspect: null,
  };
}

/** `last` with a read of `region` of `chip` added. */
function withRead(last: DeviceState["lastRead"], chip: string, region: Region) {
  const others = last?.chip === chip ? last.regions.filter((r) => r !== region) : [];
  return { chip, regions: [...others, region] };
}

function reduce(state: DeviceState, action: Action): DeviceState {
  switch (action.type) {
    case "detect_started":
      return {
        ...state,
        lastRead: null,
        fuses: null,
        logicTest: null,
        programmer: {
          ...state.programmer,
          status: "detecting",
          device: null,
          diagnosis: null,
          diagnosing: false,
          error: null,
        },
      };
    case "programmers_listed":
      return {
        ...state,
        programmer: { ...state.programmer, attached: action.attached, usb: action.usb },
      };
    case "detect_found":
      return withProgrammer(state, {
        ...state.programmer,
        status: "found",
        device: action.device,
        // Keep the picker on this model's list if the programmer goes away.
        manual: programmerFromModel(action.device.programmer) ?? state.programmer.manual,
      });
    case "detect_none":
      return withProgrammer(state, {
        ...state.programmer,
        status: "none",
        device: null,
        diagnosis: null,
        diagnosing: true,
        error: null,
      });
    case "diagnosed":
      return {
        ...state,
        programmer: {
          ...state.programmer,
          diagnosis: action.diagnosis,
          diagnosing: false,
        },
      };
    case "detect_failed":
      return withProgrammer(state, {
        ...state.programmer,
        status: "error",
        device: null,
        error: action.message,
      });
    case "programmer_chosen":
      return withProgrammer(state, {
        ...state.programmer,
        manual: action.programmer,
      });

    case "algorithms_checked":
      return {
        ...state,
        algorithms: { ...state.algorithms, [action.programmer]: action.algorithms },
      };
    case "algorithms_restore":
      if (state.algorithmsRestoreError[action.programmer] === action.error) return state;
      return {
        ...state,
        algorithmsRestoreError: {
          ...state.algorithmsRestoreError,
          [action.programmer]: action.error,
        },
      };

    case "query_changed": {
      const query = action.query;
      const search: SearchState =
        query.trim() === ""
          ? IDLE_SEARCH
          : { ...state.chip.search, status: "loading", error: null };
      return { ...state, chip: { ...state.chip, query, search } };
    }
    case "search_done":
      // An answer to a query that has since changed is no use.
      if (action.query !== state.chip.query) return state;
      return {
        ...state,
        chip: {
          ...state.chip,
          search: {
            status: "ready",
            query: action.query,
            results: action.result.chips,
            total: action.result.total,
            error: null,
          },
        },
      };
    case "search_failed":
      if (action.query !== state.chip.query) return state;
      return {
        ...state,
        chip: {
          ...state.chip,
          search: {
            status: "error",
            query: action.query,
            results: [],
            total: 0,
            error: action.message,
          },
        },
      };
    case "lookup":
      return {
        ...state,
        chip: {
          ...state.chip,
          lookups: { ...state.chip.lookups, [action.key]: action.lookup },
        },
      };
    case "chip_selected": {
      const { chip, programmer } = action;
      return {
        ...state,
        chip: {
          ...state.chip,
          query: "",
          search: IDLE_SEARCH,
          selected: chip,
          // A part picked from Auto's list, or any other way, settles it.
          auto: null,
          recent: withRecent(state.chip.recent, chip, programmer),
        },
        lastRead: state.lastRead?.chip === chip.name ? state.lastRead : null,
        // All were about the chip that was selected before.
        fuses: null,
        logicTest: null,
        outcome: null,
        diff: lastingDiff(state.diff),
      };
    }
    case "spi_speed_chosen":
      return { ...state, chip: { ...state.chip, spiSpeed: action.speed } };
    case "auto_started":
      return {
        ...state,
        lastRead: null,
        fuses: null,
        logicTest: null,
        chip: { ...state.chip, auto: { status: "running", pins: action.pins } },
      };
    case "auto_done":
      return {
        ...state,
        chip: {
          ...state.chip,
          auto: { status: "done", pins: action.pins, id: action.id, chips: action.chips },
        },
      };
    case "auto_failed":
      return {
        ...state,
        chip: {
          ...state.chip,
          auto: { status: "failed", pins: action.pins, message: action.message },
        },
      };
    case "auto_closed":
      return state.chip.auto === null ? state : { ...state, chip: { ...state.chip, auto: null } };
    case "chip_carried_over":
      return {
        ...state,
        chip: {
          ...state.chip,
          recent: withRecent(state.chip.recent, action.chip, action.programmer),
        },
      };
    case "chip_cleared":
      return {
        ...state,
        chip: { ...state.chip, selected: null },
        lastRead: null,
        fuses: null,
        logicTest: null,
        outcome: null,
        diff: lastingDiff(state.diff),
      };

    case "region_chosen":
      return onRegion(state, action.region);
    case "buffer_loaded":
      return {
        ...state,
        buffer: {
          original: action.bytes,
          bytes: action.bytes,
          edited: false,
          saved: action.bytes,
          source: action.source,
          path: action.source.kind === "file" ? action.source.path : null,
        },
        lastRead:
          action.source.kind === "chip"
            ? withRead(state.lastRead, action.source.chip, state.region)
            : state.lastRead,
        fileError: null,
        diff: lastingDiff(state.diff),
        // A scan was of the bytes this replaces.
        inspect: null,
        // The last outcome, and any retry it offers, was about other bytes.
        outcome: null,
      };
    case "buffer_edited":
      if (!state.buffer) return state;
      // The editor also reports the bytes it was just given.
      if (state.buffer.bytes === action.bytes && state.buffer.edited === action.edited) {
        return state;
      }
      return {
        ...state,
        buffer: { ...state.buffer, bytes: action.bytes, edited: action.edited },
        // A report is of the bytes as they were. It stays up, marked: its
        // offsets are still where to look, they just aren't promises now.
        inspect:
          state.inspect?.status === "done" && state.buffer.bytes !== action.bytes
            ? { ...state.inspect, stale: true }
            : state.inspect,
        outcome: null,
      };
    case "buffer_saved":
      if (!state.buffer) return state;
      return {
        ...state,
        // `action.bytes` is what went to the file: the buffer may have been
        // edited since.
        buffer: { ...state.buffer, saved: action.bytes, path: action.path },
        fileError: null,
      };
    case "region_saved":
      return state.fileError === null ? state : { ...state, fileError: null };
    case "file_failed":
      return { ...state, fileError: action.message };
    case "file_started":
      return { ...state, fileBusy: action.what };
    case "file_finished":
      return { ...state, fileBusy: null };

    case "confirm_opened":
      return { ...state, confirm: action.confirm };
    case "confirm_closed":
      return { ...state, confirm: null };

    case "op_started":
      return appendLog(
        {
          ...state,
          running: {
            op: action.op,
            chip: action.chip,
            region: action.region,
            phase: action.backup ? "backup" : "main",
            stage: null,
            percent: null,
            cancelling: false,
          },
          lastRead: action.op === "write" || action.op === "erase" ? null : state.lastRead,
          fuses: action.op === "write" || action.op === "erase" ? null : state.fuses,
          logicTest: null,
          outcome: null,
          confirm: null,
          diff: lastingDiff(state.diff),
        },
        "heading",
        action.heading,
      );
    case "last_read_forgotten":
      return state.lastRead === null ? state : { ...state, lastRead: null };
    case "logic_tested":
      return { ...state, logicTest: action.test };
    case "fuses_read":
      return { ...state, fuses: action.fuses };
    case "op_readback":
      if (!state.running) return state;
      return {
        ...state,
        running: { ...state.running, phase: "readback", stage: null, percent: null },
      };
    case "op_cancelling":
      if (!state.running) return state;
      return {
        ...state,
        running: { ...state.running, cancelling: true },
        confirm: state.confirm?.kind === "cancel" ? null : state.confirm,
      };
    case "op_finished":
      return {
        ...state,
        running: null,
        outcome: action.outcome,
        // Nothing left to stop.
        confirm: state.confirm?.kind === "cancel" ? null : state.confirm,
      };
    case "progress":
      return applyProgress(state, action.event);

    case "diff_opened":
      // The read behind it is as good a backup as any other.
      return {
        ...state,
        diff: action.diff,
        lastRead: withRead(state.lastRead, action.diff.chip, state.region),
      };
    case "file_compared":
      return { ...state, diff: action.diff, fileError: null };
    case "diff_closed":
      return { ...state, diff: null };

    case "inspect_started":
      return { ...state, inspect: { status: "scanning", bytes: action.bytes } };
    case "inspect_done":
      return {
        ...state,
        inspect: { status: "done", report: action.report, stale: action.stale },
      };
    case "inspect_cancelled":
      return { ...state, inspect: { status: "cancelled" } };
    case "inspect_failed":
      return { ...state, inspect: { status: "failed", message: action.message } };
    case "inspect_closed":
      return state.inspect === null ? state : { ...state, inspect: null };

    case "logged":
      return appendLog(state, action.kind, action.text);
    case "log_cleared":
      return { ...state, log: [] };
  }
}

/** Swap the programmer state; a change of chip list drops the search results. */
function withProgrammer(state: DeviceState, programmer: ProgrammerState): DeviceState {
  const next = { ...state, programmer };
  if (activeProgrammer(next) === activeProgrammer(state)) return next;
  return {
    ...next,
    chip: {
      ...next.chip,
      search:
        next.chip.query.trim() === ""
          ? IDLE_SEARCH
          : { ...IDLE_SEARCH, status: "loading" },
    },
  };
}

function appendLog(state: DeviceState, kind: LogKind, text: string): DeviceState {
  const line: LogLine = { id: state.nextLogId, kind, text };
  const log =
    state.log.length >= LOG_LIMIT
      ? [...state.log.slice(state.log.length - LOG_LIMIT + 1), line]
      : [...state.log, line];
  return { ...state, log, nextLogId: state.nextLogId + 1 };
}

function applyProgress(state: DeviceState, event: ProgressEvent): DeviceState {
  const running = state.running;
  switch (event.type) {
    case "command":
      return appendLog(state, "command", event.line);
    case "info":
      return appendLog(state, "output", event.message);
    case "warning":
      return appendLog(state, "warning", event.message);
    case "error":
      return appendLog(state, "error", event.message);
    case "stage_started":
      return appendLog(
        running
          ? { ...state, running: { ...running, stage: event.label, percent: null } }
          : state,
        "output",
        `${event.label}...`,
      );
    case "progress":
      if (!running || running.percent === event.percent) return state;
      return { ...state, running: { ...running, percent: event.percent } };
    case "stage_finished": {
      const label = running?.stage ?? "Stage";
      const took = event.seconds === null ? "" : ` in ${event.seconds} s`;
      return appendLog(
        running ? { ...state, running: { ...running, percent: 100 } } : state,
        "output",
        `${label}: done${took}`,
      );
    }
    // The outcome says it.
    case "fuses":
    case "read_locked":
      return state;
    case "backup": {
      const next: DeviceState = running
        ? {
            ...state,
            running: {
              ...running,
              phase: event.step === "started" ? "backup" : "main",
              stage: null,
              percent: null,
            },
          }
        : state;
      if (event.step === "started") return next;
      return appendLog(
        next,
        "note",
        event.step === "saved"
          ? `${{ code: "Backup", data: "EEPROM backup", config: "Fuse backup" }[event.region]} saved to ${event.path}`
          : "It read back blank, so there's nothing to back up.",
      );
    }
  }
}

// --- selectors ---------------------------------------------------------

/**
 * What to call `programmer` in a list with `all` the others: its model, and
 * the port it's in when another one goes by the same name.
 */
export function attachedLabel(
  programmer: AttachedProgrammer,
  all: readonly AttachedProgrammer[],
): string {
  const name = (p: AttachedProgrammer) => p.model ?? p.models;
  const twins = all.filter((p) => name(p) === name(programmer)).length > 1;
  return twins ? `${name(programmer)} (USB port ${programmer.port})` : name(programmer);
}

/** The programmer in use, by name, when there's another it could be mistaken for. */
export function programmerAmongSeveral(state: DeviceState): string | null {
  const { attached, usb } = state.programmer;
  const used = attached.find((p) => p.id === usb);
  return used && attached.length > 1 ? attachedLabel(used, attached) : null;
}

/** The detected programmer's chip-list id, or `null` when none is detected or it has no list. */
export function detectedProgrammer(state: DeviceState): Programmer | null {
  const { status, device } = state.programmer;
  if (status !== "found" || !device) return null;
  return programmerFromModel(device.programmer);
}

/**
 * The detected programmer, when it's one that loads its bitstreams from
 * `algorithm.xml`: a T56 or a T76. `null` for any other, and for none.
 */
export function detectedAlgorithmUser(state: DeviceState): AlgorithmUser | null {
  return algorithmUser(detectedProgrammer(state));
}

/** Whose chip list the picker searches: the detected programmer's, else the one chosen by hand. */
export function activeProgrammer(state: DeviceState): Programmer {
  return detectedProgrammer(state) ?? state.programmer.manual;
}

/** The key a chip's lookup is stored under. */
export function lookupKey(programmer: Programmer, name: string): string {
  return `${programmer}\n${name}`;
}

/** The lookup for `name` under the active programmer, if one was started. */
export function lookupFor(state: DeviceState, name: string): ChipLookup | null {
  return state.chip.lookups[lookupKey(activeProgrammer(state), name)] ?? null;
}

/** The selected chip's lookup. */
export function selectedLookup(state: DeviceState): ChipLookup | null {
  const { selected } = state.chip;
  return selected ? lookupFor(state, selected.name) : null;
}

/** The selected chip's details, once they're in. */
export function selectedInfo(state: DeviceState): ChipInfo | null {
  const lookup = selectedLookup(state);
  return lookup?.status === "ready" ? lookup.info : null;
}

/** The size of the selected chip's EEPROM, or `null` when it has none. */
export function selectedEeprom(state: DeviceState): number | null {
  return selectedInfo(state)?.eeprom ?? null;
}

/** The buffer for `region`, shown or not. */
export function bufferOf(state: DeviceState, region: Region): BufferState | null {
  return state.region === region ? state.buffer : state.parked;
}

/**
 * Where a write or erase's backup comes from: the last reads, when they
 * cover every memory it puts at risk. Writing the program or erasing takes
 * the EEPROM too; writing the EEPROM leaves the program.
 */
export function backupPlan(state: DeviceState, op: "write" | "erase"): BackupPlan {
  const atRisk: Region[] =
    op === "write" && state.region === "data"
      ? ["data"]
      : selectedEeprom(state) !== null
        ? ["code", "data"]
        : ["code"];
  const { lastRead } = state;
  return lastRead !== null &&
    lastRead.chip === state.chip.selected?.name &&
    atRisk.every((region) => lastRead.regions.includes(region))
    ? "last_read"
    : "read";
}

/**
 * The SPI speed operations run at, or `null` when there's none to choose:
 * minipro only takes one for a 25-series SPI flash on a T48.
 */
export function spiSpeedFor(state: DeviceState): SpiSpeed | null {
  const protocol = selectedInfo(state)?.protocol ?? null;
  if (activeProgrammer(state) !== "t48" || protocol === null) return null;
  return SPI_FLASH_PROTOCOLS.includes(protocol) ? state.chip.spiSpeed : null;
}

/** `recent` with `chip` at the front, and no second copy of it for the same chip list. */
function withRecent(recent: RecentChip[], chip: ChipRef, programmer: Programmer): RecentChip[] {
  const others = recent.filter(
    (r) => r.name !== chip.name || chipListOf(r.programmer) !== chipListOf(programmer),
  );
  return [{ ...chip, programmer }, ...others].slice(0, RECENT_LIMIT);
}

/** The recent chips that are in the active programmer's list. */
export function visibleRecent(state: DeviceState): RecentChip[] {
  const list = chipListOf(activeProgrammer(state));
  return state.chip.recent.filter((r) => chipListOf(r.programmer) === list);
}

/**
 * What replacing or dropping the buffer would lose, or `null` when a file
 * has all of it. A chip read counts until it's saved, edited or not: the
 * chip it came from may not read the same way twice.
 */
export function unsavedBuffer(buffer: BufferState | null): Unsaved | null {
  if (!buffer) return null;
  if (buffer.source.kind === "chip" && buffer.path === null) return "read";
  const edits =
    buffer.saved === buffer.original ? buffer.edited : buffer.bytes !== buffer.saved;
  return edits ? "edits" : null;
}

/** The write or erase that stopping now would leave half-done, if one is running. */
export function mutatingOp(state: DeviceState): Mutating | null {
  const running = state.running;
  if (!running || running.phase !== "main") return null;
  if (running.op !== "write" && running.op !== "erase") return null;
  return { op: running.op, chip: running.chip, region: running.region };
}

/** How the buffer compares with the selected chip. */
export function bufferSizeCheck(state: DeviceState): SizeCheck {
  return checkSize(state.buffer?.bytes.length ?? null, selectedInfo(state), state.region);
}

/** Whether an operation can start now, and if not, why. */
export interface Availability {
  enabled: boolean;
  reason: string | null;
}

const READY: Availability = { enabled: true, reason: null };
const no = (reason: string): Availability => ({ enabled: false, reason });

/** Whether Auto can run: a programmer to ask, and nothing else using it. */
export function autoAvailability(state: DeviceState): Availability {
  if (state.running) return no("An operation is running.");
  if (state.chip.auto?.status === "running") return no("Auto is reading the chip's ID.");
  if (state.programmer.status === "detecting") return no("Looking for a programmer.");
  if (state.programmer.status !== "found") return no("Detect a programmer first.");
  return READY;
}

export function operationAvailability(state: DeviceState, op: OpKind): Availability {
  if (state.running) return no("Another operation is running.");
  if (state.chip.auto?.status === "running") return no("Auto is reading the chip's ID.");
  if (state.fileBusy === "opening") return no("A file is being opened.");
  if (state.fileBusy === "saving") return no("The buffer is being saved.");
  if (state.fileBusy === "choosing_algorithms") {
    return no("The algorithm file is being chosen.");
  }
  if (state.programmer.status === "detecting") return no("Looking for a programmer.");
  if (state.programmer.status !== "found") return no("No programmer detected.");
  const { selected } = state.chip;
  if (!selected) return no("Pick a chip first.");
  const lookup = selectedLookup(state);
  if (!lookup || lookup.status === "loading") return no("Loading the chip's details.");
  if (lookup.status === "error") {
    return no(`burnwright has no details for ${selected.name}, so it can't work on it.`);
  }
  if (lookup.info.kind === "logic") {
    return op === "test"
      ? READY
      : no(`${selected.name} is a logic IC: there is nothing to read, write or erase.`);
  }
  if (op === "test") return no("Only a logic IC has a test.");
  // A read says so when it comes back blank. The rest would act on it.
  if (op !== "read" && op !== "check" && readsAsBlank(lookup.info, activeProgrammer(state))) {
    return no(
      "minipro reads 24-series EEPROMs as blank on a T76, whatever's on them, so burnwright won't write, erase, verify or blank check one there. Use another programmer.",
    );
  }
  if (op === "verify" || op === "write") {
    if (!state.buffer) return no("Open a file or read a chip first: the buffer is empty.");
    if (state.buffer.bytes.length === 0) return no("The buffer has no bytes in it.");
  }
  return READY;
}

/**
 * Whether the selected chip's fuses can be read and written now. Not on a
 * T76: its minipro gets AVR fuses wrong (upstream #382 and #388).
 */
export function fuseAvailability(state: DeviceState): Availability {
  if (activeProgrammer(state) === "t76") {
    return no("Not on a T76: the minipro that drives it gets fuses wrong. Use another programmer for them.");
  }
  return operationAvailability(state, "read");
}

/** The log as plain text, for the clipboard. */
export function logText(log: readonly LogLine[]): string {
  return log
    .map((line) => {
      if (line.kind === "heading") return `== ${line.text} ==`;
      if (line.kind === "command") return `$ ${line.text}`;
      return line.text;
    })
    .join("\n");
}
