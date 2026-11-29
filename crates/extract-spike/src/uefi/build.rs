//! Firmware made up in code, for the tests and the timings: no real BIOS
//! image goes in the repo. Every checksum is filled in the way EDK2's
//! tools fill it.

use super::{CRC32, FFS2, Guid, LZMA};

/// A GUID that's easy to spot in a failure: `n` at both ends.
pub fn guid(n: u8) -> Guid {
    let mut b = [0x11_u8; 16];
    b[0] = n;
    b[15] = n;
    Guid(b)
}

pub fn section(kind: u8, body: &[u8]) -> Vec<u8> {
    let size = 4 + body.len();
    assert!(size < 0xFF_FFFF, "big sections not built here");
    let mut out = (size as u32).to_le_bytes()[..3].to_vec();
    out.push(kind);
    out.extend_from_slice(body);
    out
}

/// Sections one after another, each 4-byte aligned.
pub fn sections(list: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for s in list {
        while !out.len().is_multiple_of(4) {
            out.push(0);
        }
        out.extend_from_slice(s);
    }
    out
}

pub fn ui(name: &str) -> Vec<u8> {
    let mut body: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
    body.extend_from_slice(&[0, 0]);
    section(0x15, &body)
}

pub fn pe32(body: &[u8]) -> Vec<u8> {
    section(0x10, body)
}

/// `inner` (more sections) LZMA-compressed, the way EDK2's LzmaCompress
/// writes it: an .lzma-alone header with the real size in it.
pub fn lzma(inner: &[u8]) -> Vec<u8> {
    use liblzma::stream::{Action, LzmaOptions, Status, Stream};
    let mut stream = Stream::new_lzma_encoder(&LzmaOptions::new_preset(6).unwrap()).unwrap();
    let mut data = Vec::with_capacity(inner.len() / 2 + 4096);
    loop {
        let consumed = stream.total_in() as usize;
        if data.len() == data.capacity() {
            data.reserve(64 * 1024);
        }
        if stream
            .process_vec(&inner[consumed..], &mut data, Action::Finish)
            .unwrap()
            == Status::StreamEnd
        {
            break;
        }
    }
    data[5..13].copy_from_slice(&(inner.len() as u64).to_le_bytes());
    guided(LZMA, 0x01, &[], &data)
}

/// `inner` wrapped in a CRC32 section, the way EDK2's GenSec does it.
pub fn crc32(inner: &[u8]) -> Vec<u8> {
    guided(CRC32, 0x02, &crc32fast::hash(inner).to_le_bytes(), inner)
}

/// A GUID-defined section: its header, `extra` header bytes, then `data`.
pub fn guided(guid: Guid, attributes: u16, extra: &[u8], data: &[u8]) -> Vec<u8> {
    let offset = 4 + 20 + extra.len();
    let mut body = guid.0.to_vec();
    body.extend_from_slice(&(offset as u16).to_le_bytes());
    body.extend_from_slice(&attributes.to_le_bytes());
    body.extend_from_slice(extra);
    body.extend_from_slice(data);
    section(0x02, &body)
}

/// A volume-image section holding `volume`.
pub fn volume_image(volume: &[u8]) -> Vec<u8> {
    section(0x17, volume)
}

/// An FFS file, valid, erase polarity 1. `checksum`: also sum its data.
pub fn file(name: Guid, kind: u8, data: &[u8], checksum: bool) -> Vec<u8> {
    let size = 24 + data.len();
    assert!(size < 0xFF_FFFF);
    let mut h = vec![0_u8; 24];
    h[..16].copy_from_slice(&name.0);
    h[18] = kind;
    h[19] = if checksum { 0x40 } else { 0 };
    h[20..23].copy_from_slice(&(size as u32).to_le_bytes()[..3]);
    let sum = h.iter().fold(0_u8, |s, &b| s.wrapping_add(b));
    h[16] = 0_u8.wrapping_sub(sum);
    h[17] = if checksum {
        0_u8.wrapping_sub(data.iter().fold(0_u8, |s, &b| s.wrapping_add(b)))
    } else {
        0xAA
    };
    // Header construction, header valid, data valid: bits cleared from
    // erased 0xFF as each step is done.
    h[23] = !0x07;
    h.extend_from_slice(data);
    h
}

/// A pad file of `len` bytes in all: not checksummed, named all 0xFF.
pub fn pad(len: usize) -> Vec<u8> {
    file(Guid([0xFF; 16]), 0xF0, &vec![0xFF; len - 24], false)
}

/// An FFS2 volume `len` long holding `files`, erase polarity 1, the rest
/// erased. With `name`, it gets an extended header naming it.
pub fn volume(files: &[Vec<u8>], len: usize, name: Option<Guid>) -> Vec<u8> {
    let mut v = vec![0_u8; 72];
    v[16..32].copy_from_slice(&FFS2.0);
    v[32..40].copy_from_slice(&(len as u64).to_le_bytes());
    v[40..44].copy_from_slice(b"_FVH");
    v[44..48].copy_from_slice(&0x0004_FEFF_u32.to_le_bytes());
    v[48..50].copy_from_slice(&72_u16.to_le_bytes());
    v[55] = 2;
    // Block map: one block the whole length, then the terminator.
    v[56..60].copy_from_slice(&1_u32.to_le_bytes());
    v[60..64].copy_from_slice(&(len as u32).to_le_bytes());
    if let Some(name) = name {
        v[52..54].copy_from_slice(&72_u16.to_le_bytes());
        v.extend_from_slice(&name.0);
        v.extend_from_slice(&20_u32.to_le_bytes());
    }
    let sum = v[..72]
        .as_chunks::<2>()
        .0
        .iter()
        .fold(0_u16, |s, c| s.wrapping_add(u16::from_le_bytes(*c)));
    v[50..52].copy_from_slice(&0_u16.wrapping_sub(sum).to_le_bytes());
    for f in files {
        while !v.len().is_multiple_of(8) {
            v.push(0xFF);
        }
        v.extend_from_slice(f);
    }
    assert!(
        v.len() <= len,
        "{} bytes of files in a {len} byte volume",
        v.len()
    );
    v.resize(len, 0xFF);
    v
}

/// A driver with a PE32 body and a name.
pub fn driver(n: u8, name: &str, body: &[u8]) -> Vec<u8> {
    file(guid(n), 0x07, &sections(&[pe32(body), ui(name)]), true)
}

/// Firmware shaped like OVMF's: a small volume holding one file, which
/// holds an LZMA section, which holds the volume all the drivers are in.
/// Plus a CRC32-wrapped freeform file and a pad file. `drivers` is
/// (name, body) for each.
pub fn compact(drivers: &[(String, Vec<u8>)], outer_len: usize, inner_len: usize) -> Vec<u8> {
    let files: Vec<Vec<u8>> = drivers
        .iter()
        .enumerate()
        .map(|(i, (name, body))| driver(0x40 + (i % 0x80) as u8, name, body))
        .collect();
    let inner = volume(&files, inner_len, Some(guid(0x20)));
    let packed = lzma(&volume_image(&inner));
    let outer_files = [
        file(guid(0x10), 0x0B, &packed, true),
        file(
            guid(0x11),
            0x02,
            &crc32(&section(0x19, b"vendor data")),
            true,
        ),
        pad(64),
    ];
    volume(&outer_files, outer_len, Some(guid(0x01)))
}

/// A 1 MiB flash image with an Intel descriptor: descriptor at 0, ME
/// erased from 0x1000, BIOS from 0x80000 holding `bios` at its start, GbE
/// and PDR not used.
pub fn with_descriptor(bios: &[u8]) -> Vec<u8> {
    let mut image = vec![0xFF_u8; 0x10_0000];
    image[0x10..0x14].copy_from_slice(&0x0FF0_A55A_u32.to_le_bytes());
    // FLMAP0: the region table (FRBA) at 0x40.
    image[0x14..0x18].copy_from_slice(&0x0004_0000_u32.to_le_bytes());
    let regions: [u32; 5] = [
        0x0000_0000, // descriptor: 0..0xFFF
        0x00FF_0080, // BIOS: 0x80000..0xFFFFF
        0x007F_0001, // ME: 0x1000..0x7FFFF
        0x0000_7FFF, // GbE: not used
        0x0000_7FFF, // PDR: not used
    ];
    for (i, r) in regions.iter().enumerate() {
        image[0x40 + i * 4..0x44 + i * 4].copy_from_slice(&r.to_le_bytes());
    }
    image[0x80000..0x80000 + bios.len()].copy_from_slice(bios);
    image
}
