//! Times SquashFS unpacking on this machine and prints one `RESULT` line
//! for the issue. Run it from a release build.

use std::time::{Duration, Instant};

use extract_spike::{COMPRESSORS, FS_AT, binary_ish_from, flash, squashfs, uefi, unpack};

fn ms(d: Duration) -> String {
    format!("{:.1}", d.as_secs_f64() * 1000.0)
}

fn main() {
    println!(
        "extract-spike on {} {} ({} threads)",
        std::env::consts::OS,
        std::env::consts::ARCH,
        std::thread::available_parallelism().map_or(0, |n| n.get()),
    );

    // A firmware-sized filesystem: 64 copies of the test files, about
    // 21 MiB unpacked, most of it noise that doesn't compress.
    let mut results = Vec::new();
    let mut correct = true;
    for id in COMPRESSORS {
        let fs = squashfs(id, 64);
        let image = flash(&fs);
        let scan_start = Instant::now();
        let report = inspect::scan(&image);
        let scan = scan_start.elapsed();
        let found = report
            .findings
            .iter()
            .any(|f| f.kind == "squashfs" && f.offset == FS_AT as u64);
        let start = Instant::now();
        let unpacked = unpack(&image, FS_AT as u64);
        let took = start.elapsed();
        let (files, bytes) = match &unpacked {
            Ok(u) => (u.files.len(), u.bytes()),
            Err(e) => {
                eprintln!("{id:?}: {e}");
                (0, 0)
            }
        };
        correct &= found && unpacked.is_ok() && files == 4;
        println!(
            "{id:?}: {} byte image, scan {} ms, found={found}, unpacked {files} files, {bytes} bytes in {} ms",
            fs.len(),
            ms(scan),
            ms(took)
        );
        results.push(format!("{:?}_ms={}", id, ms(took)).to_lowercase());
    }

    // Firmware shaped and sized like OVMF's: 100 drivers, 14 MiB of them,
    // none alike,
    // in a volume LZMA-compressed inside another, behind a descriptor.
    let drivers: Vec<(String, Vec<u8>)> = (0..100)
        .map(|i| {
            (
                format!("Driver{i}Dxe"),
                binary_ish_from(140 * 1024 + i * 97, 100 + i as u64),
            )
        })
        .collect();
    let bios = uefi::build::compact(&drivers, 0x80_0000, 0xF0_0000);
    let mut image = vec![0xFF_u8; 0x80_0000];
    image.extend_from_slice(&bios);
    let start = Instant::now();
    let report = uefi::walk(&image);
    let took = start.elapsed();
    let named = report.files().iter().filter(|f| f.ui.is_some()).count();
    correct &= named == 100 && report.problems.is_empty();
    println!(
        "UEFI: {} byte image, {} decompressed, {named} drivers named, {} problems, walked in {} ms",
        image.len(),
        report.decompressed,
        report.problems.len(),
        ms(took)
    );
    results.push(format!("uefi_ms={}", ms(took)));

    println!(
        "RESULT os={} arch={} correct={} {}",
        std::env::consts::OS,
        std::env::consts::ARCH,
        correct,
        results.join(" ")
    );
    if !correct {
        std::process::exit(1);
    }
}
