#!/usr/bin/env bash
# Start burnwright with no monitor attached and check that its window works.
#
#   scripts/linux/start-app.sh <program> <expected version>
#
# <program> is /usr/bin/burnwright from the .deb, or the AppImage itself.
#
# The other bundle checks stop short of this: they show the files are there
# and the libraries resolve, not that anything appears on screen. Here the app
# runs on a virtual display (Xvfb) with its own session bus and an empty home
# folder, and window-text.py reads the window the way a screen reader does.
#
# Needs: xvfb xauth dbus at-spi2-core python3-gi gir1.2-atspi-2.0
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
die() { echo "FAIL: $*" >&2; exit 1; }

if [ "${1:-}" = --inside ]; then
  # Second half: on the virtual display and the private session bus.
  program="$2" version="$3" log="$HOME/app.log"
  "$program" >"$log" 2>&1 &
  app=$!
  status=0
  python3 "$here/window-text.py" "$app" "$version" || status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- what the app printed ---"
    cat "$log"
  fi
  kill "$app" 2>/dev/null || true
  wait "$app" 2>/dev/null || true
  exit "$status"
fi

[ $# -eq 2 ] || die "usage: $0 <program> <expected version>"
program="$(realpath "$1")"
[ -x "$program" ] || die "no program at $program"
for tool in xvfb-run dbus-run-session python3; do
  command -v "$tool" >/dev/null || die "$tool isn't installed"
done

home="$(mktemp -d)"
# The webview's helpers can still be writing here for a moment after the app.
trap 'rm -rf "$home" 2>/dev/null || true' EXIT
mkdir -m 700 "$home/run"
# A clean environment, so nothing the runner sets up can stand in for
# something a user wouldn't have. Software rendering: there's no GPU here.
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$home" XDG_RUNTIME_DIR="$home/run" \
  GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 \
  dbus-run-session -- xvfb-run -a -s "-screen 0 1280x900x24" \
  "$here/start-app.sh" --inside "$program" "$2"
