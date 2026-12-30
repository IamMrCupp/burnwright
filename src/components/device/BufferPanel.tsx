import { memo, useCallback, useRef, useState, type ReactNode } from "react";
import {
  isSizeMismatch,
  regionName,
  sizeCheckText,
  type Region,
  type SizeCheck,
} from "../../lib/device/chip";
import { fileName, formatByteCount } from "../../lib/device/format";
import {
  isFileDiff,
  type BufferState,
  type DiffState,
  type InspectState,
  type Unsaved,
} from "../../lib/device/state";
import {
  createEditorMemory,
  HexDiffView,
  HexEditor,
  type EditorMemory,
  type HexEditorHandle,
} from "../hexview";
import { BufferHash } from "./BufferHash";
import { InspectPanel } from "./InspectPanel";

export interface BufferPanelProps {
  buffer: BufferState | null;
  /** The memory the buffer is for. */
  region?: Region;
  /** The chip has EEPROM too, so there's a choice of memory. */
  hasEeprom?: boolean;
  onRegion?: (region: Region) => void;
  /** What the buffer holds that isn't in a file, if anything. */
  unsaved: Unsaved | null;
  /** How the buffer compares with the selected chip. */
  size: SizeCheck;
  /** The selected chip's name, for the size line. */
  chip: string | null;
  /** Why the last open or save failed. */
  fileError: string | null;
  /** An operation is running: the buffer can't change under it. */
  busy: boolean;
  /** A file is being opened or saved: the file buttons wait. */
  fileBusy: boolean;
  /** The chip's contents after a failed verify, or a second file, to show against the buffer. */
  diff: DiffState | null;
  /** The scan of the buffer for known formats, once one has been asked for. */
  inspect: InspectState | null;
  /** Keep the strings a scan found off the screen: the window is on a live stream. */
  coverStrings?: boolean;
  /** Holds the editor's edits, undo history and cursor while this panel is off screen. */
  editorMemory?: EditorMemory;
  onOpen: () => void;
  /** Open one of the backups taken before a write or erase. */
  onOpenBackup: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onEdit: (bytes: Uint8Array, edited: boolean) => void;
  onCloseDiff: () => void;
  /** Pick a second file to show against the buffer. */
  onCompare: () => void;
  /** Work out the SHA-256 of the buffer's bytes. */
  onHash: (bytes: Uint8Array) => Promise<string>;
  onInspect: () => void;
  onCancelInspect: () => void;
  onCloseInspect: () => void;
  /** Save part of the buffer, something a scan found, to a file the user picks. */
  onSaveRegion: (offset: number, size: number, kind: string) => void;
  /** The handle the panel is moved by, drawn at the start of its header. */
  grip?: ReactNode;
}

const REGIONS: readonly { id: Region; label: string }[] = [
  { id: "code", label: "Program" },
  { id: "data", label: "EEPROM" },
];

function describeSource(buffer: BufferState): string {
  if (buffer.path) return fileName(buffer.path);
  switch (buffer.source.kind) {
    case "chip":
      return `Read from ${buffer.source.chip}`;
    case "backup":
      return `Backup: ${fileName(buffer.source.path)}`;
    case "file":
      return "Untitled";
  }
}

/**
 * The working image: the hex editor, the file buttons, and how the buffer's
 * size compares with the chip. After a failed verify it also shows the chip
 * against the buffer, and after Inspect what a scan found in it.
 */
export const BufferPanel = memo(function BufferPanel({
  buffer,
  region = "code",
  hasEeprom = false,
  onRegion,
  unsaved,
  size,
  chip,
  fileError,
  busy,
  fileBusy,
  diff,
  inspect,
  coverStrings = false,
  editorMemory,
  onOpen,
  onOpenBackup,
  onSave,
  onSaveAs,
  onEdit,
  onCloseDiff,
  onCompare,
  onHash,
  onInspect,
  onCancelInspect,
  onCloseInspect,
  onSaveRegion,
  grip,
}: BufferPanelProps) {
  const onChange = useCallback(
    (bytes: Uint8Array, info: { dirty: boolean }) => onEdit(bytes, info.dirty),
    [onEdit],
  );
  const editor = useRef<HexEditorHandle>(null);
  const length = buffer?.bytes.length ?? 0;
  // A finding's offset is inside the bytes that were scanned. Held to the
  // buffer as it is now anyway: the cursor has to land on a byte.
  const onJump = useCallback(
    (offset: number) => {
      if (length > 0) editor.current?.goToIndex(Math.min(offset, length - 1));
    },
    [length],
  );
  const sizeLine = chip ? sizeCheckText(size, regionName(chip, region)) : null;
  // Both memories' edits outlive a switch, even with nobody else holding them.
  const [ownMemory] = useState(createEditorMemory);
  const mismatch = isSizeMismatch(size);

  return (
    <>
      <section className="panel buffer" aria-label="Buffer">
        <div className="panel-bar">
          <div className="panel-title">
            {grip}
            <h2>Buffer</h2>
          </div>
          <div className="buffer-actions">
            <button type="button" onClick={onOpen} disabled={busy || fileBusy}>
              Open…
            </button>
            <button
              type="button"
              onClick={onOpenBackup}
              disabled={busy || fileBusy}
              title="Open a backup burnwright saved before a write or erase"
            >
              Backups…
            </button>
            <button type="button" onClick={onSave} disabled={!buffer || busy || fileBusy}>
              Save
            </button>
            <button type="button" onClick={onSaveAs} disabled={!buffer || busy || fileBusy}>
              Save as…
            </button>
            <button
              type="button"
              onClick={onCompare}
              disabled={!buffer || busy || fileBusy}
              title="Show where a second file differs from the buffer. Changes neither."
            >
              Compare…
            </button>
            {/* A scan touches no chip, so it doesn't wait for an operation. */}
            <button
              type="button"
              onClick={onInspect}
              disabled={!buffer || inspect?.status === "scanning"}
              title="Look for known formats in the buffer: file systems, compressed data, boot images"
            >
              Inspect
            </button>
          </div>
        </div>

        {hasEeprom && (
          <div className="buffer-regions" role="group" aria-label="Memory">
            {REGIONS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={region === id}
                disabled={busy || fileBusy}
                onClick={() => onRegion?.(id)}
              >
                {label}
              </button>
            ))}
            <span className="hint hint-extra">
              Read, Verify and Write work on this memory. Blank check and Erase are for the whole
              chip.
            </span>
          </div>
        )}

        {fileError && (
          <p className="notice notice-error" role="alert">
            {fileError}
          </p>
        )}

        {buffer ? (
          <>
            <p className="buffer-summary">
              <span className="buffer-name" title={buffer.path ?? undefined}>
                {describeSource(buffer)}
              </span>
              <span>{formatByteCount(buffer.bytes.length)}</span>
              {unsaved && (
                <span className="buffer-unsaved">
                  {unsaved === "read" && !buffer.edited
                    ? "Not saved to a file"
                    : "Edited, not saved"}
                </span>
              )}
            </p>
            <BufferHash bytes={buffer.bytes} onHash={onHash} />
            {sizeLine && (
              <p
                className={
                  mismatch ? "notice notice-warning buffer-size" : "hint buffer-size"
                }
                role={mismatch ? "alert" : undefined}
              >
                {mismatch ? "Size mismatch: " : ""}
                {sizeLine}
                {mismatch &&
                  " burnwright never pads or cuts the buffer: a write or verify shows you this and asks first."}
              </p>
            )}
            <HexEditor
              key={region}
              ref={editor}
              data={buffer.original}
              onChange={onChange}
              memory={editorMemory ?? ownMemory}
              readOnly={busy}
              height="auto"
              aria-label="Buffer bytes"
            />
          </>
        ) : (
          <p className="buffer-empty">
            The buffer is empty. Open a .bin or Intel HEX file, or read a chip.
          </p>
        )}
      </section>

      {diff && buffer && (
        <section className="panel diff" aria-label="Differences">
          <div className="panel-bar">
            <h2>
              {isFileDiff(diff) ? fileName(diff.path) : regionName(diff.chip, region)} against the
              buffer
            </h2>
            <button type="button" onClick={onCloseDiff}>
              Close
            </button>
          </div>
          <p className="hint">
            {isFileDiff(diff)
              ? "The file's bytes, with every one that differs from the buffer marked. Bytes are compared at the same offset, so data that's been shifted shows up as all different."
              : `What the chip held when it was read back after the failed ${diff.after}, with every byte that differs from the buffer marked.`}
          </p>
          <HexDiffView
            a={diff.read}
            b={buffer.bytes}
            aLabel={isFileDiff(diff) ? "File" : "Chip"}
            bLabel="Buffer"
            height={220}
            aria-label={`${isFileDiff(diff) ? "File" : "Chip"} bytes that differ from the buffer`}
          />
        </section>
      )}

      {inspect && buffer && (
        <InspectPanel
          inspect={inspect}
          onScan={onInspect}
          onCancel={onCancelInspect}
          onClose={onCloseInspect}
          onJump={onJump}
          coverStrings={coverStrings}
          onSaveRegion={onSaveRegion}
          saveBlocked={
            busy
              ? "Wait for the running operation to finish."
              : fileBusy
                ? "A file is being opened or saved."
                : null
          }
        />
      )}
    </>
  );
});
