// Drives the device screen: holds its state, calls the engine, and feeds
// the results to the reducer. It takes the engine and the file dialogs as
// arguments, so the whole flow runs in a test against a fake of each.
//
// Rules it keeps:
// - One device operation at a time; the picker, the buffer and detect wait.
// - No operation starts while a file is being opened or saved, and no file
//   is opened or saved while one runs: the bytes an operation works on are
//   the ones on screen, and the ones its confirmation described.
// - Write and Erase save what's on the chip first, and the engine stops if
//   it can't. Going without a backup is asked for each time, never kept.
//   A read counts as the backup while nothing since could have changed or
//   swapped the chip; the confirmation says so.
// - A backup is never saved over: opened in the buffer, it has no file.
// - Write and Erase never start without a confirmation that names the chip.
// - The buffer goes to minipro as it is. When it isn't the chip's size, the
//   user is told first, and the size check is only turned off on their say.
// - Cancelling a write or erase asks first: it leaves the chip half-done.
// - A chip read that isn't in a file, or edits that aren't, are never
//   replaced or closed away without asking.
// - The window doesn't close under a running operation: the operation is
//   stopped first, and a write or erase asks before that.
// - A T56's or T76's algorithm file is the user's own: the screen only ever holds
//   its path, and hands that to the engine.
// - A scan of the buffer touches no chip, so it runs beside an operation.
//   Its report is of the bytes it was given: a new buffer drops it, and an
//   edit marks it stale.
// - Saving part of the buffer is a file of its own: the buffer's file and
//   its unsaved mark stay as they were.
import {
  ALGORITHM_USERS,
  errorMessage,
  isEngineError,
  isNoProgrammer,
  mutatesDevice,
  PROGRAMMERS,
  type AlgorithmUser,
  type BackupChoice,
  type ChipEntry,
  type EngineApi,
  type Fuse,
  type FuseSection,
  type FuseStep,
  type OperationOptions,
  type Programmer,
  type ReadLocked,
  type ProgressEvent,
  type SpiPins,
  type SpiSpeed,
} from "../engine";
import { isSizeMismatch, readsAsBlank, regionName, type Region } from "./chip";
import { fingerprint } from "./fingerprint";
import { fileName, formatByteCount, formatOffset, regionFileName } from "./format";
import {
  backupFailureOutcome,
  blankReadOutcome,
  blankOutcome,
  checkOutcome,
  eraseOutcome,
  failureOutcome,
  fuseFailureOutcome,
  fusesReadOutcome,
  fusesWrittenOutcome,
  logicOutcome,
  plainMessage,
  readOutcome,
  verifyOutcome,
  withBackup,
  withDoubtfulBackup,
  withFuses,
  writeOutcome,
  type BackupResult,
} from "./messages";
import { pathMasker } from "../stream/mask";
import type { RecentStore } from "./recent";
import type { SettingsStore } from "./settings";
import {
  activeProgrammer,
  attachedLabel,
  autoAvailability,
  autoSummary,
  backupPlan,
  bufferOf,
  bufferSizeCheck,
  detectedAlgorithmUser,
  fuseAvailability,
  initialState,
  lookupKey,
  mutatingOp,
  NO_OVERRIDES,
  OP_LABELS,
  operationAvailability,
  reducer,
  selectedEeprom,
  selectedInfo,
  spiSpeedFor,
  unsavedBuffer,
  type Action,
  type BufferSource,
  type ChipRef,
  type Confirm,
  type DeviceState,
  type OpKind,
  type Outcome,
  type Overrides,
} from "./state";

/** The engine commands the screen uses. */
export type DeviceEngine = Pick<
  EngineApi,
  | "listProgrammers"
  | "detect"
  | "diagnoseProgrammer"
  | "algorithmFile"
  | "setAlgorithmPath"
  | "searchChips"
  | "chipInfo"
  | "checkChip"
  | "detectSpi"
  | "logicTest"
  | "read"
  | "write"
  | "verify"
  | "blankCheck"
  | "erase"
  | "readFuses"
  | "writeFuses"
  | "backupFolder"
  | "loadImage"
  | "saveImage"
  | "inspectBuffer"
  | "hashBuffer"
>;

/** The system's open and save panels. Each resolves to a path, or `null` when the user backs out. */
export interface FileDialogs {
  /** `folder` is where to start, when it matters. */
  open(folder?: string): Promise<string | null>;
  /**
   * `suggested` is a file name or path to start from. `what` is `"region"`
   * when it's part of the buffer being saved, which only ever goes out as
   * raw bytes.
   */
  save(suggested: string, what?: "region"): Promise<string | null>;
  /** Pick the user's own `algorithm.xml` for `programmer`. */
  openAlgorithms(programmer: AlgorithmUser): Promise<string | null>;
}

export interface DeviceDeps {
  engine: DeviceEngine;
  dialogs: FileDialogs;
  /** Where recent chips are kept between runs. Without one they last for the session. */
  recent?: RecentStore;
  /** Where settings are kept between runs. Without one they last for the session. */
  settings?: SettingsStore;
  /**
   * Closes the app's window for good, without asking it again. Called once
   * `requestClose` has said no and the user, or a stopped operation, has
   * cleared the way.
   */
  closeWindow?: () => void;
}

/** How many matches the picker asks for. Each one gets a size lookup. */
export const SEARCH_LIMIT = 30;

/** How many `chipInfo` requests run at once to fill in sizes. */
const LOOKUP_CONCURRENCY = 2;

/** Whether the file `path` is somewhere in `folder`, whichever way the slashes go. */
function isInside(path: string, folder: string): boolean {
  const plain = (text: string) => text.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return plain(path).startsWith(`${plain(folder)}/`);
}

export class DeviceController {
  private state: DeviceState;
  private readonly listeners = new Set<() => void>();
  private readonly engine: DeviceEngine;
  private readonly dialogs: FileDialogs;
  private readonly recent: RecentStore | undefined;
  private readonly settings: SettingsStore | undefined;
  private readonly closeWindow: () => void;
  /** Settles once the remembered algorithm files have been handed to the engine. */
  private readonly restored: Promise<void>;
  /** The remembered algorithm files the engine hasn't taken yet. */
  private readonly unrestored = new Map<AlgorithmUser, string>();
  /** The programmer the user picked, by USB id. It may not be plugged in. */
  private programmerPick: string | null;
  /** Counts the user's picks, clears and Auto runs: a restore that sees it move steps aside. */
  private chipChoices = 0;
  /** The programmers the selected chip is remembered for: picked on, or carried over to. */
  private rememberedOn = new Set<Programmer>();
  /** A failed lookup of the remembered chip is mentioned once a run. */
  private chipRestoreNoted = false;
  /** Whether the remembered file is marked as having edits that aren't in it. */
  private editsNoted = false;
  /** Settles once last run's buffer file has been reopened, or passed over. */
  readonly bufferRestored: Promise<void>;

  /** Cancels the running operation. */
  private abort: AbortController | null = null;
  /** Cancels the running scan of the buffer. */
  private scanAbort: AbortController | null = null;
  /** The window closes as soon as the running operation has stopped. */
  private closeWhenStopped = false;
  /** Chips waiting for a size lookup, and whose list they're from. */
  private pending: string[] = [];
  private pendingFor: Programmer = "t48";
  private lookupsRunning = 0;

  constructor(deps: DeviceDeps) {
    this.engine = deps.engine;
    this.dialogs = deps.dialogs;
    this.recent = deps.recent;
    this.settings = deps.settings;
    this.closeWindow = deps.closeWindow ?? (() => {});
    this.state = initialState(
      deps.recent?.load() ?? [],
      deps.settings?.loadSpiSpeed() ?? undefined,
    );
    this.programmerPick = deps.settings?.loadProgrammerPick() ?? null;
    this.restored = this.restoreAlgorithmFiles();
    this.bufferRestored = this.restoreBuffer();
  }

  // --- store -----------------------------------------------------------

  getState = (): DeviceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private dispatch(action: Action): void {
    const next = reducer(this.state, action);
    if (next === this.state) return;
    this.state = next;
    // A scan nobody is waiting for any more is stopped: its buffer was
    // replaced, or its panel closed.
    if (this.scanAbort && next.inspect?.status !== "scanning") {
      this.scanAbort.abort();
      this.scanAbort = null;
    }
    for (const listener of this.listeners) listener();
  }

  private readonly onProgress = (event: ProgressEvent): void => {
    this.dispatch({ type: "progress", event });
  };

  // --- programmer ------------------------------------------------------

  /** Look for a programmer; when there is none, ask the OS why. */
  detect = async (): Promise<void> => {
    if (this.state.running || this.state.programmer.status === "detecting") return;
    const before = activeProgrammer(this.state);
    this.dispatch({ type: "detect_started" });
    this.dispatch({ type: "logged", kind: "heading", text: "Detect programmer" });
    // No operation can start before a detect, so this is where the engine
    // is sure to have the remembered algorithm files, or to have been asked
    // again if it didn't take one the first time.
    await this.restored;
    for (const [user, path] of [...this.unrestored]) await this.applyRemembered(user, path);
    const usb = await this.listProgrammers();
    try {
      const device = await this.engine.detect(usb, { onProgress: this.onProgress });
      this.dispatch({ type: "detect_found", device });
      // The file can come and go between detects; look again each time.
      await this.refreshAlgorithms();
      await this.restoreChip();
    } catch (err) {
      if (isNoProgrammer(err)) {
        await this.reportNoProgrammer();
      } else {
        const message = plainMessage(err);
        this.dispatch({ type: "detect_failed", message });
        this.dispatch({ type: "logged", kind: "error", text: message });
      }
    }
    this.programmerMayHaveChanged(before);
  };

  /**
   * See what's on USB and settle which one to use: the user's pick while
   * it's plugged in, else the first. Returns its id, or `null` to leave it
   * to minipro.
   */
  private async listProgrammers(): Promise<string | null> {
    // Without a list there's no choice to make; detect says what's wrong.
    const attached = await this.engine.listProgrammers().catch(() => []);
    const used = attached.find((p) => p.id === this.programmerPick) ?? attached[0];
    this.dispatch({ type: "programmers_listed", attached, usb: used?.id ?? null });
    if (used && attached.length > 1) {
      const names = attached.map((p) => attachedLabel(p, attached)).join(", ");
      this.dispatch({
        type: "logged",
        kind: "note",
        text: `${attached.length} programmers plugged in: ${names}. Using the ${attachedLabel(used, attached)}.`,
      });
    }
    return used?.id ?? null;
  }

  /** Use another of the plugged-in programmers, and remember the choice. */
  pickProgrammer = async (id: string): Promise<void> => {
    const { status, attached, usb } = this.state.programmer;
    if (this.state.running || status === "detecting") return;
    if (id === usb || !attached.some((p) => p.id === id)) return;
    this.programmerPick = id;
    this.settings?.saveProgrammerPick(id);
    await this.detect();
  };

  private async reportNoProgrammer(): Promise<void> {
    this.dispatch({ type: "detect_none" });
    this.dispatch({ type: "logged", kind: "note", text: "No programmer found." });
    // diagnoseProgrammer doesn't reject; if the IPC itself fails there is
    // only the bare "no programmer" to show.
    const diagnosis = await this.engine.diagnoseProgrammer().catch(() => null);
    this.dispatch({ type: "diagnosed", diagnosis });
  }

  /** Choose whose chip list to search. Only counts while no programmer is detected. */
  chooseProgrammer = (programmer: Programmer): void => {
    if (this.state.running) return;
    const before = activeProgrammer(this.state);
    this.dispatch({ type: "programmer_chosen", programmer });
    this.programmerMayHaveChanged(before);
  };

  /** A different chip list: search it again, and look the selected chip up in it. */
  private programmerMayHaveChanged(before: Programmer): void {
    const now = activeProgrammer(this.state);
    if (now === before) return;
    this.pending = [];
    const { query, selected } = this.state.chip;
    if (query.trim() !== "") this.search(query);
    if (selected) void this.carryOver(now, selected);
  }

  /**
   * Look the selected chip up on the programmer that's in use now, and
   * remember it there as if it had been picked there. Only once minipro says
   * it's in that list, and only if it's still what's on screen.
   */
  private async carryOver(programmer: Programmer, chip: ChipRef): Promise<void> {
    await this.lookUp(programmer, chip.name, true);
    if (
      this.state.chip.lookups[lookupKey(programmer, chip.name)]?.status !== "ready" ||
      this.state.chip.selected !== chip ||
      activeProgrammer(this.state) !== programmer
    ) {
      return;
    }
    this.dispatch({ type: "chip_carried_over", chip, programmer });
    this.recent?.save(this.state.chip.recent);
    this.rememberedOn.add(programmer);
    this.settings?.saveLastChip(programmer, chip);
  }

  // --- algorithm file --------------------------------------------------

  /** Hand the engine the algorithm files remembered from the last run. */
  private async restoreAlgorithmFiles(): Promise<void> {
    for (const user of ALGORITHM_USERS) {
      const path = this.settings?.loadAlgorithmPath(user) ?? null;
      pathMasker.remember(path);
      if (path !== null) await this.applyRemembered(user, path);
    }
  }

  /**
   * Hand the engine a remembered algorithm file. When that fails the engine
   * has no file, and an operation on `user` would run without the one the
   * user chose: so it's said, in the log and in the Programmer panel, and tried
   * again at the next detect.
   */
  private async applyRemembered(user: AlgorithmUser, path: string): Promise<void> {
    try {
      const algorithms = await this.engine.setAlgorithmPath(user, path);
      this.unrestored.delete(user);
      this.dispatch({ type: "algorithms_restore", programmer: user, error: null });
      this.dispatch({ type: "algorithms_checked", programmer: user, algorithms });
    } catch (err) {
      const again = this.unrestored.get(user) === path;
      this.unrestored.set(user, path);
      const error = `burnwright couldn't apply the ${user.toUpperCase()}'s algorithm file remembered from last time (${path}): ${plainMessage(err)}. Until it's chosen again, minipro looks for algorithm.xml in its own places.`;
      this.dispatch({ type: "algorithms_restore", programmer: user, error });
      // Once in the log is enough; the panel keeps saying it.
      if (!again) this.dispatch({ type: "logged", kind: "error", text: error });
    }
  }

  /**
   * Ask the engine whether minipro will find an algorithm file for the
   * detected programmer, if it's one that takes one.
   */
  private async refreshAlgorithms(): Promise<void> {
    const programmer = detectedAlgorithmUser(this.state);
    if (!programmer) return;
    const algorithms = await this.engine.algorithmFile(programmer).catch(() => null);
    this.dispatch({ type: "algorithms_checked", programmer, algorithms });
  }

  /**
   * Pick the user's own `algorithm.xml` for the detected T56 or T76.
   * burnwright keeps the path and nothing else: minipro reads the file where
   * it is.
   */
  chooseAlgorithmFile = async (): Promise<void> => {
    if (this.state.running || this.state.fileBusy) return;
    // Settled now: a detect may find another programmer while the panel is
    // up, and the file is for the one it was opened for.
    const user = detectedAlgorithmUser(this.state);
    if (!user) return;
    // Like Open and Save: nothing starts, and no other panel opens, from
    // the moment this one does until the engine has the new path. An
    // operation started in between would run with the old file while the
    // screen names the new one.
    this.dispatch({ type: "file_started", what: "choosing_algorithms" });
    try {
      let path: string | null;
      try {
        path = await this.dialogs.openAlgorithms(user);
        pathMasker.remember(path);
      } catch (err) {
        this.dispatch({
          type: "logged",
          kind: "error",
          text: `Couldn't show the open dialog: ${errorMessage(err)}`,
        });
        return;
      }
      if (!path) return;
      if (await this.setAlgorithmFile(user, path)) {
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Algorithm file set to ${path}. ${user.toUpperCase()} operations pass it to minipro.`,
        });
      }
    } finally {
      this.dispatch({ type: "file_finished" });
    }
  };

  /** Go back to wherever minipro looks for the file on its own. */
  clearAlgorithmFile = async (): Promise<void> => {
    if (this.state.running || this.state.fileBusy) return;
    const user = detectedAlgorithmUser(this.state);
    if (!user) return;
    if (await this.setAlgorithmFile(user, null)) {
      this.dispatch({
        type: "logged",
        kind: "note",
        text: `Algorithm file choice for the ${user.toUpperCase()} cleared. minipro looks for algorithm.xml in its own places.`,
      });
    }
  };

  private async setAlgorithmFile(user: AlgorithmUser, path: string | null): Promise<boolean> {
    try {
      const algorithms = await this.engine.setAlgorithmPath(user, path);
      this.settings?.saveAlgorithmPath(user, path);
      // A fresh choice replaces whatever couldn't be restored.
      this.unrestored.delete(user);
      this.dispatch({ type: "algorithms_restore", programmer: user, error: null });
      this.dispatch({ type: "algorithms_checked", programmer: user, algorithms });
      return true;
    } catch (err) {
      this.dispatch({
        type: "logged",
        kind: "error",
        text: `Couldn't set the algorithm file: ${plainMessage(err)}`,
      });
      return false;
    }
  }

  // --- chip picker -----------------------------------------------------

  /** The search box changed: search the active programmer's list. */
  setQuery = (query: string): void => {
    this.dispatch({ type: "query_changed", query });
    this.pending = [];
    if (query.trim() !== "") this.search(query);
  };

  private search(query: string): void {
    const programmer = activeProgrammer(this.state);
    const current = () =>
      this.state.chip.query === query && activeProgrammer(this.state) === programmer;
    this.engine.searchChips(programmer, query, SEARCH_LIMIT).then(
      (result) => {
        if (!current()) return;
        this.dispatch({ type: "search_done", query, result });
        this.queueSizeLookups(programmer, result.chips);
      },
      (err) => {
        if (!current()) return;
        this.dispatch({ type: "search_failed", query, message: plainMessage(err) });
      },
    );
  }

  /** The list has no sizes: ask for each result's details, a couple at a time. */
  private queueSizeLookups(programmer: Programmer, chips: ChipEntry[]): void {
    this.pendingFor = programmer;
    this.pending = chips
      .map((chip) => chip.name)
      .filter((name) => !(lookupKey(programmer, name) in this.state.chip.lookups));
    this.pumpLookups();
  }

  private pumpLookups(): void {
    while (this.lookupsRunning < LOOKUP_CONCURRENCY && this.pending.length > 0) {
      const name = this.pending.shift() as string;
      this.lookupsRunning += 1;
      void this.lookUp(this.pendingFor, name, false).finally(() => {
        this.lookupsRunning -= 1;
        this.pumpLookups();
      });
    }
  }

  /** Ask for a chip's details, unless they're in or on their way. `retry` asks again after a failure. */
  private async lookUp(programmer: Programmer, name: string, retry: boolean): Promise<void> {
    const key = lookupKey(programmer, name);
    const existing = this.state.chip.lookups[key];
    if (existing && !(retry && existing.status === "error")) return;
    this.dispatch({ type: "lookup", key, lookup: { status: "loading" } });
    try {
      const info = await this.engine.chipInfo(programmer, name);
      this.dispatch({ type: "lookup", key, lookup: { status: "ready", info } });
    } catch (err) {
      this.dispatch({
        type: "lookup",
        key,
        lookup: {
          status: "error",
          kind: isEngineError(err) ? err.kind : "other",
          message: plainMessage(err),
        },
      });
    }
  }

  /** Pick the chip to work on. */
  selectChip = (chip: ChipRef): void => {
    if (this.state.running) return;
    const programmer = activeProgrammer(this.state);
    this.pending = [];
    this.dispatch({
      type: "chip_selected",
      chip: { name: chip.name, package: chip.package },
      programmer,
    });
    this.recent?.save(this.state.chip.recent);
    this.chipChoices++;
    this.rememberedOn = new Set([programmer]);
    this.settings?.saveLastChip(programmer, chip);
    void this.lookUp(programmer, chip.name, true);
  };

  /**
   * Select the chip that was selected on this programmer last time, when
   * nothing is selected yet and minipro still knows it. Only the selection
   * comes back: nothing is read from, or done to, the chip in the socket.
   */
  private async restoreChip(): Promise<void> {
    // Auto is the user identifying the part in the socket: it isn't
    // second-guessed, and selecting a chip would end it.
    if (this.state.chip.selected || this.state.running || this.state.chip.auto !== null) return;
    const programmer = activeProgrammer(this.state);
    const choices = this.chipChoices;
    const query = this.state.chip.query;
    const remembered = this.settings?.loadLastChip(programmer) ?? null;
    if (!remembered) return;
    const label = PROGRAMMERS.find((p) => p.id === programmer)?.label ?? programmer;
    let info;
    try {
      info = await this.engine.chipInfo(programmer, remembered.name);
    } catch (err) {
      if (isEngineError(err) && err.kind === "unknown_chip") {
        // Unless the user has picked something since, which is remembered now.
        if (this.chipChoices === choices) this.settings?.saveLastChip(programmer, null);
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `${remembered.name}, selected on the ${label} last time, isn't in its chip list any more. Pick a chip.`,
        });
      } else if (!this.chipRestoreNoted) {
        this.chipRestoreNoted = true;
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Couldn't look up ${remembered.name}, selected on the ${label} last time: ${plainMessage(err)}. Pick it again to use it.`,
        });
      }
      return;
    }
    // Anything the user did with the picker meanwhile (a pick, a clear,
    // a search, Auto) or an operation they started wins.
    if (
      this.chipChoices !== choices ||
      this.state.chip.selected ||
      this.state.chip.query !== query ||
      this.state.chip.auto !== null ||
      this.state.running ||
      activeProgrammer(this.state) !== programmer
    ) {
      return;
    }
    this.rememberedOn = new Set([programmer]);
    this.dispatch({ type: "chip_selected", chip: remembered, programmer });
    this.dispatch({
      type: "lookup",
      key: lookupKey(programmer, remembered.name),
      lookup: { status: "ready", info },
    });
    this.dispatch({
      type: "logged",
      kind: "note",
      text: `Selected ${remembered.name} again: it was selected on the ${label} last time. Nothing was read from the chip.`,
    });
  }

  /** Clock SPI flash at `speed` from the next operation on, and remember it. */
  setSpiSpeed = (speed: SpiSpeed): void => {
    if (this.state.running) return;
    this.dispatch({ type: "spi_speed_chosen", speed });
    this.settings?.saveSpiSpeed(speed);
  };

  /**
   * Auto: read the ID of the 25-series SPI flash in the socket and list the
   * parts that answer with it, for the user to pick from. Touches nothing
   * but the ID.
   */
  autoDetect = async (pins: SpiPins): Promise<void> => {
    if (!autoAvailability(this.state).enabled) return;
    this.chipChoices++;
    this.dispatch({ type: "auto_started", pins });
    this.dispatch({ type: "logged", kind: "heading", text: `Auto (${pins}-pin SPI flash)` });
    try {
      const found = await this.engine.detectSpi(pins, { onProgress: this.onProgress });
      this.dispatch({ type: "auto_done", pins, id: found.id, chips: found.chips });
      this.dispatch({ type: "logged", kind: "note", text: autoSummary(found.id, found.chips.length, activeProgrammer(this.state)) });
    } catch (err) {
      const message = plainMessage(err);
      this.dispatch({ type: "auto_failed", pins, message });
      this.dispatch({ type: "logged", kind: "error", text: `Auto failed: ${message}` });
      if (
        isEngineError(err) &&
        (err.kind === "missing_algorithms" || err.kind === "unusable_algorithms")
      ) {
        await this.refreshAlgorithms();
      }
      if (isNoProgrammer(err)) await this.reportNoProgrammer();
    }
  };

  /** Put Auto's answer away without picking from it. */
  closeAuto = (): void => {
    if (this.state.chip.auto?.status === "running") return;
    this.dispatch({ type: "auto_closed" });
  };

  clearChip = (): void => {
    if (this.state.running) return;
    this.dispatch({ type: "chip_cleared" });
    this.chipChoices++;
    // Forget it everywhere it was remembered, not only on the list in use now.
    for (const programmer of this.rememberedOn) this.settings?.saveLastChip(programmer, null);
    this.rememberedOn.clear();
  };

  // --- buffer ----------------------------------------------------------

  /**
   * Open an image file into the buffer. Asks first when that would lose
   * edits, or a chip read that was never saved.
   */
  openFile = (): Promise<void> => this.openFrom("file");

  /** `openFile`, starting in the folder backups are saved in. */
  openBackup = (): Promise<void> => this.openFrom("backup");

  private async openFrom(by: "file" | "backup"): Promise<void> {
    if (this.state.running || this.state.fileBusy) return;
    const unsaved = unsavedBuffer(this.state.buffer);
    if (unsaved) {
      this.dispatch({
        type: "confirm_opened",
        confirm: { kind: "replace_buffer", by, unsaved, overrides: NO_OVERRIDES },
      });
      return;
    }
    await this.pickAndLoad(by);
  }

  /** What the buffer is when it's loaded from `path`: a backup is one however it was opened. */
  private async sourceAt(path: string): Promise<BufferSource> {
    const folder = await this.engine.backupFolder().catch(() => null);
    return { kind: folder !== null && isInside(path, folder) ? "backup" : "file", path };
  }

  /**
   * Pick a file and load it. Operations wait from the moment the panel
   * opens until the bytes are in: a load that landed later would swap the
   * buffer under a confirmation or a running write.
   */
  private async pickAndLoad(by: "file" | "backup" = "file"): Promise<void> {
    if (this.state.running || this.state.fileBusy) return;
    this.dispatch({ type: "file_started", what: "opening" });
    try {
      let folder: string | undefined;
      if (by === "backup") {
        try {
          folder = await this.engine.backupFolder();
        } catch (err) {
          this.fileFailed(`Couldn't open the backup folder: ${plainMessage(err)}`);
          return;
        }
      }
      let path: string | null;
      try {
        path = await this.dialogs.open(folder);
        // Before anything is said about it: an open that fails names the file.
        pathMasker.remember(path);
      } catch (err) {
        this.fileFailed(`Couldn't show the open dialog: ${errorMessage(err)}`);
        return;
      }
      if (!path) return;
      try {
        const bytes = Uint8Array.from(await this.engine.loadImage(path));
        this.dispatch({ type: "buffer_loaded", bytes, source: await this.sourceAt(path) });
        this.rememberFile(path, bytes);
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Opened ${path}: ${formatByteCount(bytes.length)}.`,
        });
      } catch (err) {
        this.fileFailed(`Couldn't open ${fileName(path)}: ${errorMessage(err)}`);
      }
    } finally {
      this.dispatch({ type: "file_finished" });
    }
  }

  /**
   * Show the buffer for the chip's program or its EEPROM. Read, verify and
   * write then work on that memory. Neither buffer loses anything.
   */
  chooseRegion = (region: Region): void => {
    if (this.state.running || this.state.fileBusy) return;
    if (region === "data" && selectedEeprom(this.state) === null) return;
    this.dispatch({ type: "region_chosen", region });
  };

  /**
   * Remember the file the buffer's bytes are in, for the next run. Only the
   * program's: the next run starts there, with no chip picked yet.
   */
  private rememberFile(path: string, bytes: Uint8Array): void {
    if (this.state.region === "data") return;
    this.editsNoted = false;
    this.settings?.saveLastBuffer({
      kind: "file",
      path,
      size: bytes.length,
      fingerprint: fingerprint(bytes),
    });
  }

  /**
   * Reopen the file the buffer held last run, if it's still there and
   * still holds the same bytes. A file that changed since isn't loaded: its
   * bytes aren't the ones the user last saw. A chip read that was never
   * saved is gone, and the log says so instead of showing nothing.
   */
  private async restoreBuffer(): Promise<void> {
    const last = this.settings?.loadLastBuffer() ?? null;
    if (!last) return;
    if (last.kind === "unsaved_read") {
      this.settings?.saveLastBuffer(null);
      this.dispatch({
        type: "logged",
        kind: "note",
        text: `The buffer last time was a read of ${last.chip} that was never saved to a file, so there's nothing to reopen.`,
      });
      return;
    }
    if (this.state.buffer || this.state.running || this.state.fileBusy) return;
    const { path } = last;
    pathMasker.remember(path);
    this.dispatch({ type: "file_started", what: "opening" });
    try {
      let bytes: Uint8Array;
      try {
        bytes = Uint8Array.from(await this.engine.loadImage(path));
      } catch (err) {
        // Kept: a drive that isn't mounted yet may be back next time.
        // Opening or reading anything else replaces it.
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Couldn't reopen ${path} from last time: ${errorMessage(err)}. Open a file to carry on.`,
        });
        return;
      }
      if (bytes.length !== last.size || fingerprint(bytes) !== last.fingerprint) {
        this.settings?.saveLastBuffer(null);
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `${path} has changed since burnwright last had it open, so it wasn't reopened. Open it to use it as it is now.`,
        });
        return;
      }
      const source = await this.sourceAt(path);
      if (this.state.buffer) return;
      this.dispatch({ type: "buffer_loaded", bytes, source });
      this.dispatch({
        type: "logged",
        kind: "note",
        text: last.edited
          ? `Reopened ${path} from last time, as it was last saved: ${formatByteCount(bytes.length)}. Edits made after that weren't saved, and aren't here.`
          : `Reopened ${path} from last time: ${formatByteCount(bytes.length)}.`,
      });
      if (last.edited) this.rememberFile(path, bytes);
    } finally {
      this.dispatch({ type: "file_finished" });
    }
  }

  /** Save the buffer to its file, or ask where when it has none. */
  save = (): Promise<void> => this.saveTo(this.state.buffer?.path ?? null);

  /** Save the buffer to a file the user picks. */
  saveAs = (): Promise<void> => this.saveTo(null);

  /**
   * Operations wait while this runs, and it waits for them: a read that
   * finished mid-save would be labelled with the file the old bytes went to.
   */
  private async saveTo(known: string | null): Promise<void> {
    if (!this.state.buffer || this.state.running || this.state.fileBusy) return;
    this.dispatch({ type: "file_started", what: "saving" });
    try {
      let path = known;
      if (!path) {
        const chip = this.state.chip.selected?.name ?? "image";
        const suggested =
          this.state.buffer.path ??
          `${chip.replace(/[^A-Za-z0-9._-]+/g, "_")}${this.state.region === "data" ? "-eeprom" : ""}.bin`;
        try {
          path = await this.dialogs.save(suggested);
          pathMasker.remember(path);
        } catch (err) {
          this.fileFailed(`Couldn't show the save dialog: ${errorMessage(err)}`);
          return;
        }
        if (!path) return;
      }
      // The bytes as they are now: the editor stays live while the panel is up.
      const bytes = this.state.buffer?.bytes;
      if (!bytes) return;
      try {
        await this.engine.saveImage(path, Array.from(bytes));
        this.dispatch({ type: "buffer_saved", path, bytes });
        this.rememberFile(path, bytes);
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Saved ${formatByteCount(bytes.length)} to ${path}.`,
        });
      } catch (err) {
        this.fileFailed(`Couldn't save ${fileName(path)}: ${errorMessage(err)}`);
      }
    } finally {
      this.dispatch({ type: "file_finished" });
    }
  }

  /**
   * Save `size` bytes of the buffer, from `offset`, to a file the user
   * picks: something a scan found, as a file their own tools can open.
   * `kind` is what the scan called it, and only names the file. The bytes
   * go out raw whatever the file is called, and they're the ones in the
   * buffer when this is asked for. The buffer's own file isn't touched.
   */
  saveRegion = async (offset: number, size: number, kind: string): Promise<void> => {
    const buffer = this.state.buffer;
    if (!buffer || this.state.running || this.state.fileBusy) return;
    const length = buffer.bytes.length;
    const fits =
      Number.isInteger(offset) &&
      Number.isInteger(size) &&
      offset >= 0 &&
      size > 0 &&
      offset + size <= length;
    if (!fits) {
      this.fileFailed(
        `Couldn't save that region: ${formatByteCount(size)} from ${formatOffset(offset)} runs past the end of the buffer's ${formatByteCount(length)}.`,
      );
      return;
    }
    const region = buffer.bytes.slice(offset, offset + size);
    this.dispatch({ type: "file_started", what: "saving" });
    try {
      const chip = this.state.chip.selected?.name ?? "image";
      const name = regionFileName(buffer.path ?? chip, offset, kind);
      // Next to the buffer's own file, when it has one.
      const folder = buffer.path
        ? buffer.path.slice(0, buffer.path.length - fileName(buffer.path).length)
        : "";
      let path: string | null;
      try {
        path = await this.dialogs.save(`${folder}${name}`, "region");
        pathMasker.remember(path);
      } catch (err) {
        this.fileFailed(`Couldn't show the save dialog: ${errorMessage(err)}`);
        return;
      }
      if (!path) return;
      try {
        await this.engine.saveImage(path, Array.from(region), "bin");
        this.dispatch({ type: "region_saved" });
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Saved ${formatByteCount(size)} from ${formatOffset(offset)} (${kind}) to ${path}.`,
        });
      } catch (err) {
        this.fileFailed(`Couldn't save ${fileName(path)}: ${errorMessage(err)}`);
      }
    } finally {
      this.dispatch({ type: "file_finished" });
    }
  };

  private fileFailed(message: string): void {
    this.dispatch({ type: "file_failed", message });
    this.dispatch({ type: "logged", kind: "error", text: message });
  }

  /** The hex editor changed the buffer. */
  editBuffer = (bytes: Uint8Array, edited: boolean): void => {
    this.dispatch({ type: "buffer_edited", bytes, edited });
    if (this.state.region === "data") return;
    // Mark the remembered file when the buffer stops matching it, so the
    // next run says the edits weren't kept instead of reopening it as if
    // nothing was lost. Only on a change: not on every keystroke.
    const buffer = this.state.buffer;
    const unsaved = unsavedBuffer(buffer) === "edits";
    const path =
      buffer?.path ?? (buffer?.source.kind === "backup" ? buffer.source.path : null);
    if (unsaved === this.editsNoted || path === null) return;
    const last = this.settings?.loadLastBuffer() ?? null;
    if (last?.kind !== "file" || last.path !== path) return;
    this.editsNoted = unsaved;
    this.settings?.saveLastBuffer({ ...last, edited: unsaved });
  };

  // --- operations ------------------------------------------------------

  /**
   * Ask for an operation. Read, blank check and the chip check start right
   * away; anything that needs the user's say opens a confirmation first.
   */
  run = (op: OpKind, overrides: Overrides = NO_OVERRIDES): void => {
    if (!operationAvailability(this.state, op).enabled) return;
    const chip = this.state.chip.selected?.name;
    if (!chip) return;
    const { region } = this.state;
    switch (op) {
      case "write":
        this.dispatch({ type: "confirm_opened", confirm: { kind: "write", chip, region, overrides, backup: backupPlan(this.state, op) } });
        return;
      case "erase":
        this.dispatch({ type: "confirm_opened", confirm: { kind: "erase", chip, overrides, backup: backupPlan(this.state, op) } });
        return;
      case "verify":
        if (isSizeMismatch(bufferSizeCheck(this.state)) && !overrides.ignoreSize) {
          this.dispatch({
            type: "confirm_opened",
            confirm: { kind: "verify_size", chip, region, overrides },
          });
          return;
        }
        break;
      case "read": {
        const unsaved = unsavedBuffer(this.state.buffer);
        if (unsaved) {
          this.dispatch({
            type: "confirm_opened",
            confirm: { kind: "replace_buffer", by: "read", unsaved, overrides },
          });
          return;
        }
        break;
      }
      default:
        break;
    }
    void this.start(op, overrides);
  };

  /** Run the last operation again with the check it tripped over turned off. */
  retry = (): void => {
    const outcome = this.state.outcome;
    if (outcome?.retry) this.run(outcome.op, outcome.retry.overrides);
  };

  /** The user said yes to the open confirmation. */
  confirm = (): void => this.goAhead(false);

  /** The user said yes to a write or erase, and no to its backup. */
  confirmWithoutBackup = (): void => {
    const kind = this.state.confirm?.kind;
    if (kind === "write" || kind === "erase") this.goAhead(true);
  };

  private goAhead(skipBackup: boolean): void {
    const confirm = this.state.confirm;
    if (!confirm) return;
    switch (confirm.kind) {
      case "write": {
        // Going ahead with a buffer of the wrong size is the user's call,
        // and the dialog spelled out what minipro does with it.
        const overrides = isSizeMismatch(bufferSizeCheck(this.state))
          ? { ...confirm.overrides, ignoreSize: true }
          : confirm.overrides;
        void this.start("write", overrides, skipBackup ? "skip" : confirm.backup);
        return;
      }
      case "erase":
        void this.start("erase", confirm.overrides, skipBackup ? "skip" : confirm.backup);
        return;
      case "verify_size":
        void this.start("verify", { ...confirm.overrides, ignoreSize: true });
        return;
      case "fuses":
        void this.writeFuses(confirm.section, confirm.values);
        return;
      case "cancel":
        this.abortNow();
        return;
      case "replace_buffer":
        this.dispatch({ type: "confirm_closed" });
        if (confirm.by === "read") void this.start("read", confirm.overrides);
        else void this.pickAndLoad(confirm.by);
        return;
      case "close":
        this.dispatch({ type: "confirm_closed" });
        this.stopAndClose();
        return;
    }
  }

  /** The user backed out of the open confirmation. */
  dismissConfirm = (): void => {
    this.dispatch({ type: "confirm_closed" });
  };

  /** Stop the running operation. A write or erase asks first. */
  requestCancel = (): void => {
    const running = this.state.running;
    if (!running || running.cancelling) return;
    const op = running.op === "check" || running.op === "test" ? "other" : running.op;
    if (running.phase === "main" && mutatesDevice(op)) {
      this.dispatch({
        type: "confirm_opened",
        confirm: {
          kind: "cancel",
          op: running.op as "write" | "erase",
          chip: running.chip,
          region: running.region,
        },
      });
      return;
    }
    this.abortNow();
  };

  /**
   * The window was asked to close. `true` lets it; `false` keeps it open,
   * because the user is being asked first or an operation is being stopped,
   * and `closeWindow` closes it once that's settled.
   *
   * A write or erase in progress and a buffer no file has both ask. Any
   * other operation is just stopped: closing under it would leave minipro
   * running with nothing to report to.
   */
  requestClose = (): boolean => {
    // Asked again while an operation is being stopped: it isn't stopping,
    // and the user must still be able to leave.
    if (this.closeWhenStopped) return true;
    const question = this.closeQuestion();
    if (question) {
      this.dispatch({ type: "confirm_opened", confirm: question });
      return false;
    }
    if (!this.state.running) return true;
    this.stopAndClose();
    return false;
  };

  /** What closing now would cut short or lose, in either memory's buffer. */
  private closeQuestion(): Confirm | null {
    const stop = mutatingOp(this.state);
    const unsaved = unsavedBuffer(bufferOf(this.state, "code"));
    const eeprom = unsavedBuffer(bufferOf(this.state, "data"));
    if (!stop && !unsaved && !eeprom) return null;
    return { kind: "close", stop, unsaved, ...(eeprom && { eeprom }) };
  }

  /** Close the window, after stopping whatever is running. */
  private stopAndClose(): void {
    if (!this.state.running) {
      this.closeWindow();
      return;
    }
    this.closeWhenStopped = true;
    this.abortNow();
  }

  /**
   * The operation moved on or ended while the close question was up: ask
   * what is still true, or nothing.
   */
  private refreshCloseQuestion(): void {
    if (this.state.confirm?.kind !== "close") return;
    const question = this.closeQuestion();
    if (question) {
      this.dispatch({ type: "confirm_opened", confirm: question });
    } else {
      this.dispatch({ type: "confirm_closed" });
    }
  }

  private abortNow(): void {
    if (!this.abort || !this.state.running) {
      this.dispatch({ type: "confirm_closed" });
      return;
    }
    this.dispatch({ type: "op_cancelling" });
    this.abort.abort();
  }

  /** `backup` is for a write or erase: what to do about one first. */
  private async start(
    op: OpKind,
    overrides: Overrides,
    backup: BackupChoice = "read",
  ): Promise<void> {
    const info = selectedInfo(this.state);
    const chip = this.state.chip.selected?.name;
    if (!operationAvailability(this.state, op).enabled || !info || !chip) {
      this.dispatch({ type: "confirm_closed" });
      return;
    }
    const image = this.state.buffer?.bytes ?? new Uint8Array();
    // Blank check, erase and the chip check are about the whole chip.
    const region =
      op === "read" || op === "verify" || op === "write" ? this.state.region : "code";
    const name = regionName(chip, region);
    const abort = new AbortController();
    this.abort = abort;
    const changes = op === "write" || op === "erase";
    this.dispatch({
      type: "op_started",
      op,
      chip,
      region,
      heading: `${OP_LABELS[op]} ${name}`,
      backup: changes && backup !== "skip",
    });
    if (changes && backup === "skip") {
      this.dispatch({ type: "logged", kind: "note", text: "No backup: you chose to go without." });
    }
    // Where the backup went, for whatever the outcome turns out to be.
    let saved: BackupResult = null;
    // The same for what an erase did to the fuses.
    let fuses = null as FuseStep | null;
    let readLocked = null as ReadLocked | null;

    const options: OperationOptions = {
      onProgress: (event) => {
        if (event.type === "fuses") fuses = event;
        if (event.type === "read_locked") readLocked = event;
        if (event.type === "backup" && event.step !== "started") {
          // Before the log names it.
          if (event.step === "saved") pathMasker.remember(event.path);
          saved = [...(saved ?? []), ...(event.step === "saved" ? [event] : [])];
        }
        this.onProgress(event);
      },
      signal: abort.signal,
      ignoreChipId: overrides.ignoreChipId,
      ignoreSize: overrides.ignoreSize,
      spiSpeed: spiSpeedFor(this.state) ?? undefined,
    };
    let outcome: Outcome;
    let lostProgrammer = false;
    try {
      switch (op) {
        case "read": {
          const bytes = Uint8Array.from(await this.engine.read(chip, region, options));
          this.dispatch({ type: "buffer_loaded", bytes, source: { kind: "chip", chip } });
          // Last run's file isn't what's on screen any more.
          if (region === "code") this.settings?.saveLastBuffer({ kind: "unsaved_read", chip });
          outcome =
            readsAsBlank(info, activeProgrammer(this.state)) && bytes.every((b) => b === 0xff)
              ? blankReadOutcome(name)
              : readOutcome(
                  name,
                  bytes.length,
                  region === "data" ? info.eeprom : (info.memory?.bytes ?? null),
                  readLocked,
                );
          break;
        }
        case "verify":
          await this.engine.verify(chip, region, image, options);
          outcome = verifyOutcome(name, overrides);
          break;
        case "blank_check":
          outcome = blankOutcome(chip, await this.engine.blankCheck(chip, options));
          break;
        case "erase":
          await this.engine.erase(chip, { ...options, backup });
          outcome = eraseOutcome(chip, saved);
          break;
        case "write":
          await this.engine.write(chip, region, image, { ...options, backup });
          outcome = writeOutcome(name, image.length, overrides, saved);
          break;
        case "test": {
          const test = await this.engine.logicTest(chip, {
            onProgress: this.onProgress,
            signal: abort.signal,
          });
          this.dispatch({ type: "logic_tested", test });
          this.dispatch({ type: "last_read_forgotten" });
          outcome = logicOutcome(chip, test, activeProgrammer(this.state));
          break;
        }
        case "check": {
          // Only the TL866II+ can test pin contact. The T76's minipro has the
          // test too, but it ignores the answer and fails every pin.
          const pins = activeProgrammer(this.state) === "tl866ii";
          const check = await this.engine.checkChip(chip, pins, {
            onProgress: this.onProgress,
            signal: abort.signal,
          });
          outcome = checkOutcome(chip, check);
          break;
        }
      }
    } catch (err) {
      const programmer = this.state.programmer.device?.programmer ?? null;
      outcome =
        changes && this.state.running?.phase === "backup"
          ? backupFailureOutcome(op, chip, err, overrides, programmer)
          : withBackup(failureOutcome(op, name, err, overrides, programmer, region), saved);
      lostProgrammer = isNoProgrammer(err);
      // Another chip in the socket, or no telling: an earlier read isn't of it.
      // A read that failed takes the ones before it along, in the engine too.
      if (
        op === "read" ||
        lostProgrammer ||
        (isEngineError(err) && err.kind === "chip_id_mismatch")
      ) {
        this.dispatch({ type: "last_read_forgotten" });
      }
      // The file went missing, or was never there: let the panel say so too.
      if (
        isEngineError(err) &&
        (err.kind === "missing_algorithms" || err.kind === "unusable_algorithms")
      ) {
        await this.refreshAlgorithms();
      }
      if (
        (op === "verify" || op === "write") &&
        isEngineError(err) &&
        err.kind === "verify_failed"
      ) {
        outcome = await this.readBack(op, chip, region, outcome, options);
      }
    }
    if (changes && readLocked) outcome = withDoubtfulBackup(outcome);
    await this.finish(withFuses(outcome, fuses), lostProgrammer);
  }

  /** The operation is over: say how it went, and close or carry on. */
  private async finish(outcome: Outcome, lostProgrammer: boolean): Promise<void> {
    this.abort = null;
    this.dispatch({
      type: "logged",
      kind: outcome.tone === "ok" ? "note" : outcome.tone,
      text:
        outcome.details.length > 0
          ? `${outcome.title}: ${outcome.details.join(" ")}`
          : outcome.title,
    });
    this.dispatch({ type: "op_finished", outcome });
    if (this.closeWhenStopped) {
      this.closeWhenStopped = false;
      this.closeWindow();
      return;
    }
    this.refreshCloseQuestion();
    if (lostProgrammer) await this.reportNoProgrammer();
  }

  // --- fuses -------------------------------------------------------------

  /** Read the selected chip's fuses, user ID and lock bits. */
  readFuses = async (): Promise<void> => {
    await this.runFuses("read", "fuses", async (chip, options) => {
      const fuses = await this.engine.readFuses(chip, options);
      this.dispatch({ type: "fuses_read", fuses });
      return () => fusesReadOutcome(chip, fuses);
    });
  };

  /**
   * Ask to write one section of the fuses. `values` is all of it. Nothing
   * is asked when nothing would change.
   */
  requestFuses = (section: FuseSection, values: Fuse[]): void => {
    const from = this.state.fuses?.[section];
    const family = selectedInfo(this.state)?.fuses;
    const chip = this.state.chip.selected?.name;
    if (!from || !family || !chip || !fuseAvailability(this.state).enabled) return;
    if (values.every((fuse, i) => fuse.value === from[i]?.value)) return;
    this.dispatch({
      type: "confirm_opened",
      confirm: { kind: "fuses", chip, family, section, from, values },
    });
  };

  private async writeFuses(section: FuseSection, values: Fuse[]): Promise<void> {
    await this.runFuses("write", section, async (chip, options) => {
      const { now, checked } = await this.engine.writeFuses(chip, section, values, options);
      this.dispatch({ type: "fuses_read", fuses: now });
      return (saved) => fusesWrittenOutcome(chip, section, checked, saved);
    });
  }

  /** Run a fuse read or write the way `start` runs the others. */
  private async runFuses(
    op: "read" | "write",
    section: FuseSection,
    work: (chip: string, options: OperationOptions) => Promise<(saved: BackupResult) => Outcome>,
  ): Promise<void> {
    const chip = this.state.chip.selected?.name;
    if (!chip || !fuseAvailability(this.state).enabled) {
      this.dispatch({ type: "confirm_closed" });
      return;
    }
    const abort = new AbortController();
    this.abort = abort;
    this.dispatch({
      type: "op_started",
      op,
      chip,
      region: section,
      heading: `${OP_LABELS[op]} ${regionName(chip, section)}`,
      backup: op === "write",
    });
    let saved: BackupResult = null;
    let outcome: Outcome;
    let lostProgrammer = false;
    try {
      const done = await work(chip, {
        signal: abort.signal,
        onProgress: (event) => {
          if (event.type === "backup" && event.step === "saved") {
            pathMasker.remember(event.path);
            saved = [...(saved ?? []), event];
          }
          this.onProgress(event);
        },
      });
      outcome = done(saved);
    } catch (err) {
      const touched = op === "write" && this.state.running?.phase === "main";
      const programmer = this.state.programmer.device?.programmer ?? null;
      outcome = withBackup(
        fuseFailureOutcome(op, chip, section, err, touched, programmer),
        saved,
      );
      lostProgrammer = isNoProgrammer(err);
      if (lostProgrammer || (isEngineError(err) && err.kind === "chip_id_mismatch")) {
        this.dispatch({ type: "last_read_forgotten" });
      }
    }
    await this.finish(outcome, lostProgrammer);
  }

  /**
   * The chip doesn't match the buffer: read it again, so the screen can
   * show where. A read changes nothing on the chip.
   */
  private async readBack(
    op: "verify" | "write",
    chip: string,
    region: Region,
    outcome: Outcome,
    options: OperationOptions,
  ): Promise<Outcome> {
    this.dispatch({ type: "op_readback" });
    this.refreshCloseQuestion();
    this.dispatch({
      type: "logged",
      kind: "note",
      text: "Reading the chip back to show where it differs from the buffer.",
    });
    try {
      const read = Uint8Array.from(
        await this.engine.read(chip, region, {
          onProgress: options.onProgress,
          signal: options.signal,
          ignoreChipId: options.ignoreChipId,
          spiSpeed: options.spiSpeed,
        }),
      );
      this.dispatch({ type: "diff_opened", diff: { chip, read, after: op } });
      return {
        ...outcome,
        details: [...outcome.details, "The differences are shown under the buffer."],
      };
    } catch (err) {
      this.dispatch({ type: "last_read_forgotten" });
      const why =
        isEngineError(err) && err.kind === "cancelled"
          ? "The read-back was cancelled, so the differences aren't shown."
          : `burnwright couldn't read the chip back to show the differences: ${plainMessage(err)}`;
      return { ...outcome, details: [...outcome.details, why] };
    }
  }

  // --- diff and log ----------------------------------------------------

  /**
   * Pick a second file and show it against the buffer. The file is only
   * read, and the buffer stays as it is.
   */
  compareFile = async (): Promise<void> => {
    if (!this.state.buffer || this.state.running || this.state.fileBusy) return;
    this.dispatch({ type: "file_started", what: "opening" });
    try {
      let path: string | null;
      try {
        path = await this.dialogs.open();
        pathMasker.remember(path);
      } catch (err) {
        this.fileFailed(`Couldn't show the open dialog: ${errorMessage(err)}`);
        return;
      }
      if (!path) return;
      try {
        const read = Uint8Array.from(await this.engine.loadImage(path));
        this.dispatch({ type: "file_compared", diff: { path, read } });
        this.dispatch({
          type: "logged",
          kind: "note",
          text: `Comparing the buffer with ${path}: ${formatByteCount(read.length)}.`,
        });
      } catch (err) {
        this.fileFailed(`Couldn't open ${fileName(path)}: ${errorMessage(err)}`);
      }
    } finally {
      this.dispatch({ type: "file_finished" });
    }
  };

  closeDiff = (): void => {
    this.dispatch({ type: "diff_closed" });
  };

  // --- what's inside the buffer ------------------------------------------

  /**
   * Scan the buffer for known formats. One scan at a time; it runs beside a
   * device operation, since it touches no chip.
   */
  inspect = async (): Promise<void> => {
    const buffer = this.state.buffer;
    if (!buffer || this.state.inspect?.status === "scanning") return;
    const scanned = buffer.bytes;
    const abort = new AbortController();
    this.scanAbort = abort;
    this.dispatch({ type: "inspect_started", bytes: scanned.length });
    try {
      const report = await this.engine.inspectBuffer(scanned, { signal: abort.signal });
      // Dropped while it ran: a new buffer came in, or the panel was closed.
      if (this.scanAbort !== abort) return;
      this.dispatch({
        type: "inspect_done",
        report,
        // Edited while it ran: the report is of the bytes as they were.
        stale: this.state.buffer?.bytes !== scanned,
      });
    } catch (err) {
      if (this.scanAbort !== abort) return;
      if (isEngineError(err) && err.kind === "cancelled") {
        this.dispatch({ type: "inspect_cancelled" });
      } else {
        this.dispatch({ type: "inspect_failed", message: errorMessage(err) });
      }
    }
  };

  /** Stop the running scan. Its panel then says it was cancelled. */
  cancelInspect = (): void => {
    this.scanAbort?.abort();
  };

  /** Put the report away, stopping the scan if one is running. */
  closeInspect = (): void => {
    this.dispatch({ type: "inspect_closed" });
  };

  /** The SHA-256 of `bytes`, for the buffer panel to show. Touches no chip. */
  hashBuffer = (bytes: Uint8Array): Promise<string> => this.engine.hashBuffer(bytes);

  clearLog = (): void => {
    this.dispatch({ type: "log_cleared" });
  };
}
