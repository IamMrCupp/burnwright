import { describe, expect, it, vi } from "vitest";
import {
  TEXT_SIZES,
  TextSizeController,
  bindTextSizeKeys,
  parseTextSize,
  stepTextSize,
  textSizeLabel,
} from "./textSize";

function memory(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set("burnwright.textSize", initial);
  return {
    values,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    },
  };
}

describe("text sizes", () => {
  it("offers the usual size up to double", () => {
    expect(TEXT_SIZES.map(textSizeLabel)).toEqual(["100%", "125%", "150%", "175%", "200%"]);
  });

  it("reads only the sizes it offers, and anything else as the usual size", () => {
    expect(parseTextSize("1.5")).toBe(1.5);
    expect(parseTextSize(2)).toBe(2);
    for (const odd of ["3", "0", "", "big", null, undefined, Number.NaN, "1.3"]) {
      expect(parseTextSize(odd)).toBe(1);
    }
  });

  it("steps one size at a time and stops at the ends", () => {
    expect(stepTextSize(1, 1)).toBe(1.25);
    expect(stepTextSize(1.25, -1)).toBe(1);
    expect(stepTextSize(1, -1)).toBe(1);
    expect(stepTextSize(2, 1)).toBe(2);
  });
});

describe("TextSizeController", () => {
  it("draws nothing at start when the usual size is kept", () => {
    const apply = vi.fn();
    const controller = new TextSizeController({ storage: memory().storage, apply });
    controller.start();
    expect(controller.getState()).toBe(1);
    expect(apply).not.toHaveBeenCalled();
  });

  it("draws the kept size at start", () => {
    const apply = vi.fn();
    const controller = new TextSizeController({ storage: memory("1.75").storage, apply });
    controller.start();
    expect(controller.getState()).toBe(1.75);
    expect(apply).toHaveBeenCalledWith(1.75);
  });

  it("keeps a choice for the next run, and the usual size as nothing", () => {
    const { values, storage } = memory();
    const apply = vi.fn();
    const controller = new TextSizeController({ storage, apply });
    controller.start();
    const heard = vi.fn();
    controller.subscribe(heard);

    controller.choose(1.5);
    expect(values.get("burnwright.textSize")).toBe("1.5");
    expect(apply).toHaveBeenLastCalledWith(1.5);
    expect(heard).toHaveBeenCalledTimes(1);

    controller.choose(1);
    expect(values.has("burnwright.textSize")).toBe(false);
    expect(apply).toHaveBeenLastCalledWith(1);

    controller.choose(1);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("carries on when the storage or the zoom fails", async () => {
    const controller = new TextSizeController({
      storage: {
        getItem: () => {
          throw new Error("no storage");
        },
        setItem: () => {
          throw new Error("no storage");
        },
        removeItem: () => {},
      },
      apply: () => Promise.reject(new Error("no zoom")),
    });
    controller.start();
    controller.choose(2);
    await Promise.resolve();
    expect(controller.getState()).toBe(2);
  });
});

describe("bindTextSizeKeys", () => {
  function press(target: EventTarget, key: string, init: KeyboardEventInit = { ctrlKey: true }) {
    const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("makes everything bigger, smaller and back with Ctrl or ⌘", () => {
    const target = new EventTarget();
    const controller = new TextSizeController({ storage: memory().storage, apply: () => {} });
    controller.start();
    const unbind = bindTextSizeKeys(controller, target as unknown as Window);

    expect(press(target, "=")).toBe(true);
    expect(press(target, "+", { metaKey: true })).toBe(true);
    expect(controller.getState()).toBe(1.5);
    expect(press(target, "-")).toBe(true);
    expect(controller.getState()).toBe(1.25);
    expect(press(target, "0")).toBe(true);
    expect(controller.getState()).toBe(1);

    // Plain keys, Alt combinations and other shortcuts are left alone.
    expect(press(target, "=", {})).toBe(false);
    expect(press(target, "=", { ctrlKey: true, altKey: true })).toBe(false);
    expect(press(target, "s")).toBe(false);
    expect(controller.getState()).toBe(1);

    unbind();
    press(target, "=");
    expect(controller.getState()).toBe(1);
  });
});
