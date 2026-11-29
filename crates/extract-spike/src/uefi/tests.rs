use std::time::{Duration, Instant};

use super::build::*;
use super::{Check, FFS2, LZMA, Place, Report, file_kind, walk};
use crate::tests::Tally;
use crate::{FS_AT, flash, pseudo_random};

fn small() -> Vec<u8> {
    let drivers = vec![
        ("DxeCore".to_string(), b"MZ dxe core".to_vec()),
        ("Shell".to_string(), crate::text(600)),
        ("PciBusDxe".to_string(), pseudo_random(300, 3)),
    ];
    compact(&drivers, 0x1000, 0x1000)
}

fn names(report: &Report) -> Vec<String> {
    report.files().iter().filter_map(|f| f.ui.clone()).collect()
}

#[test]
fn guids_print_the_way_they_are_written() {
    assert_eq!(FFS2.to_string(), "8C8CE578-8A3D-4F1C-9935-896185C32DD3");
    assert_eq!(FFS2.0[..4], [0x78, 0xE5, 0x8C, 0x8C]);
}

#[test]
fn walks_a_plain_volume_in_an_erased_chip() {
    let files = [
        file(
            guid(0x30),
            0x06,
            &sections(&[pe32(b"MZ peim"), ui("PlatformPei")]),
            true,
        ),
        file(guid(0x31), 0x01, b"raw bytes", true),
        pad(40),
    ];
    let vol = volume(&files, 0x800, None);
    let report = walk(&flash(&vol));
    assert!(report.problems.is_empty(), "{:?}", report.problems);
    assert_eq!(report.volumes.len(), 1);
    let v = &report.volumes[0];
    assert_eq!(v.at.image, FS_AT as u64);
    assert_eq!(v.header, Check::Good);
    assert_eq!(v.files.len(), 3);
    assert_eq!(v.files[0].ui.as_deref(), Some("PlatformPei"));
    assert_eq!(file_kind(v.files[0].kind), "PEIM");
    assert!(
        v.files
            .iter()
            .all(|f| f.header == Check::Good && f.state == "valid")
    );
    assert_eq!(v.files[1].data, Check::Good);
    assert_eq!(v.files[2].data, Check::None);
    assert!(v.free > 0x600, "{}", v.free);
}

#[test]
fn maps_the_descriptor_and_finds_the_bios_volume() {
    let report = walk(&with_descriptor(&small()));
    let regions: Vec<_> = report
        .regions
        .iter()
        .map(|r| (r.kind, r.base, r.limit, r.erased))
        .collect();
    assert_eq!(
        regions,
        vec![
            ("descriptor", 0, 0xFFF, false),
            ("BIOS", 0x80000, 0xFFFFF, false),
            ("ME", 0x1000, 0x7FFFF, true),
        ]
    );
    assert_eq!(report.volumes.len(), 1);
    assert_eq!(report.volumes[0].at.image, 0x80000);
    assert!(report.problems.is_empty(), "{:?}", report.problems);
}

#[test]
fn reads_through_lzma_into_the_volume_inside() {
    let image = flash(&small());
    let report = walk(&image);
    assert!(report.problems.is_empty(), "{:?}", report.problems);
    assert_eq!(names(&report), ["DxeCore", "Shell", "PciBusDxe"]);
    let all = report.all_volumes();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].name, Some(guid(0x01)));
    assert_eq!(all[1].name, Some(guid(0x20)));
    // The inner volume is placed by the LZMA section it came out of.
    let lzma_at = all[0].files[0].sections[0].at;
    assert_eq!(all[0].files[0].sections[0].detail, "LZMA, 4100 bytes");
    assert_eq!(
        all[1].at,
        Place {
            image: lzma_at.image,
            inner: Some(4)
        }
    );
    assert!(report.files().iter().all(|f| f.data != Check::Bad));
    let crc = &all[0].files[1].sections[0];
    assert_eq!((crc.detail.as_str(), crc.check), ("CRC32", Check::Good));
    assert_eq!(report.decompressed, 4100);
}

#[test]
fn says_where_a_read_went_bad() {
    let image = flash(&small());
    let clean = walk(&image);
    let outer = &clean.volumes[0];
    let crc_file = &outer.files[1];

    // A byte of what the CRC32 section covers (file header 24, section
    // header 24 with the CRC, raw section header 4): the file's data
    // checksum and the CRC both catch it.
    let mut bad = image.clone();
    bad[crc_file.at.image as usize + 24 + 24 + 4 + 2] ^= 0x01;
    let report = walk(&bad);
    let whats: Vec<_> = report
        .problems
        .iter()
        .map(|p| (p.at, p.what.as_str()))
        .collect();
    assert!(
        whats
            .iter()
            .any(|(at, w)| *at == crc_file.at && w.contains("data checksum")),
        "{whats:?}"
    );
    assert!(whats.iter().any(|(_, w)| w.contains("CRC")), "{whats:?}");

    // A byte of the volume header: still walked, and said so.
    let mut bad = image.clone();
    bad[FS_AT + 2] ^= 0x01;
    let report = walk(&bad);
    assert_eq!(report.volumes[0].header, Check::Bad);
    assert_eq!(names(&report), ["DxeCore", "Shell", "PciBusDxe"]);
    assert_eq!(report.problems[0].at.image, FS_AT as u64);

    // A byte of the compressed data: caught, at the file holding it.
    let lzma_file = &outer.files[0];
    let mut bad = image.clone();
    bad[lzma_file.at.image as usize + 200] ^= 0x01;
    let report = walk(&bad);
    assert!(
        report.problems.iter().any(|p| p.at == lzma_file.at),
        "{:?}",
        report.problems
    );
}

fn walked(image: &[u8]) -> Result<Report, String> {
    Ok(walk(image))
}

#[test]
fn never_panics_on_cut_off_firmware() {
    let image = small();
    let mut tally = Tally::default();
    for len in 0..image.len() {
        tally.run(|| format!("cut at {len}"), || walked(&image[..len]));
    }
    tally.check(&format!("UEFI cut at every length of {}", image.len()));
}

/// Every byte damaged three ways. Also counts how much of that damage the
/// walker notices, which is the point of checksums.
#[test]
fn never_panics_on_damaged_firmware_and_notices_most_of_it() {
    let image = small();
    let clean = walk(&image);
    let (mut seen, mut changed) = (0, 0);
    let mut tally = Tally::default();
    for at in 0..image.len() {
        for (how, damage) in [
            ("0x00", 0x00_u8),
            ("0xff", 0xFF),
            ("flip", image[at] ^ 0x55),
        ] {
            if damage == image[at] {
                continue;
            }
            let mut bad = image.clone();
            bad[at] = damage;
            changed += 1;
            tally.run(
                || format!("{how} at {at:#x}"),
                || {
                    let report = walk(&bad);
                    if !report.problems.is_empty()
                        || names(&report) != names(&clean)
                        || report.all_volumes().len() != clean.all_volumes().len()
                    {
                        seen += 1;
                    }
                    Ok::<_, String>(())
                },
            );
        }
    }
    println!(
        "UEFI damage noticed: {seen} of {changed} single-byte changes ({:.1}%)",
        seen as f64 * 100.0 / changed as f64
    );
    tally.check(&format!(
        "UEFI with each of {} bytes damaged 3 ways",
        image.len()
    ));
}

#[test]
fn never_panics_on_noise() {
    let mut tally = Tally::default();
    for seed in 0..64 {
        for len in [44, 96, 512, 4096, 65536] {
            // _FVH where a header would have it, then noise.
            let mut bad = pseudo_random(len, seed);
            bad[40..44].copy_from_slice(b"_FVH");
            tally.run(
                || format!("_FVH, seed {seed}, {len} bytes"),
                || walked(&bad),
            );
            // A real header, then noise where the files would be.
            if len >= 4096 {
                let mut bad = volume(&[], len, None);
                bad[72..].copy_from_slice(&pseudo_random(len - 72, seed));
                tally.run(
                    || format!("header then noise, seed {seed}, {len} bytes"),
                    || walked(&bad),
                );
            }
        }
    }
    tally.check("UEFI on noise");
}

#[test]
fn stops_when_things_nest_too_deep() {
    // Sections in uncompressed compression sections, 200 deep.
    let mut s = ui("bottom");
    for _ in 0..200 {
        let mut body = (s.len() as u32).to_le_bytes().to_vec();
        body.push(0);
        body.extend_from_slice(&s);
        s = section(0x01, &body);
    }
    let image = volume(&[file(guid(0x50), 0x07, &s, true)], 0x2000, None);
    let report = walk(&image);
    assert!(
        report.problems.iter().any(|p| p.what.contains("too deep")),
        "{:?}",
        report.problems
    );

    // Volumes in volume-image sections, 50 deep.
    let mut v = volume(&[], 0x100, None);
    for i in 0..50 {
        let len = (v.len() + 0x100).next_multiple_of(8);
        v = volume(&[file(guid(i), 0x0B, &volume_image(&v), true)], len, None);
    }
    let report = walk(&v);
    assert!(report.problems.iter().any(|p| p.what.contains("too deep")));
}

#[test]
fn refuses_lzma_headers_that_ask_too_much() {
    // 1 GiB out, and a 4 GiB dictionary with no size: refused before
    // anything is allocated.
    for (dict, size) in [(1_u32 << 23, 1_u64 << 30), (0xFFFF_FFF0, u64::MAX)] {
        let mut data = vec![0x5D];
        data.extend_from_slice(&dict.to_le_bytes());
        data.extend_from_slice(&size.to_le_bytes());
        data.extend_from_slice(&[0; 64]);
        let s = guided(LZMA, 0x01, &[], &data);
        let image = volume(&[file(guid(0x60), 0x07, &s, true)], 0x200, None);
        let start = Instant::now();
        let report = walk(&image);
        assert!(start.elapsed() < Duration::from_millis(100));
        assert!(
            report
                .problems
                .iter()
                .any(|p| p.what.contains("asks for more")),
            "{:?}",
            report.problems
        );
    }

    // Many sections that each claim 60 MiB: the walk's budget runs out.
    let mut data = vec![0x5D];
    data.extend_from_slice(&(1_u32 << 23).to_le_bytes());
    data.extend_from_slice(&(60_u64 << 20).to_le_bytes());
    data.extend_from_slice(&[0; 64]);
    let s = guided(LZMA, 0x01, &[], &data);
    let files: Vec<_> = (0..8).map(|i| file(guid(i), 0x07, &s, true)).collect();
    let report = walk(&volume(&files, 0x1000, None));
    assert!(
        report
            .problems
            .iter()
            .any(|p| p.what.contains("past what one walk allows")),
        "{:?}",
        report.problems
    );
}

/// What efi-compress does on its own with a 4 GiB dictionary and no size,
/// the case `lzma_claim` turns away. Run with `--ignored`; it may try to
/// allocate 4 GiB.
#[test]
#[ignore]
fn efi_compress_alone_with_a_4gib_dictionary() {
    let mut data = vec![0x5D];
    data.extend_from_slice(&0xFFFF_FFF0_u32.to_le_bytes());
    data.extend_from_slice(&u64::MAX.to_le_bytes());
    data.extend_from_slice(&[0; 64]);
    let start = Instant::now();
    let result = efi_compress::decompress(&data, efi_compress::Compression::Lzma);
    println!(
        "4 GiB dictionary: {:?} in {:?}",
        result.map(|v| v.len()),
        start.elapsed()
    );
}
