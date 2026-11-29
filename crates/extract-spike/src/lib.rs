//! Throwaway, for #184: can burnwright unpack what Inspect finds without
//! anyone's tools but its own? SquashFS through `backhand`, EFI/Tiano
//! sections through `efi-compress`, both next to the scanner the app
//! already links. Lives on the spike branch only and is never merged.

use std::io::{Cursor, Read};

pub mod uefi;

use backhand::compression::{CompressionOptions, Compressor, Lz4};
use backhand::{FilesystemCompressor, FilesystemReader, FilesystemWriter, InnerNode, NodeHeader};

/// Where the filesystem sits in the made-up flash image.
pub const FS_AT: usize = 0x2_0000;
/// How long the made-up flash image is.
pub const FLASH_LEN: usize = 0x10_0000;

/// The compressions a SquashFS 4.0 image can use that `backhand` reads
/// here. LZO and LZMA are left out: see `Cargo.toml`.
pub const COMPRESSORS: [Compressor; 4] = [
    Compressor::Gzip,
    Compressor::Xz,
    Compressor::Zstd,
    Compressor::Lz4,
];

/// What a filesystem unpacked to, in memory.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Unpacked {
    /// Regular files: path and contents.
    pub files: Vec<(String, Vec<u8>)>,
    pub dirs: Vec<String>,
    /// Symlinks: path and target, never followed.
    pub symlinks: Vec<(String, String)>,
    /// Devices, pipes and sockets: listed, nothing to write.
    pub other: usize,
}

impl Unpacked {
    pub fn bytes(&self) -> usize {
        self.files.iter().map(|(_, data)| data.len()).sum()
    }
}

/// Noise that doesn't compress, the same for every `seed`.
pub fn pseudo_random(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..len)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 24) as u8
        })
        .collect()
}

/// Text that does compress: a config file's worth of lines, `len` long.
pub fn text(len: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(len + 64);
    let mut n = 0u32;
    while out.len() < len {
        out.extend_from_slice(format!("option wan_ifname eth{} # line {n}\n", n % 4).as_bytes());
        n += 1;
    }
    out.truncate(len);
    out
}

/// Something that compresses about as well as a router's root filesystem
/// (around 3:1): 1 KiB of noise, then 2 KiB of text, over and over.
pub fn binary_ish(len: usize) -> Vec<u8> {
    binary_ish_from(len, 7)
}

/// [`binary_ish`] with its own noise, so two of them don't compress into
/// each other.
pub fn binary_ish_from(len: usize, seed: u64) -> Vec<u8> {
    let noise = pseudo_random(len / 3 + 1024, seed);
    let words = text(2048);
    let mut out = Vec::with_capacity(len + 3072);
    for chunk in noise.chunks(1024) {
        if out.len() >= len {
            break;
        }
        out.extend_from_slice(chunk);
        out.extend_from_slice(&words);
    }
    out.truncate(len);
    out
}

/// The files the test filesystem holds, in path order.
pub fn contents(scale: usize) -> Vec<(String, Vec<u8>)> {
    vec![
        ("bin/busybox".into(), binary_ish(300 * 1024 * scale)),
        (
            "etc/banner".into(),
            b"burnwright extraction spike\n".to_vec(),
        ),
        ("etc/config/network".into(), text(40 * 1024 * scale)),
        (
            "www/index.html".into(),
            b"<html><body>router</body></html>\n".to_vec(),
        ),
    ]
}

fn compressor(id: Compressor) -> FilesystemCompressor {
    let options = match id {
        // lz4 is the one that has to say its options.
        Compressor::Lz4 => Some(CompressionOptions::Lz4(Lz4 {
            version: 1,
            flags: 0,
        })),
        _ => None,
    };
    FilesystemCompressor::new(id, options).expect("a compressor backhand knows")
}

/// A SquashFS 4.0 image holding `contents(scale)`, an empty folder, and a
/// symlink that points out of the filesystem.
pub fn squashfs(id: Compressor, scale: usize) -> Vec<u8> {
    let mut fs = FilesystemWriter::default();
    fs.set_compressor(compressor(id));
    fs.set_time(1_700_000_000);
    fs.set_only_root_id();
    // No 4 KiB padding: a cut-off test should cut the filesystem, not its padding.
    fs.set_no_padding();
    let header = NodeHeader::new(0o644, 0, 0, 1_700_000_000);
    let dir = NodeHeader::new(0o755, 0, 0, 1_700_000_000);
    fs.push_dir_all("var/empty", dir).unwrap();
    for (path, data) in contents(scale) {
        if let Some(parent) = std::path::Path::new(&path).parent()
            && !parent.as_os_str().is_empty()
        {
            let _ = fs.push_dir_all(parent, dir);
        }
        fs.push_file(Cursor::new(data), &path, header).unwrap();
    }
    fs.push_symlink("../../../../etc/passwd", "etc/escape", header)
        .unwrap();
    let mut out = Cursor::new(Vec::new());
    fs.write(&mut out).unwrap();
    out.into_inner()
}

/// A made-up 1 MiB flash dump: erased, with `fs` at [`FS_AT`].
pub fn flash(fs: &[u8]) -> Vec<u8> {
    let len = FLASH_LEN.max(FS_AT + fs.len());
    let mut image = vec![0xFF_u8; len];
    image[FS_AT..FS_AT + fs.len()].copy_from_slice(fs);
    image
}

/// Every file, folder and link in the SquashFS that starts at `offset` in
/// `image`, with each file read whole.
pub fn unpack(image: &[u8], offset: u64) -> Result<Unpacked, String> {
    let fs = FilesystemReader::from_reader_with_offset(Cursor::new(image), offset)
        .map_err(|e| e.to_string())?;
    let mut out = Unpacked::default();
    for node in fs.files() {
        // backhand builds each path as a `PathBuf`, so on Windows its parts
        // are joined with `\`. Taken apart and joined with `/` here, the way
        // the filesystem itself spells them.
        let path = node
            .fullpath
            .components()
            .filter_map(|part| match part {
                std::path::Component::Normal(name) => Some(name.to_string_lossy()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("/");
        match &node.inner {
            InnerNode::File(file) => {
                let mut data = Vec::new();
                fs.file(file)
                    .reader_checked()
                    .map_err(|e| e.to_string())?
                    .read_to_end(&mut data)
                    .map_err(|e| e.to_string())?;
                out.files.push((path, data));
            }
            InnerNode::Dir(_) => out.dirs.push(path),
            InnerNode::Symlink(link) => out
                .symlinks
                .push((path, link.link.to_string_lossy().into_owned())),
            _ => out.other += 1,
        }
    }
    Ok(out)
}

/// An EFI/Tiano section: `efi-compress` either decodes it or says why not.
pub fn efi_decompress(src: &[u8]) -> Result<Vec<u8>, String> {
    efi_compress::decompress(src, efi_compress::Compression::Tiano).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests;
