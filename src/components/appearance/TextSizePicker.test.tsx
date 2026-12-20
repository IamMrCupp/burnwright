import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TextSizeController } from "../../lib/textSize";
import { TextSizePicker } from "./TextSizePicker";

function controllerWith(stored?: string) {
  const values = new Map<string, string>();
  if (stored) values.set("burnwright.textSize", stored);
  const apply = vi.fn();
  const controller = new TextSizeController({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
    apply,
  });
  controller.start();
  return { controller, apply };
}

describe("TextSizePicker", () => {
  it("offers 100% to 200%, with the kept size picked", () => {
    render(<TextSizePicker controller={controllerWith("1.5").controller} />);
    const select = screen.getByLabelText("Text size");
    expect(select).toHaveValue("1.5");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "100%",
      "125%",
      "150%",
      "175%",
      "200%",
    ]);
  });

  it("zooms the page when another size is picked", () => {
    const { controller, apply } = controllerWith();
    render(<TextSizePicker controller={controller} />);
    fireEvent.change(screen.getByLabelText("Text size"), { target: { value: "1.75" } });
    expect(apply).toHaveBeenLastCalledWith(1.75);
    expect(screen.getByLabelText("Text size")).toHaveValue("1.75");
  });
});
