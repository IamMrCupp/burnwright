//! The scanner and nothing else: what the app's binary already carries, to
//! take off `extract-spike`'s size and leave what unpacking adds.

fn main() {
    let report = inspect::scan(&[0xFF; 64]);
    println!(
        "baseline on {} {}: {} findings",
        std::env::consts::OS,
        std::env::consts::ARCH,
        report.findings.len()
    );
}
