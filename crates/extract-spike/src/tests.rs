use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Duration, Instant};

use super::*;

fn name(id: Compressor) -> &'static str {
    match id {
        Compressor::Gzip => "gzip",
        Compressor::Xz => "xz",
        Compressor::Zstd => "zstd",
        Compressor::Lz4 => "lz4",
        _ => "other",
    }
}

/// What `work` did with one bad input: answered, or panicked. The slowest
/// answer is kept too: a hang on bad input is as bad as a crash.
#[derive(Debug, Default)]
pub(crate) struct Tally {
    ok: usize,
    err: usize,
    panics: Vec<String>,
    /// Panics already known and reported: backhand on Windows unwraps the
    /// UTF-8 decode of every file name (`v4/unix_string.rs`), so a name
    /// that isn't UTF-8 panics there. Counted, not failed, so the rest of
    /// the Windows leg still runs.
    known: usize,
    slowest: Duration,
}

impl Tally {
    pub(crate) fn run<T>(
        &mut self,
        label: impl Fn() -> String,
        work: impl FnOnce() -> Result<T, String>,
    ) {
        let start = Instant::now();
        match catch_unwind(AssertUnwindSafe(work)) {
            Ok(Ok(_)) => self.ok += 1,
            Ok(Err(_)) => self.err += 1,
            Err(payload) => {
                let message = payload
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| payload.downcast_ref::<&str>().map(|s| s.to_string()))
                    .unwrap_or_default();
                if cfg!(windows) && message.contains("Utf8Error") {
                    self.known += 1;
                } else {
                    self.panics.push(label());
                }
            }
        }
        self.slowest = self.slowest.max(start.elapsed());
    }

    pub(crate) fn check(&self, what: &str) {
        println!(
            "{what}: {} read, {} refused, {} panics, {} known Windows UTF-8 panics, slowest {:?}",
            self.ok,
            self.err,
            self.panics.len(),
            self.known,
            self.slowest
        );
        assert!(
            self.panics.is_empty(),
            "{what} panicked on: {:?}",
            &self.panics[..self.panics.len().min(10)]
        );
        assert!(
            self.slowest < Duration::from_secs(2),
            "{what} took {:?} on one input",
            self.slowest
        );
    }
}

#[test]
fn the_scanner_finds_each_filesystem_and_backhand_unpacks_it() {
    for id in COMPRESSORS {
        let fs = squashfs(id, 1);
        let image = flash(&fs);
        let report = inspect::scan(&image);
        let found = report
            .findings
            .iter()
            .find(|f| f.kind == "squashfs")
            .unwrap_or_else(|| panic!("{}: no squashfs in {:?}", name(id), report.findings));
        assert_eq!(found.offset, FS_AT as u64, "{}", name(id));
        println!(
            "{}: {} byte image, scanner says {:?} bytes: {}",
            name(id),
            fs.len(),
            found.size,
            found.description
        );

        let unpacked = unpack(&image, found.offset).unwrap();
        // Names first: a failure prints four names, not 300 KiB of bytes.
        let names =
            |files: &[(String, Vec<u8>)]| files.iter().map(|(p, _)| p.clone()).collect::<Vec<_>>();
        let expected = contents(1);
        assert_eq!(names(&unpacked.files), names(&expected), "{}", name(id));
        assert!(unpacked.files == expected, "{}: contents differ", name(id));
        assert!(
            unpacked.dirs.iter().any(|d| d == "var/empty"),
            "{:?}",
            unpacked.dirs
        );
        // Handed back as a name and a target. Writing it out safely is the
        // extractor's job, not backhand's.
        assert_eq!(
            unpacked.symlinks,
            vec![(
                "etc/escape".to_string(),
                "../../../../etc/passwd".to_string()
            )]
        );
        assert_eq!(unpacked.other, 0);
    }
}

#[test]
fn nothing_to_unpack_in_an_erased_chip() {
    let image = vec![0xFF_u8; FLASH_LEN];
    assert!(unpack(&image, 0).is_err());
    assert!(unpack(&image, FS_AT as u64).is_err());
    assert!(unpack(&[], 0).is_err());
}

#[test]
fn backhand_never_panics_on_a_cut_off_filesystem() {
    for id in COMPRESSORS {
        let fs = squashfs(id, 0);
        let mut tally = Tally::default();
        for len in 0..fs.len() {
            tally.run(|| format!("cut at {len}"), || unpack(&fs[..len], 0));
        }
        tally.check(&format!("{} cut at every length of {}", name(id), fs.len()));
    }
}

#[test]
fn backhand_never_panics_on_a_damaged_filesystem() {
    for id in COMPRESSORS {
        let fs = squashfs(id, 0);
        let mut tally = Tally::default();
        for at in 0..fs.len() {
            for (how, damage) in [("0x00", 0x00_u8), ("0xff", 0xFF), ("flip", fs[at] ^ 0x55)] {
                let mut bad = fs.clone();
                bad[at] = damage;
                tally.run(|| format!("{how} at {at}"), || unpack(&bad, 0));
            }
        }
        tally.check(&format!(
            "{} with each of {} bytes damaged 3 ways",
            name(id),
            fs.len()
        ));
    }
}

#[test]
fn backhand_never_panics_on_noise_behind_the_magic() {
    let mut tally = Tally::default();
    for seed in 0..64 {
        for len in [4, 96, 512, 4096, 65536] {
            let mut bad = pseudo_random(len, seed);
            bad[..4].copy_from_slice(b"hsqs");
            tally.run(|| format!("seed {seed}, {len} bytes"), || unpack(&bad, 0));
        }
    }
    tally.check("hsqs then noise");
}

#[test]
fn efi_compress_never_panics_on_bad_input() {
    let mut tally = Tally::default();
    for seed in 0..64 {
        for len in [0, 7, 8, 9, 64, 4096, 65536] {
            let noise = pseudo_random(len, seed);
            tally.run(
                || format!("noise, seed {seed}, {len} bytes"),
                || efi_decompress(&noise),
            );
            // A header that agrees with its length, then noise.
            if len >= 8 {
                let mut framed = noise.clone();
                framed[..4].copy_from_slice(&((len - 8) as u32).to_le_bytes());
                framed[4..8].copy_from_slice(&(1024_u32 * 1024).to_le_bytes());
                tally.run(
                    || format!("framed noise, seed {seed}, {len} bytes"),
                    || efi_decompress(&framed),
                );
            }
        }
    }
    tally.check("efi-compress on noise");
}

#[test]
fn efi_compress_refuses_a_header_that_claims_too_much() {
    // 4 GiB out of 8 bytes in: refused, not allocated.
    let mut src = vec![0u8; 16];
    src[..4].copy_from_slice(&8_u32.to_le_bytes());
    src[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
    let start = Instant::now();
    assert!(efi_decompress(&src).is_err());
    assert!(start.elapsed() < Duration::from_millis(100));
}
