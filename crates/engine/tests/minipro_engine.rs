//! [`MiniproEngine`] end to end against a fake minipro.
//!
//! The fake is this test binary itself, the same trick `process.rs` uses: run
//! with `BURNWRIGHT_FAKE_MINIPRO` set, it records its arguments and stdin,
//! replays a stderr fixture from `fixtures/minipro/`, writes canned stdout and
//! exits with a chosen code. The engine passes real minipro arguments
//! (`-p W25Q32BV@SOIC8 -r -`), which libtest would reject, so this target has
//! `harness = false` and a small runner of its own in `main`.
//!
//! Scenario variables take either one value for every call or a
//! `flag=value;flag=value` list picked by which flag the call has, so one
//! fake can answer `-k` and `-V` differently during a single `detect`.

use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use engine::route::{USB_DEVICE_ENV, USB_LIST_ENV};
use engine::{
    AlgorithmPaths, AlgorithmUser, Bench, ChipCatalog, ChipCheck, ChipId, ChipKind, ChipSocket,
    DeviceInfo, DeviceState, Engine, EngineError, FirmwareStatus, MemoryKind, MiniproBackend,
    MiniproBinary, MiniproBuild, MiniproEngine, MiniproLocator, MiniproRoutes, OpContext,
    Operation, Overrides, PinCheck, Probe, Programmer, ProgressEvent, SpiPins, SpiSpeed, Stage,
    WaiveReason,
};

mod common;
use common::run_tests;

const FAKE: &str = "BURNWRIGHT_FAKE_MINIPRO";
const FIXTURE: &str = "BURNWRIGHT_FAKE_FIXTURE";
const EXIT: &str = "BURNWRIGHT_FAKE_EXIT";
const STDOUT: &str = "BURNWRIGHT_FAKE_STDOUT";
const HANG: &str = "BURNWRIGHT_FAKE_HANG";
const ARGS_LOG: &str = "BURNWRIGHT_FAKE_ARGS_LOG";
const STDIN_LOG: &str = "BURNWRIGHT_FAKE_STDIN_LOG";
/// The programmers on the fake's USB bus, as `id=model` pairs split by `;`.
/// The fake then answers the way a bundled sidecar does.
const USB: &str = "BURNWRIGHT_FAKE_USB";
/// The models this fake's build can open.
const OPENS: &str = "BURNWRIGHT_FAKE_OPENS";

const PART: &str = "W25Q32BV@SOIC8";

fn main() {
    if std::env::var_os(FAKE).is_some() {
        fake_minipro();
    }
    run_tests(&[
        (
            "detect_reports_model_and_firmware",
            detect_reports_model_and_firmware,
        ),
        (
            "detect_reports_out_of_date_firmware",
            detect_reports_out_of_date_firmware,
        ),
        (
            "detect_reports_newer_firmware",
            detect_reports_newer_firmware,
        ),
        ("detect_without_a_programmer", detect_without_a_programmer),
        (
            "detect_survives_a_missing_database",
            detect_survives_a_missing_database,
        ),
        (
            "routed_detect_finds_a_t76_with_the_t76_build",
            routed_detect_finds_a_t76_with_the_t76_build,
        ),
        (
            "routed_detect_keeps_the_stable_build_for_a_t48",
            routed_detect_keeps_the_stable_build_for_a_t48,
        ),
        (
            "routed_detect_without_a_programmer",
            routed_detect_without_a_programmer,
        ),
        (
            "every_attached_programmer_is_listed_by_model",
            every_attached_programmer_is_listed_by_model,
        ),
        (
            "a_picked_programmer_is_the_only_one_used",
            a_picked_programmer_is_the_only_one_used,
        ),
        (
            "one_attached_programmer_is_not_asked_its_model",
            one_attached_programmer_is_not_asked_its_model,
        ),
        (
            "a_minipro_that_is_not_ours_offers_no_choice",
            a_minipro_that_is_not_ours_offers_no_choice,
        ),
        ("check_chip_reports_a_match", check_chip_reports_a_match),
        (
            "check_chip_reports_a_mismatch",
            check_chip_reports_a_mismatch,
        ),
        ("check_chip_without_a_chip_id", check_chip_without_a_chip_id),
        ("check_chip_runs_the_pin_test", check_chip_runs_the_pin_test),
        ("check_chip_reports_bad_pins", check_chip_reports_bad_pins),
        (
            "check_chip_without_a_programmer",
            check_chip_without_a_programmer,
        ),
        (
            "detect_spi_lists_the_parts_with_the_id",
            detect_spi_lists_the_parts_with_the_id,
        ),
        (
            "detect_spi_when_nothing_answers",
            detect_spi_when_nothing_answers,
        ),
        (
            "detect_spi_without_a_programmer",
            detect_spi_without_a_programmer,
        ),
        (
            "read_returns_stdout_and_streams_progress",
            read_returns_stdout_and_streams_progress,
        ),
        ("read_passes_the_memory_kind", read_passes_the_memory_kind),
        (
            "fuses_are_for_our_own_minipro_and_never_an_ordinary_write",
            fuses_are_for_our_own_minipro_and_never_an_ordinary_write,
        ),
        ("read_failure_is_reported", read_failure_is_reported),
        (
            "a_logic_test_tells_a_bad_chip_from_a_test_that_failed",
            a_logic_test_tells_a_bad_chip_from_a_test_that_failed,
        ),
        (
            "write_pipes_the_image_on_stdin",
            write_pipes_the_image_on_stdin,
        ),
        (
            "write_readback_mismatch_is_verify_failed",
            write_readback_mismatch_is_verify_failed,
        ),
        (
            "write_size_mismatch_is_reported",
            write_size_mismatch_is_reported,
        ),
        (
            "overrides_pass_minus_y_and_minus_s",
            overrides_pass_minus_y_and_minus_s,
        ),
        (
            "a_wrong_chip_id_stops_the_operation_with_its_own_error",
            a_wrong_chip_id_stops_the_operation_with_its_own_error,
        ),
        (
            "a_t76_without_an_algorithm_file_says_so_for_every_operation",
            a_t76_without_an_algorithm_file_says_so_for_every_operation,
        ),
        (
            "a_chosen_algorithm_file_goes_to_its_own_programmer_only",
            a_chosen_algorithm_file_goes_to_its_own_programmer_only,
        ),
        (
            "a_chosen_algorithm_file_that_is_gone_is_named",
            a_chosen_algorithm_file_that_is_gone_is_named,
        ),
        (
            "an_algorithm_file_without_the_chips_bitstream_says_so",
            an_algorithm_file_without_the_chips_bitstream_says_so,
        ),
        (
            "text_minipro_would_decode_never_reaches_it",
            text_minipro_would_decode_never_reaches_it,
        ),
        (
            "every_run_reports_its_command_line",
            every_run_reports_its_command_line,
        ),
        (
            "write_and_verify_refuse_empty_data",
            write_and_verify_refuse_empty_data,
        ),
        ("verify_ok", verify_ok),
        (
            "verify_mismatch_is_verify_failed",
            verify_mismatch_is_verify_failed,
        ),
        ("blank_check_blank", blank_check_blank),
        ("blank_check_not_blank", blank_check_not_blank),
        (
            "blank_check_not_blank_that_ends_well",
            blank_check_not_blank_that_ends_well,
        ),
        ("blank_check_erased_avr", blank_check_erased_avr),
        ("blank_check_locked_avr", blank_check_locked_avr),
        (
            "blank_check_error_is_an_error",
            blank_check_error_is_an_error,
        ),
        (
            "an_eeprom_write_leaves_the_rest_of_the_chip",
            an_eeprom_write_leaves_the_rest_of_the_chip,
        ),
        ("erase_runs_minus_e", erase_runs_minus_e),
        (
            "a_socket_write_through_the_bench_is_one_minipro_run",
            a_socket_write_through_the_bench_is_one_minipro_run,
        ),
        (
            "socket_operations_through_the_bench_run_minipro_once_each",
            socket_operations_through_the_bench_run_minipro_once_each,
        ),
        (
            "a_wrong_chip_still_stops_a_socket_operation",
            a_wrong_chip_still_stops_a_socket_operation,
        ),
        (
            "the_spi_speed_goes_on_every_chip_operation",
            the_spi_speed_goes_on_every_chip_operation,
        ),
        (
            "a_minipro_that_is_not_ours_gets_no_spi_speed",
            a_minipro_that_is_not_ours_gets_no_spi_speed,
        ),
        (
            "the_bench_sends_each_programmer_its_algorithm_file",
            the_bench_sends_each_programmer_its_algorithm_file,
        ),
        (
            "cancelling_a_write_flags_the_device",
            cancelling_a_write_flags_the_device,
        ),
        (
            "cancelling_an_erase_flags_the_device",
            cancelling_an_erase_flags_the_device,
        ),
        (
            "cancelling_a_read_leaves_the_device_unchanged",
            cancelling_a_read_leaves_the_device_unchanged,
        ),
        (
            "a_cancel_before_starting_runs_nothing",
            a_cancel_before_starting_runs_nothing,
        ),
        ("bad_part_names_run_nothing", bad_part_names_run_nothing),
        (
            "a_missing_binary_is_minipro_not_found",
            a_missing_binary_is_minipro_not_found,
        ),
        (
            "list_chips_parses_what_minipro_prints",
            list_chips_parses_what_minipro_prints,
        ),
        (
            "list_chips_reports_a_missing_database",
            list_chips_reports_a_missing_database,
        ),
        (
            "list_chips_for_a_programmer_minipro_does_not_know",
            list_chips_for_a_programmer_minipro_does_not_know,
        ),
        (
            "chip_info_parses_what_minipro_prints",
            chip_info_parses_what_minipro_prints,
        ),
        (
            "chip_info_asks_again_for_t48_availability",
            chip_info_asks_again_for_t48_availability,
        ),
        (
            "chip_info_survives_a_failed_second_ask",
            chip_info_survives_a_failed_second_ask,
        ),
        (
            "chip_info_for_an_unknown_chip",
            chip_info_for_an_unknown_chip,
        ),
        (
            "chip_info_for_an_entry_minipro_cannot_parse",
            chip_info_for_an_entry_minipro_cannot_parse,
        ),
        (
            "chip_info_reports_a_missing_database",
            chip_info_reports_a_missing_database,
        ),
        ("chip_info_refuses_bad_names", chip_info_refuses_bad_names),
        (
            "the_catalog_runs_minipro_once_per_list",
            the_catalog_runs_minipro_once_per_list,
        ),
        (
            "the_catalog_starts_over_for_another_minipro",
            the_catalog_starts_over_for_another_minipro,
        ),
        (
            "the_catalog_keeps_a_list_per_build",
            the_catalog_keeps_a_list_per_build,
        ),
        (
            "the_catalog_does_not_keep_a_failed_load",
            the_catalog_does_not_keep_a_failed_load,
        ),
    ]);
}

// ---------------------------------------------------------------------------
// The fake.

/// Pick this call's value from a scenario variable: a plain value applies to
/// every call; `flag=value;…` applies to calls that pass `flag`.
fn pick(var: &str, args: &[String]) -> Option<String> {
    let spec = std::env::var(var).ok()?;
    if !spec.contains('=') {
        return Some(spec);
    }
    spec.split(';').find_map(|entry| {
        let (flag, value) = entry.split_once('=')?;
        args.iter().any(|a| a == flag).then(|| value.to_string())
    })
}

fn fake_minipro() -> ! {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Ok(path) = std::env::var(ARGS_LOG) {
        let mut log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap();
        writeln!(log, "{}", args.join("\u{1f}")).unwrap();
    }
    if let Ok(path) = std::env::var(STDIN_LOG) {
        let mut input = Vec::new();
        io::stdin().read_to_end(&mut input).unwrap();
        fs::write(path, input).unwrap();
    }
    let mut err = io::stderr();
    if let Ok(bus) = std::env::var(USB) {
        let bus: Vec<_> = bus.split(';').filter_map(|d| d.split_once('=')).collect();
        if std::env::var(USB_LIST_ENV).as_deref() == Ok("1") {
            println!("burnwright-usb 1");
            for (id, _) in &bus {
                println!("{id}");
            }
            std::process::exit(0);
        }
        let want = std::env::var(USB_DEVICE_ENV).ok();
        let opens = std::env::var(OPENS).unwrap_or_default();
        let opened = bus.iter().find(|(id, model)| {
            want.as_deref().is_none_or(|w| w == *id) && opens.split(',').any(|m| m == *model)
        });
        let model = opened.map(|(_, model)| *model);
        match (model, args.iter().any(|a| a == "-k")) {
            (Some(model), true) => eprintln!("{}: {model}", model.to_lowercase()),
            (Some(model), false) => eprintln!("Found {model} 01.1.32 (0x120)"),
            (None, true) => eprintln!("[No programmer found]"),
            (None, false) => {
                eprintln!("No programmer found.");
                std::process::exit(1);
            }
        }
        std::process::exit(0);
    }
    if let Some(name) = pick(FIXTURE, &args) {
        let path = format!("{}/fixtures/minipro/{name}", env!("CARGO_MANIFEST_DIR"));
        let data = fs::read(&path).unwrap_or_else(|e| panic!("fixture {path}: {e}"));
        for chunk in data.chunks(11) {
            err.write_all(chunk).unwrap();
            err.flush().unwrap();
        }
    }
    if pick(HANG, &args).as_deref() == Some("1") {
        let mut percent = 0u8;
        loop {
            write!(err, "\r\x1b[KWriting  Code...  {percent:2}%").unwrap();
            err.flush().unwrap();
            percent = (percent + 1) % 100;
            thread::sleep(Duration::from_millis(20));
        }
    }
    if let Some(path) = pick(STDOUT, &args) {
        let mut out = io::stdout();
        out.write_all(&fs::read(path).unwrap()).unwrap();
        out.flush().unwrap();
    }
    let code = pick(EXIT, &args).map_or(0, |c| c.parse().unwrap());
    std::process::exit(code);
}

/// One test's fake minipro, with a scratch directory for its logs.
struct Fake {
    dir: PathBuf,
    binary: MiniproBinary,
}

impl Fake {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "burnwright-engine-it-{}-{name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let binary = MiniproBinary::new(std::env::current_exe().unwrap())
            .with_env(FAKE, "1")
            .with_env(ARGS_LOG, dir.join("args.log"))
            .with_env(STDIN_LOG, dir.join("stdin.bin"));
        Self { dir, binary }
    }

    fn set(mut self, key: &str, value: impl Into<OsString>) -> Self {
        self.binary = self.binary.clone().with_env(key, value);
        self
    }

    fn fixture(self, spec: &str) -> Self {
        self.set(FIXTURE, spec)
    }

    fn exit(self, spec: &str) -> Self {
        self.set(EXIT, spec)
    }

    fn stdout(self, data: &[u8]) -> Self {
        let path = self.dir.join("stdout.bin");
        fs::write(&path, data).unwrap();
        self.set(STDOUT, path)
    }

    fn hang(self) -> Self {
        self.set(HANG, "1")
    }

    fn engine(&self) -> MiniproEngine {
        MiniproEngine::new(self.binary.clone())
    }

    /// Every call's arguments, in order.
    fn calls(&self) -> Vec<Vec<String>> {
        let Ok(log) = fs::read_to_string(self.dir.join("args.log")) else {
            return Vec::new();
        };
        log.lines()
            .map(|l| l.split('\u{1f}').map(String::from).collect())
            .collect()
    }

    fn stdin(&self) -> Vec<u8> {
        fs::read(self.dir.join("stdin.bin")).unwrap()
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// A context that records every progress event.
fn recording() -> (OpContext, Arc<Mutex<Vec<ProgressEvent>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let ctx = OpContext::new().with_progress(move |e| sink.lock().unwrap().push(e));
    (ctx, events)
}

fn ctx() -> OpContext {
    OpContext::new()
}

// ---------------------------------------------------------------------------
// Tests.

fn detect_reports_model_and_firmware() {
    let fake = Fake::new("detect").fixture("-k=k_t48.stderr;-V=version_t48.stderr");
    let info = fake.engine().detect(&ctx()).unwrap();
    assert_eq!(
        info,
        DeviceInfo {
            programmer: "T48".into(),
            firmware: Some("01.1.32".into()),
            chip: None,
            firmware_status: None,
            firmware_expected: None,
            support_warning: Some("T48 support is not yet complete!".into()),
        }
    );
    assert_eq!(fake.calls(), vec![args(&["-k"]), args(&["-V"])]);
}

fn detect_reports_out_of_date_firmware() {
    let fake = Fake::new("detect-outdated")
        .fixture("-k=k_t48.stderr;-V=version_t48_firmware_outdated.stderr");
    let info = fake.engine().detect(&ctx()).unwrap();
    assert_eq!(
        info,
        DeviceInfo {
            programmer: "T48".into(),
            firmware: Some("00.1.03".into()),
            chip: None,
            firmware_status: Some(FirmwareStatus::OutOfDate),
            firmware_expected: Some("01.1.32".into()),
            support_warning: Some("T48 support is not yet complete!".into()),
        }
    );
}

fn detect_reports_newer_firmware() {
    let fake =
        Fake::new("detect-newer").fixture("-k=k_t48.stderr;-V=version_t48_firmware_newer.stderr");
    let info = fake.engine().detect(&ctx()).unwrap();
    assert_eq!(
        info,
        DeviceInfo {
            programmer: "T48".into(),
            firmware: Some("00.1.35".into()),
            chip: None,
            firmware_status: Some(FirmwareStatus::NewerThanExpected),
            firmware_expected: Some("01.1.32".into()),
            support_warning: Some("T48 support is not yet complete!".into()),
        }
    );
}

fn detect_without_a_programmer() {
    let fake = Fake::new("detect-none").fixture("-k=k_none.stderr");
    let err = fake.engine().detect(&ctx()).unwrap_err();
    assert_eq!(err, EngineError::NoProgrammer);
    assert_eq!(fake.calls(), vec![args(&["-k"])], "no -V after -k fails");
}

fn detect_survives_a_missing_database() {
    let fake = Fake::new("detect-nodb")
        .fixture("-k=k_t48.stderr;-V=version_t48_no_db.stderr")
        .exit("-V=1");
    let info = fake.engine().detect(&ctx()).unwrap();
    assert_eq!(info.programmer, "T48");
    assert_eq!(info.firmware.as_deref(), Some("01.1.32"));
}

fn routed_detect_finds_a_t76_with_the_t76_build() {
    // 0.7.4 doesn't know the T76's USB ID, so it sees no programmer.
    let stable = Fake::new("route-t76-stable").fixture("-k=k_none.stderr");
    let t76 = Fake::new("route-t76").fixture("-k=k_t76.stderr;-V=t76_firmware_outdated.stderr");
    let routes = MiniproRoutes::split(stable.binary.clone(), t76.binary.clone());
    let (info, build) = engine::route::detect(&routes, &ctx()).unwrap();
    assert_eq!(build, MiniproBuild::T76);
    assert_eq!(
        info,
        DeviceInfo {
            programmer: "T76".into(),
            firmware: Some("00.1.07".into()),
            chip: None,
            firmware_status: Some(FirmwareStatus::OutOfDate),
            firmware_expected: Some("00.1.17".into()),
            support_warning: Some("T76 support is experimental!".into()),
        }
    );
    assert_eq!(stable.calls(), vec![args(&["-k"])]);
    assert_eq!(t76.calls(), vec![args(&["-k"]), args(&["-V"])]);
}

fn routed_detect_keeps_the_stable_build_for_a_t48() {
    let stable = Fake::new("route-t48").fixture("-k=k_t48.stderr;-V=version_t48.stderr");
    let t76 = Fake::new("route-t48-t76").fixture("-k=k_t76.stderr");
    let routes = MiniproRoutes::split(stable.binary.clone(), t76.binary.clone());
    let (info, build) = engine::route::detect(&routes, &ctx()).unwrap();
    assert_eq!(
        (info.programmer.as_str(), build),
        ("T48", MiniproBuild::Stable)
    );
    assert_eq!(
        t76.calls(),
        Vec::<Vec<String>>::new(),
        "T76 build never ran"
    );
}

fn routed_detect_without_a_programmer() {
    let stable = Fake::new("route-none").fixture("-k=k_none.stderr");
    let t76 = Fake::new("route-none-t76").fixture("-k=k_none.stderr");
    let routes = MiniproRoutes::split(stable.binary.clone(), t76.binary.clone());
    let err = engine::route::detect(&routes, &ctx()).unwrap_err();
    assert_eq!(err, EngineError::NoProgrammer);
    assert_eq!(stable.calls(), vec![args(&["-k"])]);
    assert_eq!(t76.calls(), vec![args(&["-k"])]);
}

const T48_USB: &str = "a466:0a53@1-4.3";
const T76_USB: &str = "a466:1a86@2-4.3";

/// Both bundled builds, on a USB bus with `bus` on it.
fn sidecars(name: &str, bus: &str) -> (Fake, Fake, MiniproRoutes) {
    let fake = |build: &str, opens: &str| {
        let mut fake = Fake::new(&format!("{name}-{build}"));
        fake.binary = MiniproLocator::new()
            .sidecar(Some(std::env::current_exe().unwrap()))
            .locate()
            .unwrap()
            .with_env(FAKE, "1")
            .with_env(ARGS_LOG, fake.dir.join("args.log"));
        fake.set(USB, bus).set(OPENS, opens)
    };
    let stable = fake("stable", "T48");
    let t76 = fake("t76", "T48,T76");
    let routes = MiniproRoutes::split(stable.binary.clone(), t76.binary.clone());
    (stable, t76, routes)
}

fn every_attached_programmer_is_listed_by_model() {
    let (_stable, _t76, routes) = sidecars("usb-list", &format!("{T48_USB}=T48;{T76_USB}=T76"));
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let ctx = OpContext::new().with_progress(move |e| seen.lock().unwrap().push(e));
    let found = engine::route::attached(&routes, &ctx).unwrap();
    let rows: Vec<_> = found
        .iter()
        .map(|p| (p.id.as_str(), p.model.as_deref()))
        .collect();
    assert_eq!(rows, [(T48_USB, Some("T48")), (T76_USB, Some("T76"))]);
    assert!(events.lock().unwrap().is_empty(), "nothing in the log");
}

fn a_picked_programmer_is_the_only_one_used() {
    let bus = format!("{T48_USB}=T48;{T76_USB}=T76");
    let (_stable, _t76, routes) = sidecars("usb-pick", &bus);
    let model = |usb: Option<&str>| {
        engine::route::detect(&routes.clone().on_usb(usb), &ctx()).map(|(i, b)| (i.programmer, b))
    };
    // minipro's own order when nothing is picked.
    assert_eq!(model(None), Ok(("T48".into(), MiniproBuild::Stable)));
    assert_eq!(
        model(Some(T48_USB)),
        Ok(("T48".into(), MiniproBuild::Stable))
    );
    assert_eq!(model(Some(T76_USB)), Ok(("T76".into(), MiniproBuild::T76)));
    // Picked, then unplugged: no programmer, not the other one.
    assert_eq!(model(Some("a466:1a86@2-9")), Err(EngineError::NoProgrammer));

    // A chip operation is tied to it as well.
    let backend = |usb| MiniproBackend::new(routes.clone().on_usb(Some(usb)));
    let t76 = Probe::Xgecu {
        model: Some("T76".into()),
    };
    let on = |usb| {
        backend(usb)
            .engine(&t76)
            .unwrap()
            .check_chip(PART, false, &ctx())
            .map(|c| c.device.programmer)
    };
    assert_eq!(on(T76_USB), Ok("T76".to_string()));
    assert_eq!(on("a466:1a86@2-9"), Err(EngineError::NoProgrammer));
}

fn one_attached_programmer_is_not_asked_its_model() {
    let (stable, t76, routes) = sidecars("usb-one", &format!("{T48_USB}=T48"));
    let found = engine::route::attached(&routes, &ctx()).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].model, None);
    assert_eq!(stable.calls().len(), 1, "the list and nothing else");
    assert_eq!(t76.calls(), Vec::<Vec<String>>::new());
}

fn a_minipro_that_is_not_ours_offers_no_choice() {
    let mine = Fake::new("usb-mine").fixture("-k=k_t48.stderr;-V=version_t48.stderr");
    let routes = MiniproRoutes::single(mine.binary.clone());
    assert_eq!(engine::route::attached(&routes, &ctx()).unwrap(), []);
    assert_eq!(mine.calls(), Vec::<Vec<String>>::new(), "it never ran");
    assert_eq!(routes.clone().on_usb(Some(T76_USB)), routes);
}

fn check_chip_reports_a_match() {
    let fake = Fake::new("id-ok").fixture("t48_read_id.stderr");
    let check = fake.engine().check_chip(PART, false, &ctx()).unwrap();
    assert_eq!(
        check,
        ChipCheck {
            device: DeviceInfo {
                programmer: "T48".into(),
                firmware: Some("01.1.32".into()),
                chip: Some(PART.into()),
                support_warning: Some("T48 support is not yet complete!".into()),
                ..Default::default()
            },
            chip_id: Some(ChipId::Match {
                id: "0xEF4016".into()
            }),
            pins: None,
        }
    );
    assert_eq!(fake.calls(), vec![args(&["-p", PART, "-D"])]);
}

fn check_chip_reports_a_mismatch() {
    let fake = Fake::new("id-mismatch")
        .fixture("tl866ii_id_mismatch.stderr")
        .exit("1");
    let check = fake.engine().check_chip(PART, false, &ctx()).unwrap();
    assert_eq!(check.device.programmer, "TL866II+");
    assert_eq!(
        check.chip_id,
        Some(ChipId::Mismatch {
            expected: "0xEF4016".into(),
            found: "0xC22016".into(),
            detected: Some("MX25L3206E".into()),
        })
    );
}

fn check_chip_without_a_chip_id() {
    let fake = Fake::new("id-none")
        .fixture("t48_no_chip_id.stderr")
        .exit("1");
    let check = fake.engine().check_chip("AT28C256", false, &ctx()).unwrap();
    assert_eq!(check.chip_id, Some(ChipId::NoChipId));
}

fn check_chip_runs_the_pin_test() {
    let fake = Fake::new("pins-ok").fixture("tl866ii_pins_ok_read_id.stderr");
    let check = fake.engine().check_chip(PART, true, &ctx()).unwrap();
    assert_eq!(check.pins, Some(PinCheck::Passed));
    assert!(matches!(check.chip_id, Some(ChipId::Match { .. })));
    assert_eq!(fake.calls(), vec![args(&["-p", PART, "-D", "-z"])]);

    let fake = Fake::new("pins-unsupported").fixture("t48_pins_unsupported_read_id.stderr");
    let check = fake.engine().check_chip(PART, true, &ctx()).unwrap();
    assert_eq!(check.pins, Some(PinCheck::Unsupported));
}

fn check_chip_reports_bad_pins() {
    let fake = Fake::new("pins-bad")
        .fixture("tl866ii_pins_bad.stderr")
        .exit("1");
    let check = fake.engine().check_chip(PART, true, &ctx()).unwrap();
    assert_eq!(check.pins, Some(PinCheck::BadContact { pins: vec![3, 17] }));
    assert_eq!(check.chip_id, None);
}

fn check_chip_without_a_programmer() {
    let fake = Fake::new("id-noprog")
        .fixture("no_programmer.stderr")
        .exit("1");
    let err = fake.engine().check_chip(PART, false, &ctx()).unwrap_err();
    assert_eq!(err, EngineError::NoProgrammer);
}

/// The stdout fixture for `-a 8` with a W25Q32 in the socket.
fn autodetect_stdout() -> Vec<u8> {
    let path = format!(
        "{}/fixtures/minipro/t48_spi_autodetect_8.stdout",
        env!("CARGO_MANIFEST_DIR")
    );
    fs::read(&path).unwrap_or_else(|e| panic!("fixture {path}: {e}"))
}

fn detect_spi_lists_the_parts_with_the_id() {
    let fake = Fake::new("spi-auto")
        .fixture("t48_spi_autodetect.stderr")
        .stdout(&autodetect_stdout());
    let found = fake.engine().detect_spi(SpiPins::Eight, &ctx()).unwrap();
    assert_eq!(fake.calls(), vec![args(&["-a", "8"])]);
    assert_eq!(found.device.programmer, "T48");
    assert_eq!(found.device.chip, None);
    assert_eq!(found.id.as_deref(), Some("0xEF4016"));
    assert_eq!(found.chips.len(), 23);
    // Not only Winbond answers with Winbond's ID.
    assert_eq!(found.chips[0].name, "S25FL032K@SOIC8");
    let jv = found
        .chips
        .iter()
        .find(|c| c.name == "W25Q32JV@SOIC8")
        .expect("W25Q32JV@SOIC8 in the list");
    assert_eq!(jv.package.as_deref(), Some("SOIC8"));
    assert!(found.chips.iter().any(|c| c.name == "W25Q32BV(OTP)"));
}

fn detect_spi_when_nothing_answers() {
    let fake = Fake::new("spi-auto-none").fixture("t48_spi_autodetect_nothing.stderr");
    let found = fake.engine().detect_spi(SpiPins::Sixteen, &ctx()).unwrap();
    assert_eq!(fake.calls(), vec![args(&["-a", "16"])]);
    assert_eq!(found.id.as_deref(), Some("0xFFFFFF"));
    assert!(found.chips.is_empty());
}

fn detect_spi_without_a_programmer() {
    let fake = Fake::new("spi-auto-noprog")
        .fixture("no_programmer.stderr")
        .exit("1");
    let err = fake
        .engine()
        .detect_spi(SpiPins::Eight, &ctx())
        .unwrap_err();
    assert_eq!(err, EngineError::NoProgrammer);
}

fn read_returns_stdout_and_streams_progress() {
    // Binary-hostile bytes: NUL, CR/LF, 0xFF, a ':' that isn't HEX.
    let chip: Vec<u8> = (0..=255u8).chain(*b"\r\n:\x00\xff").collect();
    let fake = Fake::new("read")
        .fixture("t48_read_code.stderr")
        .stdout(&chip);
    let (ctx, events) = recording();
    let data = fake.engine().read(PART, MemoryKind::Code, &ctx).unwrap();
    assert_eq!(data, chip);
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "code", "-r", "-"])]
    );
    let events = events.lock().unwrap();
    assert!(events.contains(&ProgressEvent::Progress {
        stage: Stage::Read,
        percent: 50
    }));
    assert!(events.contains(&ProgressEvent::StageFinished {
        stage: Stage::Read,
        seconds: Some(3.27)
    }));
}

fn read_passes_the_memory_kind() {
    let fake = Fake::new("read-data").stdout(b"x");
    fake.engine().read(PART, MemoryKind::Data, &ctx()).unwrap();
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "data", "-r", "-"])]
    );
}

/// Only the bundled 0.7.4 is trusted with fuses, and no write of them goes
/// the ordinary way, which would take the lock bits along.
fn fuses_are_for_our_own_minipro_and_never_an_ordinary_write() {
    let fake = Fake::new("fuses").stdout(b"lfuse = 0x62\n");
    let own = fake.engine().read_fuse_text(PART, &ctx()).unwrap_err();
    assert!(matches!(own, EngineError::Unsupported(_)), "{own:?}");
    let err = fake
        .engine()
        .write(PART, MemoryKind::Config, b"lfuse = 0x62\n", &ctx())
        .unwrap_err();
    assert!(matches!(err, EngineError::InvalidInput(_)), "{err:?}");
    assert!(fake.calls().is_empty());

    let ours = MiniproEngine::new(fake.binary.clone().with_speed_option());
    assert_eq!(
        ours.read_fuse_text(PART, &ctx()).unwrap(),
        b"lfuse = 0x62\n"
    );
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "config", "-r", "-"])]
    );
}

/// A chip that fails is exit 1, like a test that couldn't run.
fn a_logic_test_tells_a_bad_chip_from_a_test_that_failed() {
    let good = b"      1  2  3  4  \n0000: \x1b[0m0  \x1b[0mL  \x1b[0mG  \x1b[0mV  \x1b[0m\n";
    let bad = b"      1  2  3  4  \n0000: \x1b[0m0  \x1b[0;91mL- \x1b[0mG  \x1b[0mV  \x1b[0m\n";
    let fake = Fake::new("logic-good").stdout(good);
    let test = fake.engine().logic_test("7400", &ctx()).unwrap();
    assert_eq!(test.errors(), 0);
    assert_eq!(fake.calls(), vec![args(&["-p", "7400", "-T"])]);

    let fake = Fake::new("logic-bad").stdout(bad).exit("1");
    let test = fake.engine().logic_test("7400", &ctx()).unwrap();
    assert_eq!(test.vectors[0].wrong, [2]);

    // No grid, or one that doesn't match how minipro ended.
    for (name, out, exit) in [
        ("none", &b""[..], "1"),
        ("odd-pass", &bad[..], "0"),
        ("odd-fail", &good[..], "1"),
    ] {
        let fake = Fake::new(&format!("logic-{name}")).stdout(out).exit(exit);
        assert!(fake.engine().logic_test("7400", &ctx()).is_err(), "{name}");
    }
}

fn read_failure_is_reported() {
    let fake = Fake::new("read-oc")
        .fixture("t48_read_overcurrent.stderr")
        .exit("1");
    let err = fake
        .engine()
        .read(PART, MemoryKind::Code, &ctx())
        .unwrap_err();
    assert_eq!(err, EngineError::Minipro("Overcurrent protection!".into()));
}

fn write_pipes_the_image_on_stdin() {
    let image: Vec<u8> = (0..4096u32).map(|i| (i * 7) as u8).collect();
    let fake = Fake::new("write").fixture("tl866ii_write_verify.stderr");
    let (ctx, events) = recording();
    fake.engine()
        .write(PART, MemoryKind::Code, &image, &ctx)
        .unwrap();
    assert_eq!(fake.stdin(), image);
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "code", "-w", "-"])]
    );
    let stages: Vec<Stage> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| match e {
            ProgressEvent::StageStarted { stage, .. } => Some(*stage),
            _ => None,
        })
        .collect();
    assert_eq!(stages, vec![Stage::Erase, Stage::Write, Stage::Verify]);
}

fn write_readback_mismatch_is_verify_failed() {
    let fake = Fake::new("write-vfail")
        .fixture("tl866ii_write_verify_fail.stderr")
        .exit("1");
    let err = fake
        .engine()
        .write(PART, MemoryKind::Code, b"\x12", &ctx())
        .unwrap_err();
    assert_eq!(
        err,
        EngineError::VerifyFailed(
            "Verification failed at address 0x0042: File=0x12, Device=0xFF".into()
        )
    );
}

fn write_size_mismatch_is_reported() {
    let fake = Fake::new("write-size")
        .fixture("tl866ii_size_mismatch.stderr")
        .exit("1");
    let err = fake
        .engine()
        .write(PART, MemoryKind::Code, &[0; 1024], &ctx())
        .unwrap_err();
    assert_eq!(
        err,
        EngineError::SizeMismatch {
            image: 1024,
            chip: 4_194_304,
        }
    );
}

fn overrides_pass_minus_y_and_minus_s() {
    let both = || {
        OpContext::new().with_overrides(Overrides {
            ignore_chip_id: true,
            ignore_size: true,
        })
    };
    let fake = Fake::new("override-write").fixture("tl866ii_write_verify.stderr");
    fake.engine()
        .write(PART, MemoryKind::Code, b"\x12", &both())
        .unwrap();
    let fake_verify = Fake::new("override-verify").fixture("t48_verify_ok.stderr");
    fake_verify
        .engine()
        .verify(PART, MemoryKind::Code, b"\x12", &both())
        .unwrap();
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-y", "-s", "-c", "code", "-w", "-"])]
    );
    assert_eq!(
        fake_verify.calls(),
        vec![args(&["-p", PART, "-y", "-s", "-c", "code", "-m", "-"])]
    );

    // No image, so no `-s`.
    let fake = Fake::new("override-rest").stdout(b"x");
    let engine = fake.engine();
    engine.read(PART, MemoryKind::Code, &both()).unwrap();
    // This minipro says nothing about the chip, so there's no answer either.
    engine.blank_check(PART, &both()).unwrap_err();
    engine.erase(PART, &both()).unwrap();
    assert_eq!(
        fake.calls(),
        vec![
            args(&["-p", PART, "-y", "-c", "code", "-r", "-"]),
            args(&["-p", PART, "-y", "-b"]),
            args(&["-p", PART, "-y", "-E"]),
        ]
    );
}

fn text_minipro_would_decode_never_reaches_it() {
    let fake = Fake::new("text-image").fixture("tl866ii_write_verify.stderr");
    let engine = fake.engine();
    let ctx = OpContext::new();
    for image in [
        &b":0100000041BE\n:00000001FF\n"[..],
        &b"S1040000410FAB\nS9030000FC\n"[..],
    ] {
        let err = engine
            .write(PART, MemoryKind::Code, image, &ctx)
            .unwrap_err();
        assert!(matches!(err, EngineError::InvalidInput(_)), "{err:?}");
        let err = engine
            .verify(PART, MemoryKind::Code, image, &ctx)
            .unwrap_err();
        assert!(matches!(err, EngineError::InvalidInput(_)), "{err:?}");
    }
    assert_eq!(fake.calls(), Vec::<Vec<String>>::new(), "minipro was run");
}

fn a_wrong_chip_id_stops_the_operation_with_its_own_error() {
    let mismatch = EngineError::ChipIdMismatch {
        expected: "0xEF4016".into(),
        found: "0xC22016".into(),
        detected: Some("MX25L3206E".into()),
    };
    let fake = Fake::new("id-mismatch")
        .fixture("tl866ii_invalid_chip_id.stderr")
        .exit("1");
    let engine = fake.engine();
    assert_eq!(
        engine.read(PART, MemoryKind::Code, &ctx()).unwrap_err(),
        mismatch
    );
    assert_eq!(
        engine
            .write(PART, MemoryKind::Code, b"\x12", &ctx())
            .unwrap_err(),
        mismatch
    );
    assert_eq!(engine.erase(PART, &ctx()).unwrap_err(), mismatch);
}

/// What a T76 prints for any chip operation with no `algorithm.xml` where
/// minipro looks. Captured from a real one (`capture-t76-algorithm.sh`).
fn a_t76_without_an_algorithm_file_says_so_for_every_operation() {
    let missing = || {
        EngineError::MissingAlgorithms(
            "/usr/local/share/minipro/algorithm.xml: No such file or directory".into(),
        )
    };
    let fake = |name: &str| {
        Fake::new(name)
            .fixture("t76_algorithm_missing.stderr")
            .exit("1")
    };
    let image = [0xA5u8; 64];

    let f = fake("alg-check");
    assert_eq!(
        f.engine().check_chip(PART, false, &ctx()).unwrap_err(),
        missing()
    );
    // `-a` loads its SPI bitstream from the same file (t76_spi_autodetect in
    // the T76 build). Not captured for `-a` itself.
    let f = fake("alg-spi-auto");
    assert_eq!(
        f.engine().detect_spi(SpiPins::Eight, &ctx()).unwrap_err(),
        missing()
    );
    let f = fake("alg-read");
    assert_eq!(
        f.engine().read(PART, MemoryKind::Code, &ctx()).unwrap_err(),
        missing()
    );
    let f = fake("alg-write");
    assert_eq!(
        f.engine()
            .write(PART, MemoryKind::Code, &image, &ctx())
            .unwrap_err(),
        missing()
    );
    let f = fake("alg-verify");
    assert_eq!(
        f.engine()
            .verify(PART, MemoryKind::Code, &image, &ctx())
            .unwrap_err(),
        missing()
    );
    let f = fake("alg-blank");
    assert_eq!(f.engine().blank_check(PART, &ctx()).unwrap_err(), missing());
    let f = fake("alg-erase");
    assert_eq!(f.engine().erase(PART, &ctx()).unwrap_err(), missing());
    // No file was set, so none was passed: minipro searched on its own.
    assert_eq!(f.calls(), vec![args(&["-p", PART, "-E"])]);
}

fn a_chosen_algorithm_file_goes_to_its_own_programmer_only() {
    let mut files = AlgorithmPaths::default();
    files.set(AlgorithmUser::T56, Some("/home/me/xgecu/t56.xml".into()));
    files.set(AlgorithmUser::T76, Some("/home/me/xgecu/t76.xml".into()));
    let stable = Fake::new("alg-route-stable").fixture("t48_read_id.stderr");
    let t76 = Fake::new("alg-route-t76").fixture("t48_read_id.stderr");
    let routes = MiniproRoutes::split(stable.binary.clone(), t76.binary.clone());
    let with_file = |file: &str, rest: &[&str]| {
        let mut call = args(&["--algorithms", file]);
        call.extend(args(rest));
        call
    };

    let engine = MiniproEngine::new(routes.for_operation(Some("T76"), &files));
    engine.check_chip(PART, false, &ctx()).unwrap();
    engine.erase(PART, &ctx()).unwrap();
    assert_eq!(
        t76.calls(),
        vec![
            with_file("/home/me/xgecu/t76.xml", &["-p", PART, "-D"]),
            with_file("/home/me/xgecu/t76.xml", &["-p", PART, "-E"])
        ]
    );

    // A T56 gets its own file on the stable build. A T48 on that same build
    // never sees one.
    for model in ["T56", "T48"] {
        MiniproEngine::new(routes.for_operation(Some(model), &files))
            .check_chip(PART, false, &ctx())
            .unwrap();
    }
    assert_eq!(
        stable.calls(),
        vec![
            with_file("/home/me/xgecu/t56.xml", &["-p", PART, "-D"]),
            args(&["-p", PART, "-D"])
        ]
    );

    // And the command line in the log shows it.
    let (ctx, events) = recording();
    MiniproEngine::new(routes.for_operation(Some("T56"), &files))
        .check_chip(PART, false, &ctx)
        .unwrap();
    let logged = events.lock().unwrap().iter().any(|event| {
        matches!(event, ProgressEvent::Command { line }
            if line.contains("--algorithms") && line.contains("/home/me/xgecu/t56.xml"))
    });
    assert!(logged, "{:?}", events.lock().unwrap());
}

/// minipro looks nowhere else once it's given a file, and names the one it
/// was given.
fn a_chosen_algorithm_file_that_is_gone_is_named() {
    let fake = Fake::new("alg-gone")
        .fixture("t76_algorithm_missing_override.stderr")
        .exit("1");
    let binary = fake
        .binary
        .clone()
        .with_algorithms(Some(std::path::PathBuf::from(
            "/opt/burnwright/missing/algorithm.xml",
        )));
    let err = MiniproEngine::new(binary)
        .check_chip(PART, false, &ctx())
        .unwrap_err();
    assert_eq!(
        err,
        EngineError::MissingAlgorithms(
            "/opt/burnwright/missing/algorithm.xml: No such file or directory".into()
        )
    );
    assert_eq!(
        err.to_string(),
        "minipro can't open the algorithm file: \
         /opt/burnwright/missing/algorithm.xml: No such file or directory"
    );
}

/// The file opened, and has nothing for this chip in it (here, minipro's own
/// logicic.xml passed as the algorithm file).
fn an_algorithm_file_without_the_chips_bitstream_says_so() {
    let fake = Fake::new("alg-unusable")
        .fixture("t76_algorithm_unusable.stderr")
        .exit("1");
    let binary = fake
        .binary
        .clone()
        .with_algorithms(Some(std::path::PathBuf::from(
            "/opt/burnwright/minipro-t76/logicic.xml",
        )));
    let engine = MiniproEngine::new(binary);
    let unusable = || EngineError::UnusableAlgorithms("No algorithm SPI25F11 was found.".into());
    assert_eq!(
        engine.read(PART, MemoryKind::Code, &ctx()).unwrap_err(),
        unusable()
    );
    assert_eq!(
        engine.check_chip(PART, false, &ctx()).unwrap_err(),
        unusable()
    );
}

fn every_run_reports_its_command_line() {
    let fake = Fake::new("command-line")
        .fixture("t48_read_code.stderr")
        .stdout(b"x");
    let (ctx, events) = recording();
    fake.engine().read(PART, MemoryKind::Code, &ctx).unwrap();
    let events = events.lock().unwrap();
    // First, before anything minipro prints.
    let ProgressEvent::Command { line } = &events[0] else {
        panic!("expected the command line first, got {:?}", events[0]);
    };
    assert!(
        line.ends_with(&format!(" -p {PART} -c code -r -")),
        "{line}"
    );
    let commands = events
        .iter()
        .filter(|e| matches!(e, ProgressEvent::Command { .. }))
        .count();
    assert_eq!(commands, 1);
}

fn write_and_verify_refuse_empty_data() {
    let fake = Fake::new("empty");
    let engine = fake.engine();
    assert!(matches!(
        engine.write(PART, MemoryKind::Code, &[], &ctx()),
        Err(EngineError::InvalidInput(_))
    ));
    assert!(matches!(
        engine.verify(PART, MemoryKind::Code, &[], &ctx()),
        Err(EngineError::InvalidInput(_))
    ));
    assert!(fake.calls().is_empty());
}

fn verify_ok() {
    let fake = Fake::new("verify").fixture("t48_verify_ok.stderr");
    let (ctx, events) = recording();
    fake.engine()
        .verify(PART, MemoryKind::Data, b"\x01\x02", &ctx)
        .unwrap();
    assert_eq!(fake.stdin(), b"\x01\x02");
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "data", "-m", "-"])]
    );
    assert!(events.lock().unwrap().iter().any(|e| matches!(
        e,
        ProgressEvent::StageStarted {
            stage: Stage::Verify,
            ..
        }
    )));
}

fn verify_mismatch_is_verify_failed() {
    let fake = Fake::new("verify-bad")
        .fixture("tl866ii_verify_mismatch.stderr")
        .exit("1");
    let err = fake
        .engine()
        .verify(PART, MemoryKind::Code, b"<", &ctx())
        .unwrap_err();
    assert!(matches!(err, EngineError::VerifyFailed(_)), "{err:?}");
}

fn blank_check_blank() {
    let fake = Fake::new("blank").fixture("t48_blank_check.stderr");
    assert!(fake.engine().blank_check(PART, &ctx()).unwrap().is_blank());
    assert_eq!(fake.calls(), vec![args(&["-p", PART, "-b"])]);
}

fn blank_check_not_blank() {
    let fake = Fake::new("not-blank")
        .fixture("t48_not_blank.stderr")
        .exit("1");
    assert!(!fake.engine().blank_check(PART, &ctx()).unwrap().is_blank());
}

/// minipro 0.7.4 on a chip with a program and its fuses at their defaults:
/// it finds the program, then loses that result to the fuse check's.
fn blank_check_not_blank_that_ends_well() {
    let fake = Fake::new("not-blank-ok").fixture("t48_not_blank.stderr");
    assert!(!fake.engine().blank_check(PART, &ctx()).unwrap().is_blank());
}

/// An ATmega328P on a T48, just erased and with its fuses as they come.
fn blank_check_erased_avr() {
    let fake = Fake::new("blank-avr")
        .fixture("t48_blank_check_avr.stderr")
        .exit("1");
    let check = fake.engine().blank_check(PART, &ctx()).unwrap();
    assert!(check.is_blank() && check.settings_changed, "{check:?}");
}

/// The same chip, locked with a program on it. Its memories read as blank.
fn blank_check_locked_avr() {
    let fake = Fake::new("locked-avr")
        .fixture("t48_blank_check_avr_locked.stderr")
        .exit("1");
    let check = fake.engine().blank_check(PART, &ctx()).unwrap();
    assert!(check.memory && !check.is_blank(), "{check:?}");
}

fn blank_check_error_is_an_error() {
    let fake = Fake::new("blank-err")
        .fixture("t48_read_overcurrent.stderr")
        .exit("1");
    let err = fake.engine().blank_check(PART, &ctx()).unwrap_err();
    assert_eq!(err, EngineError::Minipro("Overcurrent protection!".into()));
}

/// An XGecu probe naming `model`.
fn xgecu(model: &str) -> Probe {
    Probe::Xgecu {
        model: Some(model.into()),
    }
}

/// The app's write path: a socket session, the user's go-ahead in place of a
/// backup, then the write. minipro runs once, with the arguments the engine
/// sends when called directly: no `-D` first, no blank check, no backup.
fn a_socket_write_through_the_bench_is_one_minipro_run() {
    let image: Vec<u8> = (0..4096u32).map(|i| (i * 7) as u8).collect();
    let fake = Fake::new("bench-write").fixture("tl866ii_write_verify.stderr");
    let backend = MiniproBackend::new(MiniproRoutes::single(fake.binary.clone()));
    let backups = fake.dir.join("backups");
    let bench = Bench::new(&backups);

    let session = backend.socket_session(&xgecu("TL866II+"), PART).unwrap();
    let receipt = bench.waive_with_confirmation(&backend, &session).unwrap();
    assert_eq!(receipt.waived(), Some(WaiveReason::UserConfirmed));
    let (ctx, events) = recording();
    bench
        .write(&backend, &session, MemoryKind::Code, &image, &receipt, &ctx)
        .unwrap();

    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "code", "-w", "-"])]
    );
    assert_eq!(fake.stdin(), image);
    assert!(!backups.exists(), "a waived backup saves nothing");
    // The same stages reach the UI as before.
    let stages: Vec<Stage> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| match e {
            ProgressEvent::StageStarted { stage, .. } => Some(*stage),
            _ => None,
        })
        .collect();
    assert_eq!(stages, vec![Stage::Erase, Stage::Write, Stage::Verify]);
}

fn socket_operations_through_the_bench_run_minipro_once_each() {
    let bench = Bench::new(std::env::temp_dir().join("burnwright-engine-it-unused-backups"));
    let on = |fake: &Fake| MiniproBackend::new(MiniproRoutes::single(fake.binary.clone()));

    let chip: Vec<u8> = (0..=255u8).collect();
    let fake = Fake::new("bench-read")
        .fixture("t48_read_code.stderr")
        .stdout(&chip);
    let backend = on(&fake);
    let session = backend.socket_session(&xgecu("T48"), PART).unwrap();
    assert_eq!(
        bench
            .read(&backend, &session, MemoryKind::Code, &ctx())
            .unwrap(),
        chip
    );
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "code", "-r", "-"])]
    );

    let fake = Fake::new("bench-verify").fixture("t48_verify_ok.stderr");
    let backend = on(&fake);
    let session = backend.socket_session(&xgecu("T48"), PART).unwrap();
    bench
        .verify(&backend, &session, MemoryKind::Data, b"\x01\x02", &ctx())
        .unwrap();
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "data", "-m", "-"])]
    );

    let fake = Fake::new("bench-blank").fixture("t48_blank_check.stderr");
    let backend = on(&fake);
    let session = backend.socket_session(&xgecu("T48"), PART).unwrap();
    assert!(
        bench
            .blank_check(&backend, &session, &ctx())
            .unwrap()
            .is_blank()
    );
    assert_eq!(fake.calls(), vec![args(&["-p", PART, "-b"])]);

    let fake = Fake::new("bench-erase").fixture("t48_erase.stderr");
    let backend = on(&fake);
    let session = backend.socket_session(&xgecu("T48"), PART).unwrap();
    let receipt = bench.waive_with_confirmation(&backend, &session).unwrap();
    bench.erase(&backend, &session, &receipt, &ctx()).unwrap();
    assert_eq!(fake.calls(), vec![args(&["-p", PART, "-E"])]);
}

/// A socket session is opened without an ID check of its own, so the check
/// minipro makes inside the operation is the one that has to catch a wrong
/// chip, and the override still has to get past it.
fn a_wrong_chip_still_stops_a_socket_operation() {
    let bench = Bench::new(std::env::temp_dir().join("burnwright-engine-it-unused-backups"));
    let fake = Fake::new("bench-mismatch")
        .fixture("tl866ii_invalid_chip_id.stderr")
        .exit("1");
    let backend = MiniproBackend::new(MiniproRoutes::single(fake.binary.clone()));
    let session = backend.socket_session(&xgecu("TL866II+"), PART).unwrap();
    let err = bench
        .read(&backend, &session, MemoryKind::Code, &ctx())
        .unwrap_err();
    assert_eq!(
        err,
        EngineError::ChipIdMismatch {
            expected: "0xEF4016".into(),
            found: "0xC22016".into(),
            detected: Some("MX25L3206E".into()),
        }
    );
    assert_eq!(fake.calls().len(), 1);

    let fake = Fake::new("bench-mismatch-override")
        .fixture("t48_read_code.stderr")
        .stdout(b"x");
    let backend = MiniproBackend::new(MiniproRoutes::single(fake.binary.clone()));
    let session = backend.socket_session(&xgecu("TL866II+"), PART).unwrap();
    let ignoring = OpContext::new().with_overrides(Overrides {
        ignore_chip_id: true,
        ignore_size: false,
    });
    bench
        .read(&backend, &session, MemoryKind::Code, &ignoring)
        .unwrap();
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-y", "-c", "code", "-r", "-"])]
    );
}

fn the_spi_speed_goes_on_every_chip_operation() {
    let mut fake = Fake::new("spi-speed").stdout(b"x");
    fake.binary = fake.binary.clone().with_speed_option();
    let engine = fake.engine();
    let fast = OpContext::new().with_spi_speed(Some(SpiSpeed::Mhz7_5));
    engine.read(PART, MemoryKind::Code, &fast).unwrap();
    engine.write(PART, MemoryKind::Code, b"x", &fast).unwrap();
    engine.verify(PART, MemoryKind::Code, b"x", &fast).unwrap();
    // This minipro says nothing about the chip, so there's no answer either.
    engine.blank_check(PART, &fast).unwrap_err();
    engine.erase(PART, &fast).unwrap();
    // Nothing asked for: minipro is left to it.
    engine.erase(PART, &ctx()).unwrap();
    let speed = ["-p", PART, "-o", "speed=7.5"];
    let with = |rest: &[&str]| args(&[&speed, rest].concat());
    assert_eq!(
        fake.calls(),
        vec![
            with(&["-c", "code", "-r", "-"]),
            with(&["-c", "code", "-w", "-"]),
            with(&["-c", "code", "-m", "-"]),
            with(&["-b"]),
            with(&["-E"]),
            args(&["-p", PART, "-E"]),
        ]
    );
}

fn a_minipro_that_is_not_ours_gets_no_spi_speed() {
    // Later minipro refuses `-o speed`, and every operation would fail.
    let fake = Fake::new("spi-speed-own").stdout(b"x");
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let asking = OpContext::new()
        .with_spi_speed(Some(SpiSpeed::Mhz15))
        .with_progress(move |event| sink.lock().unwrap().push(event));
    fake.engine().read(PART, MemoryKind::Code, &asking).unwrap();
    assert_eq!(
        fake.calls(),
        vec![args(&["-p", PART, "-c", "code", "-r", "-"])]
    );
    assert!(seen.lock().unwrap().iter().any(
        |e| matches!(e, ProgressEvent::Info { message } if message.contains("SPI speed is left"))
    ));
}

fn the_bench_sends_each_programmer_its_algorithm_file() {
    let bench = Bench::new(std::env::temp_dir().join("burnwright-engine-it-unused-backups"));
    let stable = Fake::new("bench-alg-stable").fixture("t48_erase.stderr");
    let t76 = Fake::new("bench-alg-t76").fixture("t48_erase.stderr");
    let mut files = AlgorithmPaths::default();
    files.set(AlgorithmUser::T56, Some("/home/me/xgecu/t56.xml".into()));
    files.set(AlgorithmUser::T76, Some("/home/me/xgecu/t76.xml".into()));
    let backend = MiniproBackend::new(MiniproRoutes::split(
        stable.binary.clone(),
        t76.binary.clone(),
    ))
    .with_algorithms(files);
    let erase = |model: &str| {
        let session = backend.socket_session(&xgecu(model), PART).unwrap();
        let receipt = bench.waive_with_confirmation(&backend, &session).unwrap();
        bench.erase(&backend, &session, &receipt, &ctx()).unwrap();
    };
    let with_file = |file: &str| args(&["--algorithms", file, "-p", PART, "-E"]);

    erase("T76");
    assert_eq!(t76.calls(), vec![with_file("/home/me/xgecu/t76.xml")]);
    assert!(stable.calls().is_empty());

    // The T56 and the T48 share the stable build; only the T56 gets a file.
    erase("T56");
    erase("T48");
    assert_eq!(
        stable.calls(),
        vec![
            with_file("/home/me/xgecu/t56.xml"),
            args(&["-p", PART, "-E"])
        ]
    );
    assert_eq!(t76.calls().len(), 1);
}

/// minipro erases the whole chip before a write unless it's told not to, and
/// an EEPROM image must not cost the program.
fn an_eeprom_write_leaves_the_rest_of_the_chip() {
    let fake = Fake::new("write-eeprom").fixture("tl866ii_write_verify.stderr");
    fake.engine()
        .write(PART, MemoryKind::Data, &[1, 2, 3], &ctx())
        .unwrap();
    fake.engine()
        .write(PART, MemoryKind::Code, &[1, 2, 3], &ctx())
        .unwrap();
    assert_eq!(
        fake.calls(),
        vec![
            args(&["-p", PART, "-c", "data", "-e", "-w", "-"]),
            args(&["-p", PART, "-c", "code", "-w", "-"]),
        ]
    );
}

fn erase_runs_minus_e() {
    let fake = Fake::new("erase").fixture("t48_erase.stderr");
    let (ctx, events) = recording();
    fake.engine().erase(PART, &ctx).unwrap();
    assert_eq!(fake.calls(), vec![args(&["-p", PART, "-E"])]);
    assert!(
        events
            .lock()
            .unwrap()
            .contains(&ProgressEvent::StageFinished {
                stage: Stage::Erase,
                seconds: Some(0.93)
            })
    );
}

/// Run `op` against a fake that never finishes, cancel it once progress
/// shows up, and return the error.
fn cancel_mid_run(
    name: &str,
    op: impl FnOnce(&MiniproEngine, &OpContext) -> Result<(), EngineError>,
) -> EngineError {
    let fake = Fake::new(name).hang();
    let (tx, rx) = mpsc::channel();
    let ctx = OpContext::new().with_progress(move |e| {
        let _ = tx.send(e);
    });
    let cancel = ctx.cancel_handle();
    let watcher = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let event = rx
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("fake minipro reported progress");
            if matches!(event, ProgressEvent::Progress { .. }) {
                cancel.cancel();
                return Instant::now();
            }
        }
    });
    let err = op(&fake.engine(), &ctx).unwrap_err();
    let cancelled_at = watcher.join().unwrap();
    assert!(cancelled_at.elapsed() < Duration::from_secs(10));
    err
}

fn cancelling_a_write_flags_the_device() {
    let err = cancel_mid_run("cancel-write", |e, ctx| {
        e.write(PART, MemoryKind::Code, &[0xAA; 64], ctx)
    });
    assert_eq!(
        err,
        EngineError::Cancelled {
            operation: Operation::Write,
            device_state: DeviceState::MayBeInconsistent,
        }
    );
    assert!(err.device_may_be_inconsistent());
    assert_eq!(
        err.to_string(),
        "write cancelled: the device may be in an inconsistent state"
    );
}

fn cancelling_an_erase_flags_the_device() {
    let err = cancel_mid_run("cancel-erase", |e, ctx| e.erase(PART, ctx));
    assert!(err.device_may_be_inconsistent(), "{err:?}");
}

fn cancelling_a_read_leaves_the_device_unchanged() {
    let err = cancel_mid_run("cancel-read", |e, ctx| {
        e.read(PART, MemoryKind::Code, ctx).map(drop)
    });
    assert_eq!(
        err,
        EngineError::Cancelled {
            operation: Operation::Read,
            device_state: DeviceState::Unchanged,
        }
    );
}

fn a_cancel_before_starting_runs_nothing() {
    let fake = Fake::new("precancel").fixture("t48_erase.stderr");
    let ctx = OpContext::new();
    ctx.cancel_handle().cancel();
    let err = fake.engine().erase(PART, &ctx).unwrap_err();
    assert_eq!(
        err,
        EngineError::Cancelled {
            operation: Operation::Erase,
            device_state: DeviceState::Unchanged,
        }
    );
    assert!(fake.calls().is_empty());
}

fn bad_part_names_run_nothing() {
    let fake = Fake::new("badpart");
    let engine = fake.engine();
    for part in ["", "  ", "-E"] {
        assert!(
            matches!(
                engine.erase(part, &ctx()),
                Err(EngineError::InvalidInput(_))
            ),
            "{part:?}"
        );
    }
    assert!(fake.calls().is_empty());
}

fn a_missing_binary_is_minipro_not_found() {
    let engine = MiniproEngine::new(MiniproBinary::new(
        std::env::temp_dir().join("burnwright-no-such-minipro"),
    ));
    let err = engine.detect(&ctx()).unwrap_err();
    assert!(matches!(err, EngineError::MiniproNotFound(_)), "{err:?}");
}

// ---------------------------------------------------------------------------
// Chip list and chip info: output captured from the bundled minipro 0.7.4 by
// `fixtures/minipro/capture-chips.sh`.

/// A captured stdout from `fixtures/minipro/chips/`.
fn chip_stdout(name: &str) -> Vec<u8> {
    let path = format!(
        "{}/fixtures/minipro/chips/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    fs::read(&path).unwrap_or_else(|e| panic!("fixture {path}: {e}"))
}

/// A fake that answers `-l` with the captured W25Q32 list.
fn listing_fake(name: &str) -> Fake {
    Fake::new(name)
        .fixture("chips/list_t48_w25q32.stderr")
        .stdout(&chip_stdout("list_t48_w25q32.stdout"))
}

fn list_chips_parses_what_minipro_prints() {
    let fake = listing_fake("list");
    let list = fake.engine().list_chips(Programmer::T48, &ctx()).unwrap();
    assert_eq!(list.programmer(), Programmer::T48);
    assert_eq!(list.skipped_lines(), 0);
    let entry = list.get("w25q32bv@soic8").expect("W25Q32BV@SOIC8 listed");
    assert_eq!(entry.name, "W25Q32BV@SOIC8");
    assert_eq!(entry.package.as_deref(), Some("SOIC8"));
    // -q always, so minipro never looks for a programmer.
    assert_eq!(fake.calls(), vec![args(&["-q", "t48", "-l"])]);

    let fake = listing_fake("list-tl866a");
    fake.engine()
        .list_chips(Programmer::Tl866a, &ctx())
        .unwrap();
    assert_eq!(fake.calls(), vec![args(&["-q", "tl866a", "-l"])]);
}

fn list_chips_reports_a_missing_database() {
    // infoic.xml gone: minipro exits 0 and prints the logic ICs alone.
    let fake = Fake::new("list-noinfoic")
        .fixture("chips/list_t48_no_infoic.stderr")
        .stdout(&chip_stdout("list_t48_no_infoic.stdout"));
    assert_eq!(
        fake.engine().list_chips(Programmer::T48, &ctx()),
        Err(EngineError::MissingDatabase(
            "/opt/burnwright/missing/infoic.xml: No such file or directory".into()
        ))
    );
    // Both gone: exit 0 again, and nothing on stdout.
    let fake = Fake::new("list-nodb").fixture("chips/list_t48_no_database.stderr");
    let err = fake
        .engine()
        .list_chips(Programmer::T48, &ctx())
        .unwrap_err();
    assert!(matches!(err, EngineError::MissingDatabase(_)), "{err:?}");
    assert!(err.to_string().contains("logicic.xml"), "{err}");
}

fn list_chips_for_a_programmer_minipro_does_not_know() {
    let fake = Fake::new("list-t76")
        .fixture("chips/list_t76_unsupported.stderr")
        .exit("1");
    assert_eq!(
        fake.engine().list_chips(Programmer::T76, &ctx()),
        Err(EngineError::UnsupportedProgrammer("T76".into()))
    );
    assert_eq!(fake.calls(), vec![args(&["-q", "t76", "-l"])]);
}

fn chip_info_parses_what_minipro_prints() {
    let fake = Fake::new("info").fixture("chips/info_tl866ii_atmega328p_dip28.stderr");
    let info = fake
        .engine()
        .chip_info(Programmer::Tl866ii, " atmega328p@dip28 ", &ctx())
        .unwrap();
    assert_eq!(info.name, "ATMEGA328P@DIP28");
    assert_eq!(info.kind, ChipKind::Programmable);
    assert_eq!(info.package.as_deref(), Some("DIP28"));
    assert_eq!(info.socket, Some(ChipSocket::Dip { pins: 28 }));
    let memory = info.memory.expect("memory");
    assert_eq!((memory.bytes, memory.data_sizes), (Some(32768), vec![1024]));
    assert_eq!(
        info.available_on,
        [Programmer::Tl866ii, Programmer::T48, Programmer::T56]
    );
    assert_eq!(
        fake.calls(),
        vec![args(&["-q", "tl866ii", "-d", "atmega328p@dip28"])]
    );

    let fake = Fake::new("info-logic").fixture("chips/info_t48_7400.stderr");
    let info = fake
        .engine()
        .chip_info(Programmer::T48, "7400", &ctx())
        .unwrap();
    assert_eq!(info.kind, ChipKind::Logic);
    assert_eq!(info.memory, None);
    // No availability line at all: nothing to ask again about.
    assert_eq!(fake.calls().len(), 1);
}

fn chip_info_asks_again_for_t48_availability() {
    // 0.7.4 tells a T48 that every chip is "Available on: TL866A/CS".
    let fake = Fake::new("info-t48").fixture(
        "t48=chips/info_t48_w25q32bv_soic8.stderr;\
         tl866ii=chips/info_tl866ii_w25q32bv_soic8.stderr",
    );
    let info = fake
        .engine()
        .chip_info(Programmer::T48, PART, &ctx())
        .unwrap();
    assert_eq!(
        info.available_on,
        [Programmer::Tl866ii, Programmer::T48, Programmer::T56]
    );
    assert_eq!(info.is_available_on(Programmer::T48), Some(true));
    assert_eq!(info.read_buffer_size, Some(4096));
    assert_eq!(
        fake.calls(),
        vec![
            args(&["-q", "t48", "-d", PART]),
            args(&["-q", "tl866ii", "-d", PART]),
        ]
    );

    // The TL866A/CS has its own database, where that line is simply true.
    let fake = Fake::new("info-tl866a").fixture("chips/info_tl866a_w25q32bv.stderr");
    let info = fake
        .engine()
        .chip_info(Programmer::Tl866a, "W25Q32BV", &ctx())
        .unwrap();
    assert_eq!(info.available_on, [Programmer::Tl866a]);
    assert_eq!(fake.calls().len(), 1);
}

fn chip_info_survives_a_failed_second_ask() {
    let fake = Fake::new("info-t56")
        .fixture("t56=chips/info_t48_w25q32bv_soic8.stderr;tl866ii=no_programmer.stderr")
        .exit("tl866ii=1");
    let info = fake
        .engine()
        .chip_info(Programmer::T56, PART, &ctx())
        .unwrap();
    assert_eq!(info.name, PART);
    assert_eq!(info.available_on, [], "unknown beats wrong");
    assert_eq!(info.is_available_on(Programmer::T56), None);
    assert_eq!(fake.calls().len(), 2);
}

fn chip_info_for_an_unknown_chip() {
    let fake = Fake::new("info-unknown")
        .fixture("chips/info_t48_unknown.stderr")
        .exit("1");
    assert_eq!(
        fake.engine()
            .chip_info(Programmer::T48, "NOSUCHCHIP", &ctx()),
        Err(EngineError::UnknownChip("NOSUCHCHIP".into()))
    );
    assert_eq!(fake.calls().len(), 1);
}

fn chip_info_for_an_entry_minipro_cannot_parse() {
    // 0.7.4 prints "Device AT28C256E not found!" after the parse failure.
    // The chip is in the list, so it isn't an unknown chip.
    let fake = Fake::new("info-unparsable")
        .fixture("chips/info_t48_at28c256e_unparsable.stderr")
        .exit("1");
    assert_eq!(
        fake.engine()
            .chip_info(Programmer::T48, "AT28C256E", &ctx()),
        Err(EngineError::Minipro(
            "minipro can't read its database entry for AT28C256E: \
             An error occurred while parsing XML database."
                .into()
        ))
    );
    assert_eq!(fake.calls().len(), 1);
}

fn chip_info_reports_a_missing_database() {
    // minipro says "Device AT28C256 not found!" here too. It isn't the
    // chip that's missing.
    let fake = Fake::new("info-nodb")
        .fixture("chips/info_t48_no_database.stderr")
        .exit("1");
    assert_eq!(
        fake.engine().chip_info(Programmer::T48, "AT28C256", &ctx()),
        Err(EngineError::MissingDatabase(
            "/opt/burnwright/missing/logicic.xml: No such file or directory".into()
        ))
    );
}

fn chip_info_refuses_bad_names() {
    let fake = Fake::new("info-bad");
    for name in ["", "  ", "-E"] {
        assert!(
            matches!(
                fake.engine().chip_info(Programmer::T48, name, &ctx()),
                Err(EngineError::InvalidInput(_))
            ),
            "{name:?}"
        );
    }
    assert!(fake.calls().is_empty());
}

fn the_catalog_runs_minipro_once_per_list() {
    let fake = listing_fake("catalog");
    let engine = fake.engine();
    let catalog = ChipCatalog::new();
    let first = catalog.list(&engine, Programmer::T48, &ctx()).unwrap();
    let again = catalog.list(&engine, Programmer::T48, &ctx()).unwrap();
    assert!(Arc::ptr_eq(&first, &again));
    // Searches use the list in memory. A clone is the same catalog.
    for query in ["w", "w2", "w25", "w25q32bv soic"] {
        let hits = catalog
            .clone()
            .search(&engine, Programmer::T48, query, 5, &ctx())
            .unwrap();
        assert!(hits.total > 0, "{query}");
    }
    assert_eq!(fake.calls().len(), 1, "one minipro run for all of that");

    // Another programmer is another list.
    catalog.list(&engine, Programmer::T56, &ctx()).unwrap();
    catalog.list(&engine, Programmer::T56, &ctx()).unwrap();
    assert_eq!(
        fake.calls(),
        vec![args(&["-q", "t48", "-l"]), args(&["-q", "t56", "-l"]),]
    );

    catalog.clear();
    catalog.list(&engine, Programmer::T48, &ctx()).unwrap();
    assert_eq!(fake.calls().len(), 3);
}

fn the_catalog_starts_over_for_another_minipro() {
    let one = listing_fake("catalog-one");
    let two = Fake::new("catalog-two")
        .fixture("chips/list_tl866a_w25q32.stderr")
        .stdout(&chip_stdout("list_tl866a_w25q32.stdout"));
    let catalog = ChipCatalog::new();
    let from_one = catalog
        .list(&one.engine(), Programmer::T48, &ctx())
        .unwrap();
    // The user points burnwright at a different minipro: its databases are
    // its own, so the first one's list doesn't answer for it.
    let from_two = catalog
        .list(&two.engine(), Programmer::T48, &ctx())
        .unwrap();
    assert_ne!(from_one.len(), from_two.len());
    assert_eq!((one.calls().len(), two.calls().len()), (1, 1));
    catalog
        .list(&two.engine(), Programmer::T48, &ctx())
        .unwrap();
    assert_eq!(two.calls().len(), 1);
    // And back again reloads.
    catalog
        .list(&one.engine(), Programmer::T48, &ctx())
        .unwrap();
    assert_eq!(one.calls().len(), 2);
}

fn the_catalog_keeps_a_list_per_build() {
    // The stable build answers for the T48 and the T76 build for the T76.
    // Going back and forth between them doesn't reload either list.
    let stable = listing_fake("catalog-stable");
    let t76 = listing_fake("catalog-t76");
    let catalog = ChipCatalog::new();
    for _ in 0..3 {
        catalog
            .list(&stable.engine(), Programmer::T48, &ctx())
            .unwrap();
        catalog
            .list(&t76.engine(), Programmer::T76, &ctx())
            .unwrap();
    }
    assert_eq!((stable.calls().len(), t76.calls().len()), (1, 1));
}

fn the_catalog_does_not_keep_a_failed_load() {
    // The fake prints whatever is in stdout.bin: nothing at first.
    let fake = Fake::new("catalog-retry").stdout(b"");
    let engine = fake.engine();
    let catalog = ChipCatalog::new();
    let err = catalog.list(&engine, Programmer::T48, &ctx()).unwrap_err();
    assert!(matches!(err, EngineError::Minipro(_)), "{err:?}");
    fs::write(
        fake.dir.join("stdout.bin"),
        chip_stdout("list_t48_w25q32.stdout"),
    )
    .unwrap();
    let list = catalog.list(&engine, Programmer::T48, &ctx()).unwrap();
    assert!(list.get(PART).is_some());
    catalog.list(&engine, Programmer::T48, &ctx()).unwrap();
    assert_eq!(fake.calls().len(), 2, "the failure, then one good load");
}
