"""Tema de iconos «Macify»: nunca deja iconos rotos y crea los que faltan.

- Hereda del tema estilo Mac instalado (WhiteSur),
  luego de Adwaita y hicolor: cualquier icono que falte cae en uno que existe.
- Para cada app sin icono estilo Mac genera uno nuevo: el icono original
  sobre un «squircle» con el tamaño y la forma de los iconos de macOS.
- Las apps snap apuntan a una imagen fija; para ellas se crea una copia del
  lanzador en ~/.local/share/applications que usa el icono nuevo.
"""

import configparser
import contextlib
import glob
import io
import json
import os
import re
import shlex
import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

from . import status_icons
from .i18n import _

HOME = Path.home()
THEME_NAME = "Macify"
THEME_DIR = HOME / ".local" / "share" / "icons" / THEME_NAME
ICON_SIZE = 512
OVERRIDES_DIR = HOME / ".local" / "share" / "applications"
OVERRIDE_MARK = "X-Macify-Override=true"
OWN_ICONS = {"dev.macify.Macify"}  # ya tienen forma de macOS
# Mint apps whose icon name is a generic one: WhiteSur draws it, but not as the Mac app. They
# get the icon of the app they stand for, as Macify shows it on GNOME.
MAC_EQUIVALENTS = {
    "cinnamon-settings.desktop": "org.gnome.Settings",  # System Settings' gear
    "cinnamon-screenshot.desktop": "org.gnome.Screenshot",
}
KIRO_ICON_PATHS = (
    Path("/usr/share/kiro/resources/app/resources/linux/code.png"),
    Path("/opt/kiro/resources/app/resources/linux/code.png"),
    HOME / ".local" / "share" / "kiro" / "resources/app/resources/linux/code.png",
)

ICON_ROOTS = [
    HOME / ".local" / "share" / "icons",
    HOME / ".icons",
    Path("/usr/share/icons"),
    HOME / ".local" / "share" / "flatpak" / "exports" / "share" / "icons",
    Path("/var/lib/flatpak/exports/share/icons"),
    Path("/usr/share/pixmaps"),
]
APP_DIRS = [
    OVERRIDES_DIR,
    Path("/var/lib/snapd/desktop/applications"),
    HOME / ".local" / "share" / "flatpak" / "exports" / "share" / "applications",
    Path("/var/lib/flatpak/exports/share/applications"),
    Path("/usr/local/share/applications"),
    Path("/usr/share/applications"),
]
MAC_THEMES = ["WhiteSur-dark", "WhiteSur"]


def base_theme() -> str:
    """El tema estilo Mac más completo que esté instalado."""
    for name in MAC_THEMES:
        if any((root / name / "index.theme").exists() for root in ICON_ROOTS):
            return name
    return "Adwaita"


def mac_theme_ready() -> bool:
    """El set estilo Mac está completo (no a medio instalar ni ausente)."""
    return base_theme() == MAC_THEMES[0] and len(_theme_stems(MAC_THEMES[0])) > 5000


def ensure_theme(dry_run: bool, log) -> None:
    """Crea el tema Macify con una cadena de herencia sin huecos."""
    inherits = [base_theme(), "Adwaita", "hicolor"]
    message = _("Icon theme {theme}: inherits from {parents}").format(theme=THEME_NAME, parents=", ".join(inherits))
    if dry_run:
        log(message)
        return
    (THEME_DIR / "apps" / str(ICON_SIZE)).mkdir(parents=True, exist_ok=True)
    changed = _write_if_changed(
        THEME_DIR / "index.theme",
        "[Icon Theme]\n"
        f"Name={THEME_NAME}\n"
        "Comment=macOS-style icons made by Macify\n"
        f"Inherits={','.join(inherits)}\n"
        f"Directories=apps/{ICON_SIZE},{status_icons.FOLDER}\n\n"
        f"[apps/{ICON_SIZE}]\n"
        f"Size={ICON_SIZE}\nMinSize=16\nMaxSize=1024\nType=Scalable\nContext=Applications\n\n"
        f"[{status_icons.FOLDER}]\n"
        "Size=16\nMinSize=8\nMaxSize=512\nType=Scalable\nContext=Status\n",
    )
    # Batería, Wi‑Fi y demás iconos de la barra superior, al estilo de macOS.
    changed |= status_icons.write(THEME_DIR)
    if changed:
        log(message)
    if changed and shutil.which("gtk-update-icon-cache"):
        subprocess.run(["gtk-update-icon-cache", "-f", "-t", str(THEME_DIR)], capture_output=True)


def _write_if_changed(path: Path, text: str) -> bool:
    """Escribe sólo si el contenido cambia (menos escrituras, menos avisos a GNOME)."""
    if path.exists() and path.read_text(errors="ignore") == text:
        return False
    path.write_text(text)
    return True


def _add_startup_wm_class(path: Path, wm_class: str) -> bool:
    """Añade la asociación de ventana sin cambiar el icono ni el comando del lanzador."""
    lines = path.read_text(errors="ignore").splitlines()
    in_entry = False
    entry_index = None
    for index, line in enumerate(lines):
        if line.startswith("["):
            in_entry = line.strip() == "[Desktop Entry]"
            if in_entry:
                entry_index = index
        elif in_entry and line.startswith("StartupWMClass="):
            return False
    if entry_index is None:
        return False
    lines.insert(entry_index + 1, f"StartupWMClass={wm_class}")
    return _write_if_changed(path, "\n".join(lines) + "\n")


# ----- búsqueda de iconos -----
#
# El vigilante corre como proceso nuevo cada vez, así que nada puede depender de
# recorrer todas las carpetas de iconos: los nombres de cada tema se guardan en
# disco (se releen sólo si el tema cambia) y el icono original de una app se busca
# primero en las rutas estándar, comprobando archivos concretos.

STEMS_CACHE = HOME / ".cache" / "macify" / "icon-stems.json"
HICOLOR_SIZES = ["scalable", "512x512", "256x256", "192x192", "128x128", "96x96", "64x64", "48x48"]
_STEMS: dict[str, set[str]] = {}


def _theme_dirs(theme: str) -> list[Path]:
    return [root / theme for root in ICON_ROOTS if (root / theme).is_dir()]


def _theme_key(theme: str) -> list:
    """Cambia cuando el tema se reinstala o cambian sus carpetas de primer nivel."""
    key = []
    for folder in _theme_dirs(theme):
        key.append([str(folder), folder.stat().st_mtime_ns])
        key += [[entry.path, entry.stat().st_mtime_ns] for entry in os.scandir(folder) if entry.is_dir()]
    return key


def _theme_stems(theme: str) -> set[str]:
    """Nombres de icono de un tema. Sigue enlaces: WhiteSur-dark enlaza sus carpetas a WhiteSur."""
    if theme in _STEMS:
        return _STEMS[theme]
    key = _theme_key(theme)
    try:
        cache = json.loads(STEMS_CACHE.read_text())
    except (OSError, ValueError):
        cache = {}
    if cache.get(theme, {}).get("key") == key:
        stems = set(cache[theme]["stems"])
    else:
        stems = set()
        for folder in _theme_dirs(theme):
            for _dirpath, _dirs, files in os.walk(folder, followlinks=True):
                stems.update(name.rsplit(".", 1)[0] for name in files if name.endswith((".svg", ".png")))
        cache[theme] = {"key": key, "stems": sorted(stems)}
        try:
            STEMS_CACHE.parent.mkdir(parents=True, exist_ok=True)
            STEMS_CACHE.write_text(json.dumps(cache))
        except OSError:
            pass
    _STEMS[theme] = stems
    return stems


def _score(path: Path) -> int:
    if "symbolic" in path.name:
        return -1
    if path.suffix == ".svg":
        return 10_000
    return max((int(part.split("x")[0]) for part in path.parts if part.split("x")[0].isdigit()), default=0)


def _find_source(icon: str) -> Path | None:
    """Mejor archivo original para un icono: rutas estándar primero, búsqueda completa al final."""
    for root in ICON_ROOTS:
        for size in HICOLOR_SIZES:
            for suffix in (".svg", ".png"):
                candidate = root / "hicolor" / size / "apps" / f"{icon}{suffix}"
                if candidate.is_file():
                    return candidate
    for suffix in (".svg", ".png"):
        candidate = Path("/usr/share/pixmaps") / f"{icon}{suffix}"
        if candidate.is_file():
            return candidate
    best, best_score = None, -1
    for root in ICON_ROOTS:
        if root.is_dir():
            for path in root.rglob(f"{icon}.*"):
                if path.suffix in (".svg", ".png") and THEME_NAME not in path.parts and _score(path) > best_score:
                    best, best_score = path, _score(path)
    return best


def _render(source: Path, size: int) -> Image.Image:
    if source.suffix == ".svg":
        import gi

        gi.require_version("GdkPixbuf", "2.0")
        from gi.repository import GdkPixbuf

        pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(str(source), size, size, True)
        _ok, data = pixbuf.save_to_bufferv("png", [], [])
        return Image.open(io.BytesIO(data)).convert("RGBA")
    image = Image.open(_largest_sibling(source)).convert("RGBA")
    image.thumbnail((size, size), Image.LANCZOS)
    return image


_SIZE_IN_NAME = re.compile(r"(?<!\d)(\d{2,4})(?!\d)")


def _largest_sibling(source: Path) -> Path:
    """La versión más grande del mismo dibujo en su carpeta.

    Los lanzadores snap suelen apuntar a una imagen pequeña («spotify-linux-128.png») teniendo
    al lado la de 512: con la pequeña el icono salía borroso o diminuto.
    """
    match = _SIZE_IN_NAME.search(source.stem)
    if not match:
        return source
    best, best_size = source, int(match.group(1))
    head, tail = source.stem[: match.start()], source.stem[match.end() :]
    try:
        siblings = list(source.parent.glob(f"{glob.escape(head)}*{glob.escape(tail)}{source.suffix}"))
    except OSError:
        return source
    for sibling in siblings:
        middle = sibling.stem[len(head) : len(sibling.stem) - len(tail)]
        if middle.isdigit() and int(middle) > best_size and sibling.is_file():
            best, best_size = sibling, int(middle)
    return best


def _fit(art: Image.Image, side: int) -> Image.Image:
    """El dibujo sin sus márgenes vacíos, ajustado a «side» (también hacia arriba si es pequeño)."""
    box = art.getchannel("A").getbbox()
    if box:
        art = art.crop(box)
    scale = side / max(art.size)
    return art.resize((max(1, round(art.width * scale)), max(1, round(art.height * scale))), Image.LANCZOS)


def _plate_box(image: Image.Image) -> tuple[int, int, int, int] | None:
    """Si el icono ya es una placa sólida (cuadrado con fondo propio), su recuadro."""
    alpha = image.getchannel("A").point(lambda a: 255 if a > 200 else 0)
    box = alpha.getbbox()
    if not box:
        return None
    w, h = image.size
    bw, bh = box[2] - box[0], box[3] - box[1]
    if bw < 0.7 * w or bh < 0.7 * h or abs(bw - bh) > 0.08 * max(bw, bh):
        return None
    filled = sum(1 for a in _pixels(alpha.crop(box)) if a) / (bw * bh)
    return box if filled > 0.82 else None


def _pixels(image: Image.Image):
    """Píxeles de la imagen (getdata desaparece en Pillow 14)."""
    return image.get_flattened_data() if hasattr(image, "get_flattened_data") else image.getdata()


def _is_light(image: Image.Image) -> bool:
    """True si el dibujo es casi blanco: entonces necesita un fondo oscuro."""
    small = image.resize((48, 48))
    pixels = [(r, g, b) for r, g, b, a in _pixels(small) if a > 128]
    if not pixels:
        return False
    luminance = sum(0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b in pixels) / (255 * len(pixels))
    return luminance > 0.72


def _background(canvas: int, dark: bool) -> Image.Image:
    gradient = Image.new("RGBA", (canvas, canvas))
    draw = ImageDraw.Draw(gradient)
    for y in range(canvas):
        t = y / canvas
        tone = int(78 - 40 * t) if dark else int(252 - 22 * t)
        draw.line([(0, y), (canvas, y)], fill=(tone, tone, min(255, tone + 6), 255))
    return gradient


def mac_icon(source: Path) -> Image.Image:
    """Icono estilo macOS: forma redondeada de macOS con el icono original encima."""
    canvas = ICON_SIZE
    body = int(canvas * 0.805)  # proporción de la rejilla de iconos de macOS
    margin = (canvas - body) // 2
    radius = int(body * 0.225)

    mask = Image.new("L", (canvas, canvas), 0)
    ImageDraw.Draw(mask).rounded_rectangle((margin, margin, margin + body, margin + body), radius, fill=255)

    shadow = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    shadow.paste((10, 10, 30, 255), (0, int(canvas * 0.02)), mask.point(lambda a: int(a * 0.35)))
    shadow = shadow.filter(ImageFilter.GaussianBlur(canvas * 0.02))
    result = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    result.alpha_composite(shadow)

    art = _render(source, ICON_SIZE)
    plate = _plate_box(art)
    if plate:
        # El icono ya trae su propio fondo: ocupa toda la forma de macOS.
        filled = art.crop(plate).resize((body, body), Image.LANCZOS)
        layer = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
        layer.paste(filled, (margin, margin))
        result.paste(layer, (0, 0), mask)
    else:
        result.paste(_background(canvas, dark=_is_light(art)), (0, 0), mask)
        art = _fit(art, int(body * 0.68))
        result.alpha_composite(art, ((canvas - art.width) // 2, (canvas - art.height) // 2))

    ImageDraw.Draw(result).rounded_rectangle(
        (margin, margin, margin + body, margin + body), radius, outline=(255, 255, 255, 90), width=max(2, canvas // 256)
    )
    return result


# ----- lanzadores -----


def _read_entry(path: Path) -> configparser.SectionProxy | None:
    parser = configparser.ConfigParser(interpolation=None, strict=False)
    parser.optionxform = str
    try:
        parser.read(path, encoding="utf-8")
    except (configparser.Error, UnicodeDecodeError):
        return None
    if "Desktop Entry" not in parser:
        return None
    entry = parser["Desktop Entry"]
    if entry.get("NoDisplay") == "true" or entry.get("Hidden") == "true" or entry.get("Type") != "Application":
        return None
    return entry


def app_entries() -> dict[str, Path]:
    """Lanzadores visibles: el primero de cada id gana (el del usuario primero)."""
    found: dict[str, Path] = {}
    for folder in APP_DIRS:
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.desktop")):
            if path.name in found:
                continue
            if folder == OVERRIDES_DIR and OVERRIDE_MARK in path.read_text(errors="ignore"):
                continue  # nuestra copia: se mira el original
            found[path.name] = path
    return found


def _override_text(source: Path, icon_name: str | None, wm_class: str | None = None) -> str:
    """Macify's copy of a launcher: optionally a new icon and the window class its windows use."""
    lines = source.read_text(errors="ignore").splitlines()
    out, in_entry, replaced = [], False, False
    for line in lines:
        if line.startswith("["):
            in_entry = line.strip() == "[Desktop Entry]"
            out.append(line)
            if in_entry:
                out.append(OVERRIDE_MARK)
                if wm_class:
                    out.append(f"StartupWMClass={wm_class}")
            continue
        if in_entry and wm_class and line.startswith("StartupWMClass="):
            continue
        if in_entry and icon_name and not replaced and line.startswith("Icon="):
            out.append(f"Icon={icon_name}")
            replaced = True
            continue
        out.append(line)
    return "\n".join(out) + "\n"


# ----- windows that GNOME cannot link to their launcher -----
#
# GNOME shows an app's icon in the dock only when the window's class (the Wayland app_id or
# the X11 WM_CLASS) matches the launcher's StartupWMClass or file name, exactly. Many apps
# ship a launcher that does not match (Kilo: StartupWMClass=Kilo, window class "kilo"), so
# the dock shows a generic icon. The menu bar extension reports such windows; Macify finds
# their launcher and writes a copy with the right StartupWMClass.

WINDOW_CLASSES_FILE = HOME / ".config" / "macify" / "window-classes.json"
# Programs that run many different apps: their path says nothing about which app it is.
GENERIC_PROGRAMS = re.compile(
    r"^(python[\d.]*|perl|ruby|node|nodejs|java|bash|sh|dash|env|electron[\d.]*|wine.*|bwrap|"
    r"flatpak.*|snap|appimage.*|gjs|mono|dotnet|qemu.*)$"
)


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.casefold())


def _exec_program(entry) -> str | None:
    """The real file a launcher starts (symlinks resolved), or None for env/wrappers."""
    try:
        words = shlex.split(entry.get("Exec", ""))
    except ValueError:
        return None
    while words and (words[0] == "env" or "=" in words[0].split("/")[-1]):
        words.pop(0)
    if not words:
        return None
    program = shutil.which(words[0]) if "/" not in words[0] else words[0]
    return os.path.realpath(program) if program and os.path.exists(program) else None


def find_launcher(wm_class: str, program: str | None, entries: dict[str, Path] | None = None) -> str | None:
    """The launcher a window with this class (run by this program) belongs to, if it is certain."""
    entries = app_entries() if entries is None else entries
    wanted = _norm(wm_class)
    if not wanted:
        return None
    program = os.path.realpath(program) if program else None
    if program and GENERIC_PROGRAMS.match(Path(program).name):
        program = None
    by_class, by_name, by_program = set(), set(), set()
    for desktop_id, path in entries.items():
        entry = _read_entry(path)
        if entry is None:
            continue
        if _norm(entry.get("StartupWMClass", "")) == wanted:
            by_class.add(desktop_id)
        if wanted in {_norm(desktop_id.removesuffix(".desktop")), _norm(entry.get("Name", ""))}:
            by_name.add(desktop_id)
        if program and _exec_program(entry) == program:
            by_program.add(desktop_id)
    # Same program and same name agree: certain. Otherwise one clue alone must be unique.
    for found in (by_program & (by_class | by_name), by_class, by_program, by_name):
        if len(found) == 1:
            return next(iter(found))
    return None


def load_window_classes() -> dict[str, str]:
    try:
        data = json.loads(WINDOW_CLASSES_FILE.read_text())
    except (OSError, ValueError):
        return {}
    return (
        {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(data, dict) else {}
    )


def _set_startup_wm_class(path: Path, wm_class: str) -> bool:
    """Set StartupWMClass in a launcher that belongs to the user, changing nothing else."""
    lines = path.read_text(errors="ignore").splitlines()
    out, in_entry, done = [], False, False
    for line in lines:
        if line.startswith("["):
            in_entry = line.strip() == "[Desktop Entry]"
            out.append(line)
            if in_entry and not done:
                out.append(f"StartupWMClass={wm_class}")
                done = True
            continue
        if in_entry and line.startswith("StartupWMClass="):
            continue
        out.append(line)
    return done and _write_if_changed(path, "\n".join(out) + "\n")


def link_window(wm_class: str, pid: int | None, log) -> bool:
    """Make the dock show the right icon for a window GNOME could not link to any app."""
    if not re.fullmatch(r"[\w .+@-]{1,128}", wm_class):
        return False
    program = None
    if pid:
        with contextlib.suppress(OSError):
            program = os.readlink(f"/proc/{pid}/exe")
    entries = app_entries()
    desktop_id = find_launcher(wm_class, program, entries)
    if desktop_id is None:
        return False
    entry = _read_entry(entries[desktop_id])
    if entry is not None and entry.get("StartupWMClass") == wm_class:
        return False  # already right: GNOME links it by itself
    classes = load_window_classes()
    if classes.get(desktop_id) != wm_class:
        classes[desktop_id] = wm_class
        WINDOW_CLASSES_FILE.parent.mkdir(parents=True, exist_ok=True)
        WINDOW_CLASSES_FILE.write_text(json.dumps(classes, indent=2, sort_keys=True) + "\n")
    source = entries[desktop_id]
    OVERRIDES_DIR.mkdir(parents=True, exist_ok=True)
    target = OVERRIDES_DIR / desktop_id
    if source.parent == OVERRIDES_DIR:
        changed = _set_startup_wm_class(source, wm_class)
    else:
        icon = None
        if target.exists() and OVERRIDE_MARK in target.read_text(errors="ignore"):
            icon = _read_entry(target).get("Icon") if _read_entry(target) is not None else None
        changed = _write_if_changed(target, _override_text(source, icon, wm_class))
    if changed:
        log(
            _("{app}: its windows now show the app icon in the dock").format(
                app=entry.get("Name", desktop_id) if entry is not None else desktop_id
            )
        )
    return changed


STYLE_VERSION = "2"  # cambia cuando cambia el dibujo: los iconos ya creados se rehacen


def _refresh_style(folder: Path) -> None:
    """Borra los iconos hechos con un dibujo anterior, para que se creen de nuevo."""
    stamp = folder / ".style"
    if not folder.is_dir() or (stamp.exists() and stamp.read_text().strip() == STYLE_VERSION):
        return
    for png in folder.glob("*.png"):
        png.unlink()
    stamp.write_text(STYLE_VERSION)


def _draw(source: Path, target: Path) -> bool:
    """Dibuja el icono sólo si falta o si el original cambió después."""
    if target.exists() and target.stat().st_mtime >= source.stat().st_mtime:
        return False
    mac_icon(source).save(target)
    return True


def _known_app_icon(desktop_id: str, entry) -> tuple[str, Path | None] | None:
    """Resolve well-known apps to their own artwork instead of ambiguous theme aliases."""
    app_id = desktop_id.removesuffix(".desktop").casefold()
    app_name = entry.get("Name", "").casefold()
    icon = entry.get("Icon", "")
    if app_name == "kiro" or app_id.startswith("kiro"):
        source = next((path for path in KIRO_ICON_PATHS if path.is_file()), None)
        return "kiro", source or _find_source("kiro")
    if app_name in {"visual studio code", "vs code"} or app_id in {"code_code", "code", "visual-studio-code"}:
        source = Path(icon) if icon.startswith("/") and Path(icon).is_file() else _find_source("visual-studio-code")
        return "visual-studio-code", source
    if "github desktop" in app_name or app_id in {
        "github-desktop",
        "githubdesktop",
        "io.github.shiftey.desktop",
    }:
        source = Path(icon) if icon.startswith("/") and Path(icon).is_file() else _find_source("github-desktop")
        return "github-desktop", source
    return None


def generate(dry_run: bool, log) -> int:
    """Crea iconos estilo Mac para las apps que no tienen uno. Devuelve cuántas apps lo usan.

    Es incremental: no rehace lo que ya está al día y borra sólo lo que sobra.
    """
    mac = _theme_stems(base_theme()) if base_theme() != "Adwaita" else set()
    folder = THEME_DIR / "apps" / str(ICON_SIZE)
    if not dry_run:
        _refresh_style(folder)
    icons_wanted: set[str] = set()
    overrides_wanted: set[str] = set()
    handled = 0
    changed = False
    entries = app_entries()
    classes = load_window_classes()
    for desktop_id, path in entries.items():
        entry = _read_entry(path)
        if entry is None or not entry.get("Icon") or entry["Icon"] in OWN_ICONS:
            continue
        icon = entry["Icon"]
        stem = desktop_id.removesuffix(".desktop")
        app = entry.get("Name", stem)
        equivalent = MAC_EQUIVALENTS.get(desktop_id)
        if equivalent in mac and icon != equivalent:
            if path.parent != OVERRIDES_DIR:
                overrides_wanted.add(desktop_id)
                if not dry_run:
                    OVERRIDES_DIR.mkdir(parents=True, exist_ok=True)
                    changed |= _write_if_changed(
                        OVERRIDES_DIR / desktop_id, _override_text(path, equivalent, classes.get(desktop_id))
                    )
            continue
        known_icon = _known_app_icon(desktop_id, entry)
        if known_icon is not None or icon.startswith("/"):
            if path.parent == OVERRIDES_DIR:
                if app.casefold() == "github copilot" and not entry.get("StartupWMClass"):
                    if dry_run:
                        log(_("GitHub Copilot: link its window to the correct app icon"))
                    elif _add_startup_wm_class(path, "github"):
                        log(_("GitHub Copilot: link its window to the correct app icon"))
                        changed = True
                continue  # no reemplazar un lanzador que pertenece al usuario
            source = known_icon[1] if known_icon is not None else (Path(icon) if Path(icon).is_file() else None)
            if source is None:
                if known_icon is not None:
                    log(_("{app}: original app icon not found; left unchanged").format(app=app))
                continue
            name = f"macify-{stem}"
            handled += 1
            icons_wanted.add(name)
            overrides_wanted.add(desktop_id)
            touched = dry_run or _draw(source, folder / f"{name}.png")
            if not dry_run:
                OVERRIDES_DIR.mkdir(parents=True, exist_ok=True)
                touched |= _write_if_changed(
                    OVERRIDES_DIR / desktop_id, _override_text(path, name, classes.get(desktop_id))
                )
            if touched:
                log(_("{app}: original app icon preserved in Macify style → {name}").format(app=app, name=name))
            changed |= touched and not dry_run
            continue
        if icon not in mac:
            source = _find_source(icon)
            if source is None:
                continue
            handled += 1
            icons_wanted.add(icon)
            drawn = not dry_run and _draw(source, folder / f"{icon}.png")
            if dry_run or drawn:
                log(_("{app}: no macOS-style icon → created").format(app=app))
            changed |= drawn
    # Apps whose windows the dock could not link (see link_window): keep their copy.
    for desktop_id, wm_class in classes.items():
        path = entries.get(desktop_id)
        if desktop_id in overrides_wanted or path is None or path.parent == OVERRIDES_DIR:
            continue
        overrides_wanted.add(desktop_id)
        if not dry_run:
            OVERRIDES_DIR.mkdir(parents=True, exist_ok=True)
            changed |= _write_if_changed(OVERRIDES_DIR / desktop_id, _override_text(path, None, wm_class))
    if not dry_run:
        changed |= _prune(folder, icons_wanted, overrides_wanted, log)
        if changed and shutil.which("gtk-update-icon-cache"):
            subprocess.run(["gtk-update-icon-cache", "-f", "-t", str(THEME_DIR)], capture_output=True)
    return handled


def _prune(folder: Path, icons_wanted: set[str], overrides_wanted: set[str], log) -> bool:
    """Borra iconos generados y lanzadores de Macify que ya no hacen falta."""
    removed = False
    if folder.is_dir():
        for png in folder.glob("*.png"):
            if png.stem not in icons_wanted:
                png.unlink()
                removed = True
    if OVERRIDES_DIR.is_dir():
        for launcher in OVERRIDES_DIR.glob("*.desktop"):
            if launcher.name not in overrides_wanted and OVERRIDE_MARK in launcher.read_text(errors="ignore"):
                log(_("Remove launcher {path}").format(path=launcher))
                launcher.unlink()
                removed = True
    return removed


def remove(dry_run: bool, log) -> None:
    """Borra el tema Macify y sólo las copias de lanzadores que marcó Macify."""
    if THEME_DIR.exists():
        log(_("Remove {path}").format(path=THEME_DIR))
        if not dry_run:
            shutil.rmtree(THEME_DIR)
    if OVERRIDES_DIR.is_dir():
        for path in OVERRIDES_DIR.glob("*.desktop"):
            if OVERRIDE_MARK in path.read_text(errors="ignore"):
                log(_("Remove launcher {path}").format(path=path))
                if not dry_run:
                    path.unlink()


# ----- auditoría -----


def _theme_chain(name: str, seen: set[str] | None = None) -> list[str]:
    """El tema y todos los que hereda, en orden, como los resuelve GTK."""
    seen = seen if seen is not None else set()
    if name in seen:
        return []
    seen.add(name)
    chain = [name]
    for root in ICON_ROOTS:
        index = root / name / "index.theme"
        if index.exists():
            for line in index.read_text(errors="ignore").splitlines():
                if line.startswith("Inherits="):
                    for parent in line.split("=", 1)[1].split(","):
                        chain += _theme_chain(parent.strip(), seen)
            break
    if "hicolor" not in chain:
        chain.append("hicolor")
    return chain


def audit(theme: str = THEME_NAME) -> dict[str, list[str]]:
    """Comprueba que cada icono que usan las apps se encuentre en la cadena del tema.

    Devuelve {"missing_apps": [...], "chain": [...]} para mostrarlo al usuario.
    """
    chain = _theme_chain(theme)
    available: set[str] = set()
    for name in chain:
        available |= _theme_stems(name)
    available |= {p.stem for p in Path("/usr/share/pixmaps").glob("*")}
    missing = []
    for desktop_id, path in app_entries().items():
        entry = _read_entry(path)
        if entry is None or not entry.get("Icon"):
            continue
        icon = entry["Icon"]
        if icon.startswith("/"):
            if not Path(icon).exists():
                missing.append(f"{entry.get('Name', desktop_id)} ({icon})")
        elif icon not in available:
            missing.append(f"{entry.get('Name', desktop_id)} ({icon})")
    return {"missing_apps": missing, "chain": chain}
