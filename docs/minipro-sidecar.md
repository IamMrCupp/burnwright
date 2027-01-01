# The minipro sidecar

Every installer carries its own minipro, so burnwright can talk to a programmer
on a machine that's never seen Homebrew, a `-dev` package or MSYS2. It's built
from the `vendor/minipro` submodule, never patched, linked with
[one small file of ours](#picking-a-programmer), and shipped as a Tauri
sidecar (`bundle.externalBin`) with minipro's chip databases as resources.

## Two builds: stable and T76

There are actually two sidecars, built the same way from two pins of the same
upstream repository:

| | Submodule | Pinned at | Drives |
|---|---|---|---|
| `burnwright-minipro` | `vendor/minipro` | the 0.7.4 release | TL866A/CS, TL866II+, T48, T56 |
| `burnwright-minipro-t76` | `vendor/minipro-t76` | upstream `master` 3e2f491 | the T76 only |

0.7.4 can't see a T76 at all. The upstream commits that can also break AVR
fuse reads and writes (upstream #382, #388) and some T48 writes (upstream
#373), so no single commit is right for every programmer (#13).

`detect` asks the stable build first. 0.7.4 looks only for the TL866 and
TL866II-family USB IDs, so a lone T76 is "no programmer" to it; only then
does the T76 build get a look. Whichever build the detected programmer needs
drives every operation after that (`crates/engine/src/route.rs`). A minipro
you set yourself (the path setting, `BURNWRIGHT_MINIPRO`) or one found on
`PATH` drives every programmer: routing only ever picks between the two
bundled builds.

Each build has its own databases, because the T76 build's `infoic.xml` adds
the T76 chips and changes some older entries. That's a second ~19 MB
`infoic.xml` in every installer.

Chip lists, searches and chip info don't wait for a detect. They go by the
programmer asked about: the T76's come from the T76 build and its database,
everyone else's from the stable build. The T76's list has about 1,700 names
with a space in them, which are kept, and 98 that end with a space or hold a
tab, which are left out: minipro matches names exactly and burnwright trims
the ones it passes, so those couldn't be selected anyway.

The T56 and T76 also need XGecu's `algorithm.xml`, which burnwright never
ships. See [The algorithm file](#the-algorithm-file).

When an upstream release fixes the AVR and T48 regressions and keeps T76
support, move `vendor/minipro` to it and drop `vendor/minipro-t76`, the
`t76` variant in `scripts/minipro/`, its `tauri.conf.json` entries and
`crates/engine/src/route.rs`.

## Picking a programmer

minipro opens the first USB ID it recognises — TL866A/CS, then the
TL866II+/T48/T56 family, then the T76 — and has no option to say which. With a
T48 and a T76 plugged in, the T76 can't be reached.

So both sidecars are linked with `scripts/minipro/usb-select.c`. It stands in
for the one libusb call minipro opens a programmer with
(`libusb_open_device_with_vid_pid`). `usb-select.h`, force-included by the
build, redirects the call; the vendored source stays as upstream wrote it. Two
environment variables drive it:

| Variable | What it does |
|---|---|
| `BURNWRIGHT_USB_LIST=1` | Prints the programmers on USB, one `vid:pid@port` a line, and exits. Opens nothing. |
| `BURNWRIGHT_USB_DEVICE=a466:1a86@2-3` | Opens that programmer and no other. |

Neither set, it's plain minipro.

The port is there because the T48, T56 and TL866II+ share a USB ID. When two or
more are plugged in, burnwright asks each for its model (`-k`) and the
Programmer panel offers the choice. It remembers what you picked.

**A picked programmer that's gone is "no programmer".** It never falls through to
the other one: an erase must not land on a chip you didn't choose. Detect again
picks from whatever is plugged in now. Moving a programmer to another USB port
counts as gone too.

A minipro you set yourself, or one from `PATH`, doesn't have this, so the choice
isn't offered and it opens what it finds. The better home for this is an option
in minipro itself; when it has one, drop both files.

## SPI speed on the T48

minipro 0.7.4 clocks a 25-series SPI flash at 3 MHz on a T48 unless it's told
otherwise. Later versions default to about 8 MHz. So burnwright passes
`-o speed=7.5`, and the Chip panel offers the other speeds 0.7.4 has: 3, 15
and 30 MHz. The choice is remembered.

Reading a 16 MiB W25Q128JV in a SOIC-8 socket adapter (T48 firmware 00.1.35,
Linux, 2026-12-24), once at each speed. All four reads were byte-identical:

| SPI speed | Time |
|---|---|
| 3 MHz | 38.8 s |
| 7.5 MHz | 20.9 s |
| 15 MHz | 11.9 s |
| 30 MHz | 7.3 s |

The same chip was also erased, blank-checked and written at 7.5 MHz, and read
back identical. Writing took 58.9 s, against 78.2 s at 3 MHz. Writes at 15 and
30 MHz haven't been tried.

One chip in a socket doesn't say anything about a clip or long wires. Go
slower if reads don't repeat.

Only the bundled stable build gets the option. Later minipro calls it
`spi_clock` and refuses `speed`, so with a minipro you set yourself, or one
from `PATH`, the speed is left to it and the log says so. The other
programmers 0.7.4 drives take no notice of the option, so it isn't sent for
them.

## EEPROM

minipro calls it data memory (`-c data`). Two things about it aren't obvious:

- **A write erases the whole chip first**, whichever memory it's for
  (`write_page_file()` in `src/main.c`, both builds). So an EEPROM write runs
  with `-e`, which skips the erase, and a program write backs up the EEPROM it's
  about to lose.
- **"Data memory" isn't always EEPROM.** `-d` prints every extra memory as
  "+ n Bytes": EEPROM on a microcontroller, one-time registers on a flash chip,
  card registers on an eMMC. The protocol number tells them apart, so
  burnwright has a list of the ones that are microcontrollers with EEPROM
  (`EEPROM_PROTOCOLS` in `crates/engine/src/chips.rs`). A test checks it against
  both `infoic.xml` files.

## Fuses

`-c config` reads and writes fuses, user ID and lock bits as text, a
`name = 0x62` a line. How burnwright uses it is shaped by what minipro does
(`crates/engine/src/fuses.rs`):

- **A write that doesn't take still exits 0.** `write_fuses()` prints "Fuses
  verify error!" and goes on to "OK". So every write is followed by a verify run
  (`-m`), which does fail.
- **A write is of everything** unless `--fuses` or `--lock` narrows it, so it's
  never run without one.
- **Only the bundled 0.7.4 is used.** Upstream #382 and #388 break AVR fuses in
  later versions, reading included. That rules out the T76, and any minipro you
  set yourself.
- **An erase can change an AVR's fuses.** An ATmega328P at `62`/`D9`/`FF` comes
  out of an erase on a T48 (firmware 00.1.35) at `62`/`DF`/`F9`, with 0.7.4 and
  with `3e2f491`. Neither sends those values, so it's probably the programmer's
  firmware. `change_chip` in `src-tauri/src/commands.rs` reads the fuses after
  every erase and program write on an AVR, and writes the old ones back.

## The algorithm file

The T56 and T76 are FPGA-based and hold no bitstreams. At the start of every
chip operation minipro uploads the one the chip family needs
(`t56_send_bitstream()` in `vendor/minipro/src/t56.c`, `t76_send_bitstream()`
in `vendor/minipro-t76/src/t76.c`), and it reads them from `algorithm.xml`. XGecu ships those bitstreams inside Xgpro, so the file
is vendor data. burnwright doesn't ship it, download it or build it, and it
isn't in the repo, a fixture or a test. The user supplies their own, built
from the Xgpro package with upstream's `dump-alg-minipro.bash`. The T56 and
the T76 have a file each; [below](#one-file-each) is why.

Where both builds look (`get_database_file()` in their `src/database.c`):

1. The file given with `--algorithms <file>`, and nowhere else. If it isn't
   there, that's the error — minipro doesn't fall back.
2. Otherwise `algorithm.xml` in the working directory.
3. Then `$MINIPRO_HOME/algorithm.xml` if `MINIPRO_HOME` is set, else
   `algorithm.xml` in the share directory compiled in. The sidecars are built
   with upstream's default prefix, so that's
   `/usr/local/share/minipro/algorithm.xml` on Linux and macOS. On Windows
   it's `%ProgramData%\minipro\algorithm.xml`, and `MINIPRO_HOME` isn't read.

What burnwright does with that:

- **The setting.** "Choose file…" under Algorithm file in the Programmer
  panel (shown once a T56 or T76 is detected) stores the path for that
  model. Every chip operation on it then runs with `--algorithms <that file>`
  (`MiniproRoutes::for_operation` in `crates/engine/src/route.rs`). Chip
  list and chip info queries don't get it, and neither does any other
  programmer, the ones that share the stable build with the T56 included. The Rust side holds the path for the session; the frontend
  keeps it in the webview's local storage and hands it back at startup.
  Only the path is stored. The file stays where it is. If handing the path
  back fails at startup, burnwright says so in the Programmer panel and the
  log, and asks again at the next detect: an operation never runs quietly
  without the file you chose. While the file panel is up, no operation starts
  and no other file panel opens, the same as for Open and Save.
- **The error.** When minipro can't open the file, the operation fails with
  `missing_algorithms` and the path minipro tried. When it opens the file and
  finds no usable bitstream for the chip ("No algorithm SPI25F11 was found.",
  a parse error, a bad CRC), it fails with `unusable_algorithms`. Both come
  before any read or write. That isn't the same as the socket being left
  alone: for NAND and eMMC parts minipro powers the socket adapter and runs
  pin detection before it looks for the algorithm (`t76_adapter_init()` and
  `t76_emmc_adapter_init()` in `t76.c`). minipro's own last line in either
  case is "An error occurred while sending bitstream.", which it also prints
  for a real USB failure, so burnwright goes by the lines above it
  (`crates/engine/src/algorithms.rs`).
- **The notice.** After a detect finds a T56 or T76, burnwright checks the same
  places minipro would and warns in the Programmer panel if no file is
  there. For a minipro you set yourself it can't know the compiled-in share
  directory, so it stays quiet unless a file is chosen or `MINIPRO_HOME` is
  set.

The bitstreams are tied to the programmer's firmware. Upstream's `t76.md`
pairs Xgpro T76 V13.19 with firmware 00.1.17, and says a mismatch shows up as
a bad or empty chip ID.

### One file each

Each minipro build comes with its own version of the script:

| Script from | Xgpro packages | Sections in the file |
|---|---|---|
| 0.7.4, for the T56 | 12.78 | `algorithms_T56` |
| the T76 build | 13.04 and T76 13.19 | `algorithms_T56`, then `algorithms_T76` |

0.7.4 looks for `algorithms_t56`, but it ignores case, so its own script's
file works. It doesn't look at where a section ends (`algo_callback()` in
`vendor/minipro/src/database.c`): given the T76 script's file, a name that
isn't in the T56 section is taken from the T76 one, and the T56 would get a
T76 bitstream. So burnwright never passes one model's file for the other. Both
builds do share a default place, and a file there is used for both.

That was checked by running 0.7.4's parser on made-up files. No T56 has been
tried.

The fixtures for this (`crates/engine/fixtures/minipro/t76_algorithm_*.stderr`)
were captured from a real T76 with `capture-t76-algorithm.sh`. Each run is a
chip ID read of an SPI flash part, which has no adapter step, so it fails
before minipro touches the socket. None of them involves an XGecu file:
the "unusable" one hands minipro its own `logicic.xml`.
There are none from a T56. 0.7.4 prints the same lines from the same code.

## Where things land

| | Sidecar | Databases, licences, NOTICE |
|---|---|---|
| macOS `.app` | `Contents/MacOS/burnwright-minipro` | `Contents/Resources/minipro/` |
| Linux `.deb` | `/usr/bin/burnwright-minipro` | `/usr/lib/burnwright/minipro/` |
| AppImage | `usr/bin/burnwright-minipro` | `usr/lib/burnwright/minipro/` |
| Windows (NSIS) | `burnwright-minipro.exe` next to `burnwright.exe` | `minipro\` in the install folder |
| `pnpm tauri dev` | `target/debug/burnwright-minipro` | `target/debug/minipro/` |

The T76 build sits next to it as `burnwright-minipro-t76[.exe]`, with its
databases in `minipro-t76/` beside `minipro/`.

So the app finds it as `current_exe().parent()/burnwright-minipro[.exe]` and the
databases under `resource_dir()/minipro/`. Pass those with `--infoic` /
`--logicic`. minipro's built-in default (`/usr/local/share/minipro`, or
`%ProgramData%\minipro` on Windows) isn't populated by any installer.

On Linux the sidecar also needs udev rules before an ordinary user can open
the programmer. The `.deb` installs them; AppImage users copy them in by hand.
See [linux.md](linux.md).

It's called `burnwright-minipro`, not `minipro`, because Tauri puts sidecars in
`/usr/bin` on the `.deb`. A plain `minipro` there would collide with the distro's
own package and shadow whatever the user already has on `PATH`.

## What's linked

libusb is **statically linked on every platform**, built from a pinned,
hash-checked upstream release (`scripts/minipro/versions.sh`). That beats
bundling a dylib and rewriting install names: one file, no `@rpath` or re-signing
dance, and the deployment target is ours to set (macOS 11.0 on arm64, 10.13 on
x86_64) rather than whatever the Homebrew bottle was built for.

| Platform | Runtime dependencies |
|---|---|
| macOS | `libSystem`, `libz`, `libobjc`, IOKit, CoreFoundation, Security: all part of macOS |
| Linux | glibc and `libz.so.1` (the `.deb` declares `zlib1g`). libusb is built without udev, so there's no `libudev` either. |
| Windows | Windows system DLLs only. A fully static `.exe` with the libusb backend; zlib is built from a pinned release as well. |

### macOS: an SDK newer than the deployment target

Setting the deployment target isn't enough by itself. When the SDK is newer than
the target, it declares functions the oldest supported macOS doesn't have. clang
only warns about a call to one and weak-links it: the build passes, the binary
runs on a new enough Mac, and on anything older the symbol is null and the call
is a jump to address 0. That's #97: the macOS 27 SDK added `pipe2`, libusb's
configure found it, and the sidecar segfaulted at `libusb_init` on every macOS
before 27.

`build-sidecar.sh` guards against it three ways:

- **libusb's configure is told `ac_cv_func_pipe2=no`.** The probe is a link test
  with its own prototype, so it never sees the SDK's availability attribute and
  no compiler flag changes its answer. libusb falls back to `pipe()` + `fcntl()`.
- **libusb and minipro compile with `-Werror=unguarded-availability-new`.** A
  call to anything newer than the deployment target stops the build, naming the
  function. The fix is then another `ac_cv_func_<name>=no` next to the first.
- **After linking, `nm -m` on the sidecar must list no `(undefined) weak
  external` symbol.** That's the backstop for whatever gets past the compiler.
  `verify-bundle.sh` runs the same check on the sidecars inside the `.dmg`.

All three apply to both sidecars. Linux and Windows have no equivalent: neither
toolchain turns a missing function into a null pointer at runtime.

The Windows build reuses the #12 spike's glue: MSYS2 UCRT64, `USB=src/usb_nix.o`
(libusb rather than upstream's WinUSB backend, which has open read-corruption
bugs), and `.github/minipro-windows/compat.h` for `stpcpy`.

## Building it locally

`pnpm tauri dev`, `pnpm tauri build` and `cargo build`/`test` all need the sidecar
for your host, because tauri-build won't compile `src-tauri` without the files
it bundles. Build it once, and again after bumping `vendor/minipro`:

```bash
git submodule update --init vendor/minipro vendor/minipro-t76
pnpm sidecar
```

That runs `scripts/minipro/build-sidecar.sh`, which writes
`src-tauri/binaries/burnwright-minipro-<target-triple>`,
`src-tauri/binaries/burnwright-minipro-t76-<target-triple>` and their
`minipro/` and `minipro-t76/` folders (all gitignored). It builds in
`target/minipro-sidecar/`, so the submodules stay clean. `--variant stable`
or `--variant t76` builds just one.

- **macOS:** Xcode command-line tools and `pkg-config` (`brew install pkgconf`).
  `--target x86_64-apple-darwin` cross-builds the Intel sidecar on Apple Silicon.
- **Linux:** `build-essential pkg-config zlib1g-dev`.
- **Windows:** run it in an MSYS2 UCRT64 shell with
  `pacman -S git make mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-pkgconf`,
  passing `--target x86_64-pc-windows-msvc` if `rustc` isn't on that shell's PATH.

## Licensing

minipro is GPL-3.0-or-later, so is burnwright, and libusb (LGPL-2.1-or-later) and
zlib are compatible. Each bundle's `minipro/` folder carries:

- `LICENSE.minipro.txt` (GPL-3.0), `COPYING.libusb.txt` (LGPL-2.1) and, on
  Windows, `LICENSE.zlib.txt`
- `NOTICE.txt`: minipro's tag and commit, the libusb and zlib versions, URLs
  and hashes, and the burnwright commit and scripts that built it

`minipro-t76/` carries the same set for the T76 build.

That's the sidecars. What's compiled into the app itself (the Rust crates and
the npm packages) is in `THIRD-PARTY-NOTICES.txt`, one folder up:
[notices.md](notices.md).

Every release also gets `minipro-sidecar-source_<version>.tar.gz` (the `sources`
job in `release-please.yml`): the minipro source at the pinned commit, the
libusb and zlib tarballs with their signatures, and the build scripts. That's
the corresponding source for both sidecars (both minipro commits), offered
from the same place as the installers.

## How CI checks it

`ci.yml` builds the sidecar in the checks job (so clippy and tests compile) and
in each bundle job; `release-please.yml` does the same before `tauri-action`.
The build script checks its own output every time: the runtime dependencies in
the table above and, on macOS, no weak imports.
After bundling, `scripts/minipro/verify-bundle.sh` (macOS and Linux) and
`verify-bundle.ps1` (Windows) check it from an installed layout:

- **macOS:** copy the `.app` out of the `.dmg`, `otool -L` each sidecar and fail on
  anything outside `/usr/lib` and `/System`. `nm -m` each one and fail on a weak
  import: the build script already checked, but this is the copy that ships.
- **Linux:** `dpkg-deb -I` / `-c`, then `apt install` the `.deb` and run
  `/usr/bin/burnwright-minipro`. Extract the AppImage and run the copy inside it.
  `ldd` must show no libusb and nothing unresolved. The app's own binary has to
  find every library it links on that system, and the menu entry has to run it.
  The bundles are built on Ubuntu 22.04 and checked there, then the same files
  are checked again on Ubuntu 24.04 and 26.04 (the `verify-linux` job). The `.deb` is also checked
  for its udev rules: both files are installed, match
  `packaging/linux/udev/` and parse (`udevadm verify` where it exists, otherwise
  `udevadm test`'s log); the minipro one flags all three XGecu USB IDs, and the
  flashrom one grants the CH341A's `1a86:5512`, lists nothing else and doesn't
  tag it as a minipro device; the package ends up fully configured; the postinst
  and postrm exit 0 with no `udevadm` and with a failing one, and run the reload
  and all three vendor triggers with a working one; and `apt remove` / `purge`
  take the rules and the sidecar with them.
- **Windows:** silently install the NSIS installer per-user, then run the sidecar
  from the install folder with `PATH` cut down to System32.

The same scripts check the app's own binary, since they already have it
installed: started with `--inspect-worker`, the way it starts itself to scan a
dump, it has to read one from stdin and write its report to stdout. On macOS
its `otool -L` gets the sidecars' rule, and on Linux its direct dependencies
may not name a compression library; the scanner compiles those in.

Each run passes the bundled databases by path, from an empty working directory
with no `PATH`. It must print the version and database counts, list over a
thousand chips with `-q tl866ii -l`, and report `No programmer found` for `-k`.
On Windows, where minipro pipes every `-l` through a pager, the list also has
to come out the same through the pass-through pager the app sets in `PAGER`.

The checks job also runs the sidecar for real: `cargo test` lists, searches and
describes chips through the app's own commands (`src-tauri/src/commands.rs`).
Those runs pass `-q`, so minipro reads its databases and never looks for a
programmer.

The T76 build gets the same checks, and its `--version` must also count a T76
database.

CI has no programmer attached, so none of this proves a read or write, or that
the udev rules grant access to a real device. That
still needs a real T48 or TL866II+ on each OS, a T76 for the T76 build, and a
CH341A on Linux for the flashrom rule.
