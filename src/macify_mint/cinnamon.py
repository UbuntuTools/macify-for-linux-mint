"""Macify's own Cinnamon applets and extensions: copied to the user's folder, removed on uninstall."""

import shutil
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
