// The device screen's words: how an operation ended, and what a
// confirmation asks. Pure functions, so the copy is tested without a DOM.
import {
  algorithmUser,
  deviceMayBeInconsistent,
  errorMessage,
  isEngineError,
  programmerFromModel,
  type BackupStep,
  type BlankCheck,
  type ChipCheck,
  type EngineErrorKind,
  type Fuse,
  type FuseFamily,
  type FuseSection,
  type FuseSet,
  type FuseStep,
  type LogicTest,
  type Programmer,
  type ReadLocked,
} from "../engine";
import {
  fuseHex,
  isSizeMismatch, T76_PLACEMENT, regionName,
  type Region,
  type SizeCheck,
  type Target,
} from "./chip";
import { fileName, formatByteCount, joinList, sentence } from "./format";
import {
  NO_OVERRIDES,
  OP_LABELS,
  type Confirm,
  type OpKind,
  type Outcome,
  type Overrides,
} from "./state";

/** What didn't happen, when minipro stopped before touching the chip. */
const NOT_DONE: Record<OpKind, string> = {
  read: "Nothing was read.",
  verify: "Nothing was verified.",
  blank_check: "The chip wasn't checked.",
  erase: "Nothing was erased.",
  write: "Nothing was written.",
  check: "The chip wasn't checked.",
  test: "The chip wasn't tested.",
};

/**
 * A rejection's message without the engine's "minipro error: " label: the
 * screen already says which operation failed.
 */
export function plainMessage(err: unknown): string {
  return errorMessage(err).replace(/^minipro error:\s*/i, "");
}

function errorKind(err: unknown): EngineErrorKind | "other" {
  return isEngineError(err) ? err.kind : "other";
}

/**
 * Whether a chip ID is all ones or all zeros (`0xFFFFFF`, `0x0000`): what
 * the programmer reads off a socket with no chip in it, or a chip that
 * isn't making contact. No real part has an ID like that.
 */
export function isBlankId(id: string): boolean {
  return /^0x(f+|0+)$/i.test(id.trim());
}

/** What a blank ID most likely means, for the screen to say instead of "wrong chip". */
const BLANK_ID_HINT =
  "That's what the socket reads with no chip in it, or with one that isn't making contact. Check that a chip is in, the right way round, with the lever down.";

/** `BLANK_ID_HINT`, plus where the chip goes when `programmer` is a T76. */
function blankIdHint(programmer: string | null): string {
  return programmerFromModel(programmer ?? "") === "t76"
    ? `${BLANK_ID_HINT} ${T76_PLACEMENT}`
    : BLANK_ID_HINT;
}

/**
 * A read that worked: `length` bytes are now the buffer. `locked` is set when
 * they're all one value, and that's how a locked chip answers.
 */
export function readOutcome(
  chip: string,
  length: number,
  expected: number | null,
  locked: ReadLocked | null = null,
): Outcome {
  if (locked && !locked.sure) {
    return {
      op: "read",
      chip,
      tone: "warning",
      title: `${chip} may be protected`,
      details: [
        "Every byte came back 00. That can be real data, and it's also how a PIC reads with its code protection on. burnwright can't tell which this is.",
      ],
      retry: null,
    };
  }
  if (locked) {
    const why =
      locked.reads_as === 0
        ? "Its code protection stops it being read, so every byte came back 00."
        : "Its lock bits stop it being read, so every byte came back FF.";
    return {
      op: "read",
      chip,
      tone: "warning",
      title: `${chip} is locked`,
      details: [
        `${why} That's in the buffer, and it isn't what's on the chip.`,
        "Only an erase unlocks it, and that takes what's on it too.",
      ],
      retry: null,
    };
  }
  const details = [`${formatByteCount(length)} from the chip are in the buffer.`];
  if (expected !== null && expected !== length) {
    details.push(
      `minipro's entry for ${chip} says ${formatByteCount(expected)}, so this read is not the size it expected.`,
    );
  }
  return {
    op: "read",
    chip,
    tone: expected !== null && expected !== length ? "warning" : "ok",
    title: `Read ${chip}`,
    details,
    retry: null,
  };
}

/** A read that came back all `FF` from a chip that does that whatever's on it. */
export function blankReadOutcome(chip: string): Outcome {
  return {
    op: "read",
    chip,
    tone: "warning",
    title: `Don't trust this read of ${chip}`,
    details: [
      "Every byte came back FF. minipro reads 24-series EEPROMs that way on a T76, whatever's on them, so this says nothing about the chip.",
      "Read it on another programmer.",
    ],
    retry: null,
  };
}

export function verifyOutcome(chip: string, overrides: Overrides): Outcome {
  return {
    op: "verify",
    chip,
    tone: "ok",
    title: "Verify passed",
    details: [
      overrides.ignoreSize
        ? `${chip} matches the buffer over the bytes both have. The size check was off, so the rest wasn't compared.`
        : `${chip} matches the buffer.`,
    ],
    retry: null,
  };
}

export function blankOutcome(chip: string, check: BlankCheck): Outcome {
  if (check.memory && check.lock_set) {
    return {
      op: "blank_check",
      chip,
      tone: "warning",
      title: "Can't tell if the chip is blank",
      details: [
        `${chip} reads as blank, but its lock bits are set. A locked chip can read that way with data on it.`,
        "An erase clears both.",
      ],
      retry: null,
    };
  }
  return check.memory
    ? {
        op: "blank_check",
        chip,
        tone: "ok",
        title: "Chip is blank",
        details: [
          `${chip} has nothing written to it.`,
          ...(check.settings_changed
            ? [
                "Its fuses or user ID aren't what minipro calls the default. Those are settings, not data.",
              ]
            : []),
        ],
        retry: null,
      }
    : {
        op: "blank_check",
        chip,
        tone: "warning",
        title: "Chip is not blank",
        details: [`${chip} has data on it.`],
        retry: null,
      };
}

/**
 * How the backup before a write or erase ended: the files it left, none for
 * a blank chip. `null` when it was skipped.
 */
export type BackupResult = Extract<BackupStep, { step: "saved" }>[] | null;

/** `what` is the chip, or the one memory of it that was backed up. */
function backupDetails(backup: BackupResult, what: string): string[] {
  if (!backup) return [];
  if (backup.length === 0) return [`${what} read as blank before, so there's no backup file.`];
  const files = backup.map(({ path, region }) =>
    `${fileName(path)}${{ code: "", data: " (the EEPROM)", config: " (the fuses)" }[region]}`,
  );
  return [
    `What was on the chip before is in burnwright's backup folder, as ${joinList(files)}.`,
  ];
}

export function eraseOutcome(chip: string, backup: BackupResult = null): Outcome {
  return {
    op: "erase",
    chip,
    tone: "ok",
    title: `Erased ${chip}`,
    details: backupDetails(backup, chip),
    retry: null,
  };
}

export function writeOutcome(
  chip: string,
  length: number,
  overrides: Overrides,
  backup: BackupResult = null,
): Outcome {
  const details = [
    `minipro wrote ${formatByteCount(length)} from the buffer and read the chip back to check them.`,
  ];
  if (overrides.ignoreSize) {
    details.push(
      "The size check was off: only the bytes the buffer and the chip both have were written and checked.",
    );
  }
  details.push(...backupDetails(backup, chip));
  return {
    op: "write",
    chip,
    tone: "ok",
    title: `Wrote ${chip}`,
    details,
    retry: null,
  };
}

/** The pins that got something wrong at least once, lowest first. */
export function badPins(test: LogicTest): number[] {
  return [...new Set(test.vectors.flatMap((v) => v.wrong))].sort((a, b) => a - b);
}

/** What a logic test found. `programmer` is whose list the chip is from. */
export function logicOutcome(chip: string, test: LogicTest, programmer: Programmer): Outcome {
  const pins = badPins(test);
  const outputs = new Set(
    test.vectors.flatMap((v) =>
      [...v.expected].flatMap((letter, i) => ("LHZ".includes(letter) ? [i + 1] : [])),
    ),
  );
  const steps = test.vectors.filter((v) => v.wrong.length > 0).length;
  const details =
    pins.length === 0
      ? [`Every output did what a ${chip} should, over ${test.vectors.length} steps.`]
      : [
          `Pin${pins.length === 1 ? "" : "s"} ${joinList(pins)} got it wrong, in ${steps} of ${test.vectors.length} steps.`,
        ];
  if (pins.length > 0 && pins.length === outputs.size) {
    details.push(
      "That's every output. Before you bin it, check there's a chip in the socket, that it's the right way round, and that it's the part you picked.",
    );
  }
  if (programmer === "tl866a" && test.vectors.some((v) => v.expected.includes("Z"))) {
    details.push(
      "A TL866A/CS can't tell an output that's switched off from one that's high, so the Z steps say less than they do on a newer programmer.",
    );
  }
  return {
    op: "test",
    chip,
    tone: pins.length === 0 ? "ok" : "error",
    title: pins.length === 0 ? `${chip} passed` : `${chip} failed`,
    details,
    retry: null,
  };
}

/** What the ID and pin-contact test found. */
export function checkOutcome(chip: string, check: ChipCheck): Outcome {
  const details: string[] = [];
  let tone: Outcome["tone"] = "ok";
  let title = "Chip check passed";

  const { pins, chip_id: id } = check;
  if (pins?.status === "bad_contact") {
    tone = "error";
    title = "Bad pin contact";
    const many = pins.pins.length !== 1;
    details.push(
      `Pin${many ? "s" : ""} ${joinList(pins.pins)} of the socket ${many ? "don't" : "doesn't"} make contact. Reseat the chip, check that it's the right way round, and check again.`,
    );
    if (!id) details.push("The chip ID wasn't read: minipro stops at a failed pin test.");
  } else if (pins?.status === "passed") {
    details.push("Every pin makes contact.");
  } else if (pins?.status === "unsupported") {
    details.push("Pin contact wasn't tested: this programmer can't run the test.");
  }

  if (id?.status === "match") {
    details.push(`The chip ID is ${id.id}, as ${chip} should have.`);
  } else if (id?.status === "mismatch") {
    tone = "error";
    if (pins?.status !== "bad_contact") title = "Chip ID mismatch";
    if (isBlankId(id.found)) {
      if (pins?.status !== "bad_contact") title = "No chip answered";
      details.push(
        `${chip} should answer with ID ${id.expected}. The socket answers ${id.found}. ${blankIdHint(check.device.programmer)}`,
      );
    } else {
      const guess = id.detected ? `, which minipro knows as ${id.detected}` : "";
      details.push(
        `${chip} should answer with ID ${id.expected}. The chip in the socket answers ${id.found}${guess}.`,
      );
    }
  } else if (id?.status === "no_chip_id") {
    details.push(`${chip} has no ID to read, so minipro can't tell whether it's the chip in the socket.`);
    if (tone === "ok") title = "Nothing to check";
  }

  return { op: "check", chip, tone, title, details, retry: null };
}

/**
 * `text` with a full stop, and its first letter left alone: for engine
 * messages that start with "minipro", which is never capitalised.
 */
function fullStop(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * What's true of every failure to load a bitstream: it comes before any
 * read or write. Not "before the chip was touched": for NAND and eMMC parts
 * the T76 build powers the socket adapter and runs pin detection first
 * (`t76_send_bitstream()` in `vendor/minipro-t76/src/t76.c`).
 */
const NOTHING_READ_OR_WRITTEN =
  "minipro stopped before any read or write: nothing on the chip changed.";

/**
 * How a failed or cancelled operation is reported. `overrides` are the
 * checks that were already off for this run; a retry adds one more.
 * `programmer` is the detected model's name ("T76"), for the failures that
 * are about the programmer and not the chip. `region` is the memory a write
 * was to: `chip` already names it.
 */
export function failureOutcome(
  op: OpKind,
  chip: string,
  err: unknown,
  overrides: Overrides,
  programmer: string | null = null,
  region: Target = "code",
): Outcome {
  const label = OP_LABELS[op];
  const base = { op, chip, retry: null };
  const kind = errorKind(err);

  if (kind === "missing_algorithms" || kind === "unusable_algorithms") {
    const model = programmer ?? "programmer";
    // burnwright can point a T56 or T76 at a file. Without knowing which it
    // is, all there is to say is where minipro looks.
    const canChoose = algorithmUser(programmerFromModel(programmer ?? "")) !== null;
    if (kind === "missing_algorithms") {
      return {
        ...base,
        tone: "error",
        title: `No algorithm file for the ${model}`,
        details: [
          fullStop(plainMessage(err)),
          `The ${model} needs XGecu's algorithm.xml, a file from the Xgpro package, before it can work on a chip. burnwright doesn't ship or download it.`,
          NOTHING_READ_OR_WRITTEN,
          canChoose
            ? 'Pick your own copy with "Choose file…" under Algorithm file in the Programmer panel, or put it at the path above.'
            : "Put your own copy at the path above.",
        ],
      };
    }
    return {
      ...base,
      tone: "error",
      title: "minipro can't use the algorithm file",
      details: [
        fullStop(plainMessage(err)),
        `The file opened, but minipro couldn't get what ${chip} needs from it. It may come from a different Xgpro version than this ${model}'s firmware goes with, be made for another programmer, be damaged, or not be an algorithm.xml at all.`,
        NOTHING_READ_OR_WRITTEN,
        canChoose
          ? 'Pick another file with "Choose file…" under Algorithm file in the Programmer panel.'
          : "Replace the file minipro reads with one that matches.",
      ],
    };
  }

  if (kind === "cancelled") {
    return deviceMayBeInconsistent(err)
      ? {
          ...base,
          tone: "error",
          title: `${label} cancelled`,
          details: [
            region === "data"
              ? `${chip} may be half-written. The program wasn't being written. Write the EEPROM again before trusting what's in it.`
              : op === "erase"
              ? `${chip} may be half-erased. Erase it again before trusting what's on it.`
              : `${chip} may be half-programmed. Erase it or write it again before trusting what's on it.`,
          ],
        }
      : {
          ...base,
          tone: "warning",
          title: `${label} cancelled`,
          details: ["Nothing on the chip changed."],
        };
  }

  if (kind === "verify_failed") {
    return op === "write"
      ? {
          ...base,
          tone: "error",
          title: "Write failed verification",
          details: [
            sentence(plainMessage(err)),
            `${chip} doesn't hold what was written. It may be worn out, write-protected, badly seated or not the chip that was picked.`,
            ...(region === "data"
              ? [
                  "Or this chip's EEPROM can't be rewritten without an erase. Then erase the chip, write the program back, and write the EEPROM last.",
                ]
              : []),
          ],
        }
      : {
          ...base,
          tone: "error",
          title: "Verify failed",
          details: [sentence(plainMessage(err)), `${chip} doesn't match the buffer.`],
        };
  }

  if (kind === "chip_id_mismatch") {
    const ids = sentence(plainMessage(err).replace(/^chip ID mismatch:\s*/i, ""));
    const found = /\bfound (0x[0-9a-f]+)/i.exec(ids)?.[1];
    const blank = found !== undefined && isBlankId(found);
    return {
      ...base,
      tone: "error",
      title: blank ? "No chip answered" : "Chip ID mismatch",
      details: [
        ids,
        blank
          ? `${blankIdHint(programmer)} ${NOT_DONE[op]}`
          : `The chip in the socket doesn't answer as ${chip}: it may be a different part, or badly seated. ${NOT_DONE[op]}`,
        "minipro can carry on without the ID check. That's at your own risk: the wrong settings can damage a chip.",
      ],
      retry: {
        label: `${label} anyway, ignoring the chip ID`,
        overrides: { ...overrides, ignoreChipId: true },
      },
    };
  }

  if (kind === "size_mismatch") {
    return {
      ...base,
      tone: "error",
      title: "Buffer is the wrong size",
      details: [
        sentence(plainMessage(err)),
        `minipro refused it. ${NOT_DONE[op]}`,
        "minipro can ignore the size. It then works on the bytes the buffer and the chip both have, and leaves the rest alone.",
      ],
      retry: {
        label: `${label} anyway, ignoring the size`,
        overrides: { ...overrides, ignoreSize: true },
      },
    };
  }

  if (kind === "no_programmer") {
    return {
      ...base,
      tone: "error",
      title: "The programmer didn't answer",
      details: [`minipro found no programmer. ${NOT_DONE[op]}`],
    };
  }

  if (kind === "busy") {
    return {
      ...base,
      tone: "error",
      title: "The programmer is busy",
      details: ["Another operation is still running on it."],
    };
  }

  return {
    ...base,
    tone: "error",
    title: `${label} failed`,
    details: [sentence(plainMessage(err))],
  };
}

/**
 * Failures that are about the programmer, the selection or the user, not
 * about reading the chip: they read the same whether they stopped the
 * backup or the operation.
 */
const NOT_ABOUT_THE_READ: readonly string[] = [
  "cancelled",
  "chip_id_mismatch",
  "no_programmer",
  "minipro_not_found",
  "busy",
  "missing_algorithms",
  "unusable_algorithms",
];

/**
 * How a write or erase is reported when it failed before its backup was
 * done, so before it touched the chip.
 */
export function backupFailureOutcome(
  op: "write" | "erase",
  chip: string,
  err: unknown,
  overrides: Overrides,
  programmer: string | null = null,
): Outcome {
  if (NOT_ABOUT_THE_READ.includes(errorKind(err))) {
    return failureOutcome(op, chip, err, overrides, programmer);
  }
  const label = OP_LABELS[op];
  const title = `No backup, so nothing was ${op === "write" ? "written" : "erased"}`;
  if (errorKind(err) === "chip_locked") {
    return {
      op,
      chip,
      tone: "error",
      title,
      details: [
        `${chip} is locked or code-protected, so it can't be read and there's no saving what's on it.`,
        `If you don't need that, press ${label} again and choose "${label} without a backup". ${op === "write" ? "The erase before the write" : "The erase"} takes what's on it for good, and the lock with it.`,
      ],
      retry: null,
    };
  }
  return {
    op,
    chip,
    tone: "error",
    title,
    details: [
      `burnwright couldn't save what's on ${chip}. ${sentence(plainMessage(err))}`,
      `Some chips can't be read back. If this is one, press ${label} again and choose "${label} without a backup".`,
    ],
    retry: null,
  };
}

/**
 * `outcome` of a write or erase that went wrong after its backup was saved,
 * with where to find it.
 */
export function withBackup(outcome: Outcome, backup: BackupResult): Outcome {
  if (!backup || backup.length === 0) return outcome;
  return { ...outcome, details: [...outcome.details, ...backupDetails(backup, outcome.chip)] };
}

/** `outcome` of a write or erase whose EEPROM backup may not be what was there. */
export function withDoubtfulBackup(outcome: Outcome): Outcome {
  return {
    ...outcome,
    ...(outcome.tone === "ok" && {
      tone: "warning" as const,
      title: `${outcome.title}, but the EEPROM backup may be worthless`,
    }),
    details: [
      ...outcome.details,
      "The EEPROM backup is all 00. That can be real data, and it's also how a PIC reads with its code protection on.",
    ],
  };
}

const fuseList = (fuses: readonly Fuse[]): string =>
  joinList(fuses.map((fuse) => `${fuse.name} ${fuseHex(fuse)}`));

/**
 * `outcome` of a write or erase, with what it did to the fuses. Fuses that
 * are still wrong, or might be, take a green box away.
 */
export function withFuses(outcome: Outcome, fuses: FuseStep | null): Outcome {
  if (!fuses) return outcome;
  const flagged = (tone: "warning" | "error", title: string, details: string[]): Outcome => ({
    ...outcome,
    ...(outcome.tone !== "error" && { tone, title: `${outcome.title}, but ${title}` }),
    details: [...details, ...outcome.details],
  });
  switch (fuses.step) {
    case "restored": {
      const changed = fuses.was.filter((fuse, i) => fuse.value !== fuses.became[i]?.value);
      return {
        ...outcome,
        details: [
          ...outcome.details,
          `The erase changed the chip's fuses, so burnwright put them back: ${fuseList(changed)}.`,
        ],
      };
    }
    case "changed":
      return flagged("error", "its fuses changed", [
        `The erase changed them to ${fuseList(fuses.became)}, and they wouldn't go back: ${sentence(plainMessage(fuses.why))}`,
        `They were ${fuseList(fuses.was)}. Read them under Fuses in the Chip panel, and write those back before you use the chip.`,
      ]);
    case "unchecked":
      return flagged("warning", "its fuses weren't checked", [
        fuses.was
          ? `An erase can change them, and burnwright couldn't read them after this one. They were ${fuseList(fuses.was)}: read them under Fuses in the Chip panel and compare.`
          : "An erase can change them, and burnwright couldn't read them before this one. Check them under Fuses in the Chip panel before you use the chip.",
      ]);
  }
}

export function fusesReadOutcome(chip: string, fuses: FuseSet): Outcome {
  const count = fuses.fuses.length + fuses.user_id.length + fuses.lock.length;
  return {
    op: "read",
    chip,
    tone: "ok",
    title: `Read ${regionName(chip, "fuses")}`,
    details: [
      count > 0 ? "They're under Fuses in the Chip panel." : "minipro lists none for this chip.",
    ],
    retry: null,
  };
}

export function fusesWrittenOutcome(
  chip: string,
  section: FuseSection,
  checked: boolean,
  backup: BackupResult,
): Outcome {
  return {
    op: "write",
    chip,
    tone: checked ? "ok" : "warning",
    title: `Wrote ${regionName(chip, section)}`,
    details: [
      checked
        ? "burnwright read them back, and they hold what was written."
        : "This chip's lock bits can't be read back, so there's no telling whether they took.",
      ...backupDetails(backup, chip),
    ],
    retry: null,
  };
}

/**
 * A fuse read or write that failed. `touched` is whether the write had
 * started. There's never a retry with a check off: a fuse written to the
 * wrong chip can put it out of reach.
 */
export function fuseFailureOutcome(
  op: "read" | "write",
  chip: string,
  section: FuseSection,
  err: unknown,
  touched: boolean,
  programmer: string | null,
): Outcome {
  const name = regionName(chip, section);
  const kind = errorKind(err);
  if (kind === "verify_failed") {
    return {
      op,
      chip,
      tone: "error",
      title: `${section === "lock" ? "Lock bits" : "Fuses"} didn't take`,
      details: [
        `${name} don't hold what was written. Read them again to see what they are now.`,
        "If the chip is locked, its fuses can't change until it's erased.",
      ],
      retry: null,
    };
  }
  if (touched && deviceMayBeInconsistent(err)) {
    return {
      op,
      chip,
      tone: "error",
      title: "Write cancelled",
      details: [`${name} may be half-written. Read them again before trusting the chip.`],
      retry: null,
    };
  }
  const outcome = failureOutcome(op, chip, err, NO_OVERRIDES, programmer, section);
  return outcome.retry === null
    ? outcome
    : // The last paragraph is about carrying on without the check.
      { ...outcome, details: outcome.details.slice(0, -1), retry: null };
}

/** What going wrong with `section` can do, for the question before a write. */
function fuseWarning(family: FuseFamily, section: FuseSection): string {
  if (section === "lock") {
    return "Lock bits shut the chip: once they're set it can't be read back or changed. Usually the only way out is to erase the whole chip, and everything on it.";
  }
  if (family === "pic") {
    return "Some of these bits are code protection: with those on, the chip can't be read back, and only erasing all of it turns them off. Others pick the clock and the reset pin, and the wrong ones can stop the program running.";
  }
  return "Fuses pick the clock, the reset pin and how the chip can be programmed. The wrong ones can stop it running, or stop an in-circuit programmer reaching it again.";
}

/** The text of a confirmation dialog. */
export interface ConfirmCopy {
  title: string;
  paragraphs: string[];
  /** The button that goes ahead. */
  confirm: string;
  /** The button that backs out: the default. */
  cancel: string;
  /** A second way to go ahead: a write or erase without its backup. */
  alternative?: string;
}

/** What the screen knows about the chip and buffer a confirmation is about. */
export interface ConfirmContext {
  /** How the buffer compares with the chip. */
  size: SizeCheck;
  /** The buffer's length in bytes, when there is one. */
  bufferLength: number | null;
  /** Why the programmer may not take the chip, if minipro says it doesn't. */
  availability: string | null;
  /** The programmer in use, when another one is plugged in too. */
  programmer?: string | null;
  /** The chip has EEPROM beside its program memory. */
  eeprom?: boolean;
  /** What kind of fuses the chip has. */
  fuses?: FuseFamily | null;
}

/** What a write or erase does about a backup first. */
function backupParagraphs(
  confirm: Extract<Confirm, { kind: "write" | "erase" }>,
  context: ConfirmContext,
): string[] {
  const { chip, kind } = confirm;
  const paragraphs = [
    confirm.backup === "last_read"
      ? `The read you just did of ${chip} is saved as a backup first. If you've swapped the chip since, back out and read this one.`
      : `burnwright reads the chip and saves a backup first. If that fails, nothing is ${kind === "write" ? "written" : "erased"}.`,
  ];
  if (context.eeprom && !(kind === "write" && confirm.region === "data")) {
    paragraphs.push(
      kind === "write"
        ? "minipro erases the whole chip first, and that usually takes the EEPROM with it. The backup has both: write the EEPROM back afterwards if you want to keep it."
        : "That includes the EEPROM. The backup has both.",
    );
  }
  if (context.fuses === "pic" && !(kind === "write" && confirm.region === "data")) {
    paragraphs.push(
      "Erasing resets a PIC's configuration words too, and the program may not run without them. burnwright saves them first if it can read them: look under Fuses in the Chip panel before you go on.",
    );
  }
  return paragraphs;
}

function whichProgrammer(programmer: string): string {
  return `More than one programmer is plugged in. This is the chip in the ${programmer}.`;
}

function sizeParagraph(
  size: SizeCheck,
  verb: "write" | "verify",
  region: Region,
): string | null {
  const chip = region === "data" ? "EEPROM" : "chip";
  const rest =
    region === "data" ? "keeps what it holds now" : "stays as the erase left it";
  if (size.status === "short") {
    const missing = formatByteCount(size.chip - size.buffer);
    return verb === "write"
      ? `The buffer is ${formatByteCount(size.buffer)} and the ${chip} holds ${formatByteCount(size.chip)}: ${missing} short. burnwright won't pad it. If you go on, minipro is told to ignore the size and writes the bytes there are; the rest of the ${chip} ${rest}.`
      : `The buffer is ${formatByteCount(size.buffer)} and the ${chip} holds ${formatByteCount(size.chip)}: ${missing} short. minipro won't verify an image of the wrong size unless it's told to ignore the size. If you go on, it compares the bytes the buffer has; the last ${missing} of the ${chip} are not checked.`;
  }
  if (size.status === "long") {
    const extra = formatByteCount(size.buffer - size.chip);
    return verb === "write"
      ? `The buffer is ${formatByteCount(size.buffer)} and the ${chip} holds ${formatByteCount(size.chip)}: ${extra} too many. burnwright won't cut it down. If you go on, minipro is told to ignore the size and writes what fits; the last ${extra} of the buffer are not written.`
      : `The buffer is ${formatByteCount(size.buffer)} and the ${chip} holds ${formatByteCount(size.chip)}: ${extra} too many. minipro won't verify an image of the wrong size unless it's told to ignore the size. If you go on, it compares what fits on the ${chip}; the last ${extra} of the buffer are not checked.`;
  }
  if (size.status === "unknown" && verb === "write") {
    return "minipro gives no image size for this chip, so burnwright hasn't checked the buffer against it. minipro makes its own check when it writes, and stops if the size is wrong.";
  }
  return null;
}

export function confirmCopy(confirm: Confirm, context: ConfirmContext): ConfirmCopy {
  switch (confirm.kind) {
    case "write": {
      const { region } = confirm;
      const chip = regionName(confirm.chip, region);
      const mismatch = isSizeMismatch(context.size);
      const buffer =
        context.bufferLength === null
          ? "the buffer"
          : `the buffer (${formatByteCount(context.bufferLength)})`;
      const paragraphs = [
        region === "data"
          ? `This replaces ${chip} with ${buffer}. minipro is told not to erase the chip first, so the program stays.`
          : `This replaces what's on ${chip} with ${buffer}.${context.eeprom ? "" : " minipro erases the chip first if it needs erasing."}`,
        ...backupParagraphs(confirm, context),
      ];
      if (context.programmer) paragraphs.push(whichProgrammer(context.programmer));
      if (mismatch) {
        const size = sizeParagraph(context.size, "write", region);
        if (size) paragraphs.push(size);
      } else if (confirm.overrides.ignoreSize) {
        // minipro already refused this buffer as the wrong size, and the
        // user chose to go on: its check is off for this run.
        paragraphs.push(
          context.size.status === "unknown"
            ? "minipro gives no image size for this chip, so burnwright can't say how far off the buffer is. minipro is told to ignore the size: it writes the bytes the buffer and the chip both have, and leaves the rest."
            : "minipro is told to ignore the image size: it writes the bytes the buffer and the chip both have, and leaves the rest.",
        );
      } else {
        const size = sizeParagraph(context.size, "write", region);
        if (size) paragraphs.push(size);
      }
      if (confirm.overrides.ignoreChipId) {
        paragraphs.push(
          "minipro is told to carry on even though the chip's ID doesn't match. If this isn't the chip you picked, the write can damage it.",
        );
      }
      if (context.availability) paragraphs.push(context.availability);
      return {
        title: `Write to ${chip}?`,
        paragraphs,
        confirm:
          mismatch || confirm.overrides.ignoreChipId || confirm.overrides.ignoreSize
            ? `Write ${chip} anyway`
            : `Write ${chip}`,
        cancel: "Don't write",
        alternative: "Write without a backup",
      };
    }
    case "erase": {
      const { chip } = confirm;
      const paragraphs = [
        `Everything on ${chip} is erased.`,
        ...backupParagraphs(confirm, context),
      ];
      if (context.programmer) paragraphs.push(whichProgrammer(context.programmer));
      if (confirm.overrides.ignoreChipId) {
        paragraphs.push(
          "minipro is told to carry on even though the chip's ID doesn't match. If this isn't the chip you picked, the erase can damage it.",
        );
      }
      if (context.availability) paragraphs.push(context.availability);
      return {
        title: `Erase ${chip}?`,
        paragraphs,
        confirm: confirm.overrides.ignoreChipId ? `Erase ${chip} anyway` : `Erase ${chip}`,
        cancel: "Don't erase",
        alternative: "Erase without a backup",
      };
    }
    case "verify_size":
      return {
        title: "The buffer and the chip are different sizes",
        paragraphs: [
          sizeParagraph(context.size, "verify", confirm.region) ??
            `The buffer isn't the size of ${regionName(confirm.chip, confirm.region)}. If you go on, minipro compares the bytes both have.`,
        ],
        confirm: "Verify what both have",
        cancel: "Don't verify",
      };
    case "fuses": {
      const { chip, family, section, from, values } = confirm;
      const name = regionName(chip, section);
      const what = section === "lock" ? "the lock bits" : "the fuses";
      const changes = values.flatMap((fuse, i) =>
        fuse.value === from[i]?.value
          ? []
          : [`${fuse.name} from ${fuseHex(from[i])} to ${fuseHex(fuse)}`],
      );
      return {
        title: `Write ${name}?`,
        paragraphs: [
          `This changes ${joinList(changes)}. Nothing else on the chip is written.`,
          fuseWarning(family, section),
          "burnwright saves what they are now first, and reads them back after.",
          ...(context.programmer ? [whichProgrammer(context.programmer)] : []),
          ...(context.availability ? [context.availability] : []),
        ],
        confirm: `Write ${what}`,
        cancel: "Don't write",
      };
    }
    case "cancel":
      return confirm.op === "write"
        ? {
            title: "Stop the write?",
            paragraphs: [
              confirm.region !== "code"
                ? `Stopping now leaves ${regionName(confirm.chip, confirm.region)} half-written. It will need writing again before it's any use.`
                : `Stopping now leaves ${confirm.chip} half-programmed. It will need erasing or writing again before it's any use.`,
            ],
            confirm: "Stop the write",
            cancel: "Keep writing",
          }
        : {
            title: "Stop the erase?",
            paragraphs: [
              `Stopping now leaves ${confirm.chip} half-erased. It will need erasing again before it's any use.`,
            ],
            confirm: "Stop the erase",
            cancel: "Keep erasing",
          };
    case "replace_buffer": {
      const by = {
        read: "Reading the chip",
        file: "Opening a file",
        backup: "Opening a backup",
      }[confirm.by];
      return {
        title: "Replace the buffer?",
        paragraphs: [
          confirm.unsaved === "read"
            ? `The buffer holds a chip read that hasn't been saved to a file. ${by} replaces it.`
            : `The buffer has edits that haven't been saved to a file. ${by} replaces them.`,
        ],
        confirm: "Replace the buffer",
        cancel: "Keep the buffer",
      };
    }
    case "close": {
      const { stop, unsaved } = confirm;
      const paragraphs: string[] = [];
      if (stop) {
        paragraphs.push(
          stop.region !== "code"
            ? `A write to ${regionName(stop.chip, stop.region)} is running. Closing stops it and leaves it half-written: it will need writing again before it's any use.`
            : stop.op === "write"
            ? `A write to ${stop.chip} is running. Closing stops it and leaves ${stop.chip} half-programmed: it will need erasing or writing again before it's any use.`
            : `An erase of ${stop.chip} is running. Closing stops it and leaves ${stop.chip} half-erased: it will need erasing again before it's any use.`,
        );
      }
      if (unsaved === "read") {
        paragraphs.push(
          "The buffer holds a chip read that hasn't been saved to a file. Closing loses it.",
        );
      } else if (unsaved === "edits") {
        paragraphs.push(
          "The buffer has edits that haven't been saved to a file. Closing loses them.",
        );
      }
      if (confirm.eeprom) {
        paragraphs.push(
          confirm.eeprom === "read"
            ? "The EEPROM buffer holds a chip read that hasn't been saved to a file. Closing loses it."
            : "The EEPROM buffer has edits that haven't been saved to a file. Closing loses them.",
        );
      }
      if (!stop) {
        return {
          title: "Close without saving?",
          paragraphs,
          confirm: "Close without saving",
          cancel: "Keep burnwright open",
        };
      }
      return stop.op === "write"
        ? {
            title: "Stop the write and close?",
            paragraphs,
            confirm: "Stop the write and close",
            cancel: "Keep writing",
          }
        : {
            title: "Stop the erase and close?",
            paragraphs,
            confirm: "Stop the erase and close",
            cancel: "Keep erasing",
          };
    }
  }
}
