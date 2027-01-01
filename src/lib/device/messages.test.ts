import { describe, expect, it } from "vitest";
import type { ChipCheck, DeviceInfo } from "../engine";
import {
  backupFailureOutcome,
  blankOutcome,
  checkOutcome,
  confirmCopy,
  failureOutcome,
  isBlankId,
} from "./messages";
import { NO_OVERRIDES } from "./state";
import type { Confirm } from "./state";

const device: DeviceInfo = {
  programmer: "T48",
  firmware: "00.1.35",
  chip: "W25Q32BV",
  firmware_status: null,
  firmware_expected: null,
  support_warning: null,
};

const mismatch = (found: string, detected: string | null = null): ChipCheck => ({
  device,
  chip_id: { status: "mismatch", expected: "0xEF4016", found, detected },
  pins: null,
});

const idError = (found: string) => ({
  kind: "chip_id_mismatch",
  message: `chip ID mismatch: expected 0xEF4016, found ${found}`,
  device_state: null,
});

describe("a blank check", () => {
  const check = { memory: true, lock_set: false, settings_changed: false };

  it("goes by the memories, and mentions settings without calling them data", () => {
    expect(blankOutcome("A", check)).toMatchObject({ tone: "ok", title: "Chip is blank" });
    const set = blankOutcome("A", { ...check, settings_changed: true });
    expect(set).toMatchObject({ tone: "ok", title: "Chip is blank" });
    expect(set.details.join(" ")).toContain("Those are settings, not data.");
    expect(blankOutcome("A", { ...check, memory: false }).title).toBe("Chip is not blank");
  });

  it("doesn't call a chip with its lock bits set blank", () => {
    const locked = blankOutcome("A", { ...check, lock_set: true });
    expect(locked).toMatchObject({ tone: "warning", title: "Can't tell if the chip is blank" });
  });
});

describe("a chip ID that is all ones or all zeros", () => {
  it("is told apart from a real ID", () => {
    for (const id of ["0xFFFFFF", "0xffff", "0xFF", "0x0000", "0x000000", " 0xFFFF "]) {
      expect(isBlankId(id), id).toBe(true);
    }
    for (const id of ["0xEF4016", "0xC22016", "0xFF00", "0x00FF", "0xFFFFFE", "FFFF", "0x"]) {
      expect(isBlankId(id), id).toBe(false);
    }
  });

  it("makes Check chip say there's probably no chip, not a wrong one", () => {
    // What a T48 with an empty socket answers for W25Q32BV.
    const outcome = checkOutcome("W25Q32BV", mismatch("0xFFFFFF"));
    expect(outcome.tone).toBe("error");
    expect(outcome.title).toBe("No chip answered");
    expect(outcome.details).toEqual([
      "W25Q32BV should answer with ID 0xEF4016. The socket answers 0xFFFFFF. That's what the socket reads with no chip in it, or with one that isn't making contact. Check that a chip is in, the right way round, with the lever down.",
    ]);
    expect(checkOutcome("W25Q32BV", mismatch("0x000000")).title).toBe("No chip answered");
  });

  it("leaves a real mismatch as it was", () => {
    const outcome = checkOutcome("W25Q32BV", mismatch("0xC22016", "MX25L3206E"));
    expect(outcome.title).toBe("Chip ID mismatch");
    expect(outcome.details).toEqual([
      "W25Q32BV should answer with ID 0xEF4016. The chip in the socket answers 0xC22016, which minipro knows as MX25L3206E.",
    ]);
  });

  it("keeps a failed pin test as the headline", () => {
    const outcome = checkOutcome("W25Q32BV", {
      ...mismatch("0xFFFFFF"),
      pins: { status: "bad_contact", pins: [3] },
    });
    expect(outcome.title).toBe("Bad pin contact");
  });

  it("makes a stopped operation say the same, and still offers to go on", () => {
    const outcome = failureOutcome("read", "W25Q32BV", idError("0xFFFFFF"), NO_OVERRIDES);
    expect(outcome.title).toBe("No chip answered");
    expect(outcome.details).toEqual([
      "Expected 0xEF4016, found 0xFFFFFF.",
      "That's what the socket reads with no chip in it, or with one that isn't making contact. Check that a chip is in, the right way round, with the lever down. Nothing was read.",
      "minipro can carry on without the ID check. That's at your own risk: the wrong settings can damage a chip.",
    ]);
    expect(outcome.retry?.label).toBe("Read anyway, ignoring the chip ID");
  });

  it("says where the chip goes when it's a T76 that got no answer", () => {
    // What a T76 reads off a W25Q128JV sitting where a T48 would want it.
    const where =
      "On a T76, a chip or adapter shorter than the socket goes at the USB end, with pin 1 facing the lever.";
    const blank = mismatch("0x0000");
    const check = checkOutcome("W25Q32BV", { ...blank, device: { ...device, programmer: "T76" } });
    expect(check.title).toBe("No chip answered");
    expect(check.details[0]).toContain(where);
    expect(checkOutcome("W25Q32BV", blank).details[0]).not.toContain("T76");

    const read = failureOutcome("read", "W25Q32BV", idError("0x0000"), NO_OVERRIDES, "T76");
    expect(read.details[1]).toContain(`${where} Nothing was read.`);
  });

  it("leaves a stopped operation on a real mismatch as it was", () => {
    const outcome = failureOutcome(
      "write",
      "W25Q32BV",
      idError("0xC22016 (MX25L3206E)"),
      NO_OVERRIDES,
    );
    expect(outcome.title).toBe("Chip ID mismatch");
    expect(outcome.details.slice(0, 2)).toEqual([
      "Expected 0xEF4016, found 0xC22016 (MX25L3206E).",
      "The chip in the socket doesn't answer as W25Q32BV: it may be a different part, or badly seated. Nothing was written.",
    ]);
  });
});

describe("a T76 operation that fails for want of its algorithm file", () => {
  const error = (kind: string, message: string) => ({ kind, message, device_state: null });

  it("says nothing was read or written, not that the chip was never touched", () => {
    // For NAND and eMMC parts minipro powers the socket adapter and runs pin
    // detection before it looks for the algorithm, so "untouched" isn't true.
    const missing = failureOutcome(
      "read",
      "MT29F4G08ABADA@TSOP48",
      error(
        "missing_algorithms",
        "minipro can't open the algorithm file: /usr/local/share/minipro/algorithm.xml: No such file or directory",
      ),
      NO_OVERRIDES,
      "T76",
    );
    const unusable = failureOutcome(
      "check",
      "MT29F4G08ABADA@TSOP48",
      error(
        "unusable_algorithms",
        "minipro can't use the algorithm file: No algorithm NAND_08 was found.",
      ),
      NO_OVERRIDES,
      "T76",
    );
    for (const outcome of [missing, unusable]) {
      expect(outcome.details).toContain(
        "minipro stopped before any read or write: nothing on the chip changed.",
      );
      expect(outcome.details.join(" ")).not.toMatch(/touched/);
    }
    expect(missing.title).toBe("No algorithm file for the T76");
    expect(unusable.title).toBe("minipro can't use the algorithm file");
  });

  it("sends a T56 owner to the same button", () => {
    for (const kind of ["missing_algorithms", "unusable_algorithms"]) {
      const outcome = failureOutcome("read", "X", error(kind, "minipro said so"), NO_OVERRIDES, "T56");
      expect(outcome.details.join(" "), kind).toContain(
        '"Choose file…" under Algorithm file in the Programmer panel',
      );
    }
    // Not knowing the model, there's no button to send anyone to.
    const unknown = failureOutcome("read", "X", error("missing_algorithms", "x"), NO_OVERRIDES);
    expect(unknown.details.join(" ")).not.toContain("Choose file…");
  });
});


describe("the backup before a write or erase", () => {
  const context = { size: { status: "none" } as const, bufferLength: 16, availability: null };

  it("is in the question, with a way round it", () => {
    for (const [kind, alternative] of [
      ["write", "Write without a backup"],
      ["erase", "Erase without a backup"],
    ] as const) {
      const copy = confirmCopy(
        { kind, chip: "X", region: "code", overrides: NO_OVERRIDES, backup: "read" } as Confirm,
        context,
      );
      expect(copy.paragraphs.join(" ")).toContain("saves a backup first");
      expect(copy.alternative).toBe(alternative);
      expect(copy.paragraphs.join(" ")).not.toContain("EEPROM");
    }
  });

  it("covers the EEPROM when the operation takes that too", () => {
    const text = (confirm: Confirm) =>
      confirmCopy(confirm, { ...context, eeprom: true }).paragraphs.join(" ");
    const common = { chip: "X", overrides: NO_OVERRIDES, backup: "read" } as const;
    expect(text({ kind: "write", region: "code", ...common })).toContain(
      "minipro erases the whole chip first, and that usually takes the EEPROM with it. The backup has both",
    );
    expect(text({ kind: "erase", ...common })).toContain(
      "That includes the EEPROM. The backup has both.",
    );
    const eeprom = text({ kind: "write", region: "data", ...common });
    expect(eeprom).toContain("This replaces X's EEPROM with the buffer (16 bytes)");
    expect(eeprom).toContain("minipro is told not to erase the chip first, so the program stays.");
    expect(eeprom).not.toContain("The backup has both");
    expect(confirmCopy({ kind: "erase", ...common }, context).paragraphs.join(" ")).not.toContain("EEPROM");
  });

  it("doesn't tell anyone to erase the chip over a stopped EEPROM write", () => {
    const stopped = { kind: "cancelled", message: "x", device_state: "may_be_inconsistent" };
    const said = failureOutcome("write", "X's EEPROM", stopped, NO_OVERRIDES, "T48", "data");
    expect(said.details.join(" ")).toBe(
      "X's EEPROM may be half-written. The program wasn't being written. Write the EEPROM again before trusting what's in it.",
    );
  });

  it("keeps the usual words, and the retry, for a failure that isn't about reading", () => {
    const outcome = backupFailureOutcome("write", "X", idError("0xC22016"), NO_OVERRIDES);
    expect(outcome).toEqual(failureOutcome("write", "X", idError("0xC22016"), NO_OVERRIDES));
    expect(outcome.retry).not.toBeNull();
  });
});
