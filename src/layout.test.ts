// Holds the stylesheets to the layout rule in DeviceScreen.css: the number of
// columns follows the bench's own width, and the compact layout its height
// (container queries), never the window's (a media query). WebKitGTK can leave
// a media query stale after the webview's zoom changes, which kept the bench
// in one column (issue 216).
import { describe, expect, it } from "vitest";

const sheets = import.meta.glob<string>("./**/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** The comments taken out, so a rule mentioned in prose doesn't count. */
function code(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("the layout", () => {
  it("names .app-bench as the container the columns follow", () => {
    const app = code(sheets["./App.css"]);
    const start = app.indexOf(".app-bench {");
    expect(start, "App.css has an .app-bench rule").toBeGreaterThanOrEqual(0);
    const body = app.slice(start, app.indexOf("}", start));
    expect(body).toMatch(/container:\s*bench\s*\/\s*size/);
  });

  it("goes compact on the bench's height, by a container query and no other way", () => {
    const device = code(sheets["./components/device/DeviceScreen.css"]);
    expect(device).toMatch(/@container bench \(max-height: 50rem\)/);
    for (const [path, css] of Object.entries(sheets)) {
      expect(code(css), path).not.toMatch(/@media[^{]*\b(?:min|max)-height/);
    }
  });

  it("switches the device screen to one column on the bench's width", () => {
    const device = code(sheets["./components/device/DeviceScreen.css"]);
    expect(device).toMatch(/@container bench \(max-width: 56rem\)/);
  });

  it("leaves no width media query in any stylesheet", () => {
    for (const [path, css] of Object.entries(sheets)) {
      expect(code(css), path).not.toMatch(/@media[^{]*\b(?:min|max)-width/);
    }
  });
});
