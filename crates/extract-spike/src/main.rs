//! Times SquashFS unpacking on this machine and prints one `RESULT` line
//! for the issue. Run it from a release build.

use std::time::{Duration, Instant};

use extract_spike::{COMPRESSORS, FS_AT, flash, squashfs, unpack};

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
