import { memo, useId, type ReactNode } from "react";
import { regionName } from "../../lib/device/chip";
import {
  OP_LABELS,
  type Availability,
  type OpKind,
  type Outcome,
  type RunningOp,
} from "../../lib/device/state";

/** The operations, in the order they're shown. Write and Erase change the chip. */
const OPERATIONS: readonly OpKind[] = [
  "read",
  "verify",
  "blank_check",
  "check",
  "erase",
  "write",
];

/** All there is to do with a logic chip. */
const LOGIC_OPERATIONS: readonly OpKind[] = ["test"];

const DESTRUCTIVE: readonly OpKind[] = ["erase", "write"];

const HINTS: Record<OpKind, string> = {
  read: "Read the chip into the buffer",
  verify: "Compare the chip with the buffer",
  blank_check: "Check that the chip is erased",
  check: "Read the chip's ID and, on a TL866II+, test pin contact. Changes nothing.",
  test: "Run the chip through its truth table and mark the pins that get it wrong",
  erase: "Erase the chip. Asks first, and takes a backup.",
  write: "Write the buffer to the chip. Asks first, and takes a backup.",
};

export interface OperationsPanelProps {
  /** Whether each operation can start now, and if not, why. */
  availability: Record<OpKind, Availability>;
  /** The selected chip is a logic IC: it gets Test in place of the rest. */
  logic?: boolean;
  running: RunningOp | null;
  outcome: Outcome | null;
  onRun: (op: OpKind) => void;
  onCancel: () => void;
  onRetry: () => void;
  /** The handle the panel is moved by, drawn at the start of its header. */
  grip?: ReactNode;
}

function progressLabel(running: RunningOp): string {
  const name = regionName(running.chip, running.region);
  if (running.phase === "readback") {
    return `Reading ${name} back to show the differences${running.stage ? `: ${running.stage}` : ""}`;
  }
  if (running.phase === "backup") {
    return `Backing up ${running.chip} first${running.stage ? `: ${running.stage}` : ""}`;
  }
  return `${OP_LABELS[running.op]} ${name}: ${running.stage ?? "starting"}`;
}

/**
 * The operation buttons, the progress of the one that's running with its
 * Cancel button, and how the last one ended.
 */
export const OperationsPanel = memo(function OperationsPanel({
  availability,
  logic = false,
  running,
  outcome,
  onRun,
  onCancel,
  onRetry,
  grip,
}: OperationsPanelProps) {
  const reasonId = useId();
  const operations = logic ? LOGIC_OPERATIONS : OPERATIONS;
  // Why buttons are off: usually one reason for all of them, sometimes a
  // second for the two that need a buffer.
  const reasons = running
    ? []
    : [...new Set(operations.map((op) => availability[op].reason).filter(Boolean))];

  return (
    // Focusable from code only: the confirmation dialog hands the focus
    // here when the button that opened it has been disabled.
    <section className="panel ops" aria-label="Operations" tabIndex={-1}>
      <div className="panel-title">
        {grip}
        <div className="ops-buttons" role="group" aria-label="Chip operations">
          {operations.map((op) => (
            <button
              key={op}
              type="button"
              className={
                DESTRUCTIVE.includes(op)
                  ? op === DESTRUCTIVE[0]
                    ? "button-danger ops-apart"
                    : "button-danger"
                  : undefined
              }
              disabled={!availability[op].enabled}
              aria-describedby={availability[op].enabled ? undefined : reasonId}
              title={availability[op].reason ?? HINTS[op]}
              onClick={() => onRun(op)}
            >
              {OP_LABELS[op]}
            </button>
          ))}
        </div>
      </div>
      <p id={reasonId} className="hint ops-reason">
        {reasons.join(" ")}
      </p>

      {running && (
        <div className="ops-progress">
          <p role="status">{progressLabel(running)}</p>
          <div className="ops-progress-row">
            <progress
              max={100}
              value={running.percent ?? undefined}
              aria-label={`${OP_LABELS[running.op]} progress`}
            />
            <span className="ops-percent" aria-hidden="true">
              {running.percent === null ? "" : `${running.percent}%`}
            </span>
            <button
              type="button"
              className="ops-cancel"
              onClick={onCancel}
              disabled={running.cancelling}
            >
              {running.cancelling ? "Stopping…" : "Cancel"}
            </button>
          </div>
        </div>
      )}

      {outcome && !running && (
        <article
          className={`outcome outcome-${outcome.tone}`}
          role={outcome.tone === "error" ? "alert" : "status"}
        >
          <h3>{outcome.title}</h3>
          {outcome.details.map((detail) => (
            <p key={detail}>{detail}</p>
          ))}
          {outcome.retry && (
            <button type="button" onClick={onRetry}>
              {outcome.retry.label}
            </button>
          )}
        </article>
      )}
    </section>
  );
});
