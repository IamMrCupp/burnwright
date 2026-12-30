import { useId, useState } from "react";
import type { Fuse, FuseFamily, FuseSection, FuseSet } from "../../lib/engine";
import { fuseHex } from "../../lib/device/chip";
import type { Availability } from "../../lib/device/state";

export interface FusePanelProps {
  family: FuseFamily;
  /** The fuses as last read, or `null` before a read. */
  fuses: FuseSet | null;
  availability: Availability;
  onRead: () => void;
  /** Ask to write one section. `values` is all of it. */
  onWrite: (section: FuseSection, values: Fuse[]) => void;
}

/** `text` as a value for `fuse`, or `null` when it isn't one. */
function parseValue(text: string, fuse: Fuse): number | null {
  const digits = text.trim().replace(/^0x/i, "");
  return /^[0-9a-f]+$/i.test(digits) && digits.length <= fuse.digits
    ? Number.parseInt(digits, 16)
    : null;
}

/** The bits of `value`, in fours: how a datasheet's fuse table reads. */
function bits(value: number, digits: number): string {
  const text = value.toString(2).padStart(digits * 4, "0");
  return text.match(/.{4}/g)?.join(" ") ?? text;
}

/**
 * A microcontroller's fuses: read them, change them in hex, write them. The
 * lock bits are apart, with a button of their own, since they can shut the
 * chip.
 */
export function FusePanel({ family, fuses, availability, onRead, onWrite }: FusePanelProps) {
  const headingId = useId();
  return (
    <section className="fuses" aria-labelledby={headingId}>
      <div className="panel-bar">
        <h3 id={headingId}>Fuses</h3>
        <button
          type="button"
          onClick={onRead}
          disabled={!availability.enabled}
          title={availability.reason ?? "Read the fuses and lock bits. Changes nothing."}
        >
          {fuses ? "Read fuses again" : "Read fuses"}
        </button>
      </div>
      {!availability.enabled && availability.reason?.startsWith("Not on") && (
        <p className="hint">{availability.reason}</p>
      )}
      {fuses && (
        <>
          <Section
            section="fuses"
            label={family === "pic" ? "configuration words" : "fuses"}
            values={fuses.fuses}
            enabled={availability.enabled}
            onWrite={onWrite}
          />
          <Section
            section="lock"
            label="lock bits"
            values={fuses.lock}
            enabled={availability.enabled}
            onWrite={onWrite}
          />
          {fuses.user_id.length > 0 && (
            <p className="hint">User ID: {fuses.user_id.map(fuseHex).join(" ")}</p>
          )}
        </>
      )}
    </section>
  );
}

interface SectionProps {
  section: FuseSection;
  label: string;
  values: Fuse[];
  enabled: boolean;
  onWrite: (section: FuseSection, values: Fuse[]) => void;
}

function Section({ section, label, values, enabled, onWrite }: SectionProps) {
  const [edits, setEdits] = useState<{ of: Fuse[]; text: Record<string, string> }>({
    of: values,
    text: {},
  });
  // What's typed is about the values it was typed over.
  if (edits.of !== values) setEdits({ of: values, text: {} });
  if (values.length === 0) return null;

  const rows = values.map((fuse) => {
    const text = edits.text[fuse.name] ?? fuseHex(fuse);
    return { fuse, text, value: parseValue(text, fuse) };
  });
  const valid = rows.every((row) => row.value !== null);
  const changed = rows.some((row) => row.value !== row.fuse.value);
  return (
    <div className="fuse-section">
      {rows.map(({ fuse, text, value }) => (
        <label key={fuse.name} className="fuse-row">
          <span>{fuse.name}</span>
          <input
            type="text"
            size={6}
            spellCheck={false}
            autoComplete="off"
            value={text}
            disabled={!enabled}
            aria-invalid={value === null}
            onChange={(event) =>
              setEdits({ of: values, text: { ...edits.text, [fuse.name]: event.target.value } })
            }
          />
          <span className="fuse-bits">
            {value === null ? `${fuse.digits} hex digits` : bits(value, fuse.digits)}
          </span>
        </label>
      ))}
      <button
        type="button"
        className="button-danger"
        disabled={!enabled || !valid || !changed}
        onClick={() =>
          onWrite(
            section,
            rows.map(({ fuse, value }) => ({ ...fuse, value: value ?? fuse.value })),
          )
        }
      >
        Write {label}…
      </button>
    </div>
  );
}
