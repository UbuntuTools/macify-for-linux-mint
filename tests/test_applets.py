"""Macify's Cinnamon applets ship whole and go in the menu bar."""

import json
from importlib import resources

from macify_mint import cinnamon, profile


def test_menubar_applet_is_packaged():
    folder = resources.files("macify_mint").joinpath("data", "cinnamon", "applets", cinnamon.MENUBAR)
    metadata = json.loads(folder.joinpath("metadata.json").read_text())
    assert metadata["uuid"] == cinnamon.MENUBAR
    assert "function main(" in folder.joinpath("applet.js").read_text()


def test_menubar_is_first_on_the_left_of_the_top_bar():
    applets = profile.settings(profile.Choices())["org.cinnamon"]["enabled-applets"]
    assert applets.startswith(f"['panel1:left:0:{cinnamon.MENUBAR}")
