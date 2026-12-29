import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { ChipInfo, Programmer, SpiPins, SpiSpeed } from "../../lib/engine";
import {
  availabilityWarning,
  memoryDescription,
  memorySummary,
  programmerLabel,
  socketDescription,
  socketPlacement,
} from "../../lib/device/chip";
import { formatByteCount, formatCount, joinList } from "../../lib/device/format";
import {
  autoSummary,
  DEFAULT_SPI_SPEED,
  lookupKey,
  SPI_SPEEDS,
  type ChipLookup,
  type ChipRef,
  type ChipState,
  type RecentChip,
} from "../../lib/device/state";

export interface ChipPickerProps {
  chip: ChipState;
  /** Whose list is being searched. */
  programmer: Programmer;
  /** The recent chips that are in that list. */
  recent: RecentChip[];
  /** An operation is running: the chip can't change under it. */
  busy: boolean;
  /** Why Auto can't run now, or `null` when it can. */
  autoBlocked: string | null;
  onQuery: (query: string) => void;
  onSelect: (chip: ChipRef) => void;
  onClear: () => void;
  onAuto: (pins: SpiPins) => void;
  onCloseAuto: () => void;
  /** The SPI speed, or `null` when the chip or programmer has none to choose. */
  spiSpeed: SpiSpeed | null;
  onSpiSpeed: (speed: SpiSpeed) => void;
  /** The handle the panel is moved by, drawn at the start of its header. */
  grip?: ReactNode;
}

const SPEED_HINT =
  "Higher is quicker. Go lower if a read or verify comes back wrong, or the chip is on a clip or long wires.";

const AUTO_HINT =
  "For a 25-series SPI flash: reads the chip's ID and lists the parts that answer with it.";

function sizeText(lookup: ChipLookup | undefined): string {
  if (!lookup) return "";
  if (lookup.status === "loading") return "…";
  if (lookup.status === "error") return "no details";
  return memorySummary(lookup.info);
}

/**
 * Type-ahead search over the programmer's chip list, the recent chips, and
 * the details of the chip that's picked. The list itself has no sizes; each
 * result's size arrives a moment after the result does.
 */
export const ChipPicker = memo(function ChipPicker({
  chip,
  programmer,
  recent,
  busy,
  autoBlocked,
  onQuery,
  onSelect,
  onClear,
  onAuto,
  onCloseAuto,
  spiSpeed,
  onSpiSpeed,
  grip,
}: ChipPickerProps) {
  const inputId = useId();
  const listId = useId();
  const statusId = useId();
  const speedId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [pins, setPins] = useState<SpiPins>(8);
  const { query, search, selected, lookups, auto } = chip;
  const results = search.results;
  const open = query.trim() !== "" && search.status === "ready" && results.length > 0;

  // The highlighted result. New results start again from the first.
  const [active, setActive] = useState(0);
  const [seenResults, setSeenResults] = useState(results);
  if (seenResults !== results) {
    setSeenResults(results);
    setActive(0);
  }

  useEffect(() => {
    const option = listRef.current?.children[active];
    if (option instanceof HTMLElement) option.scrollIntoView?.({ block: "nearest" });
  }, [active, results]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      onQuery("");
      return;
    }
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((active + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((active + results.length - 1) % results.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(results.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const picked = results[active];
      if (picked) onSelect(picked);
    }
  }

  const list = programmerLabel(programmer);
  let status = "";
  if (query.trim() !== "") {
    if (search.status === "loading") status = "Searching…";
    else if (search.status === "error") status = `Search failed: ${search.error}`;
    else if (search.total === 0) status = `No chip in the ${list} list matches “${query.trim()}”.`;
    else if (search.total > results.length) {
      status = `Showing the first ${results.length} of ${formatCount(search.total)} matches. Keep typing to narrow it down.`;
    } else status = `${formatCount(search.total)} ${search.total === 1 ? "match" : "matches"}.`;
  }

  const selectedLookup = selected ? lookups[lookupKey(programmer, selected.name)] : undefined;

  return (
    <section className="panel chip" aria-label="Chip">
      <div className="panel-bar">
        <div className="panel-title">
          {grip}
          <h2>Chip</h2>
        </div>
      </div>

      <label className="chip-search-label" htmlFor={inputId}>Search the {list} chip list</label>
      <input
        id={inputId}
        className="chip-search"
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-describedby={statusId}
        value={query}
        disabled={busy}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Part number, e.g. W25Q32"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
      />
      <p
        id={statusId}
        role="status"
        className={search.status === "error" ? "chip-search-status notice-error" : "chip-search-status"}
      >
        {status}
      </p>
      {open && (
        <ul id={listId} ref={listRef} className="chip-results" role="listbox" aria-label="Matching chips">
          {results.map((entry, index) => (
            <li
              key={entry.name}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? "chip-result chip-result-active" : "chip-result"}
              // Keep the focus in the search box.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => onSelect(entry)}
            >
              <span className="chip-result-name">{entry.name}</span>
              <span className="chip-result-meta">
                {entry.custom && <span className="chip-tag">custom</span>}
                {entry.package && <span>{entry.package}</span>}
                <span className="chip-result-size">
                  {sizeText(lookups[lookupKey(programmer, entry.name)])}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="chip-auto-bar">
        <button
          type="button"
          onClick={() => onAuto(pins)}
          disabled={autoBlocked !== null}
          title={autoBlocked ?? AUTO_HINT}
        >
          {auto?.status === "running" ? "Reading ID…" : "Auto"}
        </button>
        <select
          aria-label="Pins on the SPI flash"
          value={pins}
          disabled={autoBlocked !== null}
          onChange={(event) => setPins(Number(event.target.value) as SpiPins)}
        >
          <option value={8}>8 pins</option>
          <option value={16}>16 pins</option>
        </select>
      </div>
      {!auto && <p className="hint hint-extra">{AUTO_HINT}</p>}
      {auto && (
        <AutoResult
          auto={auto}
          programmer={programmer}
          busy={busy}
          onSelect={onSelect}
          onClose={onCloseAuto}
        />
      )}

      {query.trim() === "" && recent.length > 0 && (
        <div className="chip-recent">
          <h3>Recent</h3>
          <ul>
            {recent.map((entry) => (
              <li key={entry.name}>
                <button
                  type="button"
                  className="button-quiet"
                  disabled={busy}
                  aria-pressed={selected?.name === entry.name}
                  onClick={() => onSelect(entry)}
                >
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {selected ? (
        <div className="chip-details">
          <div className="panel-bar">
            <h3>{selected.name}</h3>
            <button type="button" className="button-quiet" onClick={onClear} disabled={busy}>
              Clear chip
            </button>
          </div>
          {(!selectedLookup || selectedLookup.status === "loading") && (
            <p className="hint">Loading details…</p>
          )}
          {selectedLookup?.status === "error" && (
            <p className="notice notice-error" role="alert">
              {selectedLookup.message}
            </p>
          )}
          {selectedLookup?.status === "ready" && (
            <ChipDetails info={selectedLookup.info} programmer={programmer} />
          )}
          {spiSpeed !== null && (
            <div className="chip-speed">
              <label htmlFor={speedId}>SPI speed</label>
              <select
                id={speedId}
                value={spiSpeed}
                disabled={busy}
                aria-describedby={`${speedId}-hint`}
                title={SPEED_HINT}
                onChange={(event) => onSpiSpeed(event.target.value as SpiSpeed)}
              >
                {SPI_SPEEDS.map((speed) => (
                  <option key={speed} value={speed}>
                    {speed} MHz{speed === DEFAULT_SPI_SPEED ? " (default)" : ""}
                  </option>
                ))}
              </select>
              <p id={`${speedId}-hint`} className="hint hint-extra">
                {SPEED_HINT}
              </p>
            </div>
          )}
        </div>
      ) : (
        <p className="hint">No chip picked.</p>
      )}
    </section>
  );
});

/** What Auto found: the ID, and the parts to pick from. */
function AutoResult({
  auto,
  programmer,
  busy,
  onSelect,
  onClose,
}: {
  auto: NonNullable<ChipState["auto"]>;
  programmer: Programmer;
  busy: boolean;
  onSelect: (chip: ChipRef) => void;
  onClose: () => void;
}) {
  if (auto.status === "running") {
    return (
      <p className="hint" role="status">
        Reading the ID of the {auto.pins}-pin SPI flash in the socket…
      </p>
    );
  }
  return (
    <section className="chip-auto" aria-label="Auto">
      <div className="panel-bar">
        <h3>Auto, {auto.pins} pins</h3>
        <button type="button" className="button-quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {auto.status === "failed" ? (
        <p className="notice notice-error" role="alert">
          {auto.message}
        </p>
      ) : (
        <>
          <p role="status">{autoSummary(auto.id, auto.chips.length, programmer)}</p>
          {auto.chips.length > 0 && (
            <ul className="chip-auto-list">
              {auto.chips.map((entry) => (
                <li key={entry.name}>
                  <button
                    type="button"
                    className="button-quiet"
                    disabled={busy}
                    onClick={() => onSelect(entry)}
                  >
                    <span className="chip-result-name">{entry.name}</span>
                    {entry.custom && <span className="chip-tag">custom</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function ChipDetails({ info, programmer }: { info: ChipInfo; programmer: Programmer }) {
  const socket = socketDescription(info);
  const placement = socketPlacement(info, programmer);
  const warning = availabilityWarning(info, programmer);
  const dataSizes = info.memory?.data_sizes ?? [];
  return (
    <>
      <dl className="chip-facts">
        <div className="chip-fact-extra">
          <dt>Package</dt>
          <dd>{info.package ?? "Not in the name (usually the DIP part)"}</dd>
        </div>
        <div>
          <dt>Memory</dt>
          <dd>
            {info.kind === "logic" || !info.memory
              ? "None: a logic IC"
              : memoryDescription(info.memory)}
          </dd>
        </div>
        {socket && (
          <div>
            <dt>Fits</dt>
            <dd>{socket}</dd>
          </div>
        )}
        {placement && (
          <div>
            <dt>Position</dt>
            <dd>{placement}</dd>
          </div>
        )}
        {info.icsp && (
          <div>
            <dt>In-circuit</dt>
            <dd>Yes. {info.icsp} in Xgpro's files shows the wiring.</dd>
          </div>
        )}
        <div className="chip-fact-extra">
          <dt>Programmers</dt>
          <dd>
            {info.available_on.length > 0
              ? joinList(info.available_on.map(programmerLabel))
              : "minipro doesn't say"}
          </dd>
        </div>
        {info.details.map((detail) => (
          <div key={detail.label}>
            <dt>{detail.label}</dt>
            <dd>{detail.value}</dd>
          </div>
        ))}
      </dl>
      {warning && (
        <p className="notice notice-warning" role="alert">
          {warning}
        </p>
      )}
      {info.kind === "logic" && (
        <p className="notice">
          {info.name} is a logic IC. minipro can only test it: there is nothing to read,
          write or erase, and burnwright doesn't run logic tests yet.
        </p>
      )}
      {dataSizes.length > 0 && (
        <p className="hint">
          burnwright works on the main memory only for now. The{" "}
          {joinList(dataSizes.map(formatByteCount))} of data memory and any fuses aren't
          read or written.
        </p>
      )}
    </>
  );
}
