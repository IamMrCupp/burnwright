//! Walks a UEFI image given on the command line and prints what it found.
//! For trying the spike on real firmware locally: real images never go in
//! the repo.
//!
//! `uefi-walk <image> [--damage N]`: with `--damage`, also changes one byte
//! at a time, N times, somewhere inside the volumes it found, and counts
//! how often the walker notices.

use std::time::Instant;

use extract_spike::uefi::{Report, summary, walk};

fn fingerprint(r: &Report) -> (usize, usize, Vec<Option<String>>) {
    let files = r.files();
    (
        r.all_volumes().len(),
        files.len(),
        files.iter().map(|f| f.ui.clone()).collect(),
    )
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let Some(path) = args.get(1) else {
        eprintln!("usage: uefi-walk <image> [--damage N]");
        std::process::exit(2);
    };
    let image = std::fs::read(path).unwrap_or_else(|e| {
        eprintln!("{path}: {e}");
        std::process::exit(1);
    });
    let start = Instant::now();
    let report = walk(&image);
    let took = start.elapsed();
    print!("{}", summary(&report));
    println!(
        "{} bytes walked in {:.1} ms",
        image.len(),
        took.as_secs_f64() * 1000.0
    );

    let Some(n) = args
        .iter()
        .position(|a| a == "--damage")
        .and_then(|i| args.get(i + 1))
        .and_then(|n| n.parse::<usize>().ok())
    else {
        return;
    };
    let spans: Vec<(usize, usize)> = report
        .volumes
        .iter()
        .map(|v| (v.at.image as usize, v.length as usize))
        .collect();
    let total: usize = spans.iter().map(|s| s.1).sum();
    let clean = fingerprint(&report);
    let noise = extract_spike::pseudo_random(n * 8, 1);
    let (mut seen, mut slowest) = (0, std::time::Duration::ZERO);
    let mut missed = Vec::new();
    for i in 0..n {
        let r = u64::from_le_bytes(noise[i * 8..i * 8 + 8].try_into().unwrap()) as usize;
        let mut k = r % total;
        let at = spans
            .iter()
            .find_map(|&(s, l)| {
                if k < l {
                    Some(s + k)
                } else {
                    k -= l;
                    None
                }
            })
            .unwrap();
        let mut bad = image.clone();
        bad[at] ^= 0x01 << (r % 8);
        let start = Instant::now();
        let report = walk(&bad);
        slowest = slowest.max(start.elapsed());
        if !report.problems.is_empty() || fingerprint(&report) != clean {
            seen += 1;
        } else {
            missed.push(at);
        }
    }
    println!(
        "one bit flipped inside a volume: noticed {seen} of {n} ({:.1}%), slowest walk {:.1} ms",
        seen as f64 * 100.0 / n as f64,
        slowest.as_secs_f64() * 1000.0
    );
    for (v, &(start, len)) in report.volumes.iter().zip(&spans) {
        let here: Vec<_> = missed
            .iter()
            .filter(|&&m| (start..start + len).contains(&m))
            .collect();
        println!(
            "  missed in the volume at {:#x} ({}): {}{}",
            start,
            v.file_system,
            here.len(),
            if here.is_empty() {
                String::new()
            } else {
                format!(", e.g. {:x?}", &here[..here.len().min(8)])
            }
        );
    }
}
