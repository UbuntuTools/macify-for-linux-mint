"""Macify's Cinnamon applets ship whole and go in the menu bar."""

import json
from importlib import resources

from macify_mint import cinnamon, profile


def test_applets_are_packaged():
    for uuid in cinnamon.APPLETS:
        folder = resources.files("macify_mint").joinpath("data", "cinnamon", "applets", uuid)
        metadata = json.loads(folder.joinpath("metadata.json").read_text())
        assert metadata["uuid"] == uuid
        assert "function main(" in folder.joinpath("applet.js").read_text()
        assert folder.joinpath("stylesheet.css").is_file()


def test_menubar_is_first_on_the_left_of_the_top_bar():
    applets = profile.settings(profile.Choices())["org.cinnamon"]["enabled-applets"]
    assert applets.startswith(f"['panel1:left:0:{cinnamon.MENUBAR}")


def test_status_icons_replace_mints_and_sit_before_the_clock():
    applets = profile.settings(profile.Choices())["org.cinnamon"]["enabled-applets"]
    for mint in ("network@cinnamon.org", "sound@cinnamon.org", "power@cinnamon.org"):
        assert mint not in applets
    assert applets.index(cinnamon.STATUS) < applets.index("calendar@cinnamon.org")
