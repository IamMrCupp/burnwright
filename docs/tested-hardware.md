# Tested hardware

What burnwright has done to real chips on real programmers, and who checked.
Every row links to a
[hardware test report](https://github.com/IamMrCupp/burnwright/issues/new?template=hardware-test.yml),
or to the pull request it was tested for. How to run a test is in
[testing-on-hardware.md](testing-on-hardware.md).

Not being listed doesn't mean it doesn't work. minipro supports thousands of
chips. This is only the set someone has confirmed through burnwright.

## Programmers

"Works" means burnwright found the programmer and finished at least one chip
operation that checked out. A dash means nobody's reported either way.

| Programmer | macOS | Linux | Windows |
|---|---|---|---|
| TL866A / TL866CS | - | - | - |
| TL866II+ | - | - | - |
| T48 | Works | Works | - |
| T56 | - | - | - |
| T76 | Works | Works | - |

## Chips

"Read" means the file matched a read by another tool. "Write" means another
tool read back what burnwright wrote. A dash means it wasn't tried.

| Chip | Programmer | OS | burnwright | Read | Write | Report | Tested by |
|---|---|---|---|---|---|---|---|
| W25Q128JV@SOIC8 | T48, firmware 00.1.35 | Ubuntu 26.04 | 0.27.0 | Yes | Yes | [#224](https://github.com/IamMrCupp/burnwright/pull/224) | @IamMrCupp |
| W25Q128JV@SOIC8 | T76, firmware 00.1.17 | Ubuntu 26.04 | Test build before 0.28.0 | Yes | Yes | [#226](https://github.com/IamMrCupp/burnwright/pull/226) | @IamMrCupp |
| W25Q128JV@SOIC8 | T76, firmware 00.1.17 | Ubuntu 26.04 | 0.37.0 | Yes | Yes | [#267](https://github.com/IamMrCupp/burnwright/pull/267) | @IamMrCupp |
| W25Q128JV@SOIC8 | T48, firmware 00.1.35 | Ubuntu 26.04 | 0.37.1 | Yes | Yes | [#272](https://github.com/IamMrCupp/burnwright/pull/272) | @IamMrCupp |
| 24LC256 | T48, firmware 00.1.35 | macOS 27.2.1 | 0.38.0 | Yes | Yes | [#277](https://github.com/IamMrCupp/burnwright/pull/277) | @IamMrCupp |
| AT28C64B | T48, firmware 00.1.35 | macOS 27.2.1 | 0.38.0 | Yes | Yes | [#277](https://github.com/IamMrCupp/burnwright/pull/277) | @IamMrCupp |
| ATMEGA328P@DIP28 | T48, firmware 00.1.35 | macOS 27.2.1 | 0.38.1 | Yes | Yes | [#277](https://github.com/IamMrCupp/burnwright/pull/277) | @IamMrCupp |
| PIC16F628A@DIP18 | T48, firmware 00.1.35 | macOS 27.2.1 | 0.38.2 | Yes | Yes | [#285](https://github.com/IamMrCupp/burnwright/pull/285) | @IamMrCupp |
| AT28C64B | T76, firmware 00.1.17 | macOS 27.2.1 | 0.38.3 | Yes | Yes | [#294](https://github.com/IamMrCupp/burnwright/pull/294) | @IamMrCupp |
| ATMEGA328P@DIP28 | T76, firmware 00.1.17 | macOS 27.2.1 | 0.38.3 | Yes | - | [#294](https://github.com/IamMrCupp/burnwright/pull/294) | @IamMrCupp |

Everything was written from burnwright's own window. The W25Q128JV rows are all
one chip in a SOIC-8 adapter; the rest are DIP parts, straight in the socket. A
few things to know about them:

- **The 0.37 rows are a backup and restore.** burnwright read the chip, saved it
  as the backup, wrote a changed image, then wrote the backup back. Both times
  the chip ended up byte-identical to a copy taken before the test.
- **The other tool was minipro on the command line**, not Xgpro. So they prove
  burnwright's part, and nobody's checked minipro's against Xgpro yet.
- **The T48's two W25Q128JV rows ran at different speeds.** 0.27.0 wrote at
  3 MHz, and 0.37.1 at the 7.5 MHz it's defaulted to since 0.28.0.
- **The 24LC256 and AT28C64B were new, blank chips.** Each took an image of
  scrambled data that filled it, and minipro read the same bytes back.
- **The ATmega328P found a bug.** On 0.38.0 an erase left two of its fuses
  changed: hfuse went from `D9` to `DF`, and efuse from `FF` to `F9`
  ([#274](https://github.com/IamMrCupp/burnwright/issues/274)). The erase still
  does that, but 0.38.1 puts them back. minipro read `62`, `D9` and `FF` after an
  erase, and again after a program write.
- **Its EEPROM, fuses and lock bits were checked too**, the EEPROM on 0.38.0.
  Locked with `FC`, it read back as all `FF`. An erase unlocked it, and it took
  the program again. That found two more bugs: 0.38.1 and earlier say a locked
  chip was backed up when it wasn't
  ([#278](https://github.com/IamMrCupp/burnwright/issues/278)), and call an
  erased ATmega328P not blank
  ([#279](https://github.com/IamMrCupp/burnwright/issues/279)). 0.38.2 fixes
  both, checked on the same chip: it won't erase a locked one until you say to go
  without a backup, and the blank check passes after the erase.
- **The PIC16F628A's EEPROM and configuration word were checked too.** An EEPROM
  write left the program alone. An erase put the configuration word back to
  `3FFF`, and the backup had the one from before. With code protection on
  (`1EFF`) it read back as all `00`, and an erase turned that off again. 0.38.2
  and earlier save those zeros and call it a backup
  ([#286](https://github.com/IamMrCupp/burnwright/issues/286)). 0.38.3 doesn't,
  checked on the same chip: Read says it's locked, and it won't erase it until
  you say to go without a backup.

Your chip could be the next row.

### What didn't work

Both of these were minipro on the command line, on a T76 with firmware 00.1.17.
Both chips read back right on a T48 afterwards, so it isn't the chips.

- **A 24LC256 reads as blank.** Every byte comes back `FF`, and minipro says the
  read worked ([#293](https://github.com/IamMrCupp/burnwright/issues/293)). Don't trust a T76 with a 24-series EEPROM yet.
- **A PIC16F628A doesn't answer.** Its chip ID reads `0x0000`, and minipro stops
  there.

### Logic chips

There's nothing on these to read back, so the check is that a good chip passes
and an empty socket doesn't.

| Chip | Tested as | Programmer | OS | burnwright | Good chip | Empty socket | Report | Tested by |
|---|---|---|---|---|---|---|---|---|
| SN74HC00N | 7400 | T48, firmware 00.1.35 | macOS 27.2.1 | 0.38.0 | Passed | Failed, every output | [#277](https://github.com/IamMrCupp/burnwright/pull/277) | @IamMrCupp |
| SN74HC125N | 74125 | T48, firmware 00.1.35 | macOS 27.2.1 | 0.38.3 | Passed | Failed, every output, in 2 of 8 steps | [#291](https://github.com/IamMrCupp/burnwright/pull/291) | @IamMrCupp |
| SN74HC00N | 7400 | T76, firmware 00.1.17 | macOS 27.2.1 | 0.38.3 | Passed | Failed, every output (minipro only) | [#294](https://github.com/IamMrCupp/burnwright/pull/294) | @IamMrCupp |
| SN74HC125N | 74125 | T76, firmware 00.1.17 | macOS 27.2.1 | 0.38.3 | Passed | - | [#294](https://github.com/IamMrCupp/burnwright/pull/294) | @IamMrCupp |

minipro's own test passed both chips, and failed the empty socket the same way
when it was asked about a 74125. That one's other six steps check outputs that
should be off, and an empty pin looks the same as one of those. An output that's
on when it shouldn't be does get caught: the 74HC00 has the same pinout and never
switches off, and tested as a 74125 it fails all six. Nobody's put a chip with a
known fault through it yet.

## Adding a row

File the report. Once it's been read, the row goes in with a link to the
issue and your name, unless you asked to be left out. A report that found a
bug gets its row when the fix ships, against the version that fixed it.
