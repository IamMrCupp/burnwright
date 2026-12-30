import { useState, useSyncExternalStore } from "react";
import type { DeviceController } from "../../lib/device/controller";
import { regionName, type Region } from "../../lib/device/chip";
import { confirmCopy } from "../../lib/device/messages";
import { bufferOf, OP_LABELS, unsavedBuffer, type RunningOp } from "../../lib/device/state";
import { pathMasker } from "../../lib/stream/mask";
import { ConfirmDialog } from "../device/ConfirmDialog";
import "./ErrorScreen.css";

export interface ErrorScreenProps {
  controller: DeviceController;
  version: string | null;
  error: unknown;
  /** The components it happened in, from React. */
  where: string;
  /** The window was put back once already, and this happened again. */
  again: boolean;
  onRedraw: () => void;
}

const REGIONS: readonly { region: Region; label: string }[] = [
  { region: "code", label: "Save the buffer as…" },
  { region: "data", label: "Save the EEPROM buffer as…" },
];

/** What to send with a report. Paths are cut: it's for pasting in public. */
function details({ error, where, version }: Pick<ErrorScreenProps, "error" | "where" | "version">) {
  const said = error instanceof Error ? (error.stack ?? `${error}`) : String(error);
  const message = error instanceof Error ? `${error.name}: ${error.message}` : said;
  const text = [
    `burnwright ${version ?? "(version not known)"}`,
    navigator.userAgent,
    // WebKit's stack leaves the message out.
    said.includes(message) ? said : `${message}\n${said}`,
    where.trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
  return pathMasker.mask(text);
}

function runningText(running: RunningOp): string {
  const name = regionName(running.chip, running.region);
  const percent = running.percent === null ? "" : ` (${running.percent}%)`;
  return `${OP_LABELS[running.op]} ${name} is still running${percent}. This hasn't stopped it, so don't close burnwright until it's done.`;
}

/**
 * What's shown when the window can't be drawn: that it happened, that
 * nothing's lost, and the way back. It's kept plain, with as little as
 * possible that could fail in turn.
 */
export function ErrorScreen({
  controller,
  version,
  error,
  where,
  again,
  onRedraw,
}: ErrorScreenProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const text = details({ error, where, version });
  const unsaved = REGIONS.filter(({ region }) => unsavedBuffer(bufferOf(state, region)));
  const blocked = state.running !== null || state.fileBusy !== null;

  async function copyDetails() {
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  function save(region: Region) {
    controller.chooseRegion(region);
    void controller.saveAs();
  }

  // Closing asks its question in the window, and this is the window now.
  const closing =
    state.confirm?.kind === "close" || state.confirm?.kind === "cancel" ? state.confirm : null;

  return (
    <>
      <main className="error-screen" inert={closing !== null}>
        <section className="panel" role="alert" aria-labelledby="error-title">
          <h1 id="error-title">burnwright couldn&rsquo;t draw the window</h1>
          <p>
            That&rsquo;s a bug, not something you did.{" "}
            {state.buffer || state.parked ? "Your buffer is still here" : "Nothing's been lost"}
            {again
              ? ". It's happened again since you put the window back, so this time any comparison or Inspect results are closed first."
              : ", and putting the window back usually works."}
          </p>
          {state.running && <p className="notice notice-warning">{runningText(state.running)}</p>}
          {unsaved.length > 0 && (
            <p>
              There&rsquo;s something in it that isn&rsquo;t in a file. Save it first if you want to
              be sure.
            </p>
          )}
          {state.fileError && <p className="notice notice-error">{state.fileError}</p>}
          <div className="error-actions">
            <button type="button" onClick={onRedraw}>
              Put the window back
            </button>
            {unsaved.map(({ region, label }) => (
              <button key={region} type="button" disabled={blocked} onClick={() => save(region)}>
                {label}
              </button>
            ))}
            <button type="button" onClick={copyDetails}>
              Copy details
            </button>
            <span role="status" className="hint">
              {copy === "copied" && "Copied"}
              {copy === "failed" && "Couldn't copy: select the text instead."}
            </span>
          </div>
          <p className="hint">
            Please report it at github.com/IamMrCupp/burnwright/issues, with the details and what
            you&rsquo;d just pressed. Folder names are left out of them.
          </p>
          <pre tabIndex={0} aria-label="Details">
            {text}
          </pre>
        </section>
      </main>
      {closing && (
        <ConfirmDialog
          copy={confirmCopy(closing, {
            size: { status: "none" },
            bufferLength: null,
            availability: null,
          })}
          onConfirm={controller.confirm}
          onCancel={controller.dismissConfirm}
        />
      )}
    </>
  );
}
