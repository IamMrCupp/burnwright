//! Tauri command surface.
//!
//! Device commands run the minipro CLI (issue #6). The ones that work on
//! chip memory (read, write, verify, blank check, erase) go through
//! [`engine::Bench`] on an [`engine::MiniproBackend`], so they run under the
//! same rules every later backend will (issue #36). The ones that are about
//! the programmer or a minipro feature of its own ([`detect`],
//! [`check_chip`]) call [`engine::MiniproEngine`]. Each is async and does its
//! work on a blocking thread, so a long write never stalls the UI. Every
//! device command takes:
//!
//! - `op_id`: an id the frontend picks, so [`cancel_operation`] can stop it.
//! - `on_progress`: a [`Channel`] that receives every [`ProgressEvent`].
//!
//! The commands that work on the chip (read, write, verify, blank check,
//! erase) also take `overrides`: the checks of minipro's the user chose to
//! turn off for that run, after seeing `chip_id_mismatch` or
//! `size_mismatch`. They take `spi_speed` too: how fast to clock an SPI
//! flash, or nothing to leave it to minipro.
//!
//! Only one device operation runs at a time on a probe; a second one fails
//! with `busy`. Every command here works on the XGecu programmer, so today
//! that's one at a time. Errors reach the frontend as a [`CommandError`] object (the `Err`
//! arm of the JS `invoke` promise). A cancelled write or erase carries
//! `device_state: "may_be_inconsistent"`. (The image commands still reject
//! with a plain string.)
//!
//! The chip commands ([`list_chips`], [`search_chips`], [`chip_info`]) read
//! minipro's chip database and never touch the programmer, so they take no
//! `op_id`, run alongside a device operation, and work with nothing plugged
//! in. The lists live in a Tauri-managed [`ChipCatalog`].
//!
//! A T56 or T76 needs XGecu's `algorithm.xml` before it can work on a chip,
//! and burnwright never supplies it. [`set_algorithm_path`] points minipro at
//! the user's own copy, one for each model; [`algorithm_file`] says whether
//! minipro will find one. An operation that fails for want of it rejects
//! with `missing_algorithms`, or `unusable_algorithms` when the file has
//! nothing for the chip.
//!
//! Chips that aren't in the programmer's socket (a laptop EC on its board)
//! are worked on through a session: see [`crate::session_commands`].
//!
//! The TS mirror of this surface lives in `src/lib/engine.ts`.

use std::path::PathBuf;

use engine::diagnose::Diagnosis;
use engine::{
    AlgorithmFile, AlgorithmSearch, AlgorithmUser, AttachedProgrammer, BackupReceipt, Bench,
    BlankCheck, ChipCatalog, ChipCheck, ChipInfo, ChipList, ChipRead, ChipSearch, DeviceInfo,
    DeviceState, Engine, EngineError, EngineResult, Fuse, FuseFamily, FuseSection, FuseSet,
    FuseStep, ImageFormat, LogicTest, MemoryKind, MiniproBackend, MiniproBuild, MiniproEngine,
    MiniproRoutes, MiniproSource, OpContext, Overrides, Probe, Programmer, ProgressEvent, Session,
    SpiDetect, SpiPins, SpiSpeed,
};
use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::Channel;

use crate::ops::DeviceOps;

/// An error as the frontend sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommandError {
    /// Machine-readable kind: `minipro`, `no_programmer`, `minipro_not_found`,
    /// `verify_failed`, `chip_id_mismatch`, `size_mismatch`, `invalid_input`,
    /// `unknown_chip`, `missing_database`, `missing_algorithms`,
    /// `unusable_algorithms`, `unsupported_programmer`, `busy`, `cancelled`
    /// or `not_implemented`. The backup layer (`engine::Bench`) adds
    /// `unsupported`, `backup_required`, `backup_failed`,
    /// `chip_locked`, `inconsistent_reads` and `target_changed`, the flashrom backend
    /// `flashrom`, `flashrom_not_found` and `no_chip`, and the scan of a dump
    /// (`inspect_commands`) `scan_failed`.
    pub kind: &'static str,
    /// Human-readable message.
    pub message: String,
    /// For `cancelled`: whether the chip may be partly written or erased.
    pub device_state: Option<DeviceState>,
}

impl From<EngineError> for CommandError {
    fn from(err: EngineError) -> Self {
        let (kind, device_state) = match &err {
            EngineError::NotImplemented(_) => ("not_implemented", None),
            EngineError::Minipro(_) => ("minipro", None),
            EngineError::NoProgrammer => ("no_programmer", None),
            EngineError::MiniproNotFound(_) => ("minipro_not_found", None),
            EngineError::VerifyFailed(_) => ("verify_failed", None),
            EngineError::ChipIdMismatch { .. } => ("chip_id_mismatch", None),
            EngineError::SizeMismatch { .. } => ("size_mismatch", None),
            EngineError::InvalidInput(_) => ("invalid_input", None),
            EngineError::UnknownChip(_) => ("unknown_chip", None),
            EngineError::MissingDatabase(_) => ("missing_database", None),
            EngineError::MissingAlgorithms(_) => ("missing_algorithms", None),
            EngineError::UnusableAlgorithms(_) => ("unusable_algorithms", None),
            EngineError::UnsupportedProgrammer(_) => ("unsupported_programmer", None),
            EngineError::Busy => ("busy", None),
            EngineError::Cancelled { device_state, .. } => ("cancelled", Some(*device_state)),
            EngineError::Unsupported(_) => ("unsupported", None),
            EngineError::BackupRequired(_) => ("backup_required", None),
            EngineError::BackupFailed(_) => ("backup_failed", None),
            EngineError::ChipLocked(_) => ("chip_locked", None),
            EngineError::InconsistentReads { .. } => ("inconsistent_reads", None),
            EngineError::TargetChanged { .. } => ("target_changed", None),
            EngineError::Flashrom(_) => ("flashrom", None),
            EngineError::FlashromNotFound(_) => ("flashrom_not_found", None),
            EngineError::NoChip(_) => ("no_chip", None),
        };
        Self {
            kind,
            message: err.to_string(),
            device_state,
        }
    }
}

pub(crate) type CommandResult<T> = Result<T, CommandError>;

/// The minipro backend as the app is set up right now: the binaries the
/// locator finds, and the user's algorithm files for a T56 and a T76.
pub(crate) fn minipro_backend(ops: &DeviceOps) -> CommandResult<MiniproBackend> {
    Ok(MiniproBackend::new(locate_routes(ops)?).with_algorithms(ops.algorithm_paths()))
}

/// Run one operation on the chip in the programmer's socket, through
/// [`Bench`]: find minipro, claim the programmer, open a session for `part`,
/// then run `op` on a blocking thread with progress going to `sink` and the
/// checks in `overrides` off, clocking an SPI flash at `spi_speed`.
///
/// The session is opened without a chip ID check of its own, because minipro
/// makes one at the start of every operation (see
/// [`MiniproBackend::socket_session`]). So this starts minipro exactly as
/// often as calling the engine directly did.
async fn run_on_chip<T, S, F>(
    ops: &DeviceOps,
    part: String,
    op_id: String,
    overrides: Overrides,
    spi_speed: Option<SpiSpeed>,
    sink: S,
    op: F,
) -> CommandResult<T>
where
    T: Send + 'static,
    S: Fn(ProgressEvent) + Send + Sync + 'static,
    F: FnOnce(&Bench, &MiniproBackend, &Session, &OpContext) -> EngineResult<T> + Send + 'static,
{
    let probe = ops.xgecu();
    let backend = minipro_backend(ops)?;
    let bench = ops.bench();
    let claimed = probe.clone();
    run_blocking(ops, op_id, &claimed, overrides, sink, move |ctx| {
        let session = backend.socket_session(&probe, &part)?;
        let ctx = ctx.clone().with_spi_speed(spi_speed);
        op(&bench, &backend, &session, &ctx)
    })
    .await
}

/// Run one minipro operation that [`Bench`] has no word for (the chip check
/// with its pin test): find minipro (the build the last detected programmer
/// needs, pointed at the user's algorithm file for it when it's a T56 or
/// T76), claim the programmer, then run `op` on a blocking thread with
/// progress going to `sink` and the checks in `overrides` off.
async fn run_op<T, S, F>(
    ops: &DeviceOps,
    op_id: String,
    overrides: Overrides,
    sink: S,
    op: F,
) -> CommandResult<T>
where
    T: Send + 'static,
    S: Fn(ProgressEvent) + Send + Sync + 'static,
    F: FnOnce(&MiniproEngine, &OpContext) -> EngineResult<T> + Send + 'static,
{
    let probe = ops.xgecu();
    let engine = minipro_backend(ops)?.engine(&probe)?;
    run_blocking(ops, op_id, &probe, overrides, sink, move |ctx| {
        op(&engine, ctx)
    })
    .await
}

/// Claim `probe`, then run `op` on a blocking thread with progress going to
/// `sink`.
pub(crate) async fn run_blocking<T, S, F>(
    ops: &DeviceOps,
    op_id: String,
    probe: &Probe,
    overrides: Overrides,
    sink: S,
    op: F,
) -> CommandResult<T>
where
    T: Send + 'static,
    S: Fn(ProgressEvent) + Send + Sync + 'static,
    F: FnOnce(&OpContext) -> EngineResult<T> + Send + 'static,
{
    let (guard, cancel) = ops.begin(op_id, probe)?;
    let ctx = OpContext::new()
        .with_cancel(cancel)
        .with_progress(sink)
        .with_overrides(overrides);
    let joined = tauri::async_runtime::spawn_blocking(move || op(&ctx)).await;
    drop(guard);
    let result = joined.map_err(|e| EngineError::Minipro(format!("engine task failed: {e}")))?;
    Ok(result?)
}

/// The minipro binaries, tied to the programmer in use.
fn locate_routes(ops: &DeviceOps) -> CommandResult<MiniproRoutes> {
    Ok(locate_untied(ops)?.on_usb(ops.usb().as_deref()))
}

/// The minipro binaries, free to open any programmer.
fn locate_untied(ops: &DeviceOps) -> CommandResult<MiniproRoutes> {
    ops.locator()
        .locate_routes()
        .map_err(|e| EngineError::MiniproNotFound(e.to_string()).into())
}

/// Forward progress to the frontend. A closed channel (the window went away)
/// isn't the operation's problem.
pub(crate) fn channel_sink(
    channel: Channel<ProgressEvent>,
) -> impl Fn(ProgressEvent) + Send + Sync + 'static {
    move |event| {
        let _ = channel.send(event);
    }
}

/// The programmers on USB (see [`engine::route::attached`]). Empty when
/// minipro isn't the bundled one, which can't be told which to open.
#[tauri::command]
pub async fn list_programmers(
    ops: State<'_, DeviceOps>,
    op_id: String,
) -> CommandResult<Vec<AttachedProgrammer>> {
    let routes = locate_untied(&ops)?;
    run_blocking(
        &ops,
        op_id,
        &Probe::Xgecu { model: None },
        Overrides::default(),
        |_| {},
        move |ctx| engine::route::attached(&routes, ctx),
    )
    .await
}

/// Detect the connected programmer (minipro `-k`, then `-V`). When the
/// stable minipro finds none, the T76 build gets a look too. The model it
/// finds is remembered, and picks the minipro build for every later
/// operation (see `engine::route`).
///
/// `usb` is the `id` of one from [`list_programmers`]. That one is asked and
/// no other, and every later operation is tied to it, whether or not it
/// answered. `None` leaves the choice to minipro.
#[tauri::command]
pub async fn detect(
    ops: State<'_, DeviceOps>,
    usb: Option<String>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<DeviceInfo> {
    let routes = locate_untied(&ops)?.on_usb(usb.as_deref());
    let detected = run_blocking(
        &ops,
        op_id,
        &Probe::Xgecu { model: None },
        Overrides::default(),
        channel_sink(on_progress),
        move |ctx| engine::route::detect(&routes, ctx),
    )
    .await;
    // Busy means it never ran, and another operation is on the old one.
    if !matches!(&detected, Err(err) if err.kind == "busy") {
        ops.set_usb(usb);
        ops.take_reads();
    }
    let (info, _build) = detected?;
    ops.set_programmer(&info.programmer);
    Ok(info)
}

/// Check the chip in the socket against `part` by ID (`-D`), optionally with
/// the pin-contact test (`-z`).
#[tauri::command]
pub async fn check_chip(
    ops: State<'_, DeviceOps>,
    part: String,
    pin_check: bool,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<ChipCheck> {
    run_op(
        &ops,
        op_id,
        Overrides::default(),
        channel_sink(on_progress),
        move |e, ctx| e.check_chip(&part, pin_check, ctx),
    )
    .await
}

/// Test the logic chip `part` in the socket (`-T`). A chip that fails the
/// test resolves, with the pins that got it wrong; a rejection means the test
/// didn't run.
#[tauri::command]
pub async fn logic_test(
    ops: State<'_, DeviceOps>,
    part: String,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<LogicTest> {
    // Whatever was read before isn't what's in the socket now.
    ops.take_reads();
    run_op(
        &ops,
        op_id,
        Overrides::default(),
        channel_sink(on_progress),
        move |e, ctx| e.logic_test(&part, ctx),
    )
    .await
}

/// Read the ID of the 25-series SPI flash in the socket and list the parts
/// that answer with it (`-a 8` / `-a 16`). `pins` is 8 or 16.
#[tauri::command]
pub async fn detect_spi(
    ops: State<'_, DeviceOps>,
    pins: u8,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<SpiDetect> {
    let pins = SpiPins::from_count(pins).ok_or_else(|| {
        EngineError::InvalidInput(format!(
            "{pins} pins: minipro detects 8- and 16-pin SPI flash only"
        ))
    })?;
    // Asking what's in the socket: it may not be what was read before.
    ops.take_reads();
    run_op(
        &ops,
        op_id,
        Overrides::default(),
        channel_sink(on_progress),
        move |e, ctx| e.detect_spi(pins, ctx),
    )
    .await
}

/// What a write or erase does about a backup first.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackupChoice {
    /// Read the chip and save it.
    #[default]
    Read,
    /// Save the last read of this chip, if there's been nothing since that
    /// could have changed or swapped it. Reads the chip when there has.
    LastRead,
    /// No backup: the user said so for this one run.
    Skip,
}

/// What's about to happen to the chip.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Change {
    Write(MemoryKind),
    Erase,
}

impl Change {
    /// The memories that may not come out of it as they were. minipro erases
    /// the whole chip before it writes the main memory, and that usually
    /// takes the EEPROM too. It leaves the rest alone when it writes the
    /// EEPROM. An erase resets a PIC's configuration words, so any fuses
    /// count as well.
    fn puts_at_risk(self, extra: Extra) -> Vec<MemoryKind> {
        if self == Change::Write(MemoryKind::Data) {
            return vec![MemoryKind::Data];
        }
        let mut regions = vec![MemoryKind::Code];
        regions.extend(extra.eeprom.then_some(MemoryKind::Data));
        regions.extend(extra.fuses.then_some(MemoryKind::Config));
        regions
    }
}

/// What a chip has beside its main memory.
#[derive(Debug, Clone, Copy, Default)]
struct Extra {
    eeprom: bool,
    /// Fuses this minipro can read.
    fuses: bool,
    /// Fuses that an erase should leave alone but may not: see
    /// [`change_chip`]. A PIC's configuration words aren't, since erasing
    /// those is how the chip works.
    fuses_should_survive: bool,
    /// It's a PIC: see [`program_of_pic`].
    pic: bool,
}

/// What the session's chip has beside its main memory, by minipro's
/// database. Not knowing is a failed backup: guessing "nothing" would lose
/// it without a word.
fn extra_of(backend: &MiniproBackend, session: &Session) -> EngineResult<Extra> {
    let fuses = backend.knows_fuses(session)?;
    let part = &session.target().part;
    info_of(backend, session)
        .map(|info| Extra {
            eeprom: info.eeprom.is_some(),
            fuses: fuses && info.fuses.is_some(),
            fuses_should_survive: fuses && info.fuses == Some(FuseFamily::Avr),
            pic: info.fuses == Some(FuseFamily::Pic),
        })
        .map_err(|err| {
            EngineError::BackupFailed(format!("couldn't look up what memories {part} has: {err}"))
        })
}

/// The programmer the session is on. Nothing detected goes to the build that
/// drives a T48.
fn programmer_of(session: &Session) -> Programmer {
    match session.probe() {
        Probe::Xgecu { model: Some(model) } => Programmer::from_model(model),
        _ => None,
    }
    .unwrap_or(Programmer::T48)
}

/// minipro's entry for the session's chip.
fn info_of(backend: &MiniproBackend, session: &Session) -> EngineResult<ChipInfo> {
    backend.engine(session.probe())?.chip_info(
        programmer_of(session),
        &session.target().part,
        &OpContext::new(),
    )
}

/// Refuse what acts on a read of a chip that minipro reads as blank whatever's
/// on it. Going without a backup doesn't get past this: there's no checking
/// what a write or erase did either.
fn refuse_if_it_reads_as_blank(backend: &MiniproBackend, session: &Session) -> EngineResult<()> {
    let programmer = programmer_of(session);
    if programmer == Programmer::T76 && info_of(backend, session)?.reads_as_blank_on(programmer) {
        return Err(EngineError::Unsupported(format!(
            "minipro reads 24-series EEPROMs as blank on a T76, so there's no checking {} there",
            session.target().part
        )));
    }
    Ok(())
}

/// The receipt a write or erase needs, by what the user chose to do about a
/// backup, and the chip's fuses if the change may upset them.
fn receipt_for(
    choice: BackupChoice,
    kept: &[ChipRead],
    (bench, backend, session): (&Bench, &MiniproBackend, &Session),
    change: Change,
    ctx: &OpContext,
) -> EngineResult<(BackupReceipt, FusesBefore)> {
    let erases = change != Change::Write(MemoryKind::Data);
    let kept = match choice {
        BackupChoice::Skip => {
            let receipt = bench.waive_with_confirmation(backend, session)?;
            // Going without a backup is for chips that can't be read, so
            // nothing that goes wrong here stops the change.
            let avr =
                erases && extra_of(backend, session).is_ok_and(|extra| extra.fuses_should_survive);
            let fuses = match avr.then(|| read_fuse_bytes(bench, backend, session, ctx)) {
                None | Some(Err(EngineError::Unsupported(_))) => FusesBefore::NotAtRisk,
                Some(Ok(fuses)) => FusesBefore::Known(fuses),
                Some(Err(_)) => FusesBefore::Unknown,
            };
            return Ok((receipt, fuses));
        }
        BackupChoice::Read => &[],
        BackupChoice::LastRead => kept,
    };
    let extra = if erases {
        extra_of(backend, session)?
    } else {
        Extra::default()
    };
    let mut kept = kept.to_vec();
    if extra.fuses_should_survive {
        // First, since a locked AVR reads as blank: what's read after this
        // would pass for a chip with nothing to lose (#278).
        match bench.read_kept(backend, session, MemoryKind::Config, ctx) {
            Ok(fuses) if FuseSet::parse(fuses.image())?.avr_reads_locked() => {
                return Err(EngineError::ChipLocked(session.target().part.clone()));
            }
            Ok(fuses) => kept.push(fuses),
            // The backup does without them.
            Err(EngineError::Unsupported(_)) => {}
            Err(err) => return Err(err),
        }
    }
    if extra.pic {
        let program = program_of_pic(&kept, (bench, backend, session), ctx)?;
        kept.retain(|read| !read.is_of(session, MemoryKind::Code));
        kept.push(program);
    }
    let receipt =
        bench.backup_socketed(backend, session, &change.puts_at_risk(extra), &kept, ctx)?;
    if eeprom_backup_is_doubtful(&receipt, backend, session)? {
        ctx.emit(ProgressEvent::ReadLocked {
            reads_as: 0,
            sure: false,
        });
    }
    // No file: minipro has no fuses for this one after all.
    let saved = receipt
        .files()
        .iter()
        .find(|file| extra.fuses_should_survive && file.region == MemoryKind::Config);
    let fuses = match saved {
        None => FusesBefore::NotAtRisk,
        Some(file) => {
            let text = std::fs::read(&file.path).map_err(|err| {
                EngineError::BackupFailed(format!("couldn't open {}: {err}", file.path.display()))
            })?;
            FusesBefore::Known(FuseSet::parse(&text)?.fuses)
        }
    };
    Ok((receipt, fuses))
}

/// A PIC's program, for the backup. Fails when the chip's code protection
/// stops it being read.
///
/// A protected PIC doesn't refuse: it reads as `00`, which would be saved as
/// if it were the program (#286). Which configuration bits are protection
/// differs from PIC to PIC, and minipro doesn't say. But nothing but `00` is
/// nothing but `NOP`, so that's answer enough. One that's only protected in
/// part gets by.
fn program_of_pic(
    kept: &[ChipRead],
    (bench, backend, session): (&Bench, &MiniproBackend, &Session),
    ctx: &OpContext,
) -> EngineResult<ChipRead> {
    let program = match kept
        .iter()
        .find(|read| read.is_of(session, MemoryKind::Code))
    {
        Some(read) => read.clone(),
        None => {
            // The size override is about the image being written.
            let reading = ctx.clone().with_overrides(Overrides {
                ignore_size: false,
                ..ctx.overrides()
            });
            bench.read_kept(backend, session, MemoryKind::Code, &reading)?
        }
    };
    if is_all(program.image(), 0) {
        return Err(EngineError::ChipLocked(session.target().part.clone()));
    }
    Ok(if engine::fuses::is_erased_pic(program.image()) {
        program.known_blank()
    } else {
        program
    })
}

/// Whether the EEPROM in this backup is a PIC's and all `00`. That's how a
/// protected one reads, and it can be real data too.
fn eeprom_backup_is_doubtful(
    receipt: &BackupReceipt,
    backend: &MiniproBackend,
    session: &Session,
) -> EngineResult<bool> {
    let Some(file) = receipt
        .files()
        .iter()
        .find(|file| file.region == MemoryKind::Data)
    else {
        return Ok(false);
    };
    let image = std::fs::read(&file.path).map_err(|err| {
        EngineError::BackupFailed(format!("couldn't open {}: {err}", file.path.display()))
    })?;
    Ok(is_all(&image, 0) && extra_of(backend, session).is_ok_and(|extra| extra.pic))
}

/// Whether `image` is nothing but `byte`.
fn is_all(image: &[u8], byte: u8) -> bool {
    !image.is_empty() && image.iter().all(|&b| b == byte)
}

/// The chip's fuses before a write or erase.
enum FusesBefore {
    /// It has none, or the change is supposed to reset them, or can't.
    NotAtRisk,
    /// They couldn't be read.
    Unknown,
    Known(Vec<Fuse>),
}

/// The fuse bytes, without the user ID and lock bits.
fn read_fuse_bytes(
    bench: &Bench,
    backend: &MiniproBackend,
    session: &Session,
    ctx: &OpContext,
) -> EngineResult<Vec<Fuse>> {
    Ok(FuseSet::parse(&bench.read(backend, session, MemoryKind::Config, ctx)?)?.fuses)
}

/// Back the chip up, run `op`, which writes or erases it, and see that the
/// fuses came through.
///
/// Erasing an ATmega328P on a T48 changes its fuses, with every minipro
/// tried (#274). An AVR's erase isn't meant to, so whatever they held goes
/// back. That's as true when `op` fails: minipro erases before it writes.
/// How it went is sent as a [`ProgressEvent::Fuses`], and the result is
/// `op`'s either way.
fn change_chip(
    choice: BackupChoice,
    kept: &[ChipRead],
    on: (&Bench, &MiniproBackend, &Session),
    change: Change,
    ctx: &OpContext,
    op: impl FnOnce(&BackupReceipt) -> EngineResult<()>,
) -> EngineResult<()> {
    refuse_if_it_reads_as_blank(on.1, on.2)?;
    let (receipt, before) = receipt_for(choice, kept, on, change, ctx)?;
    let done = op(&receipt);
    if done.as_ref().is_err_and(never_reached_the_chip) {
        return done;
    }
    let step = match before {
        FusesBefore::NotAtRisk => None,
        FusesBefore::Unknown => Some(FuseStep::Unchecked { was: None }),
        FusesBefore::Known(was) => put_fuses_back(was, on, &receipt, ctx),
    };
    if let Some(fuses) = step {
        ctx.emit(ProgressEvent::Fuses { fuses });
    }
    done
}

/// Whether `err` is from before minipro did anything to the chip.
fn never_reached_the_chip(err: &EngineError) -> bool {
    matches!(
        err,
        EngineError::NoProgrammer
            | EngineError::ChipIdMismatch { .. }
            | EngineError::SizeMismatch { .. }
            | EngineError::InvalidInput(_)
            | EngineError::UnknownChip(_)
            | EngineError::Unsupported(_)
            | EngineError::BackupRequired(_)
            | EngineError::Cancelled {
                device_state: DeviceState::Unchanged,
                ..
            }
    )
}

/// Write `was` back if the fuses hold something else now. `None` when they
/// don't. The lock bits are never written.
fn put_fuses_back(
    was: Vec<Fuse>,
    (bench, backend, session): (&Bench, &MiniproBackend, &Session),
    receipt: &BackupReceipt,
    ctx: &OpContext,
) -> Option<FuseStep> {
    // As for any fuse write, no check is off. And it can still be cancelled:
    // minipro waits minutes for a programmer that's stopped answering.
    let ctx = ctx.clone().with_overrides(Overrides::default());
    if ctx.is_cancelled() {
        return Some(FuseStep::Unchecked { was: Some(was) });
    }
    let Ok(became) = read_fuse_bytes(bench, backend, session, &ctx) else {
        return Some(FuseStep::Unchecked { was: Some(was) });
    };
    if became == was {
        return None;
    }
    let wrote = engine::fuses::check_change(&became, &was)
        .and_then(|()| backend.write_fuses(session, FuseSection::Fuses, &was, receipt, &ctx));
    Some(match wrote {
        Ok(_) => FuseStep::Restored { was, became },
        Err(err) => FuseStep::Changed {
            was,
            became,
            why: err.to_string(),
        },
    })
}

/// Read `part`'s fuses, user ID and lock bits (`-c config -r -`). Fails with
/// `unsupported` when minipro doesn't know the chip's fuses, and for any
/// minipro but the bundled 0.7.4.
#[tauri::command]
pub async fn read_fuses(
    ops: State<'_, DeviceOps>,
    part: String,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<FuseSet> {
    read_fuses_of(&ops, part, op_id, channel_sink(on_progress)).await
}

async fn read_fuses_of<S>(
    ops: &DeviceOps,
    part: String,
    op_id: String,
    sink: S,
) -> CommandResult<FuseSet>
where
    S: Fn(ProgressEvent) + Send + Sync + 'static,
{
    let checks = Overrides::default();
    run_on_chip(
        ops,
        part,
        op_id,
        checks,
        None,
        sink,
        |bench, backend, session, ctx| {
            FuseSet::parse(&bench.read(backend, session, MemoryKind::Config, ctx)?)
        },
    )
    .await
}

/// What the chip holds after [`write_fuses`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FusesWritten {
    pub now: FuseSet,
    /// `false` for lock bits that can't be read back: `now` doesn't say
    /// whether they took.
    pub checked: bool,
}

/// Write one section of `part`'s fuses: `values` is all of it, changed or
/// not. The chip's fuses are read and saved first, always; `values` is
/// checked against them; and they're read back after. No check can be turned
/// off: a fuse written to the wrong chip can put it out of reach.
#[tauri::command]
pub async fn write_fuses(
    ops: State<'_, DeviceOps>,
    part: String,
    section: FuseSection,
    values: Vec<Fuse>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<FusesWritten> {
    write_fuses_of(
        &ops,
        part,
        section,
        values,
        op_id,
        channel_sink(on_progress),
    )
    .await
}

async fn write_fuses_of<S>(
    ops: &DeviceOps,
    part: String,
    section: FuseSection,
    values: Vec<Fuse>,
    op_id: String,
    sink: S,
) -> CommandResult<FusesWritten>
where
    S: Fn(ProgressEvent) + Send + Sync + 'static,
{
    let checks = Overrides::default();
    run_on_chip(
        ops,
        part,
        op_id,
        checks,
        None,
        sink,
        move |bench, backend, session, ctx| {
            let before = bench.read_kept(backend, session, MemoryKind::Config, ctx)?;
            engine::fuses::check_change(FuseSet::parse(before.image())?.section(section), &values)?;
            let kept = std::slice::from_ref(&before);
            let receipt =
                bench.backup_socketed(backend, session, &[MemoryKind::Config], kept, ctx)?;
            let checked = backend.write_fuses(session, section, &values, &receipt, ctx)?;
            let now = FuseSet::parse(&bench.read(backend, session, MemoryKind::Config, ctx)?)?;
            Ok(FusesWritten { now, checked })
        },
    )
    .await
}

/// Read `kind` memory of `part` (`-r -`). The read is kept, so a write or
/// erase right after it doesn't have to read the chip again for its backup.
#[tauri::command]
pub async fn read(
    ops: State<'_, DeviceOps>,
    part: String,
    kind: MemoryKind,
    overrides: Option<Overrides>,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<Vec<u8>> {
    let checks = overrides.unwrap_or_default();
    let sink = channel_sink(on_progress);
    read_chip(&ops, part, kind, checks, spi_speed, op_id, sink).await
}

async fn read_chip<S>(
    ops: &DeviceOps,
    part: String,
    kind: MemoryKind,
    overrides: Overrides,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    sink: S,
) -> CommandResult<Vec<u8>>
where
    S: Fn(ProgressEvent) + Send + Sync + 'static,
{
    // Forgotten until this one is in: a read that fails may be a chip that
    // isn't the one read before.
    let earlier = ops.take_reads();
    let read = run_on_chip(
        ops,
        part,
        op_id,
        overrides,
        spi_speed,
        sink,
        move |bench, backend, session, ctx| {
            let read = bench.read_kept(backend, session, kind, ctx)?;
            if let Some(event) = read_locked(read.image(), kind, (bench, backend, session), ctx) {
                ctx.emit(event);
            }
            Ok(read)
        },
    )
    .await?;
    let image = read.image().to_vec();
    ops.keep_read(read, earlier);
    Ok(image)
}

/// What there is to say about `image`, just read from `kind`, if the chip may
/// have been locked against it. `None` when there's no telling: the read
/// worked either way.
fn read_locked(
    image: &[u8],
    kind: MemoryKind,
    (bench, backend, session): (&Bench, &MiniproBackend, &Session),
    ctx: &OpContext,
) -> Option<ProgressEvent> {
    if kind == MemoryKind::Config {
        return None;
    }
    if is_all(image, 0) {
        return extra_of(backend, session)
            .is_ok_and(|extra| extra.pic)
            .then_some(ProgressEvent::ReadLocked {
                reads_as: 0,
                // An EEPROM can be all 00. A program can't, and do anything.
                sure: kind == MemoryKind::Code,
            });
    }
    let locked = is_all(image, 0xFF)
        && extra_of(backend, session).is_ok_and(|extra| extra.fuses_should_survive)
        && bench
            .read(backend, session, MemoryKind::Config, ctx)
            .and_then(|text| FuseSet::parse(&text))
            .is_ok_and(|fuses| fuses.avr_reads_locked());
    locked.then_some(ProgressEvent::ReadLocked {
        reads_as: 0xFF,
        sure: true,
    })
}

/// Write `data` to `kind` memory of `part` (`-w -`); minipro verifies after.
///
/// `backup` says what happens to what's on the chip first; without it, the
/// chip is read and saved. If that fails nothing is written. `skip` is the
/// user's go-ahead to write without one, which the UI asks for every time.
/// The bench refuses it for an EC or a chip on a live board, so nothing
/// reached another way gets written like this.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // each one is a named argument of the command
pub async fn write(
    ops: State<'_, DeviceOps>,
    part: String,
    kind: MemoryKind,
    data: Vec<u8>,
    backup: Option<BackupChoice>,
    overrides: Option<Overrides>,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<()> {
    let backup = backup.unwrap_or_default();
    let checks = overrides.unwrap_or_default();
    let sink = channel_sink(on_progress);
    write_chip(
        &ops, part, kind, data, backup, checks, spi_speed, op_id, sink,
    )
    .await
}

#[allow(clippy::too_many_arguments)] // the command's, with its defaults filled in
async fn write_chip<S>(
    ops: &DeviceOps,
    part: String,
    kind: MemoryKind,
    data: Vec<u8>,
    backup: BackupChoice,
    overrides: Overrides,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    sink: S,
) -> CommandResult<()>
where
    S: Fn(ProgressEvent) + Send + Sync + 'static,
{
    let kept = ops.take_reads();
    run_on_chip(
        ops,
        part,
        op_id,
        overrides,
        spi_speed,
        sink,
        move |bench, backend, session, ctx| {
            let on = (bench, backend, session);
            change_chip(backup, &kept, on, Change::Write(kind), ctx, |receipt| {
                bench.write(backend, session, kind, &data, receipt, ctx)
            })
        },
    )
    .await
}

/// Verify `kind` memory of `part` against `data` (`-m -`).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // each one is a named argument of the command
pub async fn verify(
    ops: State<'_, DeviceOps>,
    part: String,
    kind: MemoryKind,
    data: Vec<u8>,
    overrides: Option<Overrides>,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<()> {
    run_on_chip(
        &ops,
        part,
        op_id,
        overrides.unwrap_or_default(),
        spi_speed,
        channel_sink(on_progress),
        move |bench, backend, session, ctx| {
            refuse_if_it_reads_as_blank(backend, session)?;
            bench.verify(backend, session, kind, &data, ctx)
        },
    )
    .await
}

/// Blank-check `part` (`-b`).
#[tauri::command]
pub async fn blank_check(
    ops: State<'_, DeviceOps>,
    part: String,
    overrides: Option<Overrides>,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<BlankCheck> {
    run_on_chip(
        &ops,
        part,
        op_id,
        overrides.unwrap_or_default(),
        spi_speed,
        channel_sink(on_progress),
        move |bench, backend, session, ctx| {
            refuse_if_it_reads_as_blank(backend, session)?;
            bench.blank_check(backend, session, ctx)
        },
    )
    .await
}

/// Erase `part` (`-E`), after a backup of its main memory and any
/// EEPROM. `backup` is as
/// for [`write`].
#[tauri::command]
pub async fn erase(
    ops: State<'_, DeviceOps>,
    part: String,
    backup: Option<BackupChoice>,
    overrides: Option<Overrides>,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    on_progress: Channel<ProgressEvent>,
) -> CommandResult<()> {
    let backup = backup.unwrap_or_default();
    let checks = overrides.unwrap_or_default();
    let sink = channel_sink(on_progress);
    erase_chip(&ops, part, backup, checks, spi_speed, op_id, sink).await
}

async fn erase_chip<S>(
    ops: &DeviceOps,
    part: String,
    backup: BackupChoice,
    overrides: Overrides,
    spi_speed: Option<SpiSpeed>,
    op_id: String,
    sink: S,
) -> CommandResult<()>
where
    S: Fn(ProgressEvent) + Send + Sync + 'static,
{
    let kept = ops.take_reads();
    run_on_chip(
        ops,
        part,
        op_id,
        overrides,
        spi_speed,
        sink,
        move |bench, backend, session, ctx| {
            let on = (bench, backend, session);
            change_chip(backup, &kept, on, Change::Erase, ctx, |receipt| {
                bench.erase(backend, session, receipt, ctx)
            })
        },
    )
    .await
}

/// The folder backups go in, made if it isn't there yet, for a file panel to
/// open at.
#[tauri::command]
pub fn backup_folder(ops: State<'_, DeviceOps>) -> CommandResult<PathBuf> {
    backup_folder_of(&ops)
}

fn backup_folder_of(ops: &DeviceOps) -> CommandResult<PathBuf> {
    let dir = ops.bench().backup_dir().to_path_buf();
    std::fs::create_dir_all(&dir).map_err(|e| {
        EngineError::BackupFailed(format!("couldn't create {}: {e}", dir.display()))
    })?;
    Ok(dir)
}

/// How many matches [`search_chips`] returns when the caller doesn't say.
const DEFAULT_SEARCH_LIMIT: usize = 50;

/// Run one chip-database query on a blocking thread: find the minipro build
/// that knows `programmer` (the T76 build for the T76, the stable one for
/// the rest), then run `query`. Unlike [`run_op`] this doesn't claim the
/// programmer: minipro only reads its XML files, so a query is fine while a
/// read or write runs.
async fn chip_query<T, F>(ops: &DeviceOps, programmer: Programmer, query: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&MiniproEngine, &OpContext) -> EngineResult<T> + Send + 'static,
{
    let build = MiniproBuild::for_programmer(programmer.label());
    let binary = locate_routes(ops)?.binary(build).clone();
    let engine = MiniproEngine::new(binary);
    let joined =
        tauri::async_runtime::spawn_blocking(move || query(&engine, &OpContext::new())).await;
    let result = joined.map_err(|e| EngineError::Minipro(format!("engine task failed: {e}")))?;
    Ok(result?)
}

async fn list_chips_in(
    ops: &DeviceOps,
    catalog: &ChipCatalog,
    programmer: Programmer,
) -> CommandResult<ChipList> {
    let catalog = catalog.clone();
    chip_query(ops, programmer, move |e, ctx| {
        Ok(ChipList::clone(&*catalog.list(e, programmer, ctx)?))
    })
    .await
}

async fn search_chips_in(
    ops: &DeviceOps,
    catalog: &ChipCatalog,
    programmer: Programmer,
    query: String,
    limit: Option<usize>,
) -> CommandResult<ChipSearch> {
    let catalog = catalog.clone();
    let limit = limit.unwrap_or(DEFAULT_SEARCH_LIMIT);
    chip_query(ops, programmer, move |e, ctx| {
        catalog.search(e, programmer, &query, limit, ctx)
    })
    .await
}

/// Every chip minipro lists for `programmer` (about 27,600 for the T48, as
/// one large reply). A picker wants [`search_chips`] instead; this is for
/// code that needs the whole list. The first call for a programmer runs
/// minipro; later ones answer from memory.
#[tauri::command]
pub async fn list_chips(
    ops: State<'_, DeviceOps>,
    catalog: State<'_, ChipCatalog>,
    programmer: Programmer,
) -> CommandResult<ChipList> {
    list_chips_in(&ops, &catalog, programmer).await
}

/// Search `programmer`'s chip list: every word of `query` has to be in the
/// name, ignoring case. Returns the best `limit` matches (default 50) and
/// the total. Cheap enough to call on every keystroke: only the first call
/// for a programmer runs minipro.
#[tauri::command]
pub async fn search_chips(
    ops: State<'_, DeviceOps>,
    catalog: State<'_, ChipCatalog>,
    programmer: Programmer,
    query: String,
    limit: Option<usize>,
) -> CommandResult<ChipSearch> {
    search_chips_in(&ops, &catalog, programmer, query, limit).await
}

/// Describe one chip (`-d`): memory, package, adapter, which programmers
/// take it. Fails with `unknown_chip` when minipro has no such name.
#[tauri::command]
pub async fn chip_info(
    ops: State<'_, DeviceOps>,
    programmer: Programmer,
    name: String,
) -> CommandResult<ChipInfo> {
    chip_query(&ops, programmer, move |e, ctx| {
        e.chip_info(programmer, &name, ctx)
    })
    .await
}

/// Why no programmer was found: ask the OS which known programmers are
/// plugged in and what's in the way of each (driver, permissions, udev
/// rules). The UI calls it after `detect` fails with `no_programmer`.
///
/// Read-only and never claims the programmer, so it doesn't take the
/// one-operation lock. It doesn't fail: a probe that can't run says so in
/// `probe_error`.
#[tauri::command]
pub async fn diagnose_programmer() -> Diagnosis {
    tauri::async_runtime::spawn_blocking(engine::diagnose::diagnose)
        .await
        .unwrap_or_else(|e| Diagnosis {
            os: engine::diagnose::HostOs::current(),
            programmers: Vec::new(),
            probe_error: Some(format!("diagnosis task failed: {e}")),
        })
}

/// Cancel device operation `op_id`. Returns whether it was running. The UI
/// should confirm before cancelling a write or erase: the chip is left
/// partly programmed.
#[tauri::command]
pub fn cancel_operation(ops: State<'_, DeviceOps>, op_id: String) -> bool {
    ops.cancel(&op_id)
}

/// Where minipro was found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MiniproLocation {
    /// Path of the binary.
    pub path: PathBuf,
    /// Which lookup step found it.
    pub source: MiniproSource,
}

/// Find minipro without running it, for a status line or settings page.
#[tauri::command]
pub fn minipro_location(ops: State<'_, DeviceOps>) -> CommandResult<MiniproLocation> {
    locate(&ops)
}

fn locate(ops: &DeviceOps) -> CommandResult<MiniproLocation> {
    let binary = ops
        .locator()
        .locate()
        .map_err(|e| EngineError::MiniproNotFound(e.to_string()))?;
    Ok(MiniproLocation {
        path: binary.program().to_path_buf(),
        source: binary.source(),
    })
}

/// Override the minipro binary (`None` or `""` clears it). Takes priority
/// over `BURNWRIGHT_MINIPRO` and `PATH`. Not persisted yet.
#[tauri::command]
pub fn set_minipro_path(
    ops: State<'_, DeviceOps>,
    path: Option<String>,
) -> CommandResult<MiniproLocation> {
    ops.set_minipro_path(path.map(PathBuf::from));
    locate(&ops)
}

/// Whether minipro will find an `algorithm.xml` for `programmer`, without
/// running it: the file chosen in the app, or failing that the first of minipro's
/// own places that has one. Never fails; a minipro whose share directory
/// burnwright doesn't know just has no `default_path`.
#[tauri::command]
pub fn algorithm_file(ops: State<'_, DeviceOps>, programmer: AlgorithmUser) -> AlgorithmFile {
    algorithm_status(&ops, programmer)
}

fn algorithm_status(ops: &DeviceOps, programmer: AlgorithmUser) -> AlgorithmFile {
    // The share directory is only known for a minipro burnwright built.
    let bundled = ops
        .locator()
        .locate_routes()
        .is_ok_and(|routes| routes.binary(programmer.build()).source() == MiniproSource::Sidecar);
    AlgorithmSearch::from_env()
        .configured(ops.algorithm_paths().get(programmer).map(PathBuf::from))
        .share_dir(engine::algorithms::share_dir(bundled))
        .status()
}

/// Point operations on `programmer` at the user's own `algorithm.xml` (`None`
/// or `""` goes back to minipro's own search). The T56 and the T76 have one
/// each, and setting one leaves the other alone. The file is passed to minipro as
/// `--algorithms` and read where it lies; nothing is copied. Returns the new
/// state. Kept for the session; the frontend remembers it between runs.
#[tauri::command]
pub fn set_algorithm_path(
    ops: State<'_, DeviceOps>,
    programmer: AlgorithmUser,
    path: Option<String>,
) -> AlgorithmFile {
    ops.set_algorithm_path(programmer, path.map(PathBuf::from));
    algorithm_status(&ops, programmer)
}

/// Load an image file (raw `.bin` or Intel HEX) as a flat byte buffer
/// starting at address 0. `format` defaults to a guess from the extension;
/// `fill` (default `0xFF`) fills addresses a HEX file leaves out. All parsing
/// happens here in Rust: the frontend only ever gets bytes.
#[tauri::command]
pub fn load_image(
    path: String,
    format: Option<ImageFormat>,
    fill: Option<u8>,
) -> Result<Vec<u8>, String> {
    engine::image::load(&path, format, fill.unwrap_or(engine::DEFAULT_FILL))
        .map_err(|e| e.to_string())
}

/// Save a byte buffer (address 0 upward) as raw `.bin` or Intel HEX.
/// `format` defaults to a guess from the extension.
#[tauri::command]
pub fn save_image(path: String, data: Vec<u8>, format: Option<ImageFormat>) -> Result<(), String> {
    engine::image::save(&path, &data, format).map_err(|e| e.to_string())
}

/// Build/version info shown in the UI and quoted in bug reports.
#[derive(Debug, serde::Serialize)]
pub struct AppInfo {
    /// burnwright's own version (kept in sync by release-please).
    pub version: &'static str,
    /// Version of the vendored minipro this build was compiled against.
    pub minipro: &'static str,
    /// The T76-only minipro build, as `<version>+<short commit>`
    /// (`0.7.4+3e2f491`): upstream's version alone doesn't tell it from the
    /// stable build.
    pub minipro_t76: &'static str,
}

fn app_info_value() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        minipro: env!("BURNWRIGHT_MINIPRO_VERSION"),
        minipro_t76: env!("BURNWRIGHT_MINIPRO_T76_VERSION"),
    }
}

#[tauri::command]
pub fn app_info() -> AppInfo {
    app_info_value()
}

/// The third-party notices as every installer names them (`docs/notices.md`).
const NOTICES_FILE: &str = "THIRD-PARTY-NOTICES.txt";

/// The notices in this copy's resource folder, where the installer put them.
fn notices_in(resource_dir: &std::path::Path) -> Result<PathBuf, String> {
    let path = resource_dir.join(NOTICES_FILE);
    if path.is_file() {
        Ok(path)
    } else {
        Err(format!(
            "this copy of burnwright has no {NOTICES_FILE} (looked for {})",
            path.display()
        ))
    }
}

/// Open the third-party notices, the licences of everything compiled into
/// burnwright, in whatever the system reads a text file with.
#[tauri::command]
pub fn open_notices(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    use tauri_plugin_opener::OpenerExt;
    let dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("there's no resource folder to find the notices in ({e})"))?;
    let path = notices_in(&dir)?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Where theme files go: `themes` in burnwright's config directory.
fn themes_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map(|dir| dir.join("themes"))
        .map_err(|e| format!("there's no config directory to keep themes in ({e})"))
}

/// The theme files in the themes folder, as text, making the folder if it
/// isn't there yet. What a theme may hold is the frontend's call
/// (`src/lib/theme.ts`); nothing here is applied to anything.
#[tauri::command]
pub fn list_themes(app: tauri::AppHandle) -> Result<crate::themes::ThemeListing, String> {
    let dir = themes_dir(&app)?;
    crate::themes::list(&dir).map_err(|e| format!("{}: {e}", dir.display()))
}

/// Show the themes folder in the system's file manager.
#[tauri::command]
pub fn open_themes_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = themes_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Save a new theme file into the themes folder. `file` is a plain name
/// (`my-theme.json`); a file of that name already there is left alone and
/// reported. The frontend writes what it would accept back: this side only
/// checks the name, the size and that it's a JSON object.
#[tauri::command]
pub fn save_theme(app: tauri::AppHandle, file: String, contents: String) -> Result<(), String> {
    let dir = themes_dir(&app)?;
    crate::themes::save_new(&dir, &file, &contents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use engine::Operation;

    #[test]
    fn engine_errors_become_flat_command_errors() {
        let err = CommandError::from(EngineError::Cancelled {
            operation: Operation::Write,
            device_state: DeviceState::MayBeInconsistent,
        });
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({
                "kind": "cancelled",
                "message": "write cancelled: the device may be in an inconsistent state",
                "device_state": "may_be_inconsistent",
            })
        );
        let err = CommandError::from(EngineError::NoProgrammer);
        assert_eq!(err.kind, "no_programmer");
        assert_eq!(err.device_state, None);
        assert_eq!(CommandError::from(EngineError::Busy).kind, "busy");
        assert_eq!(
            CommandError::from(EngineError::VerifyFailed("x".into())).kind,
            "verify_failed"
        );
    }

    #[test]
    fn mismatches_have_their_own_kinds() {
        let err = CommandError::from(EngineError::ChipIdMismatch {
            expected: "0xEF4016".into(),
            found: "0xC22016".into(),
            detected: Some("MX25L3206E".into()),
        });
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({
                "kind": "chip_id_mismatch",
                "message": "chip ID mismatch: expected 0xEF4016, found 0xC22016 (MX25L3206E)",
                "device_state": null,
            })
        );
        let err = CommandError::from(EngineError::SizeMismatch {
            image: 1024,
            chip: 4_194_304,
        });
        assert_eq!(err.kind, "size_mismatch");
        assert_eq!(
            err.message,
            "the image is 1024 bytes and the chip takes 4194304"
        );
    }

    #[test]
    fn run_op_hands_the_overrides_to_the_operation() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let seen = tauri::async_runtime::block_on(run_op(
            &ops,
            "op".into(),
            Overrides {
                ignore_chip_id: true,
                ignore_size: false,
            },
            |_| {},
            |_, ctx| Ok(ctx.overrides()),
        ))
        .unwrap();
        assert!(seen.ignore_chip_id && !seen.ignore_size);
    }

    #[test]
    fn chip_errors_keep_their_kinds() {
        let err = CommandError::from(EngineError::UnknownChip("W25Q999".into()));
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({
                "kind": "unknown_chip",
                "message": "minipro has no chip called W25Q999",
                "device_state": null,
            })
        );
        assert_eq!(
            CommandError::from(EngineError::MissingDatabase("x.xml: gone".into())).kind,
            "missing_database"
        );
        assert_eq!(
            CommandError::from(EngineError::UnsupportedProgrammer("T76".into())).kind,
            "unsupported_programmer"
        );
    }

    #[test]
    fn algorithm_errors_keep_their_kinds() {
        let err = CommandError::from(EngineError::MissingAlgorithms(
            "/usr/local/share/minipro/algorithm.xml: No such file or directory".into(),
        ));
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({
                "kind": "missing_algorithms",
                "message": "minipro can't open the algorithm file: \
                            /usr/local/share/minipro/algorithm.xml: No such file or directory",
                "device_state": null,
            })
        );
        let err = CommandError::from(EngineError::UnusableAlgorithms(
            "No algorithm SPI25F11 was found.".into(),
        ));
        assert_eq!(err.kind, "unusable_algorithms");
        assert_eq!(
            err.message,
            "minipro can't use the algorithm file: No algorithm SPI25F11 was found."
        );
    }

    #[test]
    fn flashrom_errors_keep_their_kinds() {
        let err = CommandError::from(EngineError::Flashrom("Read operation failed!".into()));
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({
                "kind": "flashrom",
                "message": "flashrom error: Read operation failed!",
                "device_state": null,
            })
        );
        let err = CommandError::from(EngineError::FlashromNotFound(
            "flashrom not found at /opt/flashrom".into(),
        ));
        assert_eq!(err.kind, "flashrom_not_found");
        assert_eq!(err.message, "flashrom not found at /opt/flashrom");
        let err = CommandError::from(EngineError::NoChip("nothing answered".into()));
        assert_eq!(
            (err.kind, err.message.as_str()),
            ("no_chip", "nothing answered")
        );
    }

    #[test]
    fn run_op_points_a_t56_and_a_t76_at_their_own_algorithm_files() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        ops.set_algorithm_path(AlgorithmUser::T56, Some("/home/me/t56.xml".into()));
        ops.set_algorithm_path(AlgorithmUser::T76, Some("/home/me/t76.xml".into()));
        let seen = |ops: &DeviceOps| {
            tauri::async_runtime::block_on(run_op(
                ops,
                "op".into(),
                Overrides::default(),
                |_| {},
                |engine, _| Ok(engine.binary().algorithms().map(PathBuf::from)),
            ))
            .unwrap()
        };
        // Nothing detected yet, or a T48: the stable build, and no file.
        assert_eq!(seen(&ops), None);
        ops.set_programmer("T48");
        assert_eq!(seen(&ops), None);
        ops.set_programmer("T56");
        assert_eq!(seen(&ops), Some(PathBuf::from("/home/me/t56.xml")));
        ops.set_programmer("T76");
        assert_eq!(seen(&ops), Some(PathBuf::from("/home/me/t76.xml")));
        ops.set_algorithm_path(AlgorithmUser::T76, None);
        assert_eq!(seen(&ops), None);
    }

    #[test]
    fn the_algorithm_file_status_follows_the_setting() {
        let dir = std::env::temp_dir().join(format!("burnwright-alg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // An empty stand-in: only its presence is looked at.
        let file = dir.join("algorithm.xml");
        std::fs::write(&file, b"").unwrap();

        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        ops.set_algorithm_path(AlgorithmUser::T56, Some(file.clone()));
        let status = algorithm_status(&ops, AlgorithmUser::T56);
        assert_eq!(status.configured, Some(file.clone()));
        assert_eq!(status.found, Some(file.clone()));
        assert!(!status.is_missing());
        // The T76's is a setting of its own.
        let other = algorithm_status(&ops, AlgorithmUser::T76);
        assert_eq!(other.configured, None);

        std::fs::remove_file(&file).unwrap();
        let status = algorithm_status(&ops, AlgorithmUser::T56);
        assert_eq!(status.configured, Some(file));
        assert_eq!(status.found, None);
        assert!(status.is_missing(), "a chosen file that's gone is missing");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_bundled_minipros_have_a_known_default_path() {
        let ops = bundled_ops();
        if !runs_the_bundled_minipro(&ops) || cfg!(windows) {
            eprintln!("skipped: not the bundled minipro on Linux or macOS");
            return;
        }
        if std::env::var_os(engine::algorithms::MINIPRO_HOME_ENV).is_some() {
            eprintln!("skipped: MINIPRO_HOME is set");
            return;
        }
        for user in [AlgorithmUser::T56, AlgorithmUser::T76] {
            assert_eq!(
                algorithm_status(&ops, user).default_path,
                Some(PathBuf::from("/usr/local/share/minipro/algorithm.xml"))
            );
        }
        // A minipro of the user's own was built with a prefix of its own.
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        for user in [AlgorithmUser::T56, AlgorithmUser::T76] {
            assert_eq!(algorithm_status(&ops, user).default_path, None);
        }
    }

    #[test]
    fn chip_queries_do_not_wait_for_the_programmer() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        // A write is running: the programmer is taken.
        let (_held, _) = ops.begin("write".into(), &ops.xgecu()).unwrap();
        let value = tauri::async_runtime::block_on(chip_query(&ops, Programmer::T48, |_, ctx| {
            assert!(!ctx.is_cancelled());
            Ok(7)
        }))
        .unwrap();
        assert_eq!(value, 7);
        // And the query didn't take it over or free it.
        assert_eq!(
            ops.begin("next".into(), &ops.xgecu()).unwrap_err(),
            EngineError::Busy
        );
    }

    #[test]
    fn chip_queries_need_a_minipro() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(
            std::env::temp_dir().join("burnwright-no-such-dir/minipro"),
        ));
        let err = tauri::async_runtime::block_on(search_chips_in(
            &ops,
            &ChipCatalog::new(),
            Programmer::T48,
            "w25q".into(),
            None,
        ))
        .unwrap_err();
        assert_eq!(err.kind, "minipro_not_found");
    }

    /// The sidecars `pnpm sidecar` built for this target, wired up the way
    /// the installed app wires them. build.rs refuses to build without
    /// them, so they're always there when these tests run.
    fn bundled_ops() -> DeviceOps {
        let binaries = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let sidecar = |name: &str| {
            binaries.join(format!(
                "{name}-{}{}",
                env!("TAURI_ENV_TARGET_TRIPLE"),
                std::env::consts::EXE_SUFFIX
            ))
        };
        let ops = DeviceOps::default();
        ops.set_bundled(crate::ops::Bundled {
            sidecar: Some(sidecar("burnwright-minipro")),
            database: Some(binaries.join("minipro")),
            t76_sidecar: Some(sidecar("burnwright-minipro-t76")),
            t76_database: Some(binaries.join("minipro-t76")),
        });
        ops
    }

    /// Whether the minipro these tests would run is the bundled one. A
    /// `BURNWRIGHT_MINIPRO` in the environment beats the sidecar, and then
    /// the counts below aren't ours to assert.
    fn runs_the_bundled_minipro(ops: &DeviceOps) -> bool {
        ops.locator()
            .locate()
            .is_ok_and(|binary| binary.source() == MiniproSource::Sidecar)
    }

    // The next two run the real bundled minipro. Both only pass `-q`, so
    // minipro reads its XML databases and never opens a programmer: they
    // behave the same with one plugged in, and on CI with none.

    #[test]
    fn the_bundled_minipro_lists_and_searches_its_chips() {
        let ops = bundled_ops();
        if !runs_the_bundled_minipro(&ops) {
            eprintln!("skipped: {} overrides the sidecar", engine::MINIPRO_ENV);
            return;
        }
        let catalog = ChipCatalog::new();
        let list =
            tauri::async_runtime::block_on(list_chips_in(&ops, &catalog, Programmer::T48)).unwrap();
        // 0.7.4 prints 32,361 names for the T48, 27,599 of them distinct.
        assert!(list.len() > 20_000, "only {} chips", list.len());
        assert_eq!(list.skipped_lines(), 0);
        assert!(list.get("W25Q32BV@SOIC8").is_some());
        assert!(list.get("AT28C256").is_some());
        assert!(list.get("7400").is_some(), "logic ICs are in the list too");

        let search = |programmer, query: &str| {
            tauri::async_runtime::block_on(search_chips_in(
                &ops,
                &catalog,
                programmer,
                query.into(),
                None,
            ))
            .unwrap()
        };
        let hits = search(Programmer::T48, "w25q32bv soic8");
        assert_eq!(hits.chips[0].name, "W25Q32BV(OTP)@SOIC8");
        assert!(hits.chips.iter().any(|c| c.name == "W25Q32BV@SOIC8"));
        let hits = search(Programmer::T48, "at28c256");
        assert_eq!(hits.chips[0].name, "AT28C256");
        assert_eq!(
            search(Programmer::T48, "").chips.len(),
            DEFAULT_SEARCH_LIMIT
        );
        assert_eq!(search(Programmer::T48, "").total, list.len());

        // The T56 and TL866II+ share the T48's list; the TL866A/CS doesn't.
        assert_eq!(search(Programmer::T56, "").total, list.len());
        assert_eq!(search(Programmer::Tl866ii, "").total, list.len());
        let tl866a = search(Programmer::Tl866a, "").total;
        assert!(tl866a > 5_000 && tl866a < list.len(), "{tl866a}");

        // The T76's list comes from the T76 build and its own database
        // (34,896 names at upstream 3e2f491). Asking for it doesn't cost
        // the T48 its list.
        let t76 =
            tauri::async_runtime::block_on(list_chips_in(&ops, &catalog, Programmer::T76)).unwrap();
        assert!(t76.len() > 25_000, "only {} T76 chips", t76.len());
        assert!(t76.get("W25Q32BV@SOIC8").is_some());
        // Its names can have a space inside. The 98 that end with a space
        // or hold a tab are left out (see `ChipList::parse`).
        assert!(t76.get("AUTO-EMMC(4Bits) @SD_ADP").is_some());
        assert!(t76.skipped_lines() < 200, "{}", t76.skipped_lines());
        assert_eq!(search(Programmer::T48, "").total, list.len());
    }

    #[test]
    fn the_stable_build_alone_does_not_know_the_t76() {
        let ops = bundled_ops();
        if !runs_the_bundled_minipro(&ops) {
            eprintln!("skipped: {} overrides the sidecar", engine::MINIPRO_ENV);
            return;
        }
        // No T76 sidecar (a minipro 0.7.4 from PATH or a configured path
        // looks the same): 0.7.4 turns the T76 down.
        let stable = ops.locator().locate().unwrap().program().to_path_buf();
        let binaries = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
        ops.set_bundled(crate::ops::Bundled {
            sidecar: Some(stable),
            database: Some(binaries.join("minipro")),
            ..Default::default()
        });
        let err = tauri::async_runtime::block_on(list_chips_in(
            &ops,
            &ChipCatalog::new(),
            Programmer::T76,
        ))
        .unwrap_err();
        assert_eq!(err.kind, "unsupported_programmer");
    }

    #[test]
    fn the_bundled_minipro_describes_a_chip() {
        let ops = bundled_ops();
        if !runs_the_bundled_minipro(&ops) {
            eprintln!("skipped: {} overrides the sidecar", engine::MINIPRO_ENV);
            return;
        }
        let describe = |programmer, name: &'static str| {
            tauri::async_runtime::block_on(chip_query(&ops, programmer, move |e, ctx| {
                e.chip_info(programmer, name, ctx)
            }))
        };
        let chip = describe(Programmer::T48, "w25q32bv@soic8").unwrap();
        assert_eq!(chip.name, "W25Q32BV@SOIC8");
        assert_eq!(chip.package.as_deref(), Some("SOIC8"));
        assert_eq!(chip.memory.as_ref().unwrap().bytes, Some(4 * 1024 * 1024));
        assert_eq!(chip.socket, Some(engine::ChipSocket::Dip { pins: 8 }));
        assert_eq!(chip.read_buffer_size, Some(4096));
        // The real answer, not 0.7.4's "TL866A/CS".
        assert_eq!(
            chip.available_on,
            [Programmer::Tl866ii, Programmer::T48, Programmer::T56]
        );

        let chip = describe(Programmer::T48, "RP-SEMC16DA1_8Bit@BGA153").unwrap();
        assert_eq!(chip.is_available_on(Programmer::T48), Some(false));

        let chip = describe(Programmer::Tl866a, "AT28C256").unwrap();
        assert_eq!(chip.available_on, [Programmer::Tl866a]);

        let chip = describe(Programmer::T56, "7400").unwrap();
        assert_eq!(chip.kind, engine::ChipKind::Logic);

        // The T76 build answers for the T76, with its extra banner lines.
        let chip = describe(Programmer::T76, "w25q32bv@soic8").unwrap();
        assert_eq!(chip.name, "W25Q32BV@SOIC8");
        assert_eq!(chip.available_on, [Programmer::T76]);
        assert_eq!(chip.memory.as_ref().unwrap().bytes, Some(4 * 1024 * 1024));
        assert_eq!(chip.read_buffer_size, Some(4096));

        let err = describe(Programmer::T48, "NOSUCHCHIP").unwrap_err();
        assert_eq!(err.kind, "unknown_chip");
        assert_eq!(err.message, "minipro has no chip called NOSUCHCHIP");

        // 0.7.4 lists AT28C256E and can't parse its entry. That's minipro's
        // failure, not a chip that doesn't exist.
        let err = describe(Programmer::T48, "AT28C256E").unwrap_err();
        assert_eq!(err.kind, "minipro");
        assert!(err.message.contains("AT28C256E"), "{}", err.message);
        assert!(err.message.contains("parsing XML"), "{}", err.message);

        // SPI NAND: minipro gives no image size, so neither do we.
        let chip = describe(Programmer::T48, "DS35M2GB(x4)@SOP16").unwrap();
        assert_eq!(chip.memory.as_ref().unwrap().bytes, None);
    }

    #[test]
    fn a_bundle_without_its_database_says_so() {
        let ops = bundled_ops();
        if !runs_the_bundled_minipro(&ops) {
            eprintln!("skipped: {} overrides the sidecar", engine::MINIPRO_ENV);
            return;
        }
        let binaries = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let sidecar = ops.locator().locate().unwrap().program().to_path_buf();
        ops.set_bundled(crate::ops::Bundled {
            sidecar: Some(sidecar),
            database: Some(binaries.join("no-such-folder")),
            ..Default::default()
        });
        let catalog = ChipCatalog::new();
        let err = tauri::async_runtime::block_on(list_chips_in(&ops, &catalog, Programmer::T48))
            .unwrap_err();
        assert_eq!(err.kind, "missing_database");
        assert!(err.message.contains("no-such-folder"), "{}", err.message);
        let err = tauri::async_runtime::block_on(chip_query(&ops, Programmer::T48, |e, ctx| {
            e.chip_info(Programmer::T48, "AT28C256", ctx)
        }))
        .unwrap_err();
        assert_eq!(err.kind, "missing_database", "not unknown_chip");
    }

    #[test]
    fn a_missing_minipro_fails_before_claiming_the_programmer() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(
            std::env::temp_dir().join("burnwright-no-such-dir/minipro"),
        ));
        let err = tauri::async_runtime::block_on(run_op(
            &ops,
            "op".into(),
            Overrides::default(),
            |_| {},
            |e, ctx| e.detect(ctx),
        ))
        .unwrap_err();
        assert_eq!(err.kind, "minipro_not_found");
        assert!(
            err.message.contains("minipro path setting"),
            "{}",
            err.message
        );
        // The programmer is still free.
        assert!(ops.begin("next".into(), &ops.xgecu()).is_ok());
        assert_eq!(locate(&ops).unwrap_err().kind, "minipro_not_found");
    }

    #[test]
    fn run_op_releases_the_programmer_and_passes_results_through() {
        // Point the override at any existing executable; the op closure never
        // runs it.
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let value = tauri::async_runtime::block_on(run_op(
            &ops,
            "op".into(),
            Overrides::default(),
            |_| {},
            |_, ctx| {
                ctx.emit(ProgressEvent::Info {
                    message: "x".into(),
                });
                Ok(42)
            },
        ))
        .unwrap();
        assert_eq!(value, 42);
        assert!(ops.begin("next".into(), &ops.xgecu()).is_ok());

        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let (_held, _) = ops.begin("held".into(), &ops.xgecu()).unwrap();
        let err = tauri::async_runtime::block_on(run_op(
            &ops,
            "op".into(),
            Overrides::default(),
            |_| {},
            |_, _| Ok(()),
        ))
        .unwrap_err();
        assert_eq!(err.kind, "busy");
    }

    /// What a chip command's closure is handed, as plain values.
    fn on_chip<T: Send + 'static>(
        ops: &DeviceOps,
        part: &str,
        op: impl FnOnce(&Bench, &MiniproBackend, &Session, &OpContext) -> EngineResult<T>
        + Send
        + 'static,
    ) -> CommandResult<T> {
        tauri::async_runtime::block_on(run_on_chip(
            ops,
            part.into(),
            "op".into(),
            Overrides::default(),
            None,
            |_| {},
            op,
        ))
    }

    #[test]
    fn chip_commands_hand_the_spi_speed_to_the_operation() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let seen = tauri::async_runtime::block_on(run_on_chip(
            &ops,
            "W25Q32BV@SOIC8".into(),
            "op".into(),
            Overrides::default(),
            Some(SpiSpeed::Mhz15),
            |_| {},
            |_, _, _, ctx| Ok(ctx.spi_speed()),
        ))
        .unwrap();
        assert_eq!(seen, Some(SpiSpeed::Mhz15));
    }

    #[test]
    fn chip_commands_get_a_minipro_session_for_the_part() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let seen = |ops: &DeviceOps| {
            on_chip(ops, "W25Q32BV@SOIC8", |_, _, session, _| {
                assert_eq!(session.backend(), engine::BackendId::Minipro);
                Ok((session.target().clone(), session.probe().clone()))
            })
            .unwrap()
        };
        // Nothing detected yet: whichever programmer is plugged in.
        assert_eq!(
            seen(&ops),
            (
                engine::TargetSpec::memory("W25Q32BV@SOIC8"),
                Probe::Xgecu { model: None }
            )
        );
        // After a detect, the model it found.
        ops.set_programmer("T76");
        assert_eq!(
            seen(&ops).1,
            Probe::Xgecu {
                model: Some("T76".into())
            }
        );
    }

    #[test]
    fn chip_commands_point_a_t56_and_a_t76_at_their_own_algorithm_files() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        ops.set_algorithm_path(AlgorithmUser::T56, Some("/home/me/t56.xml".into()));
        ops.set_algorithm_path(AlgorithmUser::T76, Some("/home/me/t76.xml".into()));
        let seen = |ops: &DeviceOps| {
            on_chip(ops, "W25Q32BV@SOIC8", |_, backend, session, _| {
                let engine = backend.engine(session.probe())?;
                Ok(engine.binary().algorithms().map(PathBuf::from))
            })
            .unwrap()
        };
        assert_eq!(seen(&ops), None);
        ops.set_programmer("T48");
        assert_eq!(seen(&ops), None);
        ops.set_programmer("T56");
        assert_eq!(seen(&ops), Some(PathBuf::from("/home/me/t56.xml")));
        ops.set_programmer("T76");
        assert_eq!(seen(&ops), Some(PathBuf::from("/home/me/t76.xml")));
    }

    #[test]
    fn a_write_asked_for_without_saying_takes_a_backup() {
        assert_eq!(BackupChoice::default(), BackupChoice::Read);
        let choice =
            |name: &str| serde_json::from_value::<BackupChoice>(serde_json::json!(name)).unwrap();
        assert_eq!(choice("read"), BackupChoice::Read);
        assert_eq!(choice("last_read"), BackupChoice::LastRead);
        assert_eq!(choice("skip"), BackupChoice::Skip);
    }

    #[test]
    fn the_backup_folder_is_made_when_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let ops = DeviceOps::default();
        ops.set_backup_dir(dir.path().join("data/backups"));
        assert_eq!(
            backup_folder_of(&ops).unwrap(),
            dir.path().join("data/backups")
        );
        assert!(dir.path().join("data/backups").is_dir());
        std::fs::write(dir.path().join("file"), "").unwrap();
        ops.set_backup_dir(dir.path().join("file/backups"));
        assert_eq!(backup_folder_of(&ops).unwrap_err().kind, "backup_failed");
    }

    /// The commands against a stand-in minipro that logs how it was run.
    #[cfg(unix)]
    mod with_a_stand_in {
        use super::*;
        use crate::session_commands::tests::with_a_flashrom::write_executable;

        /// `-r` prints what's in `chip`, `-w` replaces it, `-E` empties it to
        /// FF. A `fail-read` or `fail-write` file makes that one fail, the
        /// write after its erase. `-d`
        /// describes an ATmega328P (with EEPROM, kept in `eeprom`) or a plain
        /// memory, and fails for a `nameless` one. As with the real thing, a
        /// write empties the whole chip first unless it's given `-e`. Fuses
        /// are in `fuses` and `lock`; with a `stuck` file a write of them
        /// changes nothing and still ends well, as the real one does. With
        /// an `erased-fuses` file, an erase leaves the fuses holding that.
        const SCRIPT: &str = r#"#!/bin/sh
here="${0%/*}"
erase() {
  printf '\377\377\377\377' | tee "$here/chip" > "$here/eeprom"
  if [ -e "$here/erased-fuses" ]; then cp "$here/erased-fuses" "$here/fuses"; fi
}
what=chip; name=
case " $* " in *" -c data "*) what=eeprom; name="-eeprom" ;; esac
case " $* " in *" --lock "*) section=lock ;; *) section=fuses ;; esac
case " $* " in
  *" -c config"*" -r "*) echo read-fuses >> "$here/log"
    if [ -e "$here/fail-read-fuses" ]; then echo "Read failed" >&2; exit 1; fi
    cat "$here/fuses" "$here/lock" ;;
  *" -c config"*" -w "*) echo "write-$section" >> "$here/log"
    if [ -e "$here/stuck" ]; then echo "Fuses verify error!" >&2; cat > /dev/null
    else cat > "$here/$section"; fi ;;
  *" -c config"*" -m "*) echo "verify-$section" >> "$here/log"
    if [ -e "$here/write-only" ]; then echo "Can't read the lock byte for this device!" >&2; exit 1; fi
    cat > "$here/wanted"
    cmp -s "$here/wanted" "$here/$section" || { echo "Fuse bits verification error!" >&2; exit 1; } ;;
  *" -d nameless"*) echo "nothing known" >&2; exit 1 ;;
  *" -d ATMEGA"*) printf 'Name: ATMEGA328P\nMemory: 4 Bytes + 4 Bytes\nProtocol: 0x1d\n' >&2 ;;
  *" -d PIC"*) printf 'Name: PIC16F628A\nMemory: 2 Words + 4 Bytes\nProtocol: 0x18\n' >&2 ;;
  *" -d 24LC"*) printf 'Name: 24LC256\nMemory: 4 Bytes\nProtocol: 0x01\n' >&2 ;;
  *" -d "*) printf 'Name: AT28C64\nMemory: 4 Bytes\nProtocol: 0x06\n' >&2 ;;
  *" -r "*) echo "read$name" >> "$here/log"
    if [ -e "$here/fail-read$name" ]; then echo "Read failed" >&2; exit 1; fi
    cat "$here/$what" ;;
  *" -w "*) echo "write$name" >> "$here/log"
    case " $* " in *" -e "*) ;; *) erase ;; esac
    if [ -e "$here/fail-write" ]; then echo "Write failed" >&2; exit 1; fi
    cat > "$here/$what" ;;
  *" -E "*) echo erase >> "$here/log"; erase ;;
esac
"#;

        struct Rig {
            dir: tempfile::TempDir,
            ops: DeviceOps,
            /// What writes and erases said about the fuses.
            fuse_steps: std::sync::Arc<std::sync::Mutex<Vec<FuseStep>>>,
            /// What reads, writes and erases said about locked chips.
            locked: std::sync::Arc<std::sync::Mutex<Vec<(u8, bool)>>>,
        }

        impl Rig {
            fn new() -> Self {
                let dir = tempfile::tempdir().unwrap();
                let minipro = dir.path().join("minipro");
                write_executable(&minipro, SCRIPT);
                std::fs::write(dir.path().join("chip"), "old!").unwrap();
                std::fs::write(dir.path().join("eeprom"), "keys").unwrap();
                let ops = DeviceOps::default();
                ops.set_minipro_path(Some(minipro));
                ops.set_backup_dir(dir.path().join("backups"));
                Self {
                    dir,
                    ops,
                    fuse_steps: Default::default(),
                    locked: Default::default(),
                }
            }

            fn sink(&self) -> impl Fn(ProgressEvent) + Send + Sync + 'static {
                let steps = self.fuse_steps.clone();
                let locked = self.locked.clone();
                move |event| match event {
                    ProgressEvent::Fuses { fuses } => steps.lock().unwrap().push(fuses),
                    ProgressEvent::ReadLocked { reads_as, sure } => {
                        locked.lock().unwrap().push((reads_as, sure));
                    }
                    _ => {}
                }
            }

            /// What was said about locked chips since the last time.
            fn said_locked(&self) -> Vec<(u8, bool)> {
                std::mem::take(&mut self.locked.lock().unwrap())
            }

            /// Put `bytes` on the chip, behind minipro's back.
            fn fill(&self, memory: &str, bytes: &[u8]) {
                std::fs::write(self.dir.path().join(memory), bytes).unwrap();
            }

            /// What was said about the fuses since the last time.
            fn fuse_steps(&self) -> Vec<FuseStep> {
                std::mem::take(&mut self.fuse_steps.lock().unwrap())
            }

            /// With the stand-in in place of burnwright's own minipro, the
            /// one that's trusted with fuses.
            fn bundled() -> Self {
                let rig = Self::new();
                rig.ops.set_minipro_path(None);
                rig.ops.set_bundled(crate::ops::Bundled {
                    sidecar: Some(rig.dir.path().join("minipro")),
                    ..Default::default()
                });
                rig.put("fuses", "lfuse = 0x62\nhfuse = 0xd9\n");
                rig.put("lock", "lock = 0xff\n");
                rig
            }

            fn put(&self, name: &str, text: &str) {
                std::fs::write(self.dir.path().join(name), text).unwrap();
            }

            fn get(&self, name: &str) -> String {
                std::fs::read_to_string(self.dir.path().join(name)).unwrap()
            }

            fn write_fuses(
                &self,
                section: FuseSection,
                values: &[(&str, u16)],
            ) -> CommandResult<FusesWritten> {
                let values = values
                    .iter()
                    .map(|&(name, value)| Fuse {
                        name: name.into(),
                        value,
                        digits: 2,
                    })
                    .collect();
                tauri::async_runtime::block_on(write_fuses_of(
                    &self.ops,
                    MCU.into(),
                    section,
                    values,
                    "fuses".into(),
                    |_| {},
                ))
            }

            /// The fuse backups' text.
            fn fuse_backups(&self) -> Vec<String> {
                let Ok(dir) = std::fs::read_dir(self.dir.path().join("backups")) else {
                    return Vec::new();
                };
                dir.map(|entry| entry.unwrap().path())
                    .filter(|path| path.to_str().unwrap().ends_with("-fuses.txt"))
                    .map(|path| std::fs::read_to_string(path).unwrap())
                    .collect()
            }

            fn read(&self, part: &str) -> CommandResult<Vec<u8>> {
                self.read_kind(part, MemoryKind::Code)
            }

            fn read_kind(&self, part: &str, kind: MemoryKind) -> CommandResult<Vec<u8>> {
                tauri::async_runtime::block_on(read_chip(
                    &self.ops,
                    part.into(),
                    kind,
                    Overrides::default(),
                    None,
                    "read".into(),
                    self.sink(),
                ))
            }

            fn write(&self, data: &str, backup: BackupChoice) -> CommandResult<()> {
                self.write_kind("AT28C64", MemoryKind::Code, data, backup)
            }

            fn write_kind(
                &self,
                part: &str,
                kind: MemoryKind,
                data: &str,
                backup: BackupChoice,
            ) -> CommandResult<()> {
                tauri::async_runtime::block_on(write_chip(
                    &self.ops,
                    part.into(),
                    kind,
                    data.into(),
                    backup,
                    Overrides::default(),
                    None,
                    "write".into(),
                    self.sink(),
                ))
            }

            fn erase(&self, backup: BackupChoice) -> CommandResult<()> {
                self.erase_part("AT28C64", backup)
            }

            fn erase_part(&self, part: &str, backup: BackupChoice) -> CommandResult<()> {
                tauri::async_runtime::block_on(erase_chip(
                    &self.ops,
                    part.into(),
                    backup,
                    Overrides::default(),
                    None,
                    "erase".into(),
                    self.sink(),
                ))
            }

            /// What minipro was run for since the last time this was asked.
            fn ran(&self) -> Vec<String> {
                let log = self.dir.path().join("log");
                let text = std::fs::read_to_string(&log).unwrap_or_default();
                let _ = std::fs::remove_file(log);
                text.lines().map(String::from).collect()
            }

            fn chip(&self) -> Vec<u8> {
                std::fs::read(self.dir.path().join("chip")).unwrap()
            }

            fn eeprom(&self) -> Vec<u8> {
                std::fs::read(self.dir.path().join("eeprom")).unwrap()
            }

            /// What's in every backup, in no order that matters.
            fn backups(&self) -> Vec<Vec<u8>> {
                let Ok(dir) = std::fs::read_dir(self.dir.path().join("backups")) else {
                    return Vec::new();
                };
                let mut found: Vec<_> = dir
                    .map(|entry| entry.unwrap().path())
                    .filter(|path| path.extension().is_some_and(|e| e == "bin"))
                    .map(|path| std::fs::read(path).unwrap())
                    .collect();
                found.sort();
                found
            }
        }

        #[test]
        fn a_write_saves_what_was_on_the_chip_first() {
            let rig = Rig::new();
            rig.write("new!", BackupChoice::Read).unwrap();
            assert_eq!(rig.ran(), ["read", "write"]);
            assert_eq!(rig.chip(), b"new!");
            assert_eq!(rig.backups(), [b"old!"]);
        }

        #[test]
        fn a_read_just_done_is_the_backup_once() {
            let rig = Rig::new();
            assert_eq!(rig.read("AT28C64").unwrap(), b"old!");
            rig.write("new!", BackupChoice::LastRead).unwrap();
            assert_eq!(rig.ran(), ["read", "write"], "no second read");
            assert_eq!(rig.backups(), [b"old!"]);
            // That read isn't what's on the chip any more.
            rig.erase(BackupChoice::LastRead).unwrap();
            assert_eq!(rig.ran(), ["read", "erase"]);
            assert_eq!(rig.backups(), [b"new!", b"old!"]);
        }

        #[test]
        fn a_read_of_another_part_or_a_forgotten_one_is_not() {
            let rig = Rig::new();
            rig.read("AT28C256").unwrap();
            rig.write("new!", BackupChoice::LastRead).unwrap();
            assert_eq!(rig.ran(), ["read", "read", "write"]);

            rig.read("AT28C64").unwrap();
            std::fs::write(rig.dir.path().join("fail-read"), "").unwrap();
            // A read that fails leaves nothing to go by either.
            rig.read("AT28C64").unwrap_err();
            std::fs::remove_file(rig.dir.path().join("fail-read")).unwrap();
            rig.ran();
            rig.erase(BackupChoice::LastRead).unwrap();
            assert_eq!(rig.ran(), ["read", "erase"]);
        }

        #[test]
        fn nothing_is_written_when_the_backup_fails() {
            let rig = Rig::new();
            std::fs::write(rig.dir.path().join("fail-read"), "").unwrap();
            rig.write("new!", BackupChoice::Read).unwrap_err();
            rig.erase(BackupChoice::Read).unwrap_err();
            assert_eq!(rig.ran(), ["read", "read"]);

            std::fs::remove_file(rig.dir.path().join("fail-read")).unwrap();
            std::fs::write(rig.dir.path().join("backups"), "in the way").unwrap();
            let err = rig.write("new!", BackupChoice::Read).unwrap_err();
            assert_eq!(err.kind, "backup_failed");
            assert_eq!(rig.ran(), ["read"]);
            assert_eq!(rig.chip(), b"old!");
        }

        const MCU: &str = "ATMEGA328P";

        #[test]
        fn a_write_or_erase_that_takes_the_eeprom_backs_it_up_too() {
            let rig = Rig::new();
            rig.write_kind(MCU, MemoryKind::Code, "new!", BackupChoice::Read)
                .unwrap();
            assert_eq!(rig.ran(), ["read", "read-eeprom", "write"]);
            assert_eq!(rig.backups(), [b"keys", b"old!"]);
            assert_eq!(rig.eeprom(), [0xFF; 4], "gone from the chip");

            // Blank now, so the erase saves only the program.
            rig.erase_part(MCU, BackupChoice::Read).unwrap();
            assert_eq!(rig.ran(), ["read", "read-eeprom", "erase"]);
            assert_eq!(rig.backups(), [b"keys", b"new!", b"old!"]);
        }

        #[test]
        fn an_eeprom_write_keeps_the_program_and_backs_up_only_itself() {
            let rig = Rig::new();
            rig.write_kind(MCU, MemoryKind::Data, "lock", BackupChoice::Read)
                .unwrap();
            assert_eq!(rig.ran(), ["read-eeprom", "write-eeprom"]);
            assert_eq!(rig.chip(), b"old!");
            assert_eq!(rig.eeprom(), b"lock");
            assert_eq!(rig.backups(), [b"keys"]);
        }

        #[test]
        fn reads_of_both_memories_are_the_backup_of_both() {
            let rig = Rig::new();
            rig.read(MCU).unwrap();
            rig.read_kind(MCU, MemoryKind::Data).unwrap();
            rig.erase_part(MCU, BackupChoice::LastRead).unwrap();
            assert_eq!(rig.ran(), ["read", "read-eeprom", "erase"]);
            assert_eq!(rig.backups(), [b"keys", b"old!"]);

            // With one of them, the other is read.
            rig.read(MCU).unwrap();
            rig.erase_part(MCU, BackupChoice::LastRead).unwrap();
            assert_eq!(rig.ran(), ["read", "read-eeprom", "erase"]);
        }

        #[test]
        fn nothing_changes_when_the_eeprom_cant_be_backed_up_or_looked_up() {
            let rig = Rig::new();
            std::fs::write(rig.dir.path().join("fail-read-eeprom"), "").unwrap();
            rig.erase_part(MCU, BackupChoice::Read).unwrap_err();
            assert_eq!(rig.ran(), ["read", "read-eeprom"]);
            assert!(rig.backups().is_empty(), "half a backup isn't left behind");

            let err = rig.erase_part("nameless", BackupChoice::Read).unwrap_err();
            assert_eq!(err.kind, "backup_failed");
            assert!(rig.ran().is_empty());
            assert_eq!((rig.chip(), rig.eeprom()), (b"old!".into(), b"keys".into()));
        }

        const ALL_FUSES: &str = "lfuse = 0x62\nhfuse = 0xd9\nlock = 0xff\n";

        #[test]
        fn a_fuse_write_saves_checks_and_leaves_the_lock_bits() {
            let rig = Rig::bundled();
            let done = rig
                .write_fuses(FuseSection::Fuses, &[("lfuse", 0xe2), ("hfuse", 0xd9)])
                .unwrap();
            assert_eq!(
                rig.ran(),
                ["read-fuses", "write-fuses", "verify-fuses", "read-fuses"]
            );
            assert_eq!(rig.get("fuses"), "lfuse = 0xe2\nhfuse = 0xd9\n");
            assert_eq!(rig.get("lock"), "lock = 0xff\n");
            assert_eq!(rig.fuse_backups(), [ALL_FUSES]);
            assert!(done.checked);
            assert_eq!(done.now.fuses[0].value, 0xe2);

            rig.write_fuses(FuseSection::Lock, &[("lock", 0xfc)])
                .unwrap();
            assert_eq!(rig.get("lock"), "lock = 0xfc\n");
            assert_eq!(rig.get("fuses"), "lfuse = 0xe2\nhfuse = 0xd9\n");
        }

        #[test]
        fn a_fuse_write_that_didnt_take_is_a_failure_whatever_minipro_says() {
            let rig = Rig::bundled();
            rig.put("stuck", "");
            let err = rig
                .write_fuses(FuseSection::Fuses, &[("lfuse", 0xe2), ("hfuse", 0xd9)])
                .unwrap_err();
            assert_eq!(err.kind, "verify_failed");
            assert_eq!(rig.fuse_backups(), [ALL_FUSES]);
        }

        #[test]
        fn lock_bits_that_cant_be_read_back_are_said_to_be_unchecked() {
            let rig = Rig::bundled();
            rig.put("write-only", "");
            let done = rig
                .write_fuses(FuseSection::Lock, &[("lock", 0xfc)])
                .unwrap();
            assert!(!done.checked);
        }

        #[test]
        fn fuses_the_chip_doesnt_have_are_never_written() {
            let rig = Rig::bundled();
            for (section, values) in [
                (FuseSection::Fuses, &[("lfuse", 0xe2)][..]),
                (FuseSection::Fuses, &[("word1", 0xe2), ("hfuse", 0xd9)]),
                (FuseSection::Fuses, &[("lfuse", 0x62), ("hfuse", 0xd9)]),
                (FuseSection::Lock, &[("lfuse", 0xe2)]),
            ] {
                let err = rig.write_fuses(section, values).unwrap_err();
                assert_eq!(err.kind, "invalid_input", "{values:?}");
                assert_eq!(rig.ran(), ["read-fuses"]);
            }
            // Someone's own minipro isn't asked at all.
            let own = Rig::new();
            let err = own
                .write_fuses(FuseSection::Fuses, &[("lfuse", 0xe2)])
                .unwrap_err();
            assert_eq!(err.kind, "unsupported");
            assert!(own.ran().is_empty());
        }

        #[test]
        fn an_erase_backs_up_the_fuses_when_they_can_be_read() {
            let rig = Rig::bundled();
            rig.erase_part(MCU, BackupChoice::Read).unwrap();
            // And looks at them again after, to find them as they were.
            assert_eq!(
                rig.ran(),
                ["read-fuses", "read", "read-eeprom", "erase", "read-fuses"]
            );
            assert_eq!(rig.fuse_backups(), [ALL_FUSES]);
            assert!(rig.fuse_steps().is_empty());
            // A plain memory has none.
            rig.erase(BackupChoice::Read).unwrap();
            assert!(!rig.ran().contains(&"read-fuses".to_string()));
        }

        /// A chip with a program on it, as it reads once it's locked.
        fn locked() -> Rig {
            let rig = Rig::bundled();
            rig.put("lock", "lock = 0xfc\n");
            for memory in ["chip", "eeprom"] {
                std::fs::write(rig.dir.path().join(memory), [0xFF; 4]).unwrap();
            }
            rig
        }

        #[test]
        fn a_locked_chip_is_never_called_backed_up() {
            let rig = locked();
            let erase = rig.erase_part(MCU, BackupChoice::Read).unwrap_err();
            let write = rig
                .write_kind(MCU, MemoryKind::Code, "new!", BackupChoice::Read)
                .unwrap_err();
            // Nor by way of a read that came back blank.
            rig.read(MCU).unwrap();
            rig.read_kind(MCU, MemoryKind::Data).unwrap();
            let after_reads = rig.erase_part(MCU, BackupChoice::LastRead).unwrap_err();
            for err in [erase, write, after_reads] {
                assert_eq!(err.kind, "chip_locked");
            }
            let ran = rig.ran();
            assert!(
                !ran.contains(&"erase".into()) && !ran.contains(&"write".into()),
                "{ran:?}"
            );
            assert!(rig.backups().is_empty() && rig.fuse_backups().is_empty());

            rig.erase_part(MCU, BackupChoice::Skip).unwrap();
            assert_eq!(rig.ran(), ["read-fuses", "erase", "read-fuses"]);
        }

        #[test]
        fn a_blank_read_says_when_the_chip_is_locked() {
            let said = |rig: &Rig, part: &str| {
                rig.said_locked();
                rig.read(part).unwrap();
                let said = rig.said_locked();
                assert!(said.is_empty() || said == [(0xFF, true)], "{said:?}");
                !said.is_empty()
            };
            let rig = locked();
            assert!(said(&rig, MCU));
            // A plain memory has no lock bits to ask about.
            rig.ran();
            assert!(!said(&rig, "AT28C64"));
            assert_eq!(rig.ran(), ["read"]);
            rig.put("lock", "lock = 0xff\n");
            assert!(!said(&rig, MCU), "blank, and open");
            // Not being able to ask doesn't spoil the read.
            rig.put("fail-read-fuses", "");
            assert!(!said(&rig, MCU));
            // With something on it there's no need to ask.
            rig.put("chip", "old!");
            rig.ran();
            assert!(!said(&rig, MCU));
            assert_eq!(rig.ran(), ["read"]);
        }

        #[test]
        fn a_24_series_eeprom_is_only_read_on_a_t76() {
            const I2C: &str = "24LC256";
            let rig = Rig::new();
            rig.ops.set_programmer("T76");
            for backup in [BackupChoice::Read, BackupChoice::Skip] {
                let erase = rig.erase_part(I2C, backup).unwrap_err();
                let write = rig
                    .write_kind(I2C, MemoryKind::Code, "new!", backup)
                    .unwrap_err();
                assert_eq!([erase.kind, write.kind], ["unsupported"; 2]);
            }
            assert!(rig.ran().is_empty() && rig.backups().is_empty());
            assert_eq!(rig.read(I2C).unwrap(), b"old!");

            // Another chip on the T76, and this one on another programmer.
            rig.erase_part("AT28C64", BackupChoice::Read).unwrap();
            rig.ops.set_programmer("T48");
            rig.erase_part(I2C, BackupChoice::Read).unwrap();
        }

        const PIC: &str = "PIC16F628A";

        #[test]
        fn a_protected_pic_is_never_called_backed_up() {
            // Someone's own minipro too: this one doesn't take the fuses.
            for rig in [Rig::bundled(), Rig::new()] {
                rig.fill("chip", &[0; 4]);
                rig.fill("eeprom", &[0; 4]);
                let erase = rig.erase_part(PIC, BackupChoice::Read).unwrap_err();
                let write = rig
                    .write_kind(PIC, MemoryKind::Code, "new!", BackupChoice::Read)
                    .unwrap_err();
                rig.read(PIC).unwrap();
                let after_a_read = rig.erase_part(PIC, BackupChoice::LastRead).unwrap_err();
                for err in [erase, write, after_a_read] {
                    assert_eq!(err.kind, "chip_locked");
                }
                assert_eq!(rig.ran(), ["read"; 3]);
                assert!(rig.backups().is_empty() && rig.fuse_backups().is_empty());

                rig.erase_part(PIC, BackupChoice::Skip).unwrap();
                assert_eq!(rig.ran(), ["erase"]);
            }
        }

        #[test]
        fn a_pic_with_an_eeprom_of_zeros_is_backed_up_with_a_doubt() {
            let rig = Rig::bundled();
            rig.fill("eeprom", &[0; 4]);
            rig.erase_part(PIC, BackupChoice::Read).unwrap();
            assert_eq!(rig.ran(), ["read", "read-eeprom", "read-fuses", "erase"]);
            assert_eq!(rig.backups(), [b"\0\0\0\0", b"old!"]);
            assert_eq!(rig.said_locked(), [(0, false)]);

            rig.fill("eeprom", &[0; 4]);
            rig.write_kind(PIC, MemoryKind::Data, "keys", BackupChoice::Read)
                .unwrap();
            assert_eq!(rig.said_locked(), [(0, false)]);

            // Nobody else's zeros mean anything.
            rig.fill("eeprom", &[0; 4]);
            rig.fill("chip", b"old!");
            rig.erase_part(MCU, BackupChoice::Read).unwrap();
            rig.fill("chip", &[0; 4]);
            rig.erase(BackupChoice::Read).unwrap();
            assert!(rig.said_locked().is_empty());
        }

        #[test]
        fn a_read_of_zeros_off_a_pic_says_what_it_may_be() {
            let rig = Rig::new();
            rig.fill("chip", &[0; 4]);
            rig.fill("eeprom", &[0; 4]);
            rig.read(PIC).unwrap();
            rig.read_kind(PIC, MemoryKind::Data).unwrap();
            assert_eq!(rig.said_locked(), [(0, true), (0, false)]);
            rig.read("AT28C64").unwrap();
            rig.fill("chip", b"old!");
            rig.read(PIC).unwrap();
            assert!(rig.said_locked().is_empty());
        }

        #[test]
        fn a_blank_pic_leaves_no_file_of_its_program() {
            let rig = Rig::bundled();
            rig.fill("chip", &[0xFF, 0x3F, 0xFF, 0x3F]);
            rig.fill("eeprom", &[0xFF; 4]);
            rig.erase_part(PIC, BackupChoice::Read).unwrap();
            assert!(rig.backups().is_empty());
            assert_eq!(rig.fuse_backups().len(), 1);
            // The same bytes on a plain memory are somebody's data.
            rig.fill("chip", &[0xFF, 0x3F, 0xFF, 0x3F]);
            rig.erase(BackupChoice::Read).unwrap();
            assert_eq!(rig.backups(), [[0xFF, 0x3F, 0xFF, 0x3F]]);
        }

        const FUSES: &str = "lfuse = 0x62\nhfuse = 0xd9\n";
        /// What the T48 leaves on an ATmega328P (#274).
        const ERASED_FUSES: &str = "lfuse = 0x62\nhfuse = 0xdf\n";

        fn fuses(text: &str) -> Vec<Fuse> {
            FuseSet::parse(text.as_bytes()).unwrap().fuses
        }

        /// A rig whose erase changes the fuses.
        fn upsetting() -> Rig {
            let rig = Rig::bundled();
            rig.put("erased-fuses", ERASED_FUSES);
            rig
        }

        fn restored() -> FuseStep {
            FuseStep::Restored {
                was: fuses(FUSES),
                became: fuses(ERASED_FUSES),
            }
        }

        #[test]
        fn fuses_an_erase_changed_are_put_back() {
            let rig = upsetting();
            rig.put("lock", "lock = 0xfe\n");
            rig.erase_part(MCU, BackupChoice::Read).unwrap();
            let after = ["erase", "read-fuses", "write-fuses", "verify-fuses"];
            assert_eq!(rig.ran()[3..], after);
            assert_eq!(rig.get("fuses"), FUSES);
            assert_eq!(rig.get("lock"), "lock = 0xfe\n", "not ours to write");
            assert_eq!(rig.fuse_steps(), [restored()]);

            // A program write erases first; an EEPROM write doesn't.
            rig.write_kind(MCU, MemoryKind::Code, "new!", BackupChoice::Read)
                .unwrap();
            assert_eq!(
                (rig.chip(), rig.get("fuses")),
                (b"new!".into(), FUSES.into())
            );
            assert_eq!(rig.fuse_steps(), [restored()]);
            rig.ran();
            rig.write_kind(MCU, MemoryKind::Data, "keys", BackupChoice::Read)
                .unwrap();
            assert_eq!(rig.ran(), ["read-eeprom", "write-eeprom"]);
            assert!(rig.fuse_steps().is_empty());
        }

        #[test]
        fn fuses_are_put_back_after_a_write_that_failed_too() {
            let rig = upsetting();
            rig.put("fail-write", "");
            rig.write_kind(MCU, MemoryKind::Code, "new!", BackupChoice::Read)
                .unwrap_err();
            assert_eq!(rig.get("fuses"), FUSES);
            assert_eq!(rig.fuse_steps(), [restored()]);
        }

        #[test]
        fn fuses_that_wont_go_back_are_reported_with_what_they_were() {
            let rig = upsetting();
            rig.put("stuck", "");
            rig.erase_part(MCU, BackupChoice::Read).unwrap();
            let steps = rig.fuse_steps();
            assert!(
                matches!(&steps[..], [FuseStep::Changed { was, became, .. }]
                    if *was == fuses(FUSES) && *became == fuses(ERASED_FUSES)),
                "{steps:?}"
            );
        }

        #[test]
        fn fuses_are_looked_after_without_a_backup_when_they_can_be_read() {
            let rig = upsetting();
            rig.erase_part(MCU, BackupChoice::Skip).unwrap();
            assert_eq!(rig.get("fuses"), FUSES);
            assert_eq!(rig.fuse_steps(), [restored()]);
            assert!(rig.fuse_backups().is_empty());

            rig.ran();
            rig.put("fail-read-fuses", "");
            rig.erase_part(MCU, BackupChoice::Skip).unwrap();
            assert_eq!(rig.ran(), ["read-fuses", "erase"]);
            assert_eq!(rig.fuse_steps(), [FuseStep::Unchecked { was: None }]);
        }

        #[test]
        fn nothing_more_is_done_to_the_chip_after_a_cancel() {
            let rig = upsetting();
            let backend = minipro_backend(&rig.ops).unwrap();
            let session = backend.socket_session(&rig.ops.xgecu(), MCU).unwrap();
            let bench = rig.ops.bench();
            let ctx = OpContext::new().with_progress(rig.sink());
            let run = |state| {
                change_chip(
                    BackupChoice::Skip,
                    &[],
                    (&bench, &backend, &session),
                    Change::Erase,
                    &ctx,
                    |_| {
                        ctx.cancel_handle().cancel();
                        Err(EngineError::Cancelled {
                            operation: engine::Operation::Erase,
                            device_state: state,
                        })
                    },
                )
                .unwrap_err()
            };
            run(DeviceState::MayBeInconsistent);
            assert_eq!(rig.ran(), ["read-fuses"]);
            assert_eq!(
                rig.fuse_steps(),
                [FuseStep::Unchecked {
                    was: Some(fuses(FUSES))
                }]
            );
            run(DeviceState::Unchanged);
            assert!(rig.fuse_steps().is_empty(), "the chip wasn't touched");
        }

        #[test]
        fn fuse_steps_reach_the_frontend_as_flat_events() {
            let fuses = FuseStep::Unchecked {
                was: Some(fuses("lfuse = 0x62\n")),
            };
            assert_eq!(
                serde_json::to_value(ProgressEvent::Fuses { fuses }).unwrap(),
                serde_json::json!({
                    "type": "fuses",
                    "step": "unchecked",
                    "was": [{ "name": "lfuse", "value": 0x62, "digits": 2 }],
                })
            );
        }

        #[test]
        fn skipping_the_backup_goes_straight_to_the_chip() {
            let rig = Rig::new();
            rig.write("new!", BackupChoice::Skip).unwrap();
            rig.erase(BackupChoice::Skip).unwrap();
            assert_eq!(rig.ran(), ["write", "erase"]);
            assert!(rig.backups().is_empty());
        }

        #[test]
        fn a_blank_chip_is_written_with_no_backup_file() {
            let rig = Rig::new();
            rig.erase(BackupChoice::Skip).unwrap();
            rig.write("new!", BackupChoice::Read).unwrap();
            assert_eq!(rig.ran(), ["erase", "read", "write"]);
            assert!(rig.backups().is_empty());
        }
    }

    #[test]
    fn a_socketed_chip_takes_the_go_ahead_in_place_of_a_backup() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let waived = on_chip(&ops, "W25Q32BV@SOIC8", |bench, backend, session, _| {
            Ok(bench.waive_with_confirmation(backend, session)?.waived())
        })
        .unwrap();
        assert_eq!(waived, Some(engine::WaiveReason::UserConfirmed));
    }

    #[test]
    fn chip_commands_hold_the_programmer_and_let_it_go() {
        let ops = DeviceOps::default();
        ops.set_minipro_path(Some(std::env::current_exe().unwrap()));
        let (_held, _) = ops.begin("held".into(), &ops.xgecu()).unwrap();
        let err = on_chip(&ops, "W25Q32BV@SOIC8", |_, _, _, _| Ok(())).unwrap_err();
        assert_eq!(err.kind, "busy");
        drop(_held);
        on_chip(&ops, "W25Q32BV@SOIC8", |_, _, _, _| Ok(())).unwrap();
        assert!(ops.begin("next".into(), &ops.xgecu()).is_ok());

        // A missing minipro fails before the programmer is claimed.
        ops.set_minipro_path(Some(
            std::env::temp_dir().join("burnwright-no-such-dir/minipro"),
        ));
        let err = on_chip(&ops, "W25Q32BV@SOIC8", |_, _, _, _| Ok(())).unwrap_err();
        assert_eq!(err.kind, "minipro_not_found");
        assert!(ops.begin("next".into(), &ops.xgecu()).is_ok());
    }

    #[test]
    fn diagnose_programmer_reports_this_os() {
        let diagnosis = tauri::async_runtime::block_on(diagnose_programmer());
        assert_eq!(diagnosis.os, engine::diagnose::HostOs::current());
        assert_eq!(diagnosis.probe_error, None);
    }

    #[test]
    fn the_notices_are_found_in_the_resource_folder_or_said_to_be_missing() {
        let dir = tempfile::tempdir().unwrap();
        let err = notices_in(dir.path()).unwrap_err();
        assert!(err.contains("THIRD-PARTY-NOTICES.txt"), "{err}");
        assert!(err.contains(&dir.path().display().to_string()), "{err}");

        // A folder of that name isn't the file.
        std::fs::create_dir(dir.path().join(NOTICES_FILE)).unwrap();
        assert!(notices_in(dir.path()).is_err());
        std::fs::remove_dir(dir.path().join(NOTICES_FILE)).unwrap();

        std::fs::write(dir.path().join(NOTICES_FILE), "notices").unwrap();
        assert_eq!(
            notices_in(dir.path()),
            Ok(dir.path().join("THIRD-PARTY-NOTICES.txt"))
        );
    }

    /// The name the command looks for is the name the bundle is given it
    /// under, and the file it's made from is in the repo.
    #[test]
    fn the_bundle_carries_the_notices_under_the_name_the_command_opens() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let resources = conf["bundle"]["resources"].as_object().unwrap();
        let (source, _) = resources
            .iter()
            .find(|(_, target)| target.as_str() == Some(NOTICES_FILE))
            .expect("tauri.conf.json bundles the notices");
        let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(source);
        assert!(source.is_file(), "{} isn't there", source.display());
    }

    #[test]
    fn app_info_reports_versions() {
        let info = app_info_value();
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
        // Either a dotted version from the submodule or the documented fallback.
        assert!(
            info.minipro == "unknown"
                || info
                    .minipro
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_digit()),
            "unexpected minipro version: {}",
            info.minipro
        );
        // The T76 build names its commit: "0.7.4+3e2f491".
        let (version, commit) = info
            .minipro_t76
            .split_once('+')
            .unwrap_or_else(|| panic!("no commit in {}", info.minipro_t76));
        assert!(
            version.starts_with(|c: char| c.is_ascii_digit()),
            "{version}"
        );
        assert_eq!(commit.len(), 7, "{commit}");
        assert!(commit.chars().all(|c| c.is_ascii_hexdigit()), "{commit}");
        assert_ne!(info.minipro_t76, info.minipro);
    }
}
