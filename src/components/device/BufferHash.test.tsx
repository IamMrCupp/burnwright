import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BufferHash, HASH_DELAY_MS } from "./BufferHash";

const A = Uint8Array.of(1);
const B = Uint8Array.of(2);
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
});

const settle = () => act(() => vi.advanceTimersByTimeAsync(HASH_DELAY_MS));
const hashOf = (bytes: Uint8Array) => Promise.resolve(bytes === A ? HASH_A : HASH_B);

describe("BufferHash", () => {
  it("shows the hash of the bytes it was given", async () => {
    render(<BufferHash bytes={A} onHash={hashOf} />);
    expect(screen.getByText("Working it out…")).toBeInTheDocument();
    await settle();
    expect(screen.getByText(HASH_A)).toBeInTheDocument();
  });

  it("takes the old hash down the moment the bytes change", async () => {
    const { rerender } = render(<BufferHash bytes={A} onHash={hashOf} />);
    await settle();
    rerender(<BufferHash bytes={B} onHash={hashOf} />);
    expect(screen.queryByText(HASH_A)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    await settle();
    expect(screen.getByText(HASH_B)).toBeInTheDocument();
  });

  it("hashes once for a run of quick edits", async () => {
    const onHash = vi.fn(hashOf);
    const { rerender } = render(<BufferHash bytes={A} onHash={onHash} />);
    await act(() => vi.advanceTimersByTimeAsync(HASH_DELAY_MS - 1));
    rerender(<BufferHash bytes={B} onHash={onHash} />);
    await settle();
    expect(onHash.mock.calls).toEqual([[B]]);
  });

  it("ignores a hash that comes in after the bytes have changed", async () => {
    let finishA: (hash: string) => void = () => {};
    const onHash = (bytes: Uint8Array) =>
      bytes === A ? new Promise<string>((resolve) => (finishA = resolve)) : Promise.resolve(HASH_B);
    const { rerender } = render(<BufferHash bytes={A} onHash={onHash} />);
    await settle();
    rerender(<BufferHash bytes={B} onHash={onHash} />);
    await settle();
    await act(async () => finishA(HASH_A));
    expect(screen.getByText(HASH_B)).toBeInTheDocument();
    expect(screen.queryByText(HASH_A)).toBeNull();
  });

  it("says so when it can't be worked out", async () => {
    render(<BufferHash bytes={A} onHash={() => Promise.reject(new Error("no"))} />);
    await settle();
    expect(screen.getByText("Couldn't work it out")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("copies the hash, and says when it couldn't", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("no"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<BufferHash bytes={A} onHash={hashOf} />);
    await settle();
    const copy = screen.getByRole("button", { name: "Copy SHA-256" });
    await act(async () => fireEvent.click(copy));
    expect(writeText).toHaveBeenCalledWith(HASH_A);
    expect(screen.getByRole("status")).toHaveTextContent("Copied");
    await act(async () => fireEvent.click(copy));
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't copy");
  });
});
