"""Macify's Cinnamon applets ship whole and go in the menu bar."""

import json
from importlib import resources

from macify_mint import cinnamon, profile


def test_applets_are_packaged():
    for kind, uuid in cinnamon.XLETS:
        folder = resources.files("macify_mint").joinpath("data", "cinnamon", kind, uuid)
        metadata = json.loads(folder.joinpath("metadata.json").read_text())
        assert metadata["uuid"] == uuid
        code = folder.joinpath(cinnamon.MAIN_FILE[kind]).read_text()
        assert "function main(" in code if kind == "applets" else "function enable(" in code


def test_menubar_is_first_on_the_left_of_the_top_bar():
    applets = profile.settings(profile.Choices())["org.cinnamon"]["enabled-applets"]
    assert applets.startswith(f"['panel1:left:0:{cinnamon.MENUBAR}")


def test_status_icons_replace_mints_and_sit_before_the_clock():
    applets = profile.settings(profile.Choices())["org.cinnamon"]["enabled-applets"]
    for mint in ("network@cinnamon.org", "sound@cinnamon.org", "power@cinnamon.org"):
        assert mint not in applets
    assert applets.index(cinnamon.STATUS) < applets.index("calendar@cinnamon.org")


def test_dock_replaces_mints_window_list_and_follows_the_icon_size():
    settings = profile.settings(profile.Choices(dock_size=56))["org.cinnamon"]
    assert f"panel2:center:1:{cinnamon.DOCK}" in settings["enabled-applets"]
    assert "grouped-window-list@cinnamon.org" not in settings["enabled-applets"]
    assert f"'2:{56 + profile.DOCK_FRAME}'" in settings["panels-height"]


def test_magic_lamp_follows_the_choice():
    on = profile.settings(profile.Choices(magic_lamp=True))["org.cinnamon"]["enabled-extensions"]
    off = profile.settings(profile.Choices(magic_lamp=False))["org.cinnamon"]["enabled-extensions"]
    assert cinnamon.MAGIC_LAMP in on
    assert off == "@as []"


def test_live_activities_sit_in_the_middle_of_the_menu_bar():
    applets = profile.settings(profile.Choices())["org.cinnamon"]["enabled-applets"]
    assert f"panel1:center:0:{cinnamon.LIVE}" in applets


def test_short_clock_turns_on_and_back_off(tmp_path, monkeypatch):
    settings = tmp_path / "13.json"
    settings.write_text(json.dumps({"use-custom-format": {"type": "switch", "default": False, "value": False}}))
    monkeypatch.setattr(cinnamon, "CLOCK_SETTINGS", settings)
    cinnamon.short_clock(False, lambda _m: None)
    data = json.loads(settings.read_text())
    assert data["use-custom-format"]["value"] is True
    assert data["custom-format"]["value"] == cinnamon.CLOCK_FORMAT
    cinnamon._write_clock(False)
    assert json.loads(settings.read_text())["use-custom-format"]["value"] is False


def test_menu_bar_keeps_only_mac_icons():
    settings = profile.settings(profile.Choices())
    applets = settings["org.cinnamon"]["enabled-applets"]
    assert "removable-drives@cinnamon.org" not in applets
    assert "notifications@cinnamon.org" not in applets
    assert settings["com.linuxmint.updates"]["hide-systray"] == "true"


def test_system_reports_icon_hidden_until_uninstall():
    from macify_mint import session

    assert "Hidden=true" in session._files()[session.NO_REPORTS_ICON]
