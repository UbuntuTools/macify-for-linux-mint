"""Macify's own Cinnamon applets and extensions: copied to the user's folder, removed on uninstall."""

import json
import shutil
import subprocess
from importlib import resources
from pathlib import Path

from .i18n import _

CINNAMON_DIR = Path.home() / ".local" / "share" / "cinnamon"
MENUBAR = "macify-menubar@macify.dev"
STATUS = "macify-status@macify.dev"
DOCK = "macify-dock@macify.dev"
LIVE = "macify-live@macify.dev"
MAGIC_LAMP = "macify-magic-lamp@macify.dev"
APPLETS = (MENUBAR, STATUS, DOCK, LIVE)
EXTENSIONS = (MAGIC_LAMP,)
# (kind, uuid): every xlet Macify ships, by the folder it goes in.
XLETS = tuple(("applets", uuid) for uuid in APPLETS) + tuple(("extensions", uuid) for uuid in EXTENSIONS)
MAIN_FILE = {"applets": "applet.js", "extensions": "extension.js"}

# The clock, short like macOS's menu bar: "Thu Dec 3  8:20 PM". Mint's clock applet keeps its
# settings in a JSON file per instance (13 is the id in the menu bar layout).
CLOCK = "calendar@cinnamon.org"
CLOCK_SETTINGS = Path.home() / ".config" / "cinnamon" / "spices" / CLOCK / "13.json"
CLOCK_SCHEMA = Path("/usr/share/cinnamon/applets") / CLOCK / "settings-schema.json"
CLOCK_FORMAT = "%a %b %-e  %-l:%M %p"
CLOCK_TOOLTIP = "%A, %B %-e, %Y"


def _packaged(kind: str, uuid: str):
    return resources.files("macify_mint").joinpath("data", "cinnamon", kind, uuid)


def _installed(kind: str, uuid: str) -> Path:
    return CINNAMON_DIR / kind / uuid


def _copy_tree(source, target: Path) -> None:
    target.mkdir(parents=True, exist_ok=True)
    for item in source.iterdir():
        if item.is_dir():
            _copy_tree(item, target / item.name)
        else:
            (target / item.name).write_bytes(item.read_bytes())


def install_applets(dry_run: bool, log) -> None:
    for kind, uuid in XLETS:
        target = _installed(kind, uuid)
        log(_("Install Macify's own applet in {path}").format(path=target))
        if not dry_run:
            shutil.rmtree(target, ignore_errors=True)
            _copy_tree(_packaged(kind, uuid), target)
    short_clock(dry_run, log)


def _clock_settings() -> dict:
    """The clock's settings file, or one made from its schema's defaults (as Cinnamon does)."""
    for source in (CLOCK_SETTINGS, CLOCK_SCHEMA):
        try:
            data = json.loads(source.read_text())
        except (OSError, ValueError):
            continue
        for entry in data.values():
            if isinstance(entry, dict) and "value" not in entry and "default" in entry:
                entry["value"] = entry["default"]
        return data
    return {}


def _write_clock(custom: bool) -> None:
    data = _clock_settings()
    if not data:
        return
    data.setdefault("use-custom-format", {"type": "switch"})["value"] = custom
    if custom:
        data.setdefault("custom-format", {"type": "entry"})["value"] = CLOCK_FORMAT
        data.setdefault("custom-tooltip-format", {"type": "entry"})["value"] = CLOCK_TOOLTIP
    CLOCK_SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    CLOCK_SETTINGS.write_text(json.dumps(data, indent=4))
    # Cinnamon reads the file when the applet loads: reload it so the change shows now.
    if shutil.which("dbus-send"):
        subprocess.run(
            ["dbus-send", "--session", "--dest=org.Cinnamon", "/org/Cinnamon", "org.Cinnamon.ReloadXlet",
             f"string:{CLOCK}", "string:APPLET"],
            check=False, capture_output=True, timeout=10,
        )


def short_clock(dry_run: bool, log) -> None:
    log(_("Short clock in the menu bar, like macOS"))
    if not dry_run:
        _write_clock(True)


def applets_outdated() -> bool:
    """True when an installed applet or extension differs from the one this version ships."""
    for kind, uuid in XLETS:
        packaged = _packaged(kind, uuid)
        for name in (MAIN_FILE[kind], "stylesheet.css", "metadata.json"):
            if not packaged.joinpath(name).is_file():
                continue
            installed = _installed(kind, uuid) / name
            if not installed.exists() or installed.read_bytes() != packaged.joinpath(name).read_bytes():
                return True
    return False


def remove(dry_run: bool, log) -> None:
    for kind, uuid in XLETS:
        target = _installed(kind, uuid)
        if target.exists():
            log(_("Remove {path}").format(path=target))
            if not dry_run:
                shutil.rmtree(target)
    if CLOCK_SETTINGS.exists():
        log(_("Mint's own clock format"))
        if not dry_run:
            _write_clock(False)
