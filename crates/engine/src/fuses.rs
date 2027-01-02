//! Fuses, configuration words and lock bits.
//!
//! minipro reads and writes them as text, a `name = 0x62` a line (`-c
//! config`). [`FuseSet`] is that text parsed and sorted into its three
//! sections. Four things about minipro shape how they're written:
//!
//! - **A write that doesn't take still ends well.** `write_fuses()` in
//!   `main.c` prints "Fuses verify error!" and then carries on to "OK" and
//!   exit code 0. So every write is followed by a verify run (`-m`), which
//!   does fail.
//! - **A write is of everything** unless `--fuses` or `--lock` narrows it.
//!   One [`FuseSection`] is written at a time, and never without the flag.
//! - **A name that's missing from the text can crash it**, so a write always
//!   has every name in the section ([`check_change`]).
//! - **Later minipro breaks AVR fuses** (upstream #382 and #388), reading as
//!   well as writing. Only the bundled 0.7.4 is used for them: see
//!   [`MiniproBinary::knows_fuses`](crate::MiniproBinary::knows_fuses).

use serde::{Deserialize, Serialize};

use crate::{EngineError, EngineResult};

/// How a microcontroller's fuses work, as far as the user has to know.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FuseFamily {
    /// AVR: fuse bytes, and lock bits of their own.
    Avr,
    /// PIC: configuration words. Code protection is some of their bits, and
    /// erasing the chip resets them.
    Pic,
    /// AT89 (8051): lock bits, and on some a fuse byte.
    At89,
}

impl FuseFamily {
    /// The family of the chips minipro drives with `protocol`. Some of them
    /// have no fuses in minipro's database, which only a read finds out.
    pub(crate) fn of(protocol: Option<u32>) -> Option<Self> {
        // As with the EEPROM list, both generations' numbering at once.
        match protocol? {
            0x1d | 0x1e | 0x71 | 0x73 => Some(Self::Avr),
            0x17..=0x1a | 0x62..=0x65 => Some(Self::Pic),
            0x1f | 0x21 | 0x74 | 0x84 => Some(Self::At89),
            _ => None,
        }
    }
}

/// Whether `program`, all of a PIC's, is what an erased one reads as. Its
/// words are 12, 14 or 16 bits wide, and the bits it doesn't have read as 0.
pub fn is_erased_pic(program: &[u8]) -> bool {
    [0x0fff_u16, 0x3fff, 0xffff].iter().any(|word| {
        !program.is_empty() && program.chunks(2).all(|bytes| bytes == word.to_le_bytes())
    })
}

/// A part of the fuses that can be written by itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FuseSection {
    /// Fuse bytes or configuration words.
    Fuses,
    /// Lock bits.
    Lock,
}

impl FuseSection {
    /// The flag that keeps minipro to this section.
    pub(crate) fn as_minipro_arg(self) -> &'static str {
        match self {
            Self::Fuses => "--fuses",
            Self::Lock => "--lock",
        }
    }
}

/// One fuse byte, configuration word or set of lock bits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fuse {
    /// minipro's name for it: `lfuse`, `word1`, `lock`.
    pub name: String,
    pub value: u16,
    /// How many hex digits it has: 2 for a byte, 4 for a word.
    pub digits: u8,
}

/// Everything `-c config` reads, by section.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FuseSet {
    pub fuses: Vec<Fuse>,
    /// User ID locations. Read only here.
    pub user_id: Vec<Fuse>,
    pub lock: Vec<Fuse>,
}

impl FuseSet {
    /// Parse what `-c config -r -` prints.
    pub fn parse(text: &[u8]) -> EngineResult<Self> {
        let text = String::from_utf8_lossy(text);
        let mut set = Self::default();
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let fuse = parse_line(line).ok_or_else(|| {
                EngineError::Minipro(format!("can't make sense of the fuses: {line:?}"))
            })?;
            if fuse.name.starts_with("lock") {
                set.lock.push(fuse);
            } else if fuse.name.starts_with("user_id") {
                set.user_id.push(fuse);
            } else {
                set.fuses.push(fuse);
            }
        }
        Ok(set)
    }

    /// The fuses in `section`.
    pub fn section(&self, section: FuseSection) -> &[Fuse] {
        match section {
            FuseSection::Fuses => &self.fuses,
            FuseSection::Lock => &self.lock,
        }
    }

    /// Whether an AVR's lock bits stop its memories being read. The chip
    /// doesn't say so: it hands back `FF` for every byte, as if blank, and
    /// minipro ends well (#278).
    ///
    /// It takes both lock bits, LB1 and LB2. One of them only stops writes,
    /// and the rest are about the boot loader. They're bits 0 and 1 on most
    /// AVRs, and 1 and 2 on the AT90S and the oldest ATtinys. minipro knows
    /// which (the masks in `infoic.xml`) and doesn't tell, so either pair
    /// counts.
    pub fn avr_reads_locked(&self) -> bool {
        self.lock
            .iter()
            .any(|lock| lock.value & 0b011 == 0 || lock.value & 0b110 == 0)
    }
}

fn parse_line(line: &str) -> Option<Fuse> {
    let (name, value) = line.split_once('=')?;
    let (name, digits) = (name.trim(), value.trim().strip_prefix("0x")?);
    if name.is_empty() || !matches!(digits.len(), 2 | 4) {
        return None;
    }
    Some(Fuse {
        name: name.to_string(),
        value: u16::from_str_radix(digits, 16).ok()?,
        digits: digits.len() as u8,
    })
}

/// `fuses` as the text minipro takes. Every line ends in a newline: 0.7.4
/// looks for one.
pub(crate) fn to_text(fuses: &[Fuse]) -> String {
    fuses
        .iter()
        .map(|f| {
            format!(
                "{} = 0x{:0width$x}\n",
                f.name,
                f.value,
                width = f.digits.into()
            )
        })
        .collect()
}

/// Whether `new` can be written over `current`: the same names, each value
/// inside its width, and something different.
pub fn check_change(current: &[Fuse], new: &[Fuse]) -> EngineResult<()> {
    let shape =
        |fuses: &[Fuse]| -> Vec<_> { fuses.iter().map(|f| (f.name.clone(), f.digits)).collect() };
    if current.is_empty() || shape(current) != shape(new) {
        return Err(EngineError::InvalidInput(
            "those aren't the fuses this chip has. Read them again".into(),
        ));
    }
    if let Some(fuse) = new.iter().find(|f| f.digits < 4 && f.value > 0xff) {
        return Err(EngineError::InvalidInput(format!(
            "0x{:x} is too big for {}",
            fuse.value, fuse.name
        )));
    }
    if current == new {
        return Err(EngineError::InvalidInput(
            "the chip already holds those values".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fuse(name: &str, value: u16, digits: u8) -> Fuse {
        Fuse {
            name: name.into(),
            value,
            digits,
        }
    }

    #[test]
    fn both_builds_text_parses() {
        let avr = FuseSet {
            fuses: vec![fuse("lfuse", 0x62, 2), fuse("hfuse", 0xd9, 2)],
            user_id: vec![],
            lock: vec![fuse("lock", 0xff, 2)],
        };
        for text in [
            "lfuse = 0x62\nhfuse = 0xd9\nlock = 0xff\n",
            "lfuse=0x62\r\nhfuse=0xd9\r\nlock=0xff\r\n",
        ] {
            assert_eq!(FuseSet::parse(text.as_bytes()).unwrap(), avr, "{text}");
        }
        let pic = FuseSet::parse(b"word1 = 0x3fff\nuser_id0 = 0x3fff\n").unwrap();
        assert_eq!(pic.section(FuseSection::Fuses), [fuse("word1", 0x3fff, 4)]);
        assert_eq!(pic.user_id, [fuse("user_id0", 0x3fff, 4)]);
        assert!(pic.section(FuseSection::Lock).is_empty());
        for bad in [
            "lfuse",
            "lfuse = 62",
            "= 0x62",
            "lfuse = 0x6",
            "lfuse = 0xzz",
        ] {
            assert!(FuseSet::parse(bad.as_bytes()).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_both_lock_bits_stop_an_avr_being_read() {
        let locked = |value| {
            FuseSet {
                lock: vec![fuse("lock", value, 2)],
                ..FuseSet::default()
            }
            .avr_reads_locked()
        };
        // An ATmega328P's, and an AT90S's.
        assert!(locked(0xfc) && locked(0xc0) && locked(0xf9));
        // Open, no more writes, an Arduino's boot loader, and an AT90S with
        // no more writes.
        for open in [0xff, 0xfe, 0xcf, 0x0f, 0xfd] {
            assert!(!locked(open), "{open:#x}");
        }
        assert!(!FuseSet::default().avr_reads_locked());
    }

    #[test]
    fn an_erased_pic_is_all_ones_in_the_bits_it_has() {
        for erased in [[0xff, 0x0f], [0xff, 0x3f], [0xff, 0xff]] {
            assert!(is_erased_pic(&erased.repeat(4)), "{erased:?}");
        }
        assert!(!is_erased_pic(&[]));
        assert!(!is_erased_pic(&[0; 8]), "that's a protected one");
        assert!(!is_erased_pic(&[0xff, 0x3f, 0xff, 0x0f]));
        assert!(!is_erased_pic(&[0xff, 0x3f, 0x62, 0x00]));
        assert!(!is_erased_pic(&[0xff, 0x3f, 0xff]));
    }

    #[test]
    fn the_text_written_is_the_text_read() {
        let text = "word1 = 0x0f1c\nword2 = 0x3fff\n";
        let set = FuseSet::parse(text.as_bytes()).unwrap();
        assert_eq!(to_text(&set.fuses), text);
        assert_eq!(to_text(&[fuse("lfuse", 2, 2)]), "lfuse = 0x02\n");
    }

    #[test]
    fn a_change_has_every_fuse_and_changes_something() {
        let now = [fuse("lfuse", 0x62, 2), fuse("hfuse", 0xd9, 2)];
        let with = |lfuse| [fuse("lfuse", lfuse, 2), fuse("hfuse", 0xd9, 2)];
        check_change(&now, &with(0xe2)).unwrap();
        for bad in [&with(0x62)[..], &with(0x162), &now[..1], &[]] {
            let err = check_change(&now, bad).unwrap_err();
            assert!(matches!(err, EngineError::InvalidInput(_)), "{bad:?}");
        }
        assert!(check_change(&[], &[]).is_err());
    }
}
