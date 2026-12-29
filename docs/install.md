# Install

Everything's on the
[latest release](https://github.com/IamMrCupp/burnwright/releases/latest). Each
installer carries minipro and its chip databases, so there's nothing else to
install.

## macOS

Open the `.dmg` and drag burnwright to Applications. `_aarch64` is Apple
Silicon, `_x64` is Intel.

Got a T76 on an Apple Silicon Mac? It needs a USB 2.0 path.
[docs/t76.md](t76.md#on-an-apple-silicon-mac) has the why and the fix.

## Linux

On Debian or Ubuntu, take the `.deb`. From the folder you downloaded it to:

```bash
sudo apt install ./burnwright_*_amd64.deb
```

It sets up USB access as it installs, so a plugged-in programmer just works.

Anywhere else, take the AppImage and make it runnable:

```bash
chmod +x burnwright_*_amd64.AppImage
```

An AppImage can't install system files, so
[give yourself USB access](linux.md#appimage-install-the-rules-yourself) once.
It's the step everyone misses.

What the rules cover, and why there's no `.rpm`, Flatpak or Snap, is in
[linux.md](linux.md).

## Windows

Run the `_x64-setup.exe`. It isn't signed yet, so SmartScreen will warn:
**More info → Run anyway**, once you've [checked the file](#check-the-download).

The programmer needs a WinUSB driver:

- **T48, T56, T76, TL866II+:** installing Xgpro adds one burnwright can use too.
  [Zadig](https://zadig.akeo.ie) with WinUSB works as well.
- **TL866A/CS:** bind WinUSB with Zadig. The MiniPro app's own driver won't work
  here, and that app won't see the programmer until you roll the driver back.

Then unplug it and plug it back in. Nobody's reported on a real programmer
under Windows yet, so
[tell us how it went](testing-on-hardware.md).

## Check the download

Each release has a `SHA256SUMS` file. Download it next to the installer.

macOS:

```bash
shasum -a 256 --check --ignore-missing SHA256SUMS
```

Linux:

```bash
sha256sum --check --ignore-missing SHA256SUMS
```

Windows prints the hash for you to compare:

```bash
certutil -hashfile burnwright_<version>_x64-setup.exe SHA256
```

## Signing

The Linux and Windows installers aren't — Windows SmartScreen
will warn. A macOS `.dmg` is signed with a Developer ID and notarized by Apple if
its release was built with the project's signing secrets, and unsigned if it
wasn't (early releases, and anything built from a fork). Ask the file:

```bash
spctl -a -t open --context context:primary-signature -vv burnwright_<version>_aarch64.dmg
```

`source=Notarized Developer ID` means it opens like any other Mac app. `rejected`
means it's unsigned: open it once, let macOS refuse, then allow it under System
Settings → Privacy & Security → Open Anyway.

## Next

[Read your first chip](using.md).
