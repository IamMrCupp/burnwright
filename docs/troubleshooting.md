# Troubleshooting

Start with the log at the bottom of the window. It has every command burnwright
ran and everything minipro said back.

## No programmer

burnwright checks USB itself when minipro finds nothing, so go by the message:

| It says | Do this |
|---|---|
| **No programmer plugged in** | Try another cable (some only charge), another port, and check the power light. The T76 has a power button. |
| **No permission to use the programmer** | Linux, and nearly always the AppImage. Run the command it shows, or see [linux.md](linux.md#appimage-install-the-rules-yourself). |
| **The udev rules haven't applied yet** | Unplug it and plug it back in. |
| **The programmer is busy** | Something else has it. Close Xgpro or any other minipro. |
| **The T76 is on a USB 3 link** | Apple Silicon Macs. Use a USB 2.0 hub or cable — [why](t76.md#on-an-apple-silicon-mac). |
| **No USB driver for the programmer** | Windows. It needs WinUSB: [install.md](install.md#windows). |
| **The programmer has a driver minipro can't use** | Windows. Switch it to WinUSB with Zadig. |

Unplug and replug, then press **Detect again**.

## The chip doesn't answer

**"No chip answered"**, or an ID that's all `0`s or all `F`s, means nothing's
talking back. The chip's probably fine. In order of likelihood:

1. **It's in the wrong place or the wrong way round.** On a T76 check
   [where the chip goes](t76.md#where-the-chip-goes) before anything else.
2. **It isn't making contact.** Reseat it. Check the adapter's pins.
3. **It's still on a board.** The board can load the pins or draw the power. Take
   the chip off if you can.

**"Chip ID mismatch"** means something answered, but it isn't the part you
picked. Read the marking again and try **Auto**. Ignoring the ID is there for
the odd relabelled part. The wrong settings can damage a chip.

## Reads or verifies that don't match

- Reseat the chip and read it twice.
- Drop the [SPI speed](using.md#spi-speed), above all on a clip or long wires.
- Still different every time? Don't trust any of those reads, and don't write.

**"Write failed verification"** means the chip doesn't hold what was sent. It
may be write-protected, worn out, badly seated, or not the part you picked.
You've got a backup, so try again.

## The file's the wrong size

Some tools save more than main memory. Xgpro can append an SPI flash's OTP
region, which makes a 16,777,216-byte dump come out at 16,780,288.
[testing-on-hardware.md](testing-on-hardware.md#the-read-test) covers comparing
the two.

## T56 or T76: "No algorithm file"

It needs your own copy of XGecu's `algorithm.xml`. Choose it once and
burnwright remembers it: [t56.md](t56.md#the-algorithm-file) or
[t76.md](t76.md#the-algorithm-file). They each need their own.

## "burnwright couldn't draw the window"

That's a bug in burnwright, not something you did. The buffer isn't lost, and an
operation that's running carries on — so if it says one is, wait for it.

**Put the window back** is usually enough. If there's something unsaved you can
save it from there first. Then press **Copy details** and
[open an issue](https://github.com/IamMrCupp/burnwright/issues/new/choose) with
what you'd just pressed. Folder names are left out of the details.

Before 0.38.0 the window went blank instead, and restarting was the only way out.

## Still stuck?

[Open an issue](https://github.com/IamMrCupp/burnwright/issues/new/choose) with
your OS, the programmer, the chip and the log.

**Turn on Stream page → Hide private details in this window before you press
Copy log.** Otherwise it holds your programmer's serial number and your folder
names.
