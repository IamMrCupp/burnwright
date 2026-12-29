import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { logText, type LogLine } from "../../lib/device/state";
import {
  clampLogHeight,
  LOG_HEIGHT_DEFAULT,
  LOG_HEIGHT_MAX,
  LOG_HEIGHT_MIN,
  LOG_LINE,
  type LayoutStore,
} from "../../lib/layout";

export interface LogPaneProps {
  log: readonly LogLine[];
  onClear: () => void;
  /** The tool whose commands these are. minipro unless said otherwise. */
  tool?: string;
  /**
   * Where the height the user gave the log is kept between runs. Without
   * it the height lasts as long as the pane does.
   */
  layout?: LayoutStore;
  /**
   * Take whatever height the column has left, with no handle: for a column
   * where nothing else wants the room.
   */
  fill?: boolean;
  /**
   * Which edge the handle is on: the one facing the panel the log trades
   * height with. The top unless said otherwise.
   */
  handle?: "top" | "bottom";
  /** The handle the panel is moved by, drawn at the start of its header. */
  grip?: ReactNode;
}

type CopyState = "idle" | "copied" | "failed";

/**
 * How many lines each key moves the handle, with the handle on the log's
 * top edge: up is taller. On the bottom edge it's the other way round. The
 * keys move the handle, not the number.
 */
const KEY_LINES: Record<string, number> = {
  ArrowUp: 1,
  ArrowDown: -1,
  PageUp: 5,
  PageDown: -5,
};

/** Whether `lines` shows its newest line, give or take a pixel of rounding. */
function atBottom(lines: HTMLElement): boolean {
  return lines.scrollHeight - lines.scrollTop - lines.clientHeight <= 1;
}

/**
 * Every command burnwright ran (minipro's, or `tool`'s) and what it
 * printed, newest at the bottom. The text can be selected, or copied whole
 * for a bug report. The handle on its edge makes it taller or shorter, by
 * mouse or from the keyboard.
 */
export const LogPane = memo(function LogPane({
  log,
  onClear,
  tool = "minipro",
  layout,
  fill = false,
  handle = "top",
  grip,
}: LogPaneProps) {
  // Which way the handle goes to make the log taller: up, from the top edge.
  const taller = handle === "top" ? 1 : -1;
  const panelRef = useRef<HTMLElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [copy, setCopy] = useState<CopyState>("idle");
  const [height, setHeight] = useState(() => layout?.loadLogHeight() ?? LOG_HEIGHT_DEFAULT);
  // The tallest the log can be as the window stands. Not known until asked.
  const [room, setRoom] = useState(LOG_HEIGHT_MAX);
  // Whether the newest line is in view, so it can be kept there, and where
  // the log was last put or seen, to tell the user's scrolling from the
  // scroll events a resize leaves behind.
  const following = useRef(true);
  const lastTop = useRef(0);
  const drag = useRef<{ y: number; height: number; room: number; to?: number } | null>(null);

  // Follow the newest line, before the browser paints, so a change and the
  // scroll that goes with it are drawn together. With the scroll after the
  // paint, the app's WebKit could leave the whole box undrawn until it was
  // scrolled by hand, after an update that rewrote every line and moved the
  // log at once: turning "Hide private details" on or off with Inspect's strings
  // open. Chromium never did it.
  useLayoutEffect(() => {
    if (linesRef.current) showNewest(linesRef.current);
  }, [log]);

  // A shorter box cuts lines off at the bottom, the newest first. Whatever
  // resized it (the handle, the window), put the newest line back if it was
  // in view. The observer is told before the paint, like the effect above.
  useEffect(() => {
    const lines = linesRef.current;
    if (!lines || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (following.current) showNewest(lines);
    });
    observer.observe(lines);
    return () => observer.disconnect();
  }, []);

  function showNewest(lines: HTMLElement) {
    lines.scrollTop = lines.scrollHeight;
    lastTop.current = lines.scrollTop;
    following.current = true;
  }

  function onScroll(lines: HTMLElement) {
    // An event with the log where it was left isn't the user. It's the
    // browser catching up on a resize, and by now the box is another size:
    // judging "at the bottom" here would drop the newest line for good.
    if (lines.scrollTop === lastTop.current) return;
    lastTop.current = lines.scrollTop;
    following.current = atBottom(lines);
  }

  async function copyLog() {
    try {
      await navigator.clipboard.writeText(logText(log));
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  /**
   * The tallest the log can be right now: what the layout gives it when it
   * asks for everything. The stylesheet knows what the panels above it need
   * and how big the window is, so it's asked, not worked out again here.
   * With no layout to ask (a test), only the fixed limit holds.
   */
  function measureRoom(): number {
    const panel = panelRef.current;
    const lines = linesRef.current;
    if (!panel || !lines) return LOG_HEIGHT_MAX;
    const scrollTop = lines.scrollTop;
    const basis = panel.style.flexBasis;
    panel.style.flexBasis = `${LOG_HEIGHT_MAX}px`;
    const fits = panel.offsetHeight;
    panel.style.flexBasis = basis;
    // Asking moved the log. Put it back where it was.
    lines.scrollTop = scrollTop;
    // A log made shorter than usual can always go back to its usual height,
    // which the column scrolls to fit when it has to, as it always has.
    const most = fits > 0 ? Math.max(fits, LOG_HEIGHT_DEFAULT) : LOG_HEIGHT_MAX;
    setRoom(most);
    return most;
  }

  function resizeTo(next: number, most: number) {
    const to = clampLogHeight(next, most);
    setHeight(to);
    layout?.saveLogHeight(to);
  }

  function reset() {
    setHeight(LOG_HEIGHT_DEFAULT);
    layout?.saveLogHeight(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const lines = KEY_LINES[event.key];
    if (lines === undefined && !["Home", "End", "Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Enter") return reset();
    const most = measureRoom();
    if (event.key === "Home") return resizeTo(LOG_HEIGHT_MIN, most);
    if (event.key === "End") return resizeTo(most, most);
    // From the height it's drawn at, which a small window may have cut short.
    resizeTo(clampLogHeight(height, most) + lines * taller * LOG_LINE, most);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const most = measureRoom();
    drag.current = { y: event.clientY, height: clampLogHeight(height, most), room: most };
    // Keeps the drag when the pointer leaves the handle. jsdom before 31.3
    // had no such method.
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const from = drag.current;
    if (!from) return;
    from.to = clampLogHeight(from.height + (from.y - event.clientY) * taller, from.room);
    setHeight(from.to);
  }

  function endDrag() {
    const from = drag.current;
    drag.current = null;
    // A press that never moved changed nothing.
    if (from?.to !== undefined) layout?.saveLogHeight(from.to);
  }

  const shown = Math.min(height, room);

  return (
    <section
      ref={panelRef}
      id={panelId}
      className="panel log"
      aria-label="Log"
      style={
        fill
          ? { flex: `1 0 ${LOG_HEIGHT_DEFAULT}px` }
          : // It gives way when the column can't fit it, down to the height
            // it has always had, or its own when that's less.
            { flexBasis: height, minHeight: Math.min(height, LOG_HEIGHT_DEFAULT) }
      }
    >
      {!fill && (
        <div
          className="log-resize"
          data-edge={handle}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Log height"
          aria-controls={panelId}
          aria-valuemin={LOG_HEIGHT_MIN}
          aria-valuemax={room}
          aria-valuenow={shown}
          aria-valuetext={`${shown} pixels`}
          tabIndex={0}
          title="Drag, or use the arrow keys, to make the log taller or shorter. Double-click or press Enter for its usual height."
          onFocus={measureRoom}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onDoubleClick={reset}
        />
      )}
      <div className="panel-bar">
        <div className="panel-title">
          {grip}
          <h2>Log</h2>
        </div>
        <div className="log-actions">
          <span role="status" className="hint">
            {copy === "copied" && "Copied"}
            {copy === "failed" && "Couldn't copy: select the text instead."}
          </span>
          <button type="button" onClick={copyLog} disabled={log.length === 0}>
            Copy log
          </button>
          <button
            type="button"
            onClick={() => {
              setCopy("idle");
              onClear();
            }}
            disabled={log.length === 0}
          >
            Clear log
          </button>
        </div>
      </div>
      <div
        ref={linesRef}
        className="log-lines"
        role="log"
        aria-label={`${tool} commands and output`}
        tabIndex={0}
        onScroll={(event) => onScroll(event.currentTarget)}
      >
        {log.length === 0 ? (
          <p className="hint">
            Nothing yet. Each operation's {tool} command line and output show up here.
          </p>
        ) : (
          log.map((line) => (
            <div key={line.id} className={`log-line log-${line.kind}`}>
              {line.kind === "command" ? `$ ${line.text}` : line.text}
            </div>
          ))
        )}
      </div>
    </section>
  );
});
