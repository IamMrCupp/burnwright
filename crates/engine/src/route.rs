//! Which minipro build drives which programmer.
//!
//! burnwright bundles two minipro builds, both from unmodified source (see
//! `scripts/minipro/versions.sh` and issue #13):
//!
//! - **stable**, minipro's last release (0.7.4), for the TL866A/CS,
//!   TL866II+, T48 and T56;
//! - **T76**, a later upstream commit, used only when the programmer is a
//!   T76. 0.7.4 can't see a T76 at all, and the upstream commits that can
//!   also break AVR fuses and some T48 writes, so neither build can do both.
//!
//! [`MiniproRoutes`] holds the binary for each. [`detect`] asks the stable
//! build first and the T76 build only when the stable one finds no
//! programmer, then says which build the programmer it found belongs to. The
//! caller remembers that [`MiniproBuild`] and runs every later operation with
//! [`MiniproRoutes::binary`] for it.
//!
//! A minipro the user chose (a configured path or `BURNWRIGHT_MINIPRO`) or one
//! from `PATH` drives everything: there's only one binary, and routing never
//! swaps it for another.
//!
//! # More than one programmer
//!
//! minipro opens the first USB ID it knows and has no option to say which.
//! The bundled builds are linked with `scripts/minipro/usb-select.c`, which
//! adds two environment variables: one lists the programmers on USB
//! ([`attached`]), the other ties a run to one of them
//! ([`MiniproRoutes::on_usb`]). A run tied to a programmer that isn't there
//! finds none; it never falls through to another. A minipro that isn't ours
//! has neither, so nothing is listed and nothing is tied.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::algorithms::{AlgorithmPaths, AlgorithmUser};
use crate::diagnose::known_programmer;
use crate::locate::{MiniproBinary, MiniproSource};
use crate::progress::Operation;
use crate::{DeviceInfo, Engine, EngineError, EngineResult, MiniproEngine, OpContext};

/// Makes a bundled minipro list the programmers on USB and exit.
pub const USB_LIST_ENV: &str = "BURNWRIGHT_USB_LIST";
/// Ties a bundled minipro to one programmer, by [`AttachedProgrammer::id`].
pub const USB_DEVICE_ENV: &str = "BURNWRIGHT_USB_DEVICE";
/// The first line of the list. Anything else didn't come from usb-select.c.
const USB_LIST_HEADER: &str = "burnwright-usb 1";

/// Which bundled minipro build drives a programmer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MiniproBuild {
    /// minipro's last release: every programmer except the T76.
    #[default]
    Stable,
    /// The T76-only build.
    T76,
}

impl MiniproBuild {
    /// The build for `model`, the programmer name minipro prints (`"T48"`,
    /// `"T76"`, `"TL866II+"`).
    pub fn for_programmer(model: &str) -> Self {
        if model.trim().eq_ignore_ascii_case("t76") {
            MiniproBuild::T76
        } else {
            MiniproBuild::Stable
        }
    }
}

/// The minipro binary for each build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MiniproRoutes {
    stable: MiniproBinary,
    t76: Option<MiniproBinary>,
}

impl MiniproRoutes {
    /// One binary for every programmer.
    pub fn single(binary: MiniproBinary) -> Self {
        Self {
            stable: binary,
            t76: None,
        }
    }

    /// `stable` for most programmers, `t76` for the T76.
    pub fn split(stable: MiniproBinary, t76: MiniproBinary) -> Self {
        Self {
            stable,
            t76: Some(t76),
        }
    }

    /// The binary to run for `build`. With a single binary, that's the one.
    pub fn binary(&self, build: MiniproBuild) -> &MiniproBinary {
        match build {
            MiniproBuild::Stable => &self.stable,
            MiniproBuild::T76 => self.t76.as_ref().unwrap_or(&self.stable),
        }
    }

    /// The binary for an operation on the chip, on the programmer minipro
    /// calls `model`: [`binary`](Self::binary) for its build, and for a T56
    /// or T76 the user's own `algorithm.xml` for that model passed as
    /// `--algorithms` (see [`crate::algorithms`]). The other programmers
    /// carry their bitstreams themselves and never get one. Neither does an
    /// unknown model (`None`), which goes to the stable build.
    pub fn for_operation(&self, model: Option<&str>, algorithms: &AlgorithmPaths) -> MiniproBinary {
        let build = model.map(MiniproBuild::for_programmer).unwrap_or_default();
        let file = model
            .and_then(AlgorithmUser::for_programmer)
            .and_then(|user| algorithms.get(user));
        self.binary(build)
            .clone()
            .with_algorithms(file.map(Path::to_path_buf))
    }

    /// Tie every run to the programmer `usb` names, an
    /// [`AttachedProgrammer::id`]. `None` leaves the choice to minipro, and
    /// so does a minipro that isn't one of the bundled builds.
    pub fn on_usb(self, usb: Option<&str>) -> Self {
        let Some(usb) = usb else { return self };
        let tie = |binary: MiniproBinary| match binary.source() {
            MiniproSource::Sidecar => binary.with_env(USB_DEVICE_ENV, usb),
            _ => binary,
        };
        Self {
            stable: tie(self.stable),
            t76: self.t76.map(tie),
        }
    }

    /// The T76 build, if it's a separate binary.
    pub fn t76(&self) -> Option<&MiniproBinary> {
        self.t76.as_ref()
    }
}

/// A programmer on USB, whether or not it's the one in use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachedProgrammer {
    /// Names it to [`MiniproRoutes::on_usb`]: `"a466:1a86@2-3"`, its USB ID
    /// and the port it's in.
    pub id: String,
    /// The port on its own (`"2-3"`), to tell two of the same model apart.
    pub port: String,
    /// The model (`"T48"`), when minipro was asked and answered.
    pub model: Option<String>,
    /// Every model that uses this USB ID (`"TL866II+ / T48 / T56"`).
    pub models: String,
}

/// The programmers on USB, in the order minipro looks for them.
///
/// When there's more than one, each is asked for its model (`-k`), because
/// the T48, T56 and TL866II+ share a USB ID. One that doesn't answer is still
/// listed. No chip is touched, and nothing goes to `ctx`'s progress. Empty
/// when minipro isn't a bundled build, or can't list: then there's no choice
/// to offer, and minipro opens what it finds.
pub fn attached(routes: &MiniproRoutes, ctx: &OpContext) -> EngineResult<Vec<AttachedProgrammer>> {
    if routes.stable.source() != MiniproSource::Sidecar {
        return Ok(Vec::new());
    }
    let quiet = OpContext::new().with_cancel(ctx.cancel_handle());
    let listed = routes
        .stable
        .command(Operation::Other)
        .env(USB_LIST_ENV, "1")
        .cancel_handle(quiet.cancel_handle())
        .run(|_| {});
    let mut found = match listed {
        Ok(output) => parse_usb_list(&String::from_utf8_lossy(&output.stdout)),
        Err(err @ crate::ProcessError::Cancelled { .. }) => return Err(err.into()),
        Err(_) => Vec::new(),
    };
    if found.len() > 1 {
        for programmer in &mut found {
            let tied = routes.clone().on_usb(Some(&programmer.id));
            match detect(&tied, &quiet) {
                Ok((info, _)) => programmer.model = Some(info.programmer),
                Err(err @ EngineError::Cancelled { .. }) => return Err(err),
                Err(_) => {}
            }
        }
    }
    Ok(found)
}

/// The list usb-select.c prints. Without its header line it's some other
/// minipro's output, and lists nothing.
fn parse_usb_list(stdout: &str) -> Vec<AttachedProgrammer> {
    let mut lines = stdout.lines().map(str::trim);
    if lines.next() != Some(USB_LIST_HEADER) {
        return Vec::new();
    }
    lines
        .filter_map(|id| {
            let (usb_id, port) = id.split_once('@')?;
            let (vid, pid) = usb_id.split_once(':')?;
            let known = known_programmer(
                u16::from_str_radix(vid, 16).ok()?,
                u16::from_str_radix(pid, 16).ok()?,
            )?;
            Some(AttachedProgrammer {
                id: id.to_string(),
                port: port.to_string(),
                model: None,
                models: known.models.to_string(),
            })
        })
        .collect()
}

/// Detect the connected programmer and the build that drives it.
///
/// Runs the stable build's `detect` (`-k`, then `-V`). Only when that finds no
/// programmer, and there is a separate T76 build, does it try the T76 build.
/// 0.7.4 looks only for the TL866 and TL866II-family USB IDs, so a lone T76
/// is "no programmer" to it (`vendor/minipro/src/usb_nix.c`). Neither run
/// touches a chip.
pub fn detect(routes: &MiniproRoutes, ctx: &OpContext) -> EngineResult<(DeviceInfo, MiniproBuild)> {
    let stable = MiniproEngine::new(routes.stable.clone()).detect(ctx);
    let info = match (stable, routes.t76()) {
        (Err(EngineError::NoProgrammer), Some(t76)) => {
            MiniproEngine::new(t76.clone()).detect(ctx)?
        }
        (result, _) => result?,
    };
    let build = MiniproBuild::for_programmer(&info.programmer);
    Ok((info, build))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_t76_takes_the_t76_build() {
        assert_eq!(MiniproBuild::for_programmer("T76"), MiniproBuild::T76);
        assert_eq!(MiniproBuild::for_programmer(" t76\n"), MiniproBuild::T76);
        for model in ["T48", "T56", "TL866II+", "TL866A", "TL866CS", ""] {
            assert_eq!(
                MiniproBuild::for_programmer(model),
                MiniproBuild::Stable,
                "{model}"
            );
        }
    }

    #[test]
    fn a_single_binary_serves_every_build() {
        let routes = MiniproRoutes::single(MiniproBinary::new("/opt/minipro"));
        assert_eq!(routes.t76(), None);
        assert_eq!(
            routes.binary(MiniproBuild::T76).program(),
            std::path::Path::new("/opt/minipro")
        );
    }

    #[test]
    fn split_routes_pick_by_build() {
        let routes = MiniproRoutes::split(
            MiniproBinary::new("/opt/stable"),
            MiniproBinary::new("/opt/t76"),
        );
        assert_eq!(
            routes.binary(MiniproBuild::Stable).program(),
            std::path::Path::new("/opt/stable")
        );
        assert_eq!(
            routes.binary(MiniproBuild::T76).program(),
            std::path::Path::new("/opt/t76")
        );
    }

    #[test]
    fn a_t56_and_a_t76_each_get_their_own_algorithm_file() {
        let mut files = AlgorithmPaths::default();
        files.set(AlgorithmUser::T56, Some("/home/me/t56.xml".into()));
        files.set(AlgorithmUser::T76, Some("/home/me/t76.xml".into()));
        let split = MiniproRoutes::split(
            MiniproBinary::new("/opt/stable"),
            MiniproBinary::new("/opt/t76"),
        );
        let t76 = split.for_operation(Some("T76"), &files);
        assert_eq!(t76.program(), Path::new("/opt/t76"));
        assert_eq!(t76.algorithms(), Some(Path::new("/home/me/t76.xml")));
        // The T56 shares the stable build with programmers that take none.
        let t56 = split.for_operation(Some("T56"), &files);
        assert_eq!(t56.program(), Path::new("/opt/stable"));
        assert_eq!(t56.algorithms(), Some(Path::new("/home/me/t56.xml")));
        for model in [Some("T48"), Some("TL866II+"), Some("TL866A"), None] {
            let other = split.for_operation(model, &files);
            assert_eq!(other.program(), Path::new("/opt/stable"));
            assert_eq!(other.algorithms(), None, "{model:?}");
        }

        // One model's file is never handed to the other: with none of its
        // own, minipro searches for itself.
        let mut only_t76 = files.clone();
        only_t76.set(AlgorithmUser::T56, None);
        assert_eq!(
            split.for_operation(Some("T56"), &only_t76).algorithms(),
            None
        );
        let mut only_t56 = files.clone();
        only_t56.set(AlgorithmUser::T76, None);
        assert_eq!(
            split.for_operation(Some("T76"), &only_t56).algorithms(),
            None
        );

        // The routes themselves are untouched: chip queries don't get it.
        assert_eq!(split.binary(MiniproBuild::T76).algorithms(), None);
        assert_eq!(split.binary(MiniproBuild::Stable).algorithms(), None);

        // A minipro of the user's own drives both, with the same files.
        let single = MiniproRoutes::single(MiniproBinary::new("/opt/minipro"));
        for (model, file) in [("T56", "/home/me/t56.xml"), ("T76", "/home/me/t76.xml")] {
            let own = single.for_operation(Some(model), &files);
            assert_eq!(own.program(), Path::new("/opt/minipro"));
            assert_eq!(own.algorithms(), Some(Path::new(file)));
        }
    }

    #[test]
    fn the_usb_list_is_only_taken_from_usb_select() {
        let list = parse_usb_list(
            "burnwright-usb 1\r\na466:0a53@1-4.3\r\na466:1a86@2-4.3\r\nnonsense\r\n",
        );
        let rows: Vec<_> = list
            .iter()
            .map(|p| (p.id.as_str(), p.port.as_str(), p.models.as_str()))
            .collect();
        assert_eq!(
            rows,
            [
                ("a466:0a53@1-4.3", "1-4.3", "TL866II+ / T48 / T56"),
                ("a466:1a86@2-4.3", "2-4.3", "T76"),
            ]
        );
        assert_eq!(parse_usb_list("burnwright-usb 1\n"), []);
        assert_eq!(parse_usb_list("a466:0a53@1-4.3\n"), []);
        assert_eq!(parse_usb_list(""), []);
    }

    #[test]
    fn builds_serialize_snake_case() {
        assert_eq!(
            serde_json::to_value(MiniproBuild::T76).unwrap(),
            serde_json::json!("t76")
        );
        assert_eq!(MiniproBuild::default(), MiniproBuild::Stable);
    }
}
