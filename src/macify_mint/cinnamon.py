"""Macify's own Cinnamon applets: copied to the user's folder, removed on uninstall."""

import shutil
from importlib import resources
from pathlib import Path

from .i18n import _

APPLETS_DIR = Path.home() / ".local" / "share" / "cinnamon" / "applets"
MENUBAR = "macify-menubar@macify.dev"
STATUS = "macify-status@macify.dev"
DOCK = "macify-dock@macify.dev"
APPLETS = (MENUBAR, STATUS, DOCK)


def _packaged(uuid: str):
    return resources.files("macify_mint").joinpath("data", "cinnamon", "applets", uuid)


def _copy_tree(source, target: Path) -> None:
    target.mkdir(parents=True, exist_ok=True)
    for item in source.iterdir():
        if item.is_dir():
            _copy_tree(item, target / item.name)
        else:
            (target / item.name).write_bytes(item.read_bytes())


def install_applets(dry_run: bool, log) -> None:
    for uuid in APPLETS:
        target = APPLETS_DIR / uuid
        log(_("Install Macify's own applet in {path}").format(path=target))
        if not dry_run:
            shutil.rmtree(target, ignore_errors=True)
            _copy_tree(_packaged(uuid), target)


def applets_outdated() -> bool:
    """True when an installed applet differs from the one this version of Macify ships."""
    for uuid in APPLETS:
        for name in ("applet.js", "stylesheet.css", "metadata.json"):
            installed = APPLETS_DIR / uuid / name
            if not installed.exists() or installed.read_bytes() != _packaged(uuid).joinpath(name).read_bytes():
                return True
    return False


def remove(dry_run: bool, log) -> None:
    for uuid in APPLETS:
        target = APPLETS_DIR / uuid
        if target.exists():
            log(_("Remove {path}").format(path=target))
            if not dry_run:
                shutil.rmtree(target)
