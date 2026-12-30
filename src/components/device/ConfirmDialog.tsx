import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent } from "react";
import type { ConfirmCopy } from "../../lib/device/messages";

export interface ConfirmDialogProps {
  copy: ConfirmCopy;
  onConfirm: () => void;
  /** The second way to go ahead, for a question that has one (`copy.alternative`). */
  onAlternative?: () => void;
  onCancel: () => void;
  /**
   * Where the focus goes when the dialog closes and the control that opened
   * it can't take it back (a Write button is disabled once the write runs).
   */
  fallbackFocus?: () => HTMLElement | null;
}

/**
 * A modal question with two answers, or three when there's a second way to
 * go ahead. Backing out is the default: it has
 * the focus when the dialog opens, Escape picks it, and so does a click
 * outside. Tab stays inside the dialog. When it closes, the focus goes back
 * to where it was, or to `fallbackFocus` if that control is now disabled or
 * gone, so a keyboard user isn't dropped at the top of the page.
 */
export function ConfirmDialog({
  copy,
  onConfirm,
  onAlternative,
  onCancel,
  fallbackFocus,
}: ConfirmDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);

  // The latest fallback, for the cleanup below to call.
  const fallbackRef = useRef(fallbackFocus);
  useEffect(() => {
    fallbackRef.current = fallbackFocus;
  }, [fallbackFocus]);

  useEffect(() => {
    const before = document.activeElement;
    cancelRef.current?.focus();
    return () => {
      // Nothing had the focus (a mouse click in a webview that doesn't
      // focus buttons): leave it that way.
      if (!(before instanceof HTMLElement) || before === document.body) return;
      const usable = before.isConnected && !before.matches(":disabled");
      (usable ? before : fallbackRef.current?.())?.focus();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    // Round the buttons, and never out of the dialog.
    event.preventDefault();
    const buttons = Array.from(buttonsRef.current?.querySelectorAll("button") ?? []);
    const at = buttons.findIndex((button) => button === document.activeElement);
    const next = event.shiftKey ? (at <= 0 ? buttons.length : at) - 1 : (at + 1) % buttons.length;
    buttons[next]?.focus();
  }

  function onBackdropMouseDown(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onCancel();
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onBackdropMouseDown}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId}>{copy.title}</h2>
        <div id={bodyId}>
          {copy.paragraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
        <div className="dialog-buttons" ref={buttonsRef}>
          <button type="button" ref={cancelRef} onClick={onCancel}>
            {copy.cancel}
          </button>
          {copy.alternative && onAlternative && (
            <button type="button" onClick={onAlternative}>
              {copy.alternative}
            </button>
          )}
          <button type="button" className="button-danger" onClick={onConfirm}>
            {copy.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
