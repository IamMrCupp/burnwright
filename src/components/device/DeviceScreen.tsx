import { Fragment, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { availabilityWarning } from "../../lib/device/chip";
import type { DeviceController } from "../../lib/device/controller";
import { confirmCopy } from "../../lib/device/messages";
import {
  activeProgrammer,
  autoAvailability,
  bufferSizeCheck,
  detectedAlgorithmUser,
  fuseAvailability,
  programmerAmongSeveral,
  operationAvailability,
  selectedEeprom,
  selectedInfo,
  spiSpeedFor,
  unsavedBuffer,
  visibleRecent,
  type Availability,
  type OpKind,
} from "../../lib/device/state";
import type { LayoutStore } from "../../lib/layout";
import { useMasked } from "../../lib/stream/useMasked";
import type { EditorMemory } from "../hexview";
import { BufferPanel } from "./BufferPanel";
import { ChipPicker } from "./ChipPicker";
import { ConfirmDialog } from "./ConfirmDialog";
import { FusePanel } from "./FusePanel";
import { LogicGrid } from "./LogicGrid";
import { LogPane } from "./LogPane";
import { OperationsPanel } from "./OperationsPanel";
import { ProgrammerBar } from "./ProgrammerBar";
import { usePanelOrder, usePanelReset } from "./usePanelOrder";
import "./DeviceScreen.css";

export interface DeviceScreenProps {
  controller: DeviceController;
  /** Shown under the side column: the app's version line. */
  footer?: ReactNode;
  /** Hide folders and the programmer's serial: the window is on a live stream. */
  hidePaths?: boolean;
  /**
   * Holds the hex editor's edits, undo history and cursor while this screen
   * is off screen, so they're still there when it comes back.
   */
  editorMemory?: EditorMemory;
  /**
   * Keeps what the user resized or moved between runs: the log's height
   * and the order of the panels.
   */
  layout?: LayoutStore;
}

const MASK_SKIP = ["chip"] as const;

/** What each panel is called when a move is announced. */
const SIDE_NAMES = { programmer: "Programmer", chip: "Chip" } as const;
const MAIN_NAMES = { operations: "Operations", buffer: "Buffer", log: "Log" } as const;

const OPS: readonly OpKind[] = ["read", "verify", "blank_check", "check", "erase", "write", "test"];

/**
 * Where the focus goes after a confirmation whose button is now disabled:
 * the running operation's Cancel button, or the operations panel when even
 * that is off (a stop is already on its way).
 */
function operationsFocus(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(".ops-cancel:not(:disabled)") ??
    document.querySelector<HTMLElement>(".ops")
  );
}

/**
 * The screen where a chip is picked and worked on: programmer and chip on
 * the left; operations, the buffer and the log on the right, each column in
 * whatever order its panels were dragged into. Its state lives in the
 * controller, bar what the hex editor is in the middle of, which is kept in
 * `editorMemory`; this only lays it out.
 */
export function DeviceScreen({
  controller,
  footer,
  hidePaths = false,
  editorMemory,
  layout,
}: DeviceScreenProps) {
  const real = useSyncExternalStore(controller.subscribe, controller.getState);
  // Only what's drawn is masked: the controller works on the real state.
  // The chip picker is left alone. Its names come from the chip list, and
  // masking the search box would rewrite what's being typed into it.
  const state = useMasked(real, hidePaths, MASK_SKIP);
  const busy = state.running !== null;
  const programmer = activeProgrammer(state);
  const info = selectedInfo(state);
  const size = bufferSizeCheck(state);
  const chipName = state.chip.selected?.name ?? null;
  const autoBlocked = autoAvailability(state).reason;

  // Kept stable between renders that don't change it, so a progress tick
  // doesn't re-render the panels it has nothing to do with.
  const recent = useMemo(
    () => visibleRecent(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.chip.recent, programmer],
  );
  const availabilityKey = OPS.map((op) => {
    const { enabled, reason } = operationAvailability(state, op);
    return `${enabled}:${reason ?? ""}`;
  }).join("|");
  const availability = useMemo(
    () =>
      Object.fromEntries(
        OPS.map((op) => [op, operationAvailability(state, op)]),
      ) as Record<OpKind, Availability>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [availabilityKey],
  );
  const sizeKey = JSON.stringify(size);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableSize = useMemo(() => size, [sizeKey]);

  const [said, setSaid] = useState("");
  const side = usePanelOrder(layout, "programmer.side", SIDE_NAMES, setSaid);
  const main = usePanelOrder(layout, "programmer.main", MAIN_NAMES, setSaid);
  const { screen, reset: resetPanels } = usePanelReset([side, main], setSaid);
  // The log trades height with the buffer, so its handle faces it.
  const logHandle =
    main.order.indexOf("log") < main.order.indexOf("buffer") ? "bottom" : "top";


  const confirm = state.confirm
    ? confirmCopy(state.confirm, {
        size,
        bufferLength: state.buffer?.bytes.length ?? null,
        availability: info ? availabilityWarning(info, programmer) : null,
        programmer: programmerAmongSeveral(state),
        eeprom: selectedEeprom(state) !== null,
        fuses: info?.fuses ?? null,
      })
    : null;

  const algorithmsFor = detectedAlgorithmUser(state);

  const sidePanels = {
    programmer: (
      <ProgrammerBar
        key="programmer"
        grip={side.grips.programmer}
        programmer={state.programmer}
        busy={busy}
        onDetect={controller.detect}
        onChoose={controller.chooseProgrammer}
        onPick={controller.pickProgrammer}
        algorithms={algorithmsFor ? state.algorithms[algorithmsFor] : undefined}
        algorithmsRestoreError={algorithmsFor && state.algorithmsRestoreError[algorithmsFor]}
        fileBusy={state.fileBusy !== null}
        onChooseAlgorithms={controller.chooseAlgorithmFile}
        onClearAlgorithms={controller.clearAlgorithmFile}
      />
    ),
    chip: (
      <ChipPicker
        key="chip"
        grip={side.grips.chip}
        chip={state.chip}
        programmer={programmer}
        recent={recent}
        busy={busy}
        autoBlocked={autoBlocked}
        onQuery={controller.setQuery}
        onSelect={controller.selectChip}
        onClear={controller.clearChip}
        onAuto={controller.autoDetect}
        onCloseAuto={controller.closeAuto}
        spiSpeed={spiSpeedFor(state)}
        onSpiSpeed={controller.setSpiSpeed}
      >
        {info?.fuses && (
          <FusePanel
            family={info.fuses}
            fuses={state.fuses}
            availability={fuseAvailability(state)}
            onRead={controller.readFuses}
            onWrite={controller.requestFuses}
          />
        )}
      </ChipPicker>
    ),
  };
  const mainPanels = {
    operations: (
      <Fragment key="operations">
      <OperationsPanel
        logic={info?.kind === "logic"}
        grip={main.grips.operations}
        availability={availability}
        running={state.running}
        outcome={state.outcome}
        onRun={controller.run}
        onCancel={controller.requestCancel}
        onRetry={controller.retry}
      />
      {state.logicTest && chipName && <LogicGrid chip={chipName} test={state.logicTest} />}
      </Fragment>
    ),
    buffer: (
      <BufferPanel
        key="buffer"
        grip={main.grips.buffer}
        buffer={state.buffer}
        region={state.region}
        hasEeprom={selectedEeprom(state) !== null}
        onRegion={controller.chooseRegion}
        unsaved={unsavedBuffer(state.buffer)}
        size={stableSize}
        chip={chipName}
        fileError={state.fileError}
        busy={busy}
        fileBusy={state.fileBusy !== null}
        diff={state.diff}
        inspect={state.inspect}
        coverStrings={hidePaths}
        editorMemory={editorMemory}
        onOpen={controller.openFile}
        onOpenBackup={controller.openBackup}
        onSave={controller.save}
        onSaveAs={controller.saveAs}
        onEdit={controller.editBuffer}
        onCloseDiff={controller.closeDiff}
        onCompare={controller.compareFile}
        onHash={controller.hashBuffer}
        onInspect={controller.inspect}
        onCancelInspect={controller.cancelInspect}
        onCloseInspect={controller.closeInspect}
        onSaveRegion={controller.saveRegion}
      />
    ),
    log: (
      <LogPane
        key="log"
        grip={main.grips.log}
        handle={logHandle}
        log={state.log}
        onClear={controller.clearLog}
        layout={layout}
      />
    ),
  };
  const moved = side.moved || main.moved;

  return (
    <>
      <div ref={screen} className="device-screen" inert={confirm !== null}>
        <div className="device-side" data-panel-column>
          {side.order.map((id) => sidePanels[id])}
          {(footer || moved) && (
            <footer className="device-footer">
              {moved && (
                <button type="button" className="panel-reset" onClick={resetPanels}>
                  Reset panel order
                </button>
              )}
              {footer}
            </footer>
          )}
        </div>
        <main className="device-main" data-panel-column>
          {main.order.map((id) => mainPanels[id])}
        </main>
        <p role="status" className="visually-hidden">
          {said}
        </p>
      </div>
      {confirm && (
        <ConfirmDialog
          copy={confirm}
          onConfirm={controller.confirm}
          onAlternative={controller.confirmWithoutBackup}
          onCancel={controller.dismissConfirm}
          fallbackFocus={operationsFocus}
        />
      )}
    </>
  );
}
