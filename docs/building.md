# Building burnwright

Tauri 2 and Rust underneath, React and TypeScript on top. minipro does the
talking to the programmer.

## Just the screen

No programmer, no Rust build:

```bash
pnpm install
```

```bash
pnpm dev
```

Open `http://localhost:1420`. Outside the Tauri window the page runs against a
pretend programmer and chip (`src/dev/`), which never ships in a build. The
address takes options — `?programmer=t76`, `?also=t76`, `?programmer=none` and
more, all listed at the top of [`src/dev/preview.ts`](../src/dev/preview.ts).

## The whole app

You'll need Rust, Node, pnpm and
[Tauri's system packages](https://v2.tauri.app/start/prerequisites/). Build the
bundled minipro once — [minipro-sidecar.md](minipro-sidecar.md) has what that
needs on each OS:

```bash
pnpm sidecar
```

```bash
pnpm tauri dev
```

## Before a pull request

`just test` runs the Rust and frontend tests, and `just check` runs the
formatting, lint and type checks CI does.

## Screenshots

The ones in these docs come out of the browser preview, so redo them when the
screen changes. With `pnpm dev` running and Chrome installed:

```bash
node scripts/screenshots/capture.mjs
```

It needs Node 22 or newer. Never swap in one from a real dump: firmware carries
serial numbers, keys and Wi-Fi passwords.

## Finding minipro

burnwright drives the `minipro` CLI rather than talking USB itself. It looks
for the binary in this order and uses the first one it finds:

1. The minipro path set in the app.
2. `BURNWRIGHT_MINIPRO`, either a full path or a program name to look up on
   `PATH`.
3. The minipro bundled with the app, run with its own chip databases. There
   are two builds: `burnwright-minipro` (the 0.7.4 release) for the TL866A/CS,
   TL866II+, T48 and T56, and `burnwright-minipro-t76` (a later upstream
   commit) for the T76 only. See
   [minipro-sidecar.md](minipro-sidecar.md) for why.
4. `minipro` on `PATH`.

An installed burnwright always has step 3, so steps 1 and 2 are for running a
different minipro, such as a newer build from upstream. That one uses its own
databases and drives every programmer. If a path you set, or the bundled
minipro, isn't there, burnwright stops with an error instead of quietly
running some other minipro.
