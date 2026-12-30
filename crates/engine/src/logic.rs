//! Logic chip tests (minipro `-T`).
//!
//! minipro drives a 74- or 4000-series chip through the test vectors in its
//! `logicic.xml` and prints a grid: a row for each vector, a column for each
//! pin, and a `-` after every pin that didn't do what it should. The grid is
//! the same from all five programmers. A chip that fails is exit code 1, the
//! same as a test that couldn't run, so it's the grid that tells them apart.

use serde::{Deserialize, Serialize};

/// What a logic chip did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogicTest {
    /// How many pins the chip has.
    pub pins: u8,
    /// The test vectors, in order.
    pub vectors: Vec<LogicVector>,
}

/// One step of the test.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogicVector {
    /// A letter for each pin, pin 1 first: `0` and `1` are driven, `C` is
    /// pulsed, `L`, `H` and `Z` are what an output should be, `X` is left
    /// alone, `G` and `V` are power.
    pub expected: String,
    /// The pins that got it wrong, counting from 1.
    pub wrong: Vec<u8>,
}

impl LogicTest {
    /// How many times a pin got it wrong, over the whole test.
    pub fn errors(&self) -> usize {
        self.vectors.iter().map(|v| v.wrong.len()).sum()
    }

    /// Parse the grid. `None` when `stdout` isn't a whole one: every row has
    /// to have every pin.
    pub(crate) fn parse(stdout: &[u8]) -> Option<Self> {
        let text = strip_colours(&String::from_utf8_lossy(stdout));
        let mut lines = text.lines().filter(|line| !line.trim().is_empty());
        let header = lines.next()?;
        let numbers: Vec<u8> = header
            .split_whitespace()
            .map(|n| n.parse().ok())
            .collect::<Option<_>>()?;
        if numbers.is_empty() || !numbers.iter().copied().eq(1..=numbers.len() as u8) {
            return None;
        }
        let vectors = lines
            .enumerate()
            .map(|(i, line)| {
                let (id, cells) = line.split_once(": ")?;
                if id.trim().parse::<usize>().ok()? != i {
                    return None;
                }
                parse_cells(cells, numbers.len())
            })
            .collect::<Option<Vec<_>>>()?;
        (!vectors.is_empty()).then_some(Self {
            pins: numbers.len() as u8,
            vectors,
        })
    }
}

/// A row's cells: a letter, then `-` for a wrong pin or a space.
fn parse_cells(cells: &str, pins: usize) -> Option<LogicVector> {
    let mut vector = LogicVector {
        expected: String::with_capacity(pins),
        wrong: Vec::new(),
    };
    for cell in cells.split_whitespace() {
        let mut letters = cell.chars();
        let letter = letters.next().filter(|c| "01LHCZXGV".contains(*c))?;
        vector.expected.push(letter);
        match letters.as_str() {
            "" => {}
            "-" => vector.wrong.push(vector.expected.len() as u8),
            _ => return None,
        }
    }
    (vector.expected.len() == pins).then_some(vector)
}

/// `text` without the terminal colours minipro puts round every pin.
fn strip_colours(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('\u{1b}') {
        out.push_str(&rest[..at]);
        let code = &rest[at..];
        rest = code.find('m').map_or("", |end| &code[end + 1..]);
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The grid as `t48_logic_ic_test()` in `t48.c` prints it: not captured
    /// from a programmer.
    fn grid(pins: usize, rows: &[&[&str]]) -> String {
        let mut text = String::from("      ");
        for pin in 1..=pins {
            text += &format!("{pin:<3}");
        }
        text.push('\n');
        for (i, row) in rows.iter().enumerate() {
            text += &format!("{i:04}: ");
            for cell in *row {
                let wrong = cell.ends_with('-');
                let colour = if wrong { "\u{1b}[0;91m" } else { "\u{1b}[0m" };
                text += &format!("{colour}{}{} ", &cell[..1], if wrong { '-' } else { ' ' });
            }
            text += "\u{1b}[0m\n";
        }
        text
    }

    #[test]
    fn a_grid_parses_with_the_wrong_pins() {
        let text = grid(4, &[&["0", "L", "G", "V"], &["1", "H-", "G", "V"]]);
        let test = LogicTest::parse(text.as_bytes()).unwrap();
        assert_eq!(test.pins, 4);
        assert_eq!(test.vectors[0].expected, "0LGV");
        assert_eq!(test.vectors[1].expected, "1HGV");
        assert_eq!(test.vectors[1].wrong, [2]);
        assert_eq!(test.errors(), 1);
    }

    #[test]
    fn two_digit_pins_and_every_letter_parse() {
        let row = ["0", "1", "L", "H", "C", "Z", "X", "G", "0", "1", "L-", "V"];
        let test = LogicTest::parse(grid(12, &[&row]).as_bytes()).unwrap();
        assert_eq!(test.vectors[0].expected, "01LHCZXG01LV");
        assert_eq!(test.vectors[0].wrong, [11]);
    }

    #[test]
    fn half_a_grid_is_no_result() {
        let short_row = "      1  2  \n0000: 0  \n";
        let bad_letter = "      1  2  \n0000: 0  Q  \n";
        let skipped = "      1  2  \n0001: 0  L  \n";
        for text in [
            "",
            "Read failed\n",
            "      1  2  \n",
            short_row,
            bad_letter,
            skipped,
        ] {
            assert_eq!(LogicTest::parse(text.as_bytes()), None, "{text:?}");
        }
    }
}
