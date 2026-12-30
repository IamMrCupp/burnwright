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
| T48 | - | Works | - |
| T56 | - | - | - |
| T76 | - | Works | - |

## Chips

"Read" means the file matched a read by another tool. "Write" means another
tool read back what burnwright wrote. A dash means it wasn't tried.

| Chip | Programmer | OS | burnwright | Read | Write | Report | Tested by |
|---|---|---|---|---|---|---|---|
| W25Q128JV@SOIC8 | T48, firmware 00.1.35 | Ubuntu 26.04 | 0.27.0 | Yes | Yes | [#224](https://github.com/IamMrCupp/burnwright/pull/224) | @IamMrCupp |
| W25Q128JV@SOIC8 | T76, firmware 00.1.17 | Ubuntu 26.04 | Test build before 0.28.0 | Yes | Yes | [#226](https://github.com/IamMrCupp/burnwright/pull/226) | @IamMrCupp |
| W25Q128JV@SOIC8 | T76, firmware 00.1.17 | Ubuntu 26.04 | 0.37.0 | Yes | Yes | [#267](https://github.com/IamMrCupp/burnwright/pull/267) | @IamMrCupp |
| W25Q128JV@SOIC8 | T48, firmware 00.1.35 | Ubuntu 26.04 | 0.37.1 | Yes | Yes | [#PRNUM](https://github.com/IamMrCupp/burnwright/pull/PRNUM) | @IamMrCupp |

All four used the same chip in a SOIC-8 adapter, and all were erased and
written from burnwright's own window. A few things to know about them:

- **The 0.37 rows are a backup and restore.** burnwright read the chip, saved it
  as the backup, wrote a changed image, then wrote the backup back. Both times
  the chip ended up byte-identical to a copy taken before the test.
- **The other tool was minipro on the command line**, not Xgpro. So they prove
  burnwright's part, and nobody's checked minipro's against Xgpro yet.
- **The T48's two rows ran at different speeds.** 0.27.0 wrote at 3 MHz, and
  0.37.1 at the 7.5 MHz it's defaulted to since 0.28.0.

On macOS, a T48 and a T76 have been found and identified, but only with an
empty socket. Your chip could be the next row.

## Adding a row

File the report. Once it's been read, the row goes in with a link to the
issue and your name, unless you asked to be left out. A report that found a
bug gets its row when the fix ships, against the version that fixed it.
