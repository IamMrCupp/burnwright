import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeEngine, fakeChip } from "../../dev/fakeEngine";
import { DeviceController } from "../../lib/device/controller";
import { ErrorBoundary } from ".";

const FILE = Uint8Array.from({ length: 16 }, (_, i) => i);
let broken = true;
let message = "address must be a non-negative safe integer, got NaN";

function Window() {
  if (broken) throw new RangeError(message);
  return <p>the window</p>;
}

function setup() {
  const engine = createFakeEngine({
    chips: [{ info: fakeChip("EEPROM16", 16, { protocol: 7 }) }],
    socket: { chip: "EEPROM16", memory: new Uint8Array(16).fill(1) },
    files: { "/home/jane.doe/roms/dump.bin": FILE },
  });
  const dialogs = {
    open: async () => "/home/jane.doe/roms/dump.bin",
    save: vi.fn<() => Promise<string | null>>(async () => "/home/jane.doe/saved.bin"),
    openAlgorithms: async () => null,
  };
  const closeWindow = vi.fn();
  const controller = new DeviceController({ engine, dialogs, closeWindow });
  const show = () =>
    render(
      <ErrorBoundary controller={controller} version="1.2.3">
        <Window />
      </ErrorBoundary>,
    );
  return { engine, dialogs, closeWindow, controller, show };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  broken = true;
  message = "address must be a non-negative safe integer, got NaN";
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it("says what happened in place of a blank window, and puts it back", async () => {
  const { controller, show } = setup();
  await controller.openFile();
  show();
  expect(screen.getByRole("alert")).toHaveTextContent("burnwright couldn\u2019t draw the window");
  expect(screen.getByLabelText("Details")).toHaveTextContent("burnwright 1.2.3");
  expect(screen.getByLabelText("Details")).toHaveTextContent("got NaN");
  expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  const buffer = controller.getState().buffer;
  broken = false;
  press("Put the window back");
  expect(screen.getByText("the window")).toBeInTheDocument();
  expect(controller.getState().buffer).toBe(buffer);
});

it("closes the comparison when it happens a second time, and not the first", async () => {
  const { controller, show } = setup();
  await controller.openFile();
  await controller.compareFile();
  show();
  press("Put the window back");
  expect(screen.getByRole("alert")).toHaveTextContent("happened again");
  expect(controller.getState().diff).not.toBeNull();
  broken = false;
  press("Put the window back");
  expect(controller.getState().diff).toBeNull();
  expect(screen.getByText("the window")).toBeInTheDocument();
});

it("saves what isn't in a file", async () => {
  const { controller, engine, show } = setup();
  await controller.openFile();
  const edited = FILE.slice();
  edited[0] = 0xff;
  controller.editBuffer(edited, true);
  show();
  press("Save the buffer as\u2026");
  await waitFor(() => expect(engine.saved["/home/jane.doe/saved.bin"]).toEqual(edited));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull());
});

it("lets the window be closed: the question is asked here", async () => {
  const { controller, closeWindow, show } = setup();
  await controller.openFile();
  controller.editBuffer(FILE.slice().reverse(), true);
  show();
  let closes = true;
  act(() => {
    closes = controller.requestClose();
  });
  expect(closes).toBe(false);
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Close without saving?");
  press("Close without saving");
  expect(closeWindow).toHaveBeenCalledTimes(1);
});

it("says a write is still running, and doesn't stop it", async () => {
  const { controller, engine, show } = setup();
  await controller.openFile();
  await controller.detect();
  controller.selectChip({ name: "EEPROM16", package: null });
  await waitFor(() => {
    controller.run("write");
    expect(controller.getState().confirm).not.toBeNull();
  });
  engine.hold();
  controller.confirm();
  show();
  expect(screen.getByText(/Write EEPROM16 is still running/)).toBeInTheDocument();
  engine.release();
  await waitFor(() => expect(controller.getState().running).toBeNull());
  expect(engine.socket?.memory).toEqual(FILE);
  expect(screen.queryByText(/still running/)).toBeNull();
});

it("copies details with no folders in them", async () => {
  message = "can't draw /home/jane.doe/roms/dump.bin";
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
  vi.stubGlobal("navigator", { userAgent: "test", clipboard: { writeText } });
  const { controller, show } = setup();
  await controller.openFile();
  show();
  press("Copy details");
  await screen.findByText("Copied");
  expect(writeText.mock.calls[0][0]).toContain("can't draw dump.bin");
  expect(writeText.mock.calls[0][0]).not.toContain("jane.doe");
  vi.unstubAllGlobals();
});
