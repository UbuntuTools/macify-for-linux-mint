"""Perfil estilo macOS: las elecciones del usuario y los ajustes de GNOME que producen.

Los valores usan el formato de texto GVariant que entiende `gsettings set`.
Las claves que no existan en el sistema se omiten al aplicar (ver system.py).
"""

import json
from dataclasses import asdict, dataclass, fields
from pathlib import Path

from .assets import CONFIG_DIR, WALLPAPER_DIR, load_config, save_config_value
from .colors import ACCENT_COLORS, accent_for_wallpaper, glass_tint, top_brightness

DEFAULT_WALLPAPER = "lilac.jpg"  # con su versión oscura, lilac-dark.jpg


def q(text: str) -> str:
    """String GVariant: 'texto'."""
    return "'" + text.replace("'", "\\'") + "'"


def q_list(*items: str) -> str:
    """Lista GVariant de strings: ['a', 'b']."""
    return "[" + ", ".join(q(item) for item in items) + "]"


@dataclass
class Choices:
    appearance: str = "dark"  # "dark" o "light"
    wallpaper: str = ""  # ruta elegida; vacío = fondo incluido por defecto
    dock_size: int = 48
    magnify: bool = True  # ampliar iconos del dock al pasar el ratón
    magic_lamp: bool = True  # efecto lámpara mágica al minimizar
    dock_autohide: bool = True  # se esconde cuando una ventana lo tapa; reaparece en el borde inferior
    login_screen: bool = False  # arranque e inicio de sesión estilo macOS (pide contraseña)
    dictado: bool = False  # dictado por voz y transcripción (Dictado, opcional)
    accent: str = ""  # color de acento elegido; vacío = según el fondo


def load_choices() -> Choices:
    saved = load_config().get("choices", {})
    known = {f.name for f in fields(Choices)}
    return Choices(**{k: v for k, v in saved.items() if k in known})


def save_choices(choices: Choices) -> None:
    save_config_value("choices", asdict(choices))


def wallpaper_path(choices: Choices) -> Path:
    chosen = Path(choices.wallpaper) if choices.wallpaper else None
    return chosen if chosen and chosen.is_file() else WALLPAPER_DIR / DEFAULT_WALLPAPER


def desktop_wallpaper(choices: Choices) -> Path:
    """El fondo que se ve: el elegido, con el aspecto claro o el oscuro (cambiar de aspecto
    adapta ventanas, barra, menús y dock, pero no cambia el fondo)."""
    return wallpaper_path(choices)


def accent(choices: Choices) -> str:
    if choices.accent in ACCENT_COLORS:
        return choices.accent
    wallpaper = desktop_wallpaper(choices)
    return accent_for_wallpaper(wallpaper) if wallpaper.exists() else "blue"


LOOK_FILE = CONFIG_DIR / "look.json"
BRIGHT_BAR = 0.62  # con un fondo más claro que esto arriba, la barra usa texto oscuro


def _bar_text(wallpaper: Path) -> str:
    return "dark-text" if wallpaper.exists() and top_brightness(wallpaper) > BRIGHT_BAR else "light-text"


def look(choices: Choices) -> dict:
    """Lo que Macify Menubar ajusta en vivo: el texto de la barra según el fondo, y el aspecto
    aplicado (si se cambia desde el Centro de control, Macify adapta el resto)."""
    wallpaper = wallpaper_path(choices)
    bar = _bar_text(wallpaper)
    return {"appearance": choices.appearance, "bar": {"light": bar, "dark": bar}, "dock": _dock_glass(wallpaper)}


# Cinnamon has no blur behind the dock, so its glass is a little less see-through than on GNOME.
DOCK_GLASS_ALPHA = 0.55


def _dock_glass(wallpaper: Path) -> dict:
    """Macify Dock's glass for each appearance: tinted with the wallpaper, as on GNOME."""
    glass = {}
    for name, dark in (("dark", True), ("light", False)):
        plain = (0.12, 0.12, 0.14) if dark else (1.0, 1.0, 1.0)
        rgb = glass_tint(wallpaper, dark)[:3] if wallpaper.exists() else plain
        red, green, blue = (round(c * 255) for c in rgb)
        glass[name] = {
            "background": f"rgba({red}, {green}, {blue}, {DOCK_GLASS_ALPHA})",
            "border": "rgba(255, 255, 255, 0.18)" if dark else "rgba(255, 255, 255, 0.6)",
            "separator": "rgba(255, 255, 255, 0.25)" if dark else "rgba(0, 0, 0, 0.15)",
        }
    return glass


def write_look(choices: Choices) -> None:
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    LOOK_FILE.write_text(json.dumps(look(choices)))


def _tuple(values) -> str:
    return "(" + ", ".join(str(v) for v in values) + ")"


# Dash2Dock Animated elige el tamaño por posición en esta lista (ver dock.js de la extensión).
DOCK_ICON_SIZES = [32, *range(16, 129, 4)]
DOCK_DOT_INDICATOR = 2  # opción «dot»: un punto bajo la app abierta, como en macOS
DOCK_RADIUS_24PX = 4  # posición de 24 px en su lista de radios


def _blur(name: str, effect: str, radius: int, brightness: float) -> str:
    params = f"{{'unscaled_radius': <{radius}>, 'brightness': <{brightness}>}}"
    effects = f"[<{{'type': <'dual_kawase_blur'>, 'id': <'{effect}'>, 'params': <{params}>}}>]"
    return f"{{'name': <'{name}'>, 'effects': <{effects}>}}"


BLUR_PIPELINES = (
    "{'pipeline_default': "
    + _blur("Default", "effect_000000000000", 30, 0.6)
    + ", 'pipeline_macify': "
    + _blur("Macify", "effect_macify_overview", 90, 0.8)
    + "}"
)


def dock_icon_size(pixels: int) -> str:
    pixels = min(DOCK_ICON_SIZES[1:], key=lambda size: abs(size - pixels))  # el tamaño válido más cercano
    index = DOCK_ICON_SIZES.index(pixels)
    return f"{(index + 0.5) / len(DOCK_ICON_SIZES):.4f}"


# Cinnamon applets, as panel:zone:order:uuid:id. Panel 1 is the menu bar, panel 2 the dock.
DOCK_FRAME = 26  # what Macify Dock adds around its icons (see its applet.js)

MENU_BAR_AND_DOCK = (
    "panel1:left:0:macify-menubar@macify.dev:20",
    # Live Activities: the island in the middle of the menu bar.
    "panel1:center:0:macify-live@macify.dev:23",
    # Apps' own icons, as on a Mac. No drives or notifications icon: macOS has neither in its
    # menu bar (drives show in Files, notifications still pop up).
    "panel1:right:0:systray@cinnamon.org:3",
    "panel1:right:1:xapp-status@cinnamon.org:4",
    "panel1:right:2:keyboard@cinnamon.org:8",
    # Battery, Bluetooth, Wi-Fi, Sound and Control Center, in place of Mint's own icons.
    "panel1:right:3:macify-status@macify.dev:21",
    "panel1:right:4:calendar@cinnamon.org:13",
    # Mint's app menu is the dock's Launchpad (its own panel button is hidden).
    "panel2:center:0:menu@cinnamon.org:0",
    "panel2:center:1:macify-dock@macify.dev:22",
)


def settings(choices: Choices) -> dict:
    """Cinnamon's settings for the Macify look (Linux Mint).

    The same choices as Macify on GNOME, written to Cinnamon's own schemas. GTK 4 and libadwaita
    apps read the GNOME interface keys and the X apps portal, so those are set too.
    """
    dark = choices.appearance == "dark"
    variant = "Dark" if dark else "Light"
    theme = q(f"WhiteSur-{variant}-alt")
    wallpaper = wallpaper_path(choices)
    from .wallpapers import fitted  # here: wallpapers imports profile indirectly

    uri = q("file://" + str(fitted(wallpaper)))
    scheme = q("prefer-dark" if dark else "prefer-light")
    return {
        "org.cinnamon.desktop.interface": {
            "gtk-theme": theme,
            "icon-theme": q("Macify"),
            "cursor-theme": q("WhiteSur-cursors"),
            "font-name": q("Inter 11"),
            "enable-animations": "true",
            "clock-show-date": "true",
            "clock-show-seconds": "false",
            "clock-use-24h": "false",  # "Wed Oct 21 4:05 PM", like macOS
        },
        # The shell itself (panels, menus, notifications): WhiteSur's Cinnamon theme.
        "org.cinnamon.theme": {"name": theme},
        "org.cinnamon.desktop.wm.preferences": {
            "button-layout": q("close,minimize,maximize:"),
            "titlebar-font": q("Inter SemiBold 11"),
            "theme": theme,
        },
        "org.cinnamon.desktop.background": {
            "picture-uri": uri,
            "picture-options": q("zoom"),
        },
        "org.cinnamon.desktop.screensaver": {"lock-enabled": "true"},
        "org.cinnamon.desktop.sound": {"event-sounds": "true"},
        # Dark or light for every toolkit: Cinnamon's portal, GTK 4/libadwaita and the GNOME keys.
        "org.x.apps.portal": {"color-scheme": scheme},
        "org.gnome.desktop.interface": {
            "gtk-theme": theme,
            "icon-theme": q("Macify"),
            "cursor-theme": q("WhiteSur-cursors"),
            "font-name": q("Inter 11"),
            "document-font-name": q("Inter 11"),
            "monospace-font-name": q("JetBrains Mono 11"),
            "color-scheme": scheme,
        },
        # Night light like Night Shift: on until it is turned off, not only from 20:00.
        "org.cinnamon.settings-daemon.plugins.color": {
            "night-light-schedule-mode": q("manual"),
            "night-light-schedule-from": "0.0",
            "night-light-schedule-to": "24.0",
        },
        # Like a Mac: a thin menu bar at the top and the apps in a dock at the bottom. Applet ids
        # are Mint's own, so each applet keeps its settings.
        "org.cinnamon": {
            "panels-enabled": "['1:0:top', '2:0:bottom']",
            # The dock's panel: the icons plus the dock's padding, its dot and the gap to the edge.
            "panels-height": f"['1:28', '2:{choices.dock_size + DOCK_FRAME}']",
            "panels-autohide": "['1:false', '2:intel']" if choices.dock_autohide else "['1:false', '2:false']",
            "enabled-applets": q_list(*MENU_BAR_AND_DOCK),
            # Minimizing into the Dock icon, like the macOS genie effect.
            "enabled-extensions": q_list("macify-magic-lamp@macify.dev") if choices.magic_lamp else "@as []",
        },
        # Update Manager's icon only when there are updates or an error, not all the time.
        "com.linuxmint.updates": {"hide-systray": "true"},
        # Cmd (Super) + ` switches between windows of the same app, like macOS.
        "org.cinnamon.desktop.keybindings.wm": {
            "switch-group": q_list("<Super>grave"),
            "switch-group-backward": q_list("<Shift><Super>grave"),
        },
    }
