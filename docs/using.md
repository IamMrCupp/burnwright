# Using burnwright

From a chip in the socket to a file you trust, then back the other way.

> **A read can't change the chip. An erase or a write can't be undone.** Read
> first, save it, and keep that file somewhere safe before you press either red
> button.

- [Read a chip](#read-a-chip)
- [Write a chip](#write-a-chip)
- [The hex editor](#the-hex-editor)
- [SPI speed](#spi-speed)
- [More than one programmer](#more-than-one-programmer)
- [Picking up after a restart](#picking-up-after-a-restart)
- [Appearance and text size](#appearance-and-text-size)

## Read a chip

### 1. Plug the programmer in

burnwright looks for it at startup. Plugged it in later? Press **Detect**. The
Programmer panel shows the model and firmware, and passes on any note minipro
has about it. If nothing turns up, it says why — and
[troubleshooting](troubleshooting.md#no-programmer) has the longer version.

### 2. Seat the chip

Pin 1 matters, and **the T76 takes chips the opposite way round to the T48** —
see [where the chip goes](t76.md#where-the-chip-goes). Surface-mount parts want
an adapter; once you've picked the chip, the panel says which.

### 3. Pick the chip

- **Search** by part number. The bit after the `@` is the package, so
  `W25Q128JV@SOIC8` is the SOIC-8 one. Get that right too.
- **Auto**, for a 25-series SPI flash: set 8 or 16 pins, and burnwright reads
  the chip's ID and lists every part that answers with it. Several parts can
  share an ID. Go by what's printed on the chip.

Chips you've used are under **Recent**.

### 4. Read, verify, save

1. **Read** fills the buffer.
2. **Verify** reads the chip again and compares. A pass means two reads agreed,
   which rules out a flaky connection.
3. **Save as…** writes it out: `.bin` for raw bytes, `.hex` for Intel HEX.

The buffer's **SHA-256** is shown above the bytes, with a **Copy** button. It
covers the buffer as it is now, edits included, and it's the same hash
`shasum -a 256` gives for a `.bin` saved from it. A `.hex` file won't match —
that one's text.

If they don't agree, you get the chip's bytes under the buffer with every
difference marked. Reseat the chip and go again before you trust either one.

![A failed verify, with the bytes that differ marked](images/verify-differences.png)

Want to know what you've got? Press **Inspect** —
[what it finds](inspect.md).

## Write a chip

1. **Open…** the file. burnwright says if its size doesn't match the chip.
2. **Write**, and confirm. burnwright saves what's on the chip first. Then
   minipro erases it if it needs to, writes, and reads it back to check.

![The question before a write: Write to W25Q32BV@SOIC8? Don't write, or write](images/write-confirm.png)

**Don't write** has the focus, so a stray Enter does nothing. Wait for **Wrote**
before you touch the chip.

To clear a chip without writing one, it's **Erase**, then **Blank check** to
prove it. **Check chip** reads the ID and changes nothing — handy for "is it
seated?"

**If something doesn't add up, burnwright stops.** A chip ID that isn't the
part you picked, or a file that's the wrong size, halts the operation before
it starts. You can carry on anyway. It's rarely the right call: the wrong
settings can damage a chip.

What it can't do yet: EEPROM data memory and fuses. It's main (code) memory
only, which matters most on microcontrollers.

### The backup

Every write and erase starts with one. If it fails, the chip isn't touched.

- **A read you've just done counts**, so the chip isn't read twice — as long as
  it's the same chip and there's been no detect, **Auto**, write or erase since.
  burnwright can't tell two chips of the same part apart: swap one for another
  and you need to read the new one yourself.
- **A blank chip leaves no file.** There's nothing on it to lose.
- **Write without a backup** is there for parts that can't be read back. It's
  asked for each time, never remembered.
- **It's main memory only.** EEPROM data memory and fuses aren't in it, and the
  question says so when the chip has data memory.

**Backups…** in the Buffer panel opens the folder, and a backup opens like any
other file. Save asks where to, so you can't write over one by accident.
[Where the folder is](ec-backup.md#where-the-backup-goes), and what the file
names mean. burnwright never deletes them — clearing them out is up to you.

## The hex editor

Type over bytes in the hex or the ASCII column. Nothing reaches the chip until
you write.

- **Go to** an offset.
- **Find** in hex or ASCII, then **Replace** or **Replace all**.
- **Fill selection with** a byte. `FF` is what erased flash reads.
- **Undo** and **Redo**: Ctrl+Z and Ctrl+Shift+Z, ⌘ on a Mac.
- **Revert** puts every edited byte back.

## SPI speed

On a T48, a 25-series SPI flash gets an **SPI speed** choice. It's remembered.

| Speed | 16 MiB read, W25Q128JV in a socket adapter |
|---|---|
| 3 MHz | 38.8 s |
| **7.5 MHz**, the default | 20.9 s |
| 15 MHz | 11.9 s |
| 30 MHz | 7.3 s |

All four came back identical. That's a chip in a socket, though — on a clip or
long wires, go slower. Writes at 15 and 30 MHz haven't been tried.

## More than one programmer

With two plugged in, **Use the** in the Programmer panel picks between them, and
burnwright remembers. The chip you picked comes along if the other programmer
knows it. The erase and write questions name the programmer too.

<img src="images/picker.png" width="330" alt="The Programmer panel with two plugged in, and a menu to pick the T48 or the T76">

**It never falls back to the other one.** Unplug the one you picked and you get
an error, not an erase on the wrong chip. Two programmers of the same model
haven't been tried. Needs burnwright 0.28.0 or later.

## Picking up after a restart

Close burnwright, or let an upgrade relaunch it, and it comes back where you
left off — mostly. The chip you had selected is selected again at the next
detect, on the same programmer, as long as minipro still knows it. Only the
selection comes back: nothing is read from the chip, and nothing is done to it.

The buffer comes back as its file. burnwright remembers the path of the last
file you opened or saved, plus a fingerprint of its bytes, and reopens it at
startup only if it's still there and unchanged. A file that changed since is
left alone — those aren't the bytes you last saw — and the log says why. Edits
you never saved don't come back either: the file reopens as it was last saved,
and the log says the edits are gone. Same for a chip read you never saved.
Save what you want to keep. Needs burnwright 0.27.0 or later.

## Appearance and text size

burnwright has a light and a dark look. **Appearance**, at the bottom of the
side column, follows the system or holds one of them. On a Mac it's also under
View → Appearance in the menu bar.

**Text size**, beside it, draws the whole window bigger: 100%, 125%, 150%,
175% or 200%. Text, buttons, the hex view and the gaps between them all grow
together, so a window captured into a 1080p stream stays readable. Ctrl (⌘ on
a Mac) with + or =, - and 0 steps it up, down and back to 100%, like a
browser. It's remembered between runs. Needs burnwright 0.26.0 or later.

For a window on a 1080p stream, **125%** is a good start. Go higher only in a
window bigger than about 1470×1080 — in one that size, 150% and up drops the
layout to one column, and the action buttons, buffer and log fall out of view.

You can also write your own: a theme is a small JSON file of colours in a
`themes` folder in burnwright's config directory, and it shows up in the same
list. Colours only — a theme can't touch the layout. The format, every colour
you can set and a starter file are in [themes.md](themes.md).

In a short window burnwright packs itself tighter: less space around things,
and the explanations under controls move to their tooltips. Point at a control
to read its one. Make the window taller and they come back.

![The compact layout: every panel on screen in a 1468×1080 window at 125% text](images/stream.png)

Panels move, too: drag one by the dots beside its title, or focus the dots and
use the arrow keys. The log has a handle on its top edge.
