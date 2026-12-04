"""The look is written to Cinnamon's settings, never to GNOME Shell's."""

from macify_mint import profile


def test_settings_target_cinnamon():
    schemas = profile.settings(profile.Choices())
    assert "org.cinnamon.desktop.interface" in schemas
    assert "org.cinnamon.theme" in schemas
    assert not any(name.startswith("org.gnome.shell") for name in schemas)


def test_dark_and_light_follow_the_choice():
    dark = profile.settings(profile.Choices(appearance="dark"))
    light = profile.settings(profile.Choices(appearance="light"))
    assert dark["org.cinnamon.theme"]["name"] == "'WhiteSur-Dark-alt'"
    assert light["org.cinnamon.theme"]["name"] == "'WhiteSur-Light-alt'"
    assert dark["org.x.apps.portal"]["color-scheme"] == "'prefer-dark'"


def test_window_buttons_on_the_left():
    wm = profile.settings(profile.Choices())["org.cinnamon.desktop.wm.preferences"]
    assert wm["button-layout"] == "'close,minimize,maximize:'"


def test_menu_bar_on_top_and_dock_at_the_bottom():
    panels = profile.settings(profile.Choices())["org.cinnamon"]
    assert panels["panels-enabled"] == "['1:0:top', '2:0:bottom']"
    assert "panel2:center:0:grouped-window-list@cinnamon.org:2" in panels["enabled-applets"]
