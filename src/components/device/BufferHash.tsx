import { memo, useEffect, useState } from "react";

/** How long the buffer has to sit still before it's hashed: typing in the editor changes it a byte at a time. */
export const HASH_DELAY_MS = 200;

export interface BufferHashProps {
  /** The buffer as it is now, edits included. */
  bytes: Uint8Array;
  onHash: (bytes: Uint8Array) => Promise<string>;
}

/** What came of hashing `bytes`. A `null` hash is one that failed. */
interface Hashed {
  bytes: Uint8Array;
  hash: string | null;
}

/**
 * The SHA-256 of the buffer's bytes, to compare with another tool's read.
 * It only ever shows a hash of the bytes it was given: once they change, the
 * old one goes until the new one is in.
 */
export const BufferHash = memo(function BufferHash({ bytes, onHash }: BufferHashProps) {
  const [hashed, setHashed] = useState<Hashed | null>(null);
  const [copied, setCopied] = useState<{ hash: string; ok: boolean } | null>(null);

  useEffect(() => {
    let dropped = false;
    const timer = setTimeout(() => {
      onHash(bytes).then(
        (hash) => {
          if (!dropped) setHashed({ bytes, hash });
        },
        () => {
          if (!dropped) setHashed({ bytes, hash: null });
        },
      );
    }, HASH_DELAY_MS);
    return () => {
      dropped = true;
      clearTimeout(timer);
    };
  }, [bytes, onHash]);

  const current = hashed?.bytes === bytes ? hashed : null;
  const hash = current?.hash ?? null;

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied({ hash: text, ok: true });
    } catch {
      setCopied({ hash: text, ok: false });
    }
  }

  return (
    <p className="buffer-hash">
      <span className="buffer-hash-label">SHA-256</span>
      {hash ? (
        <>
          <code>{hash}</code>
          <button
            type="button"
            className="button-quiet"
            onClick={() => void copy(hash)}
            aria-label="Copy SHA-256"
          >
            Copy
          </button>
        </>
      ) : (
        <span className="hint">{current ? "Couldn't work it out" : "Working it out…"}</span>
      )}
      <span role="status" className="hint">
        {hash && copied?.hash === hash
          ? copied.ok
            ? "Copied"
            : "Couldn't copy: select the text instead."
          : ""}
      </span>
    </p>
  );
});
