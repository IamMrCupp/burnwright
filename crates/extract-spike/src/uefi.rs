//! Throwaway, for #184: a read-only UEFI walker. It maps an Intel flash
//! descriptor's regions, finds firmware volumes, lists their files and
//! sections, checks every checksum the format carries, and decompresses
//! sections one or two levels deep through `efi-compress`. It never edits,
//! never writes, and says "don't understand this" rather than guess.
//!
//! Layouts are from the UEFI PI spec, volume 3 (volumes, files, sections),
//! and Intel's flash descriptor as flashrom's `ich_descriptors.c` reads it.

use std::fmt;

pub mod build;

/// Most a whole walk will decompress, all sections together. One section
/// is capped at 64 MiB by efi-compress; this stops a volume of a thousand
/// small bombs.
pub const DECOMPRESS_BUDGET: u64 = 256 * 1024 * 1024;
/// Most one LZMA section may say it needs, for output or dictionary.
/// efi-compress caps the output but not the dictionary, which lzma-rust2
/// allocates up front from the header.
pub const LZMA_LIMIT: u64 = 64 * 1024 * 1024;
/// How deep sections, volumes and decompressed data may nest.
pub const MAX_DEPTH: usize = 10;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Guid(pub [u8; 16]);

impl Guid {
    /// From the way GUIDs are written, `8C8CE578-8A3D-4F1C-9935-896185C32DD3`.
    pub const fn parse(s: &str) -> Guid {
        let s = s.as_bytes();
        let mut hex = [0u8; 32];
        let (mut i, mut n) = (0, 0);
        while i < s.len() {
            let c = s[i];
            if c != b'-' {
                hex[n] = match c {
                    b'0'..=b'9' => c - b'0',
                    b'a'..=b'f' => c - b'a' + 10,
                    b'A'..=b'F' => c - b'A' + 10,
                    _ => panic!("not a GUID"),
                };
                n += 1;
            }
            i += 1;
        }
        let mut b = [0u8; 16];
        let mut k = 0;
        while k < 16 {
            b[k] = hex[2 * k] << 4 | hex[2 * k + 1];
            k += 1;
        }
        // The first three fields are stored little-endian.
        Guid([
            b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], b[8], b[9], b[10], b[11], b[12], b[13],
            b[14], b[15],
        ])
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let b = &self.0;
        write!(
            f,
            "{:02X}{:02X}{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-{:02X}{:02X}-",
            b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], b[8], b[9]
        )?;
        for x in &b[10..] {
            write!(f, "{x:02X}")?;
        }
        Ok(())
    }
}

impl fmt::Debug for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

pub const FFS2: Guid = Guid::parse("8C8CE578-8A3D-4F1C-9935-896185C32DD3");
pub const FFS3: Guid = Guid::parse("5473C07A-3DCB-4DCA-BD6F-1E9689E7349A");
pub const NVRAM: Guid = Guid::parse("FFF12B8D-7696-4C8B-A985-2747075B4F50");
pub const LZMA: Guid = Guid::parse("EE4E5898-3914-4259-9D6E-DC7BD79403CF");
pub const LZMA_F86: Guid = Guid::parse("D42AE6BD-1352-4BFB-909A-CA72A6EAE889");
pub const TIANO: Guid = Guid::parse("A31280AD-481E-41B6-95E8-127F4C984779");
pub const BROTLI: Guid = Guid::parse("3D532050-5CDA-4FD0-879E-0F7F630D5AFB");
pub const CRC32: Guid = Guid::parse("FC1BCDB0-7D31-49AA-936A-A4600D9DD083");

/// Where something is. `image` is an offset in the dump itself. Inside
/// decompressed data that's the compressed section it came out of, and
/// `inner` is the offset within what it decompressed to.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub image: u64,
    pub inner: Option<u64>,
}

impl fmt::Display for Place {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.inner {
            None => write!(f, "{:#x}", self.image),
            Some(inner) => write!(f, "{:#x} (+{:#x} decompressed)", self.image, inner),
        }
    }
}

impl fmt::Debug for Place {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Check {
    Good,
    Bad,
    /// The format allows leaving it out, and this one did.
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Region {
    pub index: usize,
    pub kind: &'static str,
    pub base: u64,
    /// Inclusive, the way the descriptor says it.
    pub limit: u64,
    /// Every byte 0xFF: never written, or erased.
    pub erased: bool,
}

#[derive(Debug, Clone)]
pub struct Volume {
    pub at: Place,
    pub length: u64,
    pub file_system: Guid,
    pub name: Option<Guid>,
    pub header: Check,
    pub files: Vec<File>,
    /// Erased space at the end, for new files.
    pub free: u64,
}

#[derive(Debug, Clone)]
pub struct File {
    pub at: Place,
    pub name: Guid,
    pub kind: u8,
    pub size: u64,
    pub state: &'static str,
    pub header: Check,
    pub data: Check,
    /// From its user-interface section, if it has one.
    pub ui: Option<String>,
    pub sections: Vec<Section>,
}

#[derive(Debug, Clone)]
pub struct Section {
    pub at: Place,
    pub kind: u8,
    pub size: u64,
    /// What it is beyond its kind: a GUID, a compression, a name, a CRC.
    pub detail: String,
    pub check: Check,
    pub sections: Vec<Section>,
    pub volumes: Vec<Volume>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub at: Place,
    pub what: String,
}

#[derive(Debug, Clone, Default)]
pub struct Report {
    pub regions: Vec<Region>,
    pub volumes: Vec<Volume>,
    pub problems: Vec<Problem>,
    pub decompressed: u64,
}

impl Report {
    /// Every file, however deep, depth first.
    pub fn files(&self) -> Vec<&File> {
        fn in_volume<'a>(v: &'a Volume, out: &mut Vec<&'a File>) {
            for f in &v.files {
                out.push(f);
                in_sections(&f.sections, out);
            }
        }
        fn in_sections<'a>(s: &'a [Section], out: &mut Vec<&'a File>) {
            for s in s {
                in_sections(&s.sections, out);
                for v in &s.volumes {
                    in_volume(v, out);
                }
            }
        }
        let mut out = Vec::new();
        for v in &self.volumes {
            in_volume(v, &mut out);
        }
        out
    }

    /// Every volume, however deep.
    pub fn all_volumes(&self) -> Vec<&Volume> {
        fn in_volume<'a>(v: &'a Volume, out: &mut Vec<&'a Volume>) {
            out.push(v);
            for f in &v.files {
                in_sections(&f.sections, out);
            }
        }
        fn in_sections<'a>(s: &'a [Section], out: &mut Vec<&'a Volume>) {
            for s in s {
                in_sections(&s.sections, out);
                for v in &s.volumes {
                    in_volume(v, out);
                }
            }
        }
        let mut out = Vec::new();
        for v in &self.volumes {
            in_volume(v, &mut out);
        }
        out
    }
}

pub fn region_name(index: usize) -> &'static str {
    match index {
        0 => "descriptor",
        1 => "BIOS",
        2 => "ME",
        3 => "GbE",
        4 => "PDR",
        5 => "device expansion",
        6 => "BIOS 2",
        8 => "EC",
        9 => "IE",
        10 => "10GbE A",
        11 => "10GbE B",
        _ => "reserved",
    }
}

pub fn file_kind(kind: u8) -> &'static str {
    match kind {
        0x01 => "raw",
        0x02 => "freeform",
        0x03 => "SEC core",
        0x04 => "PEI core",
        0x05 => "DXE core",
        0x06 => "PEIM",
        0x07 => "driver",
        0x08 => "PEIM and driver",
        0x09 => "application",
        0x0A => "MM",
        0x0B => "volume image",
        0x0C => "MM and DXE",
        0x0D => "MM core",
        0x0E => "MM standalone",
        0x0F => "MM standalone core",
        0xC0..=0xDF => "OEM",
        0xE0..=0xEF => "debug",
        0xF0 => "pad",
        _ => "unknown",
    }
}

pub fn section_kind(kind: u8) -> &'static str {
    match kind {
        0x01 => "compression",
        0x02 => "GUID-defined",
        0x03 => "disposable",
        0x10 => "PE32",
        0x11 => "PIC",
        0x12 => "TE",
        0x13 => "DXE depex",
        0x14 => "version",
        0x15 => "UI",
        0x16 => "16-bit",
        0x17 => "volume image",
        0x18 => "freeform",
        0x19 => "raw",
        0x1B => "PEI depex",
        0x1C => "MM depex",
        _ => "unknown",
    }
}

// Little readers that answer None instead of panicking.

fn bytes(d: &[u8], at: usize, n: usize) -> Option<&[u8]> {
    d.get(at..at.checked_add(n)?)
}
fn u8_at(d: &[u8], at: usize) -> Option<u8> {
    d.get(at).copied()
}
fn u16_at(d: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes(d, at, 2)?.try_into().ok()?))
}
fn u24_at(d: &[u8], at: usize) -> Option<u32> {
    let b = bytes(d, at, 3)?;
    Some(u32::from(b[0]) | u32::from(b[1]) << 8 | u32::from(b[2]) << 16)
}
fn u32_at(d: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes(d, at, 4)?.try_into().ok()?))
}
fn u64_at(d: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(bytes(d, at, 8)?.try_into().ok()?))
}
fn guid_at(d: &[u8], at: usize) -> Option<Guid> {
    Some(Guid(bytes(d, at, 16)?.try_into().ok()?))
}
fn align(n: usize, to: usize) -> Option<usize> {
    n.checked_add(to - 1).map(|n| n & !(to - 1))
}

/// A UTF-16LE string up to its NUL, or the end.
fn utf16(d: &[u8]) -> String {
    let units = d
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .take_while(|&u| u != 0);
    char::decode_utf16(units)
        .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

/// The buffer being read and where it sits.
#[derive(Clone, Copy)]
struct Buf<'a> {
    data: &'a [u8],
    /// None: `data` is the dump itself. Some(at): it was decompressed out
    /// of the section at `at` in the dump.
    from: Option<u64>,
}

impl Buf<'_> {
    fn place(&self, at: usize) -> Place {
        match self.from {
            None => Place {
                image: at as u64,
                inner: None,
            },
            Some(image) => Place {
                image,
                inner: Some(at as u64),
            },
        }
    }
}

struct Walker {
    problems: Vec<Problem>,
    budget: u64,
}

impl Walker {
    fn problem(&mut self, at: Place, what: impl Into<String>) {
        // A dump that's all damage shouldn't make a list a million long.
        if self.problems.len() < 1000 {
            self.problems.push(Problem {
                at,
                what: what.into(),
            });
        }
    }
}

/// Read everything this walker understands in `image`.
pub fn walk(image: &[u8]) -> Report {
    let mut w = Walker {
        problems: Vec::new(),
        budget: DECOMPRESS_BUDGET,
    };
    let regions = descriptor(image);
    let buf = Buf {
        data: image,
        from: None,
    };
    let mut volumes = Vec::new();
    let mut at = 0;
    while let Some(found) = find_fvh(image, at) {
        let start = found - 40;
        match volume(&mut w, buf, start, 0) {
            Some(v) => {
                // A damaged header may have a damaged length too, so don't
                // let it swallow what comes after. usize: volume() checked
                // it fits in the image.
                at = if v.header == Check::Good {
                    start + v.length as usize
                } else {
                    found + 4
                };
                volumes.push(v);
            }
            None => at = found + 4,
        }
    }
    Report {
        regions,
        volumes,
        problems: w.problems,
        decompressed: DECOMPRESS_BUDGET - w.budget,
    }
}

/// The next `_FVH` at or after `from` that has room for a header before it.
fn find_fvh(d: &[u8], from: usize) -> Option<usize> {
    let from = from.max(40);
    d.get(from..)?
        .windows(4)
        .position(|w| w == b"_FVH")
        .map(|i| from + i)
}

/// The regions an Intel flash descriptor lays out, if `image` starts with
/// one. AMD boards don't have one; their volumes are found by scanning.
fn descriptor(image: &[u8]) -> Vec<Region> {
    // The signature is at 0x10; on chipsets before ICH8 it was at 0.
    let Some(at) = [0x10, 0x0]
        .into_iter()
        .find(|&at| u32_at(image, at) == Some(0x0FF0_A55A))
    else {
        return Vec::new();
    };
    let Some(flmap0) = u32_at(image, at + 4) else {
        return Vec::new();
    };
    let frba = ((flmap0 >> 16) & 0xFF) as usize * 16;
    let mut out = Vec::new();
    for index in 0..16 {
        let Some(reg) = u32_at(image, frba + index * 4) else {
            break;
        };
        // Older descriptors use 13 bits here, newer 15; 15 reads both.
        let base = u64::from(reg & 0x7FFF) << 12;
        let limit = u64::from((reg >> 16) & 0x7FFF) << 12 | 0xFFF;
        // A region the board doesn't use has its base past its limit, and
        // past 11 the slots are often just unused descriptor bytes.
        if base > limit || limit >= image.len() as u64 || (index > 11 && reg == 0xFFFF_FFFF) {
            continue;
        }
        let erased = image[base as usize..=limit as usize]
            .iter()
            .all(|&b| b == 0xFF);
        out.push(Region {
            index,
            kind: region_name(index),
            base,
            limit,
            erased,
        });
    }
    out
}

/// The volume whose header starts at `start` in `buf`, or None if what's
/// there isn't one. A volume with a known file system and a sane length is
/// kept even with a bad header checksum: that's damage worth reporting.
fn volume(w: &mut Walker, buf: Buf, start: usize, depth: usize) -> Option<Volume> {
    let d = buf.data;
    if bytes(d, start + 40, 4)? != b"_FVH" {
        return None;
    }
    let length = u64_at(d, start + 32)?;
    let header_len = usize::from(u16_at(d, start + 48)?);
    let attributes = u32_at(d, start + 44)?;
    let ext_offset = usize::from(u16_at(d, start + 52)?);
    let file_system = guid_at(d, start + 16)?;
    let end = usize::try_from(length)
        .ok()
        .and_then(|l| start.checked_add(l))?;
    if header_len < 56 + 8
        || !header_len.is_multiple_of(2)
        || length < header_len as u64
        || end > d.len()
    {
        return None;
    }
    let header = bytes(d, start, header_len)?;
    let sum = header
        .as_chunks::<2>()
        .0
        .iter()
        .fold(0u16, |s, c| s.wrapping_add(u16::from_le_bytes(*c)));
    let header_check = if sum == 0 { Check::Good } else { Check::Bad };
    let known = file_system == FFS2 || file_system == FFS3;
    if header_check == Check::Bad && !known {
        // Most likely just bytes that happen to spell _FVH.
        return None;
    }
    let at = buf.place(start);
    if header_check == Check::Bad {
        w.problem(at, "volume header checksum is wrong");
    }
    let mut v = Volume {
        at,
        length,
        file_system,
        name: None,
        header: header_check,
        files: Vec::new(),
        free: 0,
    };
    let mut first = header_len;
    if ext_offset != 0 {
        match (
            guid_at(d, start + ext_offset),
            u32_at(d, start + ext_offset + 16),
        ) {
            (Some(name), Some(size)) if ext_offset as u64 + u64::from(size) <= length => {
                v.name = Some(name);
                first = align(ext_offset + size as usize, 8)?;
            }
            _ => w.problem(at, "volume's extended header runs past the volume"),
        }
    }
    if !known {
        // NVRAM and vendor volumes: listed, not read.
        return Some(v);
    }
    if depth >= MAX_DEPTH {
        w.problem(at, "volumes nested too deep; stopped here");
        return Some(v);
    }
    let erase = if attributes & 0x800 != 0 { 0xFF } else { 0x00 };
    let ffs3 = file_system == FFS3;
    let body = Buf {
        data: &d[..end],
        from: buf.from,
    };
    let mut pos = start + first;
    while pos + 24 <= end {
        let head = &d[pos..pos + 24];
        if head.iter().all(|&b| b == erase) {
            let rest = &d[pos..end];
            match rest.iter().position(|&b| b != erase) {
                None => v.free = rest.len() as u64,
                Some(i) => w.problem(
                    buf.place(pos + i),
                    "data after the free space at the end of a volume",
                ),
            }
            break;
        }
        match file(w, body, pos, erase, ffs3, depth) {
            Some(f) => {
                // Files are 8-byte aligned from the start of the volume,
                // which inside decompressed data may not be aligned itself.
                let next = align(pos - start + f.size as usize, 8).map(|n| start + n);
                v.files.push(f);
                match next {
                    Some(next) => pos = next,
                    None => break,
                }
            }
            None => break,
        }
    }
    Some(v)
}

fn file(w: &mut Walker, buf: Buf, pos: usize, erase: u8, ffs3: bool, depth: usize) -> Option<File> {
    let d = buf.data;
    let at = buf.place(pos);
    let name = guid_at(d, pos)?;
    let kind = u8_at(d, pos + 18)?;
    let attributes = u8_at(d, pos + 19)?;
    let mut size = u64::from(u24_at(d, pos + 20)?);
    let raw_state = u8_at(d, pos + 23)?;
    let mut header_len = 24;
    if ffs3 && attributes & 0x01 != 0 {
        size = u64_at(d, pos + 24)?;
        header_len = 32;
    }
    let end = usize::try_from(size).ok().and_then(|s| pos.checked_add(s));
    let Some(end) = end.filter(|&e| size >= header_len as u64 && e <= d.len()) else {
        w.problem(
            at,
            format!("file {name} says it's {size} bytes, past the end of its volume"),
        );
        return None;
    };
    // Header: every byte sums to zero, with the file checksum and the
    // state taken as zero (they change after the header is written).
    let sum = d[pos..pos + header_len]
        .iter()
        .enumerate()
        .filter(|&(i, _)| i != 17 && i != 23)
        .fold(0u8, |s, (_, &b)| s.wrapping_add(b));
    let header = if sum == 0 { Check::Good } else { Check::Bad };
    if header == Check::Bad {
        w.problem(at, format!("file {name}: header checksum is wrong"));
    }
    let file_sum = d[pos + 17];
    let data_check = if attributes & 0x40 != 0 {
        let sum = d[pos + header_len..end]
            .iter()
            .fold(file_sum, |s, &b| s.wrapping_add(b));
        if sum == 0 { Check::Good } else { Check::Bad }
    } else if file_sum == 0xAA || file_sum == 0x5A {
        Check::None
    } else {
        Check::Bad
    };
    if data_check == Check::Bad {
        w.problem(at, format!("file {name}: data checksum is wrong"));
    }
    let state = if erase == 0xFF { !raw_state } else { raw_state };
    // The highest bit set is the state it's in now.
    let state = match state.checked_ilog2() {
        None => "unwritten",
        Some(0) => "being written",
        Some(1) => "header only",
        Some(2) => "valid",
        Some(3) => "marked for update",
        Some(4) => "deleted",
        Some(5) => "header invalid",
        Some(_) => "unknown state",
    };
    let mut f = File {
        at,
        name,
        kind,
        size,
        state,
        header,
        data: data_check,
        ui: None,
        sections: Vec::new(),
    };
    if (0x02..=0x0F).contains(&kind) {
        f.sections = sections(w, buf, pos + header_len, end, depth + 1);
        f.ui = ui_name(&f.sections);
    }
    Some(f)
}

fn ui_name(sections: &[Section]) -> Option<String> {
    sections.iter().find_map(|s| {
        if s.kind == 0x15 {
            Some(s.detail.clone())
        } else if s.volumes.is_empty() {
            ui_name(&s.sections)
        } else {
            None
        }
    })
}

/// The sections from `start` to `end` in `buf`.
fn sections(w: &mut Walker, buf: Buf, start: usize, end: usize, depth: usize) -> Vec<Section> {
    let d = buf.data;
    let mut out = Vec::new();
    if depth >= MAX_DEPTH {
        w.problem(buf.place(start), "sections nested too deep; stopped here");
        return out;
    }
    let mut pos = start;
    while pos + 4 <= end {
        let at = buf.place(pos);
        let (Some(size24), Some(kind)) = (u24_at(d, pos), u8_at(d, pos + 3)) else {
            break;
        };
        let (size, header_len) = if size24 == 0xFF_FFFF {
            match u32_at(d, pos + 4) {
                Some(s) => (s as usize, 8),
                None => break,
            }
        } else {
            (size24 as usize, 4)
        };
        if size < header_len || pos.checked_add(size).is_none_or(|e| e > end) {
            w.problem(
                at,
                format!("section says it's {size} bytes, past the end of its file"),
            );
            break;
        }
        let body = pos + header_len;
        let section_end = pos + size;
        let mut s = Section {
            at,
            kind,
            size: size as u64,
            detail: String::new(),
            check: Check::None,
            sections: Vec::new(),
            volumes: Vec::new(),
        };
        match kind {
            0x01 => compression(w, buf, &mut s, body, section_end, depth),
            0x02 => guid_defined(w, buf, &mut s, pos, body, section_end, depth),
            0x03 => s.sections = sections(w, buf, body, section_end, depth + 1),
            0x14 => {
                let build = u16_at(d, body).unwrap_or(0);
                s.detail = format!(
                    "build {build}, {}",
                    utf16(&d[(body + 2).min(section_end)..section_end])
                );
            }
            0x15 => s.detail = utf16(&d[body..section_end]),
            0x17 => {
                let inner = Buf {
                    data: &d[..section_end],
                    from: buf.from,
                };
                match volume(w, inner, body, depth + 1) {
                    Some(v) => s.volumes.push(v),
                    None => w.problem(at, "volume-image section doesn't hold a volume"),
                }
            }
            0x18 => {
                if let Some(g) = guid_at(d, body) {
                    s.detail = g.to_string();
                }
            }
            _ => {}
        }
        out.push(s);
        // Sections are 4-byte aligned from the start of their file.
        match align(section_end - start, 4) {
            Some(next) => pos = start + next,
            None => break,
        }
    }
    out
}

/// Decompressed bytes go through here: under budget or not at all.
fn spend(w: &mut Walker, at: Place, claimed: u64) -> bool {
    if claimed > w.budget {
        w.problem(
            at,
            format!("would decompress {claimed} bytes, past what one walk allows"),
        );
        return false;
    }
    w.budget -= claimed;
    true
}

/// Sections inside decompressed `data`, which came from the section at `at`.
fn inside(w: &mut Walker, at: Place, data: &[u8], s: &mut Section, depth: usize) {
    let buf = Buf {
        data,
        from: Some(at.image),
    };
    s.sections = sections(w, buf, 0, data.len(), depth + 1);
}

fn compression(w: &mut Walker, buf: Buf, s: &mut Section, body: usize, end: usize, depth: usize) {
    let d = buf.data;
    let (Some(want), Some(kind)) = (u32_at(d, body), u8_at(d, body + 4)) else {
        w.problem(s.at, "compression section too short for its header");
        return;
    };
    let payload = &d[(body + 5).min(end)..end];
    match kind {
        0 => {
            s.detail = "not compressed".into();
            s.sections = sections(w, buf, body + 5, end, depth + 1);
        }
        1 => {
            // efi-compress allocates what its own header says, up to 64 MiB.
            let claimed = efi_compress::parse_header(payload).map_or(0, |h| h.original_size);
            if !spend(w, s.at, u64::from(want.max(claimed).min(64 << 20))) {
                return;
            }
            // "Standard" is EFI 1.1's or Tiano's; the header doesn't say
            // which. Take whichever gives the right length and sections
            // that read cleanly, EFI first, the way EDK2 does.
            let mut fallback = None;
            for (name, how) in [
                ("EFI", efi_compress::Compression::EfiStandard),
                ("Tiano", efi_compress::Compression::Tiano),
            ] {
                let Ok(out) = efi_compress::decompress(payload, how) else {
                    continue;
                };
                if out.len() != want as usize {
                    continue;
                }
                let mut trial = Walker {
                    problems: Vec::new(),
                    budget: w.budget,
                };
                let mut t = s.clone();
                inside(&mut trial, s.at, &out, &mut t, depth);
                if trial.problems.is_empty() {
                    s.detail = format!("{name}, {want} bytes");
                    s.sections = t.sections;
                    w.budget = trial.budget;
                    return;
                }
                fallback.get_or_insert((name, t, trial));
            }
            match fallback {
                Some((name, t, trial)) => {
                    s.detail = format!("{name}, {want} bytes");
                    s.sections = t.sections;
                    w.budget = trial.budget;
                    for p in trial.problems {
                        w.problem(p.at, p.what);
                    }
                }
                None => w.problem(s.at, "compressed section didn't decompress as EFI or Tiano"),
            }
        }
        other => w.problem(
            s.at,
            format!("compression type {other} isn't one the spec defines"),
        ),
    }
}

fn guid_defined(
    w: &mut Walker,
    buf: Buf,
    s: &mut Section,
    pos: usize,
    body: usize,
    end: usize,
    depth: usize,
) {
    let d = buf.data;
    let (Some(guid), Some(data_offset), Some(attributes)) =
        (guid_at(d, body), u16_at(d, body + 16), u16_at(d, body + 18))
    else {
        w.problem(s.at, "GUID-defined section too short for its header");
        return;
    };
    let data_at = pos + usize::from(data_offset);
    if data_at < body + 20 || data_at > end {
        w.problem(s.at, format!("{guid} section's data offset is outside it"));
        return;
    }
    let data = &d[data_at..end];
    match guid {
        LZMA => {
            s.detail = "LZMA".into();
            let Some(want) = lzma_claim(data) else {
                w.problem(
                    s.at,
                    "LZMA header asks for more than a firmware section needs",
                );
                return;
            };
            // An unknown size is paid for once it's known.
            if !spend(w, s.at, want.unwrap_or(0)) {
                return;
            }
            match efi_compress::decompress(data, efi_compress::Compression::Lzma) {
                Ok(out) => {
                    if want.is_none() && !spend(w, s.at, out.len() as u64) {
                        return;
                    }
                    s.detail = format!("LZMA, {} bytes", out.len());
                    inside(w, s.at, &out, s, depth);
                }
                Err(e) => w.problem(s.at, format!("LZMA section didn't decompress: {e}")),
            }
        }
        TIANO => {
            s.detail = "Tiano".into();
            let want = efi_compress::parse_header(data).map_or(0, |h| h.original_size);
            if !spend(w, s.at, u64::from(want.min(64 << 20))) {
                return;
            }
            match efi_compress::decompress(data, efi_compress::Compression::Tiano) {
                Ok(out) => {
                    s.detail = format!("Tiano, {} bytes", out.len());
                    inside(w, s.at, &out, s, depth);
                }
                Err(e) => w.problem(s.at, format!("Tiano section didn't decompress: {e}")),
            }
        }
        CRC32 => {
            s.detail = "CRC32".into();
            match u32_at(d, body + 20) {
                Some(want) if crc32fast::hash(data) == want => s.check = Check::Good,
                Some(_) => {
                    s.check = Check::Bad;
                    w.problem(s.at, "CRC32 section's CRC is wrong");
                }
                None => w.problem(s.at, "CRC32 section too short for its CRC"),
            }
            s.sections = sections(w, buf, data_at, end, depth + 1);
        }
        LZMA_F86 => s.detail = "LZMA with x86 filter, not read in the spike".into(),
        BROTLI => s.detail = "Brotli, not read in the spike".into(),
        // Not marked as needing processing: the data is plain sections.
        _ if attributes & 0x01 == 0 => {
            s.detail = guid.to_string();
            s.sections = sections(w, buf, data_at, end, depth + 1);
        }
        _ => s.detail = format!("{guid}, not read"),
    }
}

/// The output size an LZMA header claims (None inside: it doesn't say),
/// or None if decompressing would need more than [`LZMA_LIMIT`]. With a
/// size, lzma-rust2 shrinks the dictionary to fit it; without one, it
/// allocates the whole dictionary the header asks for.
fn lzma_claim(data: &[u8]) -> Option<Option<u64>> {
    let dict = u64::from(u32_at(data, 1)?);
    let size = u64_at(data, 5)?;
    if size == u64::MAX {
        (dict <= LZMA_LIMIT).then_some(None)
    } else {
        (size <= LZMA_LIMIT).then_some(Some(size))
    }
}

fn check(c: Check, what: &str) -> String {
    match c {
        Check::Bad => format!(" BAD {what}"),
        _ => String::new(),
    }
}

/// The report as an indented listing, for a person.
pub fn summary(report: &Report) -> String {
    use std::fmt::Write;
    fn volume(out: &mut String, v: &Volume, depth: usize) {
        let pad = "  ".repeat(depth);
        let fs = match v.file_system {
            g if g == FFS2 => "FFS2".to_string(),
            g if g == FFS3 => "FFS3".to_string(),
            g if g == NVRAM => "NVRAM".to_string(),
            g => g.to_string(),
        };
        let name = v.name.map(|n| format!(" {n}")).unwrap_or_default();
        let _ = writeln!(
            out,
            "{pad}volume at {}, {:#x} bytes, {fs}{name}, {} files, {:#x} free{}",
            v.at,
            v.length,
            v.files.len(),
            v.free,
            check(v.header, "header checksum")
        );
        for f in &v.files {
            if f.kind == 0xF0 {
                continue;
            }
            let _ = writeln!(
                out,
                "{pad}  {} {} {} {:#x} {}{}{}{}",
                f.at,
                f.name,
                file_kind(f.kind),
                f.size,
                f.ui.as_deref().unwrap_or(""),
                if f.state == "valid" {
                    String::new()
                } else {
                    format!(" ({})", f.state)
                },
                check(f.header, "header checksum"),
                check(f.data, "data checksum"),
            );
            sections(out, &f.sections, depth + 2);
        }
    }
    fn sections(out: &mut String, list: &[Section], depth: usize) {
        for s in list {
            if matches!(s.kind, 0x01 | 0x02) {
                let _ = writeln!(
                    out,
                    "{}{} section at {}: {}{}",
                    "  ".repeat(depth),
                    section_kind(s.kind),
                    s.at,
                    s.detail,
                    check(s.check, "CRC")
                );
            }
            sections(out, &s.sections, depth + 1);
            for v in &s.volumes {
                volume(out, v, depth + 1);
            }
        }
    }
    let mut out = String::new();
    for r in &report.regions {
        let _ = writeln!(
            out,
            "region {} {}: {:#x}..={:#x}{}",
            r.index,
            r.kind,
            r.base,
            r.limit,
            if r.erased { " (erased)" } else { "" }
        );
    }
    for v in &report.volumes {
        volume(&mut out, v, 0);
    }
    let _ = writeln!(
        out,
        "{} volumes ({} in all), {} files, {} bytes decompressed, {} problems",
        report.volumes.len(),
        report.all_volumes().len(),
        report.files().len(),
        report.decompressed,
        report.problems.len()
    );
    for p in &report.problems {
        let _ = writeln!(out, "problem at {}: {}", p.at, p.what);
    }
    out
}

#[cfg(test)]
mod tests;
