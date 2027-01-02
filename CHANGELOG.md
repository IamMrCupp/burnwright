# Changelog

## [0.38.4](https://github.com/IamMrCupp/burnwright/compare/v0.38.3...v0.38.4) (2027-01-02)


### Bug Fixes

* **device:** don't trust a 24-series EEPROM read as blank on a T76 ([16254c3](https://github.com/IamMrCupp/burnwright/commit/16254c31e2b8aabd62e558194e703c6fa46a8c2e))

## [0.38.3](https://github.com/IamMrCupp/burnwright/compare/v0.38.2...v0.38.3) (2027-01-01)


### Bug Fixes

* **device:** don't call a code-protected PIC backed up ([f6b4457](https://github.com/IamMrCupp/burnwright/commit/f6b4457cf03329ccea3df159a57499e5198eb1c2))

## [0.38.2](https://github.com/IamMrCupp/burnwright/compare/v0.38.1...v0.38.2) (2027-01-01)


### Bug Fixes

* **device:** don't call a locked chip backed up, or an erased one not blank ([c3a99c5](https://github.com/IamMrCupp/burnwright/commit/c3a99c515fe8844dda5171710a7c308ac570b4e7))

## [0.38.1](https://github.com/IamMrCupp/burnwright/compare/v0.38.0...v0.38.1) (2027-01-01)


### Bug Fixes

* **device:** put an AVR's fuses back when an erase changes them ([07afd9b](https://github.com/IamMrCupp/burnwright/commit/07afd9bd68894dbbbe1d88772b2176bbaad3fea1))

## [0.38.0](https://github.com/IamMrCupp/burnwright/compare/v0.37.1...v0.38.0) (2026-12-30)


### Features

* **ui:** show what happened when the window can't be drawn, and a way back ([#266](https://github.com/IamMrCupp/burnwright/issues/266)) ([69091dd](https://github.com/IamMrCupp/burnwright/commit/69091dd466a0235d847cf903f0d974490b8d5bdc))

## [0.37.1](https://github.com/IamMrCupp/burnwright/compare/v0.37.0...v0.37.1) (2026-12-30)


### Bug Fixes

* **buffer:** don't blank the window when the difference being viewed goes away ([#265](https://github.com/IamMrCupp/burnwright/issues/265)) ([230b644](https://github.com/IamMrCupp/burnwright/commit/230b6444f0256cc4cf16c24b27f0f9a51cff6486))

## [0.37.0](https://github.com/IamMrCupp/burnwright/compare/v0.36.0...v0.37.0) (2026-12-30)


### Features

* **buffer:** compare the buffer with a second file ([#248](https://github.com/IamMrCupp/burnwright/issues/248)) ([1772cdf](https://github.com/IamMrCupp/burnwright/commit/1772cdfea5e500c922b59b15e5aada08d07f4c5a))

## [0.36.0](https://github.com/IamMrCupp/burnwright/compare/v0.35.0...v0.36.0) (2026-12-30)


### Features

* **device:** test logic chips, with a grid of the pins that got it wrong ([#247](https://github.com/IamMrCupp/burnwright/issues/247)) ([dc8acf5](https://github.com/IamMrCupp/burnwright/commit/dc8acf56fcfec7bef48dae0b47637a85440d31bc))

## [0.35.0](https://github.com/IamMrCupp/burnwright/compare/v0.34.0...v0.35.0) (2026-12-30)


### Features

* **device:** read and write fuses, with lock bits apart ([#244](https://github.com/IamMrCupp/burnwright/issues/244)) ([a45938a](https://github.com/IamMrCupp/burnwright/commit/a45938abedd9c7fb9e29e99ff1af3e522aa41db5))

## [0.34.0](https://github.com/IamMrCupp/burnwright/compare/v0.33.0...v0.34.0) (2026-12-30)


### Features

* **device:** read, write and verify a microcontroller's EEPROM, and back it up ([#244](https://github.com/IamMrCupp/burnwright/issues/244)) ([7c6ab80](https://github.com/IamMrCupp/burnwright/commit/7c6ab801ecc578e522287564d24fea1ec0858380))

## [0.33.0](https://github.com/IamMrCupp/burnwright/compare/v0.32.0...v0.33.0) (2026-12-30)


### Features

* **device:** choose an algorithm file for a T56, apart from the T76's ([#246](https://github.com/IamMrCupp/burnwright/issues/246)) ([8cee52c](https://github.com/IamMrCupp/burnwright/commit/8cee52c3a0bcfda2fa5aa13311929de07154d2c4))

## [0.32.0](https://github.com/IamMrCupp/burnwright/compare/v0.31.0...v0.32.0) (2026-12-30)


### Features

* **bench:** back up a chip before every write and erase ([#245](https://github.com/IamMrCupp/burnwright/issues/245)) ([906b750](https://github.com/IamMrCupp/burnwright/commit/906b750aab3b6417fd12d481b583022069f329f6))

## [0.31.0](https://github.com/IamMrCupp/burnwright/compare/v0.30.0...v0.31.0) (2026-12-29)


### Features

* **buffer:** show the buffer's SHA-256 with a copy button ([#243](https://github.com/IamMrCupp/burnwright/issues/243)) ([01bd4af](https://github.com/IamMrCupp/burnwright/commit/01bd4af86df39395125e6466e5bc3b82aad0baab))

## [0.30.0](https://github.com/IamMrCupp/burnwright/compare/v0.29.0...v0.30.0) (2026-12-29)


### Features

* **ui:** fit the whole app in a short window, like one on a 1080p stream ([#239](https://github.com/IamMrCupp/burnwright/issues/239)) ([3bd01ce](https://github.com/IamMrCupp/burnwright/commit/3bd01ce681fb09f01655da2f0b32f3082f6d5b20))


### Bug Fixes

* **device:** remember a picked chip on the programmer it's carried over to ([#237](https://github.com/IamMrCupp/burnwright/issues/237)) ([f076838](https://github.com/IamMrCupp/burnwright/commit/f076838fd1e76e77af92f616ee49c282aa03092b))

## [0.29.0](https://github.com/IamMrCupp/burnwright/compare/v0.28.0...v0.29.0) (2026-12-29)


### Features

* **stream:** show file names, hide folders and the programmer's serial ([#232](https://github.com/IamMrCupp/burnwright/issues/232)) ([ea551c7](https://github.com/IamMrCupp/burnwright/commit/ea551c70ab6dab86cdf072aa0454a68c8dfd1734))

## [0.28.0](https://github.com/IamMrCupp/burnwright/compare/v0.27.0...v0.28.0) (2026-12-28)


### Features

* **device:** pick which programmer to use when more than one is plugged in ([#225](https://github.com/IamMrCupp/burnwright/issues/225)) ([1591919](https://github.com/IamMrCupp/burnwright/commit/1591919ecef3f8ea476e29661faf88b75b217122))


### Bug Fixes

* **device:** clock SPI flash at 7.5 MHz on the T48 instead of 3, and let the speed be picked ([#223](https://github.com/IamMrCupp/burnwright/issues/223)) ([9feda4a](https://github.com/IamMrCupp/burnwright/commit/9feda4ab7ad5f423309a0d2466fb07fcded2c496))
* **device:** say where a chip goes in the T76's socket ([#227](https://github.com/IamMrCupp/burnwright/issues/227)) ([c6438b9](https://github.com/IamMrCupp/burnwright/commit/c6438b91dc1383f77b257f3023e385459eed1455))

## [0.27.0](https://github.com/IamMrCupp/burnwright/compare/v0.26.1...v0.27.0) (2026-12-21)


### Features

* **device:** select last run's chip again and reopen its buffer file after a restart ([7819d22](https://github.com/IamMrCupp/burnwright/commit/7819d221394e436fa7017608a476750da9eadff7))
* **device:** select last run's chip again and reopen its buffer file after a restart ([#219](https://github.com/IamMrCupp/burnwright/issues/219)) ([d7d52a9](https://github.com/IamMrCupp/burnwright/commit/d7d52a90ad8233a6c44407702cd561886f6c5af1))


### Bug Fixes

* **device:** let Auto, picks and edits win over the restore, and say when unsaved edits weren't kept ([cdec546](https://github.com/IamMrCupp/burnwright/commit/cdec5462992838c73588bbd9ec8c198eeeb0afa7))

## [0.26.1](https://github.com/IamMrCupp/burnwright/compare/v0.26.0...v0.26.1) (2026-12-21)


### Bug Fixes

* **layout:** pick one or two columns from the bench's width, not the window's ([98d8c64](https://github.com/IamMrCupp/burnwright/commit/98d8c64acaf7a24ecdf28d67a8d6a7dde399a2ab))
* **layout:** pick one or two columns from the bench's width, not the window's ([79ec248](https://github.com/IamMrCupp/burnwright/commit/79ec248aa2395887ec60c48491adcfd214e4d921))

## [0.26.0](https://github.com/IamMrCupp/burnwright/compare/v0.25.0...v0.26.0) (2026-12-20)


### Features

* **appearance:** add a Text size choice so the window reads on a stream ([562a5ad](https://github.com/IamMrCupp/burnwright/commit/562a5ad06ad8cc0cecb5d6a8e7388b0e11f2e784))
* **appearance:** add a Text size choice so the window reads on a stream ([e69c4a6](https://github.com/IamMrCupp/burnwright/commit/e69c4a6bfeb6c85c8ee6b3af9832fa03bff36030))
* **ui:** focus a panel's grip when it's pressed, and make it a Tab stop ([#207](https://github.com/IamMrCupp/burnwright/issues/207)) ([8bb1a60](https://github.com/IamMrCupp/burnwright/commit/8bb1a60fcf9fde98c90af1fbffe16de5f9408f2a))
* **ui:** let panels be moved up and down within their column ([#207](https://github.com/IamMrCupp/burnwright/issues/207)) ([56df3b4](https://github.com/IamMrCupp/burnwright/commit/56df3b40bc466b78a3af19b2bed6d40e453f1291))

## [0.25.0](https://github.com/IamMrCupp/burnwright/compare/v0.24.1...v0.25.0) (2026-12-19)


### Features

* **ui:** make the log resizable ([#204](https://github.com/IamMrCupp/burnwright/issues/204)) ([7e26850](https://github.com/IamMrCupp/burnwright/commit/7e26850d2838b930e122bb7b278c2f9a175d6b6e))

## [0.24.1](https://github.com/IamMrCupp/burnwright/compare/v0.24.0...v0.24.1) (2026-11-29)


### Bug Fixes

* **stream:** hide a path inside a known folder as one path, not [hidden][hidden] ([bacc66e](https://github.com/IamMrCupp/burnwright/commit/bacc66eac223bbc5388956d93df60adf487ea7a2))
* **ui:** scroll the log to its newest line before the paint, so WebKit draws it after hide paths changes ([935f3b4](https://github.com/IamMrCupp/burnwright/commit/935f3b4a717f7462ea655b683fe63a1f447d3acc))

## [0.24.0](https://github.com/IamMrCupp/burnwright/compare/v0.23.1...v0.24.0) (2026-11-28)


### Features

* **app:** add Auto to the Chip panel, which reads a 25-series SPI flash's ID and lists the parts that answer with it ([22b3395](https://github.com/IamMrCupp/burnwright/commit/22b33959c4fc2e80bfa0df32042eeb82bb370580))

## [0.23.1](https://github.com/IamMrCupp/burnwright/compare/v0.23.0...v0.23.1) (2026-11-28)


### Bug Fixes

* **hexview:** keep unsaved edits, undo history and the cursor when the bench is switched and switched back ([bc49d39](https://github.com/IamMrCupp/burnwright/commit/bc49d39c0c054b83e222e4d47caf39ed74adc718))

## [0.23.0](https://github.com/IamMrCupp/burnwright/compare/v0.22.0...v0.23.0) (2026-11-26)


### Features

* **app:** add a Licences button to the footer that opens the third-party notices the app was installed with ([42477bd](https://github.com/IamMrCupp/burnwright/commit/42477bd613712b67092fb929453201b120290f29))
* **app:** draw the buffer's entropy as a strip across the Inspect panel, and go to a block from it ([0790910](https://github.com/IamMrCupp/burnwright/commit/0790910441cae4c087d38480052d58df0c82e720))
* **app:** list the strings a scan found in the Inspect panel, with a filter, and cover them while paths are hidden ([1e544c5](https://github.com/IamMrCupp/burnwright/commit/1e544c579ab1bc3850b3a2255725581c47b9cd03))
* **app:** save something a scan found as a file of its own, from its row in the Inspect panel ([5706042](https://github.com/IamMrCupp/burnwright/commit/57060427345ce1e5776dff1b79d6410aafe457ed))
* **inspect:** find the strings in a dump, ASCII and UTF-16LE, and carry them in the report ([ce9749b](https://github.com/IamMrCupp/burnwright/commit/ce9749b6e341cee41712af523312dcbbc9f7dde2))
* **inspect:** measure a dump's entropy block by block and carry it in the report ([ac95418](https://github.com/IamMrCupp/burnwright/commit/ac95418c464b2afbed0b86aab46c2c53bfffe4be))
* **ui:** add Inspect to the buffer, which lists the formats a scan finds and puts the hex editor on the one you pick ([9570ce1](https://github.com/IamMrCupp/burnwright/commit/9570ce19e949fd43946f1d662e8ee9a19dc06469))

## [0.22.0](https://github.com/IamMrCupp/burnwright/compare/v0.21.0...v0.22.0) (2026-11-25)


### Features

* **stream:** show the card only while a programmer is connected ([329ce61](https://github.com/IamMrCupp/burnwright/commit/329ce6160076df140e196e03d61cf58bb3f360c9))


### Bug Fixes

* **release:** ship burnwright's licence and the third-party notices inside every installer, and fail a bundle without them ([5b77cdb](https://github.com/IamMrCupp/burnwright/commit/5b77cdb3245571221b4fa2d6b6203ad1c4fafc6a))

## [0.21.0](https://github.com/IamMrCupp/burnwright/compare/v0.20.0...v0.21.0) (2026-11-25)


### Features

* **inspect:** add a crate that scans a dump for known formats, with binwalk-ng behind burnwright's own report types ([444b783](https://github.com/IamMrCupp/burnwright/commit/444b7839ebb89680c4be4710c4226d5507f0348a))

## [0.20.0](https://github.com/IamMrCupp/burnwright/compare/v0.19.0...v0.20.0) (2026-11-25)


### Features

* **stream:** burnwright's logo beside its name in the card's credit ([d270298](https://github.com/IamMrCupp/burnwright/commit/d2702980ed303173f9e0abff58d92cbf7169631e))


### Bug Fixes

* **stream:** logo test compares every tag and the icon's viewBox, credit sits level with the first line ([9572ded](https://github.com/IamMrCupp/burnwright/commit/9572ded093ef8e646ea3bbb4b3e942df5927f930))

## [0.19.0](https://github.com/IamMrCupp/burnwright/compare/v0.18.0...v0.19.0) (2026-11-24)


### Features

* **icon:** burnwright's own app icon in place of the Tauri placeholder ([caff284](https://github.com/IamMrCupp/burnwright/commit/caff284dede0217ec7cb37abb331e74b8f92a030))


### Bug Fixes

* **icon:** macOS margin in the icns, PNG layers in the ico, fail before changing anything ([6acb0e4](https://github.com/IamMrCupp/burnwright/commit/6acb0e49878a49a8e9641e47a5d57e30e2e2c938))

## [0.18.0](https://github.com/IamMrCupp/burnwright/compare/v0.17.0...v0.18.0) (2026-11-22)


### Features

* **ui:** tell a missing CH341A from one that's plugged in and not permitted on the Laptop EC bench ([25eb40f](https://github.com/IamMrCupp/burnwright/commit/25eb40f760e3a09b8ee0f64b50211d4ff23e7268))

## [0.17.0](https://github.com/IamMrCupp/burnwright/compare/v0.16.0...v0.17.0) (2026-11-22)


### Features

* **stream:** a small burnwright credit in the card's corner ([#130](https://github.com/IamMrCupp/burnwright/issues/130)) ([8bdacc4](https://github.com/IamMrCupp/burnwright/commit/8bdacc4c697be9dc27b69044279176687dfe218e))

## [0.16.0](https://github.com/IamMrCupp/burnwright/compare/v0.15.1...v0.16.0) (2026-11-22)


### Features

* **macos:** put the Appearance choice and the theme commands in the View menu ([9095632](https://github.com/IamMrCupp/burnwright/commit/90956324ba8b9a84be16d86bc61b491203bf20fa))
* **ui:** save the look on screen as a theme file to start from ([0b3cf08](https://github.com/IamMrCupp/burnwright/commit/0b3cf083c89ebe8202be595812d059e5bd272e3e))

## [0.15.1](https://github.com/IamMrCupp/burnwright/compare/v0.15.0...v0.15.1) (2026-11-22)


### Bug Fixes

* **stream:** close open pages as soon as the server stops, and drop a request that takes too long to arrive ([88681d2](https://github.com/IamMrCupp/burnwright/commit/88681d22225202ced1f3cc8dd417bfd24b6e5ce8))
* **stream:** give the page the current status the moment it's turned on, and after a port change made mid-update ([64f1550](https://github.com/IamMrCupp/burnwright/commit/64f1550b6e562adc345f374d475eea51f1564cdb))
* **ui:** keep a port typed in the stream panel when the panel is closed ([cdaf602](https://github.com/IamMrCupp/burnwright/commit/cdaf6029ac319d5d81b1ab3b02daca986d30f7f5))
* **ui:** name a chosen theme that broke once, and drop the engine's label from a theme file's JSON error ([d14fb5f](https://github.com/IamMrCupp/burnwright/commit/d14fb5f62e40895728b84260b09c830c84c3b46c))

## [0.15.0](https://github.com/IamMrCupp/burnwright/compare/v0.14.0...v0.15.0) (2026-11-22)


### Features

* **stream:** add a switch that hides file paths in the window while it's being captured ([1c62cd8](https://github.com/IamMrCupp/burnwright/commit/1c62cd80b70c517ff3c38a06817d605d20afafd0))
* **stream:** serve a page for OBS that shows the programmer, the chip and an operation's progress ([c4cd1a8](https://github.com/IamMrCupp/burnwright/commit/c4cd1a82d437e4938227653229dd333d6a37f9c1))

## [0.14.0](https://github.com/IamMrCupp/burnwright/compare/v0.13.0...v0.14.0) (2026-11-22)


### Features

* **deb:** install a udev rule so a non-root user can open a CH341A ([e51a101](https://github.com/IamMrCupp/burnwright/commit/e51a1010c6335bd496f9557ef5fb3786f28f8ff8))
* **ui:** add an Appearance choice (System, Light, Dark) and put every colour on one set of properties ([bfa4b89](https://github.com/IamMrCupp/burnwright/commit/bfa4b8991d235f7221afd5458f3711ad70358866))
* **ui:** load custom themes from a themes folder in the config directory ([6d9c28a](https://github.com/IamMrCupp/burnwright/commit/6d9c28a74bcfc72133df65c62b31ef79871e0ea4))

## [0.13.0](https://github.com/IamMrCupp/burnwright/compare/v0.12.3...v0.13.0) (2026-11-21)


### Features

* **app:** add session commands that identify a KB9012 over a CH341A and back it up ([38147f0](https://github.com/IamMrCupp/burnwright/commit/38147f0b9c6f71cf54476eba86458cf9185510af))
* **engine:** add a flashrom backend that reads an ENE KB9012 over EDI through a CH341A ([10309e7](https://github.com/IamMrCupp/burnwright/commit/10309e7bed37d6eaa16232ce5216b54dacaed821))
* **ui:** add a Laptop EC bench that backs up a KB9012 through flashrom and a CH341A ([2fac79a](https://github.com/IamMrCupp/burnwright/commit/2fac79a61ea30807550bf41d01d4b7ba15e8738f))

## [0.12.3](https://github.com/IamMrCupp/burnwright/compare/v0.12.2...v0.12.3) (2026-11-21)


### Bug Fixes

* **minipro:** keep the macOS sidecar from calling functions newer than its deployment target ([07b410e](https://github.com/IamMrCupp/burnwright/commit/07b410e89d3e7ff5278a83c22b5780e33f2034bc))

## [0.12.2](https://github.com/IamMrCupp/burnwright/compare/v0.12.1...v0.12.2) (2026-11-18)


### Bug Fixes

* **ui:** hold operations and the other file panels while the T76 algorithm file is being chosen ([d762bde](https://github.com/IamMrCupp/burnwright/commit/d762bde0ef5d49b5cad8dee11429fdca7506fff6))
* **ui:** say so when the remembered T76 algorithm file can't be applied, and try again at the next detect ([49d418e](https://github.com/IamMrCupp/burnwright/commit/49d418efebd7285e40de652ede8f2e841b5e0c86))

## [0.12.1](https://github.com/IamMrCupp/burnwright/compare/v0.12.0...v0.12.1) (2026-11-17)


### Bug Fixes

* **ui:** say a T76 algorithm-file failure comes before any read or write, not before the chip is touched ([294914c](https://github.com/IamMrCupp/burnwright/commit/294914cb570fd612b5c25fcb625cdfd5b2bed3e9))

## [0.12.0](https://github.com/IamMrCupp/burnwright/compare/v0.11.0...v0.12.0) (2026-11-17)


### Features

* **engine:** add a Backend trait and a Bench layer that requires a backup before any write ([c7835d2](https://github.com/IamMrCupp/burnwright/commit/c7835d208e3a30e084eb92b009b4926a88d59394))

## [0.11.0](https://github.com/IamMrCupp/burnwright/compare/v0.10.2...v0.11.0) (2026-11-17)


### Features

* **engine:** report a T76 operation that fails for want of algorithm.xml as its own error, and pass the user's file to minipro ([f558af5](https://github.com/IamMrCupp/burnwright/commit/f558af5787afb5821da68ae5eef9599fd2a88202))
* **ui:** explain a T76 with no algorithm file and let the user choose their own ([f558af5](https://github.com/IamMrCupp/burnwright/commit/f558af5787afb5821da68ae5eef9599fd2a88202))

## [0.10.2](https://github.com/IamMrCupp/burnwright/compare/v0.10.1...v0.10.2) (2026-11-17)


### Bug Fixes

* **app:** don't close the window over a running write or an unsaved buffer without asking ([51ac398](https://github.com/IamMrCupp/burnwright/commit/51ac398b4ed6781fcdf276217a5b3d0c15be97a5))
* **engine:** never hand minipro Intel HEX or S-record text, which it decodes instead of writing ([b1e8a8b](https://github.com/IamMrCupp/burnwright/commit/b1e8a8bec40ef09355e85c09a73058ec0cd9b006))
* **ui:** ask before replacing a chip read that was never saved to a file ([f9c7f7c](https://github.com/IamMrCupp/burnwright/commit/f9c7f7c33216dd0f78fe1810b506d57fcc66c487))
* **ui:** compare firmware versions by the part that is the firmware, so newer doesn't read as older ([b8fa0c1](https://github.com/IamMrCupp/burnwright/commit/b8fa0c1e60910d7877d5b868552745d91c70b4c1))
* **ui:** say an all-ones or all-zeros chip ID usually means no chip in the socket ([1edb597](https://github.com/IamMrCupp/burnwright/commit/1edb597f807752ebe9a173b2cc484b5629bc1cbf))

## [0.10.1](https://github.com/IamMrCupp/burnwright/compare/v0.10.0...v0.10.1) (2026-11-17)


### Bug Fixes

* **release:** retry stapler when Apple's ticket lookup drops its connection ([c38d2ad](https://github.com/IamMrCupp/burnwright/commit/c38d2add95c67ba263842d6a3008fc2828837b5d))

## [0.10.0](https://github.com/IamMrCupp/burnwright/compare/v0.9.0...v0.10.0) (2026-11-17)


### Features

* **app:** add the system file dialogs for opening and saving images ([a29fbcf](https://github.com/IamMrCupp/burnwright/commit/a29fbcf48ff43d7dd50a34c0b27fbd815972924d))
* **app:** pass minipro's check overrides and new error kinds through the engine wrapper ([3b39bb3](https://github.com/IamMrCupp/burnwright/commit/3b39bb31224eedf9db338567b5af0af138b4bf35))
* **engine:** report chip ID and image size mismatches as their own errors, with overrides and the command line for a log ([35fb3de](https://github.com/IamMrCupp/burnwright/commit/35fb3dedfa3a17a84852d90c15716ad4e7d69bb7))
* **ui:** add the buffer panel with open, save and the size check ([e4b9c80](https://github.com/IamMrCupp/burnwright/commit/e4b9c80f69ca88bc719f0850b2fbf3332ba5eb89))
* **ui:** add the device screen's state, controller and a fake engine to test it against ([fa0dd2a](https://github.com/IamMrCupp/burnwright/commit/fa0dd2a9c11e8f4bc6b409580b40f6b7bdc8e1c9))
* **ui:** add the log pane ([a1a0e0d](https://github.com/IamMrCupp/burnwright/commit/a1a0e0db201505d1588fb39625fa7f30fb1d9145))
* **ui:** add the operations panel with progress, cancel and confirmations ([1c95b3a](https://github.com/IamMrCupp/burnwright/commit/1c95b3a68f0a6275122446e3bf6141faff74fbd6))
* **ui:** add the programmer bar and the chip picker ([901d97e](https://github.com/IamMrCupp/burnwright/commit/901d97e65b2d102197d7a7a8db572c06e33ca848))
* **ui:** replace the demo page with the device screen ([6ff11e2](https://github.com/IamMrCupp/burnwright/commit/6ff11e238ec31240dbd2d3d9b0cde4c8236f4f53))


### Bug Fixes

* **ui:** keep file loads and saves from landing under an operation or its confirmation ([8790f7d](https://github.com/IamMrCupp/burnwright/commit/8790f7d243e9dd763bfb6cbb6a5f097b664e1670))
* **ui:** keep long chip names on one line in the picker and punctuate the log's outcome line ([53e1f5c](https://github.com/IamMrCupp/burnwright/commit/53e1f5cc014b50b2e581c5c240db922040df0c03))

## [0.9.0](https://github.com/IamMrCupp/burnwright/compare/v0.8.1...v0.9.0) (2026-11-17)


### Features

* **app:** report the T76 build's version with its commit ([c00d24f](https://github.com/IamMrCupp/burnwright/commit/c00d24f319cddd991253847c6c981732ca2bee57))
* **app:** send T76 chip queries to the T76 build ([c00d24f](https://github.com/IamMrCupp/burnwright/commit/c00d24f319cddd991253847c6c981732ca2bee57))
* **engine:** read the T76 build's chip lists and chip info ([c00d24f](https://github.com/IamMrCupp/burnwright/commit/c00d24f319cddd991253847c6c981732ca2bee57))
* **engine:** route the T76 to its own minipro build ([c00d24f](https://github.com/IamMrCupp/burnwright/commit/c00d24f319cddd991253847c6c981732ca2bee57))

## [0.8.1](https://github.com/IamMrCupp/burnwright/compare/v0.8.0...v0.8.1) (2026-11-17)


### Bug Fixes

* **engine:** give no image size for chips with a zero code memory ([9f59a68](https://github.com/IamMrCupp/burnwright/commit/9f59a688dc5fd933bf17f5ade6abd5667c54c69e))
* **engine:** report a chip entry minipro can't parse as its own error, not an unknown chip ([1b360a8](https://github.com/IamMrCupp/burnwright/commit/1b360a85e607b5b4462d4f980acbbaf3b75504d1))

## [0.8.0](https://github.com/IamMrCupp/burnwright/compare/v0.7.0...v0.8.0) (2026-11-12)


### Features

* **app:** add list_chips, search_chips and chip_info commands ([8d09c94](https://github.com/IamMrCupp/burnwright/commit/8d09c9493be03a019317145a5802cc9f20d084dd))
* **engine:** list chips with -l, through a pass-through pager on Windows ([7069d7f](https://github.com/IamMrCupp/burnwright/commit/7069d7fcd2d2c839fc6e6d9f4d73ad62543e9629))
* **engine:** list, search and describe the chips minipro knows ([03675f0](https://github.com/IamMrCupp/burnwright/commit/03675f08a52273038712e60a8ffdabfd119409f9))
* **ui:** add chip list, search and info to the engine bindings ([cd23271](https://github.com/IamMrCupp/burnwright/commit/cd23271381a702e0d8d55e90ee994be999dcd2a8))

## [0.7.0](https://github.com/IamMrCupp/burnwright/compare/v0.6.0...v0.7.0) (2026-11-10)


### Features

* **engine:** diagnose a T76 stuck on a USB 3 link on macOS ([2680c57](https://github.com/IamMrCupp/burnwright/commit/2680c575bc496b5f90ec9451227c54c7464860ca))
* **engine:** report minipro's firmware and support warnings from detect ([3c2eb0c](https://github.com/IamMrCupp/burnwright/commit/3c2eb0c9b98d0128a5b7537c1d5e3bce563a6195))
* **ui:** show firmware warnings after detect and the T76 USB 2.0 fix ([f5e70b1](https://github.com/IamMrCupp/burnwright/commit/f5e70b1825381fab918403b56cbf6defc6248d84))

## [0.6.0](https://github.com/IamMrCupp/burnwright/compare/v0.5.0...v0.6.0) (2026-11-10)


### Features

* **app:** add diagnose_programmer command ([bce4828](https://github.com/IamMrCupp/burnwright/commit/bce48289db0d7f435a4598bd8ee33e46b6317a81))
* **deb:** install udev rules so a non-root user can open the programmer ([62ae7be](https://github.com/IamMrCupp/burnwright/commit/62ae7be7df1437a1671def55c29a0dd14d0ec31d))
* **engine:** diagnose why no programmer was found ([1f091bd](https://github.com/IamMrCupp/burnwright/commit/1f091bdb433220bab644cd537f080a23154fb801))
* **ui:** explain why no programmer was found ([cde70d7](https://github.com/IamMrCupp/burnwright/commit/cde70d77a5eec7a25598ac6ff357fe15b1347baa))


## [0.5.0](https://github.com/IamMrCupp/burnwright/compare/v0.4.0...v0.5.0) (2026-11-10)


### Features

* **engine:** drive the minipro CLI for detect, read, write, verify, blank check and erase ([e1d8d12](https://github.com/IamMrCupp/burnwright/commit/e1d8d12d658b5fe6944eb46fb7562b6bf929ba4c))
* **engine:** run the bundled minipro sidecar with its own chip databases ([2743ab3](https://github.com/IamMrCupp/burnwright/commit/2743ab3caf65343370ec7f197c3aaa4607d0f825))
* **hexview:** in-app hex editor with undo/redo, find/replace and selection ([401b796](https://github.com/IamMrCupp/burnwright/commit/401b7965ba905a4d3f2ef764b9c17ce351ee1ff2))
* **release:** ship minipro, its databases and licences inside every installer ([a62eace](https://github.com/IamMrCupp/burnwright/commit/a62eace5bab980fd05b7eb7a3080398e5ebb08b4))


### Bug Fixes

* **ui:** drop the stale note that engine commands are stubbed ([75e6d2b](https://github.com/IamMrCupp/burnwright/commit/75e6d2b8b7844b214d654cc80a943d7b753da560))

## [0.4.0](https://github.com/IamMrCupp/burnwright/compare/v0.3.0...v0.4.0) (2026-11-10)


### Features

* **app:** show a read-vs-file diff of generated sample buffers ([8edead9](https://github.com/IamMrCupp/burnwright/commit/8edead9456e1c434b0ff50c213f938da9d0cb353))
* **hexview:** add a diff view with highlighting and difference navigation ([8edead9](https://github.com/IamMrCupp/burnwright/commit/8edead9456e1c434b0ff50c213f938da9d0cb353))
* **hexview:** add a range-based byte buffer diff with fixture tests ([8edead9](https://github.com/IamMrCupp/burnwright/commit/8edead9456e1c434b0ff50c213f938da9d0cb353))
* **release:** attach unsigned installers and SHA256SUMS to each GitHub release ([649275a](https://github.com/IamMrCupp/burnwright/commit/649275aed571323a67e1593267e902f649b5203d))

## [0.3.0](https://github.com/IamMrCupp/burnwright/compare/v0.2.0...v0.3.0) (2026-11-09)


### Features

* **app:** show a generated sample buffer in the hex viewer ([3a556dc](https://github.com/IamMrCupp/burnwright/commit/3a556dc4fd8924e5a087710dc3b736a880c18dad))
* **engine:** load and save raw bin and Intel HEX images ([b8b9e96](https://github.com/IamMrCupp/burnwright/commit/b8b9e968a36a00e94b0e85cf5e1c70d18d9616b6))
* **engine:** spawn minipro and parse its stderr progress with cancellation ([6a41651](https://github.com/IamMrCupp/burnwright/commit/6a4165146e1d0c6f965d52731eed921b6f188ba9))
* **hexview:** add a virtualised hex viewer component with Vitest tests ([62a7a17](https://github.com/IamMrCupp/burnwright/commit/62a7a17114ed4e40a7d9c3bcd62f279319d34b68))


## [0.2.0](https://github.com/IamMrCupp/burnwright/compare/v0.1.0...v0.2.0) (2026-11-09)


### Features

* **app:** show burnwright and minipro versions in the UI ([4798cba](https://github.com/IamMrCupp/burnwright/commit/4798cbaaabe6bcd43facaf5b5e7a4b1598c98268))
* **scaffold:** app shell, rust workspace, minipro 0.7.4 submodule, engine command contract ([00ec15c](https://github.com/IamMrCupp/burnwright/commit/00ec15c62b6c410c9be8ac774ccea82b472010bd))


### Bug Fixes

* **bundle:** use com.mrcupp.burnwright as the bundle identifier ([ad5e73f](https://github.com/IamMrCupp/burnwright/commit/ad5e73f1e0a67c6407d4714336902f5b8b7d4ab4))
* **release:** match Cargo.lock members via name.value, drop component from tag ([b5673bd](https://github.com/IamMrCupp/burnwright/commit/b5673bdd2c62d1d2ede4e7433ef910742a693de5))
