import { describe, expect, it } from "vitest";
import { fingerprint } from "./fingerprint";

describe("fingerprint", () => {
  it("is 16 hex digits, and the same for the same bytes", () => {
    const a = Uint8Array.from([1, 2, 3, 4]);
    expect(fingerprint(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprint(Uint8Array.from(a))).toBe(fingerprint(a));
  });

  it("changes with one byte, with order, and with length", () => {
    const base = fingerprint(new Uint8Array(1024).fill(0xff));
    const flipped = new Uint8Array(1024).fill(0xff);
    flipped[700] = 0xfe;
    expect(fingerprint(flipped)).not.toBe(base);
    expect(fingerprint(Uint8Array.from([1, 2]))).not.toBe(fingerprint(Uint8Array.from([2, 1])));
    expect(fingerprint(new Uint8Array(1023).fill(0xff))).not.toBe(base);
    expect(fingerprint(new Uint8Array(0))).toMatch(/^[0-9a-f]{16}$/);
  });
});
