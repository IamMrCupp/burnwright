<p align="center">
  <img src="src-tauri/icons/icon.svg" width="112" alt="">
</p>

<h1 align="center">burnwright</h1>

<p align="center">
  <b>Your XGecu programmer, with an app you'd actually want to use.</b><br>
  Read, write, verify and erase chips on a T48, T56, T76 or TL866.<br>
  macOS · Linux · Windows. Open source. No Xgpro needed to run it.
</p>

<p align="center">
  <a href="https://github.com/IamMrCupp/burnwright/releases/latest"><img src="https://img.shields.io/github/v/release/IamMrCupp/burnwright?label=release" alt="Latest release"></a>
  <a href="https://github.com/IamMrCupp/burnwright/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/IamMrCupp/burnwright/ci.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/IamMrCupp/burnwright" alt="GPL-3.0-or-later"></a>
</p>

<p align="center">
  <a href="https://github.com/IamMrCupp/burnwright/releases/latest"><b>Download</b></a> ·
  <a href="docs/using.md">Read your first chip</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/tested-hardware.md">Tested hardware</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/main-dark.png">
  <img src="docs/images/main-light.png" alt="burnwright after a read and a verify: the programmer and chip on the left, the hex editor in the middle, minipro's log underneath">
</picture>

XGecu makes good, cheap chip programmers. The software that comes with them is
closed and Windows-only. [minipro](https://gitlab.com/DavidGriffith/minipro) is
the open-source answer — it knows thousands of chips, and it lives on the
command line. burnwright puts a proper window on it: pick the chip, press
**Read**, see the bytes.

## What you get

**Pick a chip without knowing its exact name.** Search by part number, or press
**Auto** on a 25-series SPI flash and burnwright reads its ID and lists the
parts that answer with it. The panel says how the chip sits in the socket and
which adapter it wants.

**A real hex editor.** Find and replace in hex or ASCII, fill, go to an offset,
undo all of it. Raw binary and Intel HEX both open and save.

**A failed verify that shows you where.** The chip's bytes come up under
yours with every difference marked, not just the address of the first one.

![A failed verify: the chip's bytes under the buffer, with the five that differ marked in red](docs/images/verify-differences.png)

**What's inside the dump.** **Inspect** finds file systems, compressed data and
boot images, draws where the buffer is empty, plain or packed, and lists the
text in it. Click anything and the hex editor goes there.
[More on Inspect](docs/inspect.md).

![Inspect on a 4 MiB image: an entropy strip, a boot image, a gzip stream and a SquashFS, then the strings](docs/images/inspect.png)

**Nothing destructive by accident.** Erase and Write ask first, and backing out
is the default. Every write is read back and checked.

**Every command, in the open.** The log shows exactly what burnwright ran and
what minipro said. No mystery failures.

And the rest:

- **[Test a logic chip](docs/using.md#test-a-logic-chip)**: pick a 74- or
  4000-series part and get a verdict, with the wrong pins marked. So
  far it's been tried on two, a 74HC00 and a 74HC125.
- **[Compare two dumps](docs/using.md#compare-two-dumps)**: hold what you just
  read up against a known-good file and step through the differences.
- **More than one programmer plugged in?** Pick which one to use, and nothing
  lands on the other.
- **"No programmer found" that explains itself** — a missing udev rule, the
  wrong Windows driver, a T76 on a USB 3 link — with the fix.
- **[Laptop EC backup](docs/ec-backup.md)**: read a KB9012 with the chip still
  on the board, through a CH341A and flashrom.
- **[Made for streaming](docs/stream-page.md)**: an OBS page with live progress,
  bigger text, and a switch that hides private details.
- **[Light, dark, or your own theme](docs/themes.md)**, and panels you can
  rearrange.

<sub>Screenshots use the made-up chip and dump that ship with the dev
preview — nobody's firmware is in them.</sub>

## Does it work on real hardware?

Yes, on what's been tried — and that's still a short list.

| Programmer | Tried on | Result |
|---|---|---|
| **T48** | Ubuntu 26.04 | 16 MiB SPI flash read, erased, written and read back **byte-identical** |
| **T76** | Ubuntu 26.04 | The same chip, the same round trip, **byte-identical** |
| **T48** | macOS | I2C and parallel EEPROMs, an ATmega328P and a PIC16F628A written and read back **byte-identical**; a 74HC00 and a 74HC125 passed their logic tests |
| **T76** | macOS | A parallel EEPROM written and read back **byte-identical**, an ATmega328P read, and the same two logic chips passed. It can't read a 24LC256 or a PIC16F628A — [why](docs/t76.md#what-works) |
| T56, TL866II+, TL866A/CS | — | Nobody's reported yet |
| Any | Windows | Built and tested in CI, never with a programmer |

The flash was a W25Q128JV in a SOIC-8 adapter. The T76 reads all 16 MiB of it
in under 4 seconds; the T48 takes about 21, or 7 at its fastest setting.

**So: start with a read.** It doesn't change what's on the chip. Check you've
picked the right part first, though — that's what sets the voltages, and the
wrong ones can damage a chip. Before a write or erase, burnwright reads the chip
and saves what was on it — copy the ones you care about somewhere else.
Microcontroller EEPROM and fuses have been tried on two chips, an ATmega328P and
a PIC16F628A on a T48, and lock bits on the ATmega. The Laptop EC bench hasn't met a real board.

Got a programmer or chip that isn't in
[the table](docs/tested-hardware.md)? The read test takes five minutes and
doesn't change what's on the chip.
[Here's how](docs/testing-on-hardware.md) — pass or fail, it's worth
[reporting](https://github.com/IamMrCupp/burnwright/issues/new?template=hardware-test.yml).

## Install

Grab the file for your machine from the
[latest release](https://github.com/IamMrCupp/burnwright/releases/latest):

| | File | Worth knowing |
|---|---|---|
| **macOS**, Apple Silicon | `_aarch64.dmg` | Signed and notarized |
| **macOS**, Intel | `_x64.dmg` | Signed and notarized |
| **Linux**, Debian and Ubuntu | `_amd64.deb` | Sets up USB access for you |
| **Linux**, anything else | `_amd64.AppImage` | [One USB step](docs/linux.md#appimage-install-the-rules-yourself), once |
| **Windows** | `_x64-setup.exe` | Unsigned, so SmartScreen will warn |

minipro and its chip databases are inside. There's nothing else to install.
Checksums, drivers and the details are in [docs/install.md](docs/install.md).

**On a T76?** It needs one file of XGecu's that burnwright can't ship, and
chips go in the other way round. Two minutes with [docs/t76.md](docs/t76.md)
saves an evening.

## Your first read

1. Plug the programmer in and open burnwright. It finds it by itself.
2. Seat the chip. Search for its part number, or press **Auto** for an SPI
   flash.
3. **Read**, then **Verify**, then **Save as…**.

The whole tour, including erase and write, is in
[docs/using.md](docs/using.md). Something not working?
[docs/troubleshooting.md](docs/troubleshooting.md).

## Build it, change it

Rust and Tauri underneath, React on top. You don't need a programmer to work on
the screen — `pnpm dev` runs it in a browser against a pretend one.
[docs/building.md](docs/building.md) has the setup.

## Support

If it's earned a spot on your bench and you'd like to throw a coffee my way:

- [Ko-fi](https://ko-fi.com/IamMrCupp)
- [Buy Me a Coffee](https://buymeacoffee.com/IamMrCupp)

No pressure — it stays open source either way.

## License
GPL-3.0-or-later. The text is in [LICENSE](LICENSE).

burnwright is built on other people's work.
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) lists every Rust crate and
npm package compiled into the app, with its licence, and ships inside every
installer; **Licences** in the app's footer opens it
([docs/notices.md](docs/notices.md)). The bundled minipro, libusb and
zlib carry their own licences and a source archive
([docs/minipro-sidecar.md](docs/minipro-sidecar.md#licensing)).
