// Macify Menu Bar for Cinnamon: the macOS menu bar.
//
// The system menu (the logo), then the active app's name in bold and its menus — File, Edit,
// View, Go (only in Files), Window and Help — in the order and with the rules of Apple's Human
// Interface Guidelines:
// - The same entries always; the ones that do not apply are greyed out, never hidden.
// - Shortcuts shown with the macOS symbols, an icon for each group.
// - With Alt held (macOS's Option): "Minimize All" and "Close All".
// They work with any app (apt, snap, Flatpak, AppImage): editing entries send the usual shortcut
// for that kind of app, window entries act on the window. Each menu is built when it opens.

const Applet = imports.ui.applet;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Meta = imports.gi.Meta;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Util = imports.misc.util;

const FILES_APP = 'nemo.desktop';
const WEBSITE = 'https://github.com/UbuntuTools/macify-for-linux-mint';
const LOGO = 'linuxmint-logo-badge-symbolic';
const TERMINALS = new Set([
    'org.x.velocitty.desktop', 'org.gnome.Terminal.desktop', 'org.gnome.Ptyxis.desktop',
    'com.mitchellh.ghostty.desktop', 'kitty.desktop', 'Alacritty.desktop', 'org.wezfurlong.wezterm.desktop',
    'terminator.desktop', 'com.gexperts.Tilix.desktop', 'xfce4-terminal.desktop', 'xterm.desktop',
]);
const SEND_DELAY_MS = 120;      // the menu closes and the window gets the keyboard back first

// The shortcut for each command, by kind of app. null: that kind of app has no such command.
// Terminals use Shift for copy and paste (Ctrl+C stops the running program).
const SHORTCUTS = {
    settings: {app: '<Ctrl>comma'},
    newTab: {app: '<Ctrl>t', terminal: '<Ctrl><Shift>t'},
    newFolder: {app: null, files: '<Ctrl><Shift>n'},
    open: {app: '<Ctrl>o', terminal: null, files: null},
    closeTab: {app: '<Ctrl>w', terminal: '<Ctrl><Shift>w'},
    save: {app: '<Ctrl>s', terminal: null, files: null},
    saveAs: {app: '<Ctrl><Shift>s', terminal: null, files: null},
    print: {app: '<Ctrl>p', terminal: null, files: null},
    undo: {app: '<Ctrl>z', terminal: null},
    redo: {app: '<Ctrl><Shift>z', terminal: null},
    cut: {app: '<Ctrl>x', terminal: null},
    copy: {app: '<Ctrl>c', terminal: '<Ctrl><Shift>c'},
    paste: {app: '<Ctrl>v', terminal: '<Ctrl><Shift>v'},
    delete: {app: 'Delete', terminal: null},
    selectAll: {app: '<Ctrl>a', terminal: '<Ctrl><Shift>a'},
    find: {app: '<Ctrl>f', terminal: '<Ctrl><Shift>f'},
    findNext: {app: '<Ctrl>g', terminal: '<Ctrl><Shift>g'},
    findPrevious: {app: '<Ctrl><Shift>g', terminal: '<Ctrl><Shift>h'},
    emoji: {app: '<Ctrl>period', terminal: null},
    zoomIn: {app: '<Ctrl>plus'},
    zoomOut: {app: '<Ctrl>minus'},
    actualSize: {app: '<Ctrl>0'},
    reload: {app: '<Ctrl>r', terminal: null},
    back: {app: null, files: '<Alt>Left'},
    forward: {app: null, files: '<Alt>Right'},
    up: {app: null, files: '<Alt>Up'},
    tileLeft: {app: '<Super>Left'},
    tileRight: {app: '<Super>Right'},
    help: {app: 'F1'},
    keyboardShortcuts: {app: '<Ctrl>question'},
};

// ---------- keyboard shortcuts ----------

const GLYPHS = {Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘'};
const GLYPH_ORDER = ['Ctrl', 'Alt', 'Shift', 'Super'];      // macOS order: ⌃⌥⇧⌘
const KEY_GLYPHS = {
    plus: '+', minus: '−', comma: ',', period: '.', question: '?', Left: '←', Right: '→', Up: '↑',
    Down: '↓', Delete: '⌦', BackSpace: '⌫', Return: '↩', Escape: '⎋', Tab: '⇥',
};
const XDOTOOL_KEYS = {Ctrl: 'ctrl', Alt: 'alt', Shift: 'shift', Super: 'super'};

function parse(accel) {
    const modifiers = [];
    const key = accel.replace(/<(\w+)>/g, (_m, name) => {
        modifiers.push(name);
        return '';
    });
    return {modifiers, key};
}

// '<Ctrl><Shift>z' → '⌃⇧Z'
function glyphs(accel) {
    const {modifiers, key} = parse(accel);
    const ordered = GLYPH_ORDER.filter(m => modifiers.includes(m)).map(m => GLYPHS[m]).join('');
    return ordered + (KEY_GLYPHS[key] ?? (key.length === 1 ? key.toUpperCase() : key));
}

// Gives the window its focus back and sends it the shortcut once the menu has closed (X11).
function sendShortcut(win, accel) {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEND_DELAY_MS, () => {
        if (win && !win.has_focus())
            win.activate(global.get_current_time());
        const {modifiers, key} = parse(accel);
        Util.spawn(['xdotool', 'key', '--clearmodifiers', [...modifiers.map(m => XDOTOOL_KEYS[m]), key].join('+')]);
        return GLib.SOURCE_REMOVE;
    });
}

// Is Alt (macOS's Option) held down?
function optionPressed() {
    const [, , mods] = global.get_pointer();
    return Boolean(mods & Clutter.ModifierType.MOD1_MASK);
}

function accelFor(action, kind) {
    const table = SHORTCUTS[action];
    return kind in table ? table[kind] : table.app;
}

// ---------- what the commands act on ----------

// The active app and window. With no active window, Files (like the Finder on a Mac).
function currentTarget() {
    const focused = Cinnamon.WindowTracker.get_default().focus_app;
    const app = focused ?? Cinnamon.AppSystem.get_default().lookup_app(FILES_APP);
    const id = app?.get_id() ?? '';
    const kind = TERMINALS.has(id) ? 'terminal' : id === FILES_APP ? 'files' : 'app';
    return {
        app,
        win: focused ? global.display.focus_window : null,
        name: app?.get_name() ?? 'Files',
        kind,
        option: optionPressed(),
    };
}

function openUri(uri) {
    try {
        Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context());
    } catch (e) {
        global.logWarning(`Macify: ${uri}: ${e.message}`);
    }
}

function folderUri(directory) {
    const path = directory === null ? GLib.get_home_dir() : GLib.get_user_special_dir(directory);
    return path ? Gio.File.new_for_path(path).get_uri() : null;
}

function nextMonitor(win) {
    const count = global.display.get_n_monitors();
    return win && count > 1 ? (win.get_monitor() + 1) % count : -1;
}

function appWindows(t) {
    return t.app?.get_windows() ?? [];
}

const now = () => global.get_current_time();

// ---------- menu entries ----------

function shortcut(t, label, icon, action) {
    const accel = accelFor(action, t.kind);
    return {label, icon, accel, enabled: Boolean(t.win && accel), run: () => sendShortcut(t.win, accel)};
}

function command(label, icon, run, enabled = true, accel = null) {
    return {label, icon, accel, enabled: Boolean(enabled), run};
}

const SEPARATOR = null;

// The logo menu, like the Apple menu.
function systemMenu() {
    const user = GLib.get_real_name() || GLib.get_user_name();
    return [
        command('About This Computer', 'computer-symbolic', () => Util.spawn(['cinnamon-settings', 'info'])),
        SEPARATOR,
        command('System Settings…', 'preferences-system-symbolic', () => Util.spawn(['cinnamon-settings'])),
        command('Software Manager…', 'system-software-install-symbolic', () => Util.spawn(['mintinstall'])),
        SEPARATOR,
        command('Force Quit…', 'process-stop-symbolic', () => Util.spawn(['xkill']), true, '<Ctrl><Alt>Escape'),
        SEPARATOR,
        command('Sleep', 'weather-clear-night-symbolic', () => Util.spawn(['systemctl', 'suspend'])),
        command('Restart…', 'system-reboot-symbolic', () => Util.spawn(['cinnamon-session-quit', '--reboot'])),
        command('Shut Down…', 'system-shutdown-symbolic', () => Util.spawn(['cinnamon-session-quit', '--power-off'])),
        SEPARATOR,
        command('Lock Screen', 'system-lock-screen-symbolic',
            () => Util.spawn(['cinnamon-screensaver-command', '--lock']), true, '<Ctrl><Super>q'),
        command(`Log Out ${user}…`, 'system-log-out-symbolic',
            () => Util.spawn(['cinnamon-session-quit', '--logout']), true, '<Shift><Super>q'),
    ];
}

function appMenu(t) {
    const tracker = Cinnamon.WindowTracker.get_default();
    const others = () => global.display.list_windows(0)
        .filter(w => !w.minimized && w.can_minimize() && tracker.get_window_app(w) !== t.app);
    return [
        command(`About ${t.name}`, 'help-about-symbolic',
            () => openUri(`appstream://${t.app.get_id().replace(/\.desktop$/, '')}`), t.app),
        SEPARATOR,
        shortcut(t, 'Settings…', 'preferences-system-symbolic', 'settings'),
        SEPARATOR,
        command(`Hide ${t.name}`, 'view-conceal-symbolic',
            () => appWindows(t).forEach(w => w.can_minimize() && w.minimize()), t.win),
        command('Hide Others', 'view-conceal-symbolic', () => others().forEach(w => w.minimize()), others().length),
        command('Show All', 'view-reveal-symbolic',
            () => global.display.list_windows(0).forEach(w => w.minimized && w.unminimize())),
        SEPARATOR,
        command(`Quit ${t.name}`, 'application-exit-symbolic',
            () => appWindows(t).forEach(w => w.delete(now())), appWindows(t).length, '<Ctrl>q'),
    ];
}

function fileMenu(t) {
    const newWindowAccel = t.kind === 'terminal' ? '<Ctrl><Shift>n' : '<Ctrl>n';
    const newWindow = command('New Window', 'window-new-symbolic', () => {
        if (t.app.can_open_new_window())
            t.app.open_new_window(-1);
        else
            sendShortcut(t.win, newWindowAccel);
    }, t.app, newWindowAccel);
    const close = t.option
        ? command('Close All', 'window-close-symbolic',
            () => appWindows(t).forEach(w => w.can_close() && w.delete(now())), appWindows(t).length)
        : command('Close Window', 'window-close-symbolic', () => t.win.delete(now()), t.win?.can_close());
    return [
        newWindow,
        t.kind === 'files'
            ? shortcut(t, 'New Folder', 'folder-new-symbolic', 'newFolder')
            : shortcut(t, 'New Tab', 'tab-new-symbolic', 'newTab'),
        shortcut(t, 'Open…', 'document-open-symbolic', 'open'),
        SEPARATOR,
        shortcut(t, 'Close Tab', 'window-close-symbolic', 'closeTab'),
        close,
        SEPARATOR,
        shortcut(t, 'Save', 'document-save-symbolic', 'save'),
        shortcut(t, 'Save As…', 'document-save-as-symbolic', 'saveAs'),
        SEPARATOR,
        shortcut(t, 'Print…', 'document-print-symbolic', 'print'),
    ];
}

function editMenu(t) {
    return [
        shortcut(t, 'Undo', 'edit-undo-symbolic', 'undo'),
        shortcut(t, 'Redo', 'edit-redo-symbolic', 'redo'),
        SEPARATOR,
        shortcut(t, 'Cut', 'edit-cut-symbolic', 'cut'),
        shortcut(t, 'Copy', 'edit-copy-symbolic', 'copy'),
        shortcut(t, 'Paste', 'edit-paste-symbolic', 'paste'),
        shortcut(t, 'Delete', 'edit-delete-symbolic', 'delete'),
        shortcut(t, 'Select All', 'edit-select-all-symbolic', 'selectAll'),
        SEPARATOR,
        shortcut(t, 'Find…', 'edit-find-symbolic', 'find'),
        shortcut(t, 'Find Next', 'go-down-symbolic', 'findNext'),
        shortcut(t, 'Find Previous', 'go-up-symbolic', 'findPrevious'),
        SEPARATOR,
        shortcut(t, 'Emoji & Symbols', 'face-smile-symbolic', 'emoji'),
    ];
}

function viewMenu(t) {
    const fullscreen = t.win?.is_fullscreen();
    return [
        shortcut(t, 'Zoom In', 'zoom-in-symbolic', 'zoomIn'),
        shortcut(t, 'Zoom Out', 'zoom-out-symbolic', 'zoomOut'),
        shortcut(t, 'Actual Size', 'zoom-original-symbolic', 'actualSize'),
        shortcut(t, 'Reload', 'view-refresh-symbolic', 'reload'),
        SEPARATOR,
        command(fullscreen ? 'Exit Full Screen' : 'Enter Full Screen',
            fullscreen ? 'view-restore-symbolic' : 'view-fullscreen-symbolic',
            () => (fullscreen ? t.win.unmake_fullscreen() : t.win.make_fullscreen()), t.win, 'F11'),
    ];
}

function goMenu(t) {
    const places = [
        ['Home', 'user-home-symbolic', null],
        ['Desktop', 'user-desktop-symbolic', GLib.UserDirectory.DIRECTORY_DESKTOP],
        ['Documents', 'folder-documents-symbolic', GLib.UserDirectory.DIRECTORY_DOCUMENTS],
        ['Downloads', 'folder-download-symbolic', GLib.UserDirectory.DIRECTORY_DOWNLOAD],
        ['Pictures', 'folder-pictures-symbolic', GLib.UserDirectory.DIRECTORY_PICTURES],
        ['Music', 'folder-music-symbolic', GLib.UserDirectory.DIRECTORY_MUSIC],
        ['Videos', 'folder-videos-symbolic', GLib.UserDirectory.DIRECTORY_VIDEOS],
    ];
    return [
        shortcut(t, 'Back', 'go-previous-symbolic', 'back'),
        shortcut(t, 'Forward', 'go-next-symbolic', 'forward'),
        shortcut(t, 'Enclosing Folder', 'go-up-symbolic', 'up'),
        SEPARATOR,
        ...places.map(([label, icon, dir]) => command(label, icon, () => openUri(folderUri(dir)), folderUri(dir))),
        SEPARATOR,
        command('Computer', 'computer-symbolic', () => openUri('computer:///')),
        command('Trash', 'user-trash-symbolic', () => openUri('trash:///')),
    ];
}

function windowMenu(t) {
    const target = nextMonitor(t.win);
    const minimize = t.option
        ? command('Minimize All', 'window-minimize-symbolic',
            () => appWindows(t).forEach(w => w.can_minimize() && w.minimize()), appWindows(t).length)
        : command('Minimize', 'window-minimize-symbolic', () => t.win.minimize(), t.win?.can_minimize());
    const entries = [
        minimize,
        command('Zoom', 'window-maximize-symbolic', () => {
            if (t.win.get_maximized())
                t.win.unmaximize(Meta.MaximizeFlags.BOTH);
            else
                t.win.maximize(Meta.MaximizeFlags.BOTH);
        }, t.win?.can_maximize()),
        SEPARATOR,
        shortcut(t, 'Tile Window to Left of Screen', 'view-dual-symbolic', 'tileLeft'),
        shortcut(t, 'Tile Window to Right of Screen', 'view-dual-symbolic', 'tileRight'),
        command(`Move to Display ${Math.max(target, 0) + 1}`, 'video-display-symbolic',
            () => t.win.move_to_monitor(target), target >= 0),
        SEPARATOR,
        command('Bring All to Front', 'view-restore-symbolic',
            () => appWindows(t).slice().reverse().forEach(w => w.activate(now())), appWindows(t).length),
    ];
    // The app's open windows, in alphabetical order.
    const windows = appWindows(t)
        .map(w => ({w, title: w.get_title() || t.name}))
        .sort((a, b) => a.title.localeCompare(b.title));
    if (windows.length)
        entries.push(SEPARATOR);
    for (const {w, title} of windows)
        entries.push({...command(title, null, () => w.activate(now())), checked: w === t.win});
    return entries;
}

function helpMenu(t) {
    return [
        shortcut(t, `${t.name} Help`, 'help-browser-symbolic', 'help'),
        shortcut(t, 'Keyboard Shortcuts', 'input-keyboard-symbolic', 'keyboardShortcuts'),
        SEPARATOR,
        command('Macify Website', 'web-browser-symbolic', () => openUri(WEBSITE)),
    ];
}

// ---------- the bar ----------

function menuItem(entry) {
    const item = entry.icon
        ? new PopupMenu.PopupIconMenuItem(entry.label, entry.icon, St.IconType.SYMBOLIC)
        : new PopupMenu.PopupMenuItem(entry.label);
    if (entry.accel)
        item.addActor(new St.Label({text: glyphs(entry.accel), style_class: 'macify-menu-shortcut'}), {align: St.Align.END});
    if (entry.checked)
        item.setShowDot(true);
    item.setSensitive(entry.enabled);
    item.connect('activate', () => entry.run());
    return item;
}

// One title in the bar ("File", the app's name, the logo) and the menu it opens.
class BarMenu {
    constructor(applet, orientation, build, {title = '', bold = false, icon = null} = {}) {
        this._build = build;
        this.button = new St.Button({style_class: 'macify-menu-button', reactive: true, can_focus: true, track_hover: true});
        if (icon) {
            this.button.set_child(new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, style_class: 'macify-logo'}));
        } else {
            this._label = new St.Label({text: title, style_class: bold ? 'macify-app-title' : 'macify-menu-title',
                y_align: Clutter.ActorAlign.CENTER});
            this.button.set_child(this._label);
        }
        this.menu = new PopupMenu.PopupMenu(this.button, orientation);
        this.menu.actor.add_style_class_name('macify-app-menu');
        Main.uiGroup.add_actor(this.menu.actor);
        this.menu.actor.hide();
        applet.menuManager.addMenu(this.menu);
        // Filled each time it opens — by a click or by sliding over from the next title, as on
        // a Mac — so it always shows the active app and the current state (full screen, Alt…).
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._refill();
            this.button.change_style_pseudo_class('checked', open);
        });
        this.button.connect('clicked', () => this.menu.toggle());
        applet.actor.add_actor(this.button);
    }

    setTitle(text) {
        if (this._label)
            this._label.text = text;
    }

    _refill() {
        this.menu.removeAll();
        for (const entry of this._build(currentTarget()))
            this.menu.addMenuItem(entry === SEPARATOR ? new PopupMenu.PopupSeparatorMenuItem() : menuItem(entry));
    }

    destroy() {
        this.menu.destroy();
        this.button.destroy();
    }
}

class MacifyMenuBar extends Applet.Applet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);
        this.actor.add_style_class_name('macify-menubar');
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        const side = orientation;
        this._logo = new BarMenu(this, side, systemMenu, {icon: LOGO});
        this._app = new BarMenu(this, side, appMenu, {bold: true});
        this._go = null;
        this._menus = [
            this._logo, this._app,
            new BarMenu(this, side, fileMenu, {title: 'File'}),
            new BarMenu(this, side, editMenu, {title: 'Edit'}),
            new BarMenu(this, side, viewMenu, {title: 'View'}),
            (this._go = new BarMenu(this, side, goMenu, {title: 'Go'})),
            new BarMenu(this, side, windowMenu, {title: 'Window'}),
            new BarMenu(this, side, helpMenu, {title: 'Help'}),
        ];
        this._focusId = Cinnamon.WindowTracker.get_default().connect('notify::focus-app', () => this._update());
        this._update();
    }

    _update() {
        const t = currentTarget();
        this._app.setTitle(t.name);
        this._go.button.visible = t.kind === 'files';       // "Go" is the Files menu
    }

    on_applet_removed_from_panel() {
        Cinnamon.WindowTracker.get_default().disconnect(this._focusId);
        this._menus.forEach(menu => menu.destroy());
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MacifyMenuBar(orientation, panelHeight, instanceId);
}
