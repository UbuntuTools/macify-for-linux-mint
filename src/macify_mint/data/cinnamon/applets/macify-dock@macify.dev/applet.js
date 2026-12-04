// Macify Dock for Cinnamon: the macOS Dock in Mint's bottom panel.
//
// - Launchpad (Mint's app menu) first, then kept apps, then open apps that are not kept, a divider and the Trash.
// - A dot under every open app; a red badge with the count apps announce (Unity LauncherEntry,
//   used by Thunderbird, Telegram, Signal, Discord and others).
// - Icons grow under the pointer (magnification) and bounce while an app opens.
// - The app's name above its icon; resting on an app with several windows shows their previews,
//   one click goes to that window.
// - Right click: its windows, New Window, Keep in Dock / Remove from Dock, Show in Files, Quit.
// The panel itself turns transparent: only the rounded, floating dock is seen. Auto-hide, struts
// and full screen are Cinnamon's panel's own.

const Applet = imports.ui.applet;
const AppFavorites = imports.ui.appFavorites;
const AppletManager = imports.ui.appletManager;
const Cinnamon = imports.gi.Cinnamon;
const Cairo = imports.cairo;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Meta = imports.gi.Meta;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Util = imports.misc.util;

const MAGNIFY = 1.6;            // the largest icon, as a multiple of its size
const REACH = 2.6;              // how many icons around the pointer grow
const FRAME = 20;               // the dock's padding, border and gap to the screen edge
const MINT_MENU = 'menu@cinnamon.org';
const BOUNCE_HEIGHT = 0.45;     // of the icon size
const BOUNCES = 3;
const PREVIEW_DELAY_MS = 350;
const LEAVE_POLL_MS = 150;
const THUMB_W = 210;
const THUMB_H = 130;
const TRASH = 'trash:///';

function windowsOf(app) {
    return app.get_windows().filter(w => !w.is_skip_taskbar());
}

function isOpen(app) {
    return app.state !== Cinnamon.AppState.STOPPED && windowsOf(app).length > 0;
}

// ---------- app badges (com.canonical.Unity.LauncherEntry) ----------

class Badges {
    constructor(onChange) {
        this._counts = new Map();
        this._onChange = onChange;
        this._id = Gio.DBus.session.signal_subscribe(null, 'com.canonical.Unity.LauncherEntry', 'Update', null, null,
            Gio.DBusSignalFlags.NONE, (_c, _sender, _path, _iface, _signal, params) => {
                const [uri, props] = params.deepUnpack();
                const id = uri.replace(/^application:\/\//, '');
                const count = props.count ? Number(props.count.deepUnpack()) : this._counts.get(id) || 0;
                const visible = props['count-visible'] ? props['count-visible'].deepUnpack() : count > 0;
                this._counts.set(id, visible ? count : 0);
                this._onChange(id);
            });
    }

    count(id) {
        return this._counts.get(id) || 0;
    }

    destroy() {
        Gio.DBus.session.signal_unsubscribe(this._id);
    }
}

// The open-app dot: round, as on a Mac. Drawn once and shared by every icon.
const DOT = 5;
let _dotImage = null;

function dotImage() {
    if (_dotImage)
        return _dotImage;
    _dotImage = new Clutter.Canvas({width: DOT, height: DOT});
    _dotImage.connect('draw', (_canvas, cr, width, height) => {
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);
        cr.setSourceRGBA(1, 1, 1, 0.85);
        cr.arc(width / 2, height / 2, width / 2, 0, 2 * Math.PI);
        cr.fill();
        cr.$dispose();
        return true;
    });
    _dotImage.invalidate();
    return _dotImage;
}

// ---------- one icon ----------

class DockItem {
    constructor(dock, {app = null, trash = false, launchpad = false}) {
        this.dock = dock;
        this.app = app;
        this.trash = trash;
        this.launchpad = launchpad;
        const size = dock.iconSize;
        // Fixed places: the icon on top, the open-app dot just under it.
        this.actor = new St.Widget({style_class: 'macify-dock-item', reactive: true, track_hover: true,
            width: size, height: dock.itemHeight});
        this.actor._delegate = this;
        this.iconBin = new St.Widget({layout_manager: new Clutter.BinLayout(), width: size, height: size});
        this.iconBin.set_pivot_point(0.5, 1);
        this.actor.add_child(this.iconBin);
        // A plain actor: inside Cinnamon's panel a styled St widget this small gets a broken height.
        this.dot = new Clutter.Actor({width: DOT, height: DOT, visible: false, content: dotImage()});
        this.dot.set_position(Math.round((size - DOT) / 2), dock.itemHeight - DOT);
        this.actor.add_child(this.dot);
        this.badge = new St.Label({style_class: 'macify-dock-badge', visible: false});
        this.iconBin.add_style_class_name('macify-dock-icon');
        // The badge rides on the icon so it grows with it.
        this._iconBox = new St.Widget({layout_manager: new Clutter.BinLayout(), width: size, height: size});
        this._icon = new St.Bin({x_expand: true, y_expand: true});
        this._iconBox.add_child(this._icon);
        this.badge.set_x_align(Clutter.ActorAlign.END);
        this.badge.set_y_align(Clutter.ActorAlign.START);
        this.badge.x_expand = this.badge.y_expand = true;
        this.iconBin.add_child(this._iconBox);
        this._setIcon();
        this._iconBox.add_child(this.badge);
        this.actor.connect('button-release-event', (_a, event) => this._clicked(event.get_button()));
        this.actor.connect('enter-event', () => dock.hovered(this));
        this.actor.connect('leave-event', () => dock.unhovered(this));
        this.update();
    }

    get name() {
        if (this.launchpad)
            return 'Launchpad';
        return this.trash ? 'Trash' : this.app.get_name();
    }

    _setIcon() {
        const size = this.dock.iconSize;
        const icon = this.launchpad
            ? new St.Icon({gicon: new Gio.ThemedIcon({names: ['view-app-grid-symbolic', 'view-app-grid']}),
                icon_size: Math.round(size * 0.6), style_class: 'macify-dock-grid'})
            : this.trash
            // Full color: Cinnamon's St.Icon defaults to the symbolic (line) version.
            ? new St.Icon({icon_name: this.dock.trashFull ? 'user-trash-full' : 'user-trash', icon_size: size,
                icon_type: St.IconType.FULLCOLOR})
            : this.app.create_icon_texture(size);
        this._iconBox.replace_child(this._icon, icon);
        this._icon = icon;
    }

    refreshTrash() {
        if (this.trash)
            this._setIcon();
    }

    update() {
        if (!this.app)
            return;
        this.dot.visible = isOpen(this.app);
        const count = this.dock.badges.count(this.app.get_id());
        this.badge.visible = count > 0;
        this.badge.text = count > 99 ? '99+' : String(count);
    }

    _clicked(button) {
        if (button === 3 && !this.launchpad) {
            this.dock.showMenu(this);
            return Clutter.EVENT_STOP;
        }
        this.dock.hidePreview();
        if (this.launchpad) {
            this.dock.openLaunchpad();
            return Clutter.EVENT_STOP;
        }
        if (this.trash) {
            Util.spawn(['nemo', TRASH]);
            return Clutter.EVENT_STOP;
        }
        const windows = windowsOf(this.app);
        if (button === 2 || !windows.length) {
            this.launch();
        } else {
            // Like macOS: bring the app's windows forward, the last used on top.
            const time = global.get_current_time();
            windows.slice().reverse().forEach(w => Main.activateWindow(w, time));
        }
        return Clutter.EVENT_STOP;
    }

    launch() {
        this.app.open_new_window(-1);
        this.bounce();
    }

    // Up and down a few times, as a Mac does while an app opens; stops once a window shows up.
    bounce(left = BOUNCES) {
        if (left <= 0 || (left < BOUNCES && windowsOf(this.app).length))
            return;
        const height = -this.dock.iconSize * BOUNCE_HEIGHT;
        this.iconBin.ease({
            translation_y: height, duration: 220, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.iconBin.ease({
                translation_y: 0, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                onComplete: () => this.bounce(left - 1),
            }),
        });
    }

    // Magnification: grow by `scale`, keeping the bottom edge in place.
    setScale(scale) {
        const size = this.dock.iconSize;
        const width = Math.round(size * scale);
        this.actor.width = width;
        this.iconBin.x = Math.round((width - size) / 2);
        this.dot.x = Math.round((width - DOT) / 2);
        this.iconBin.set_scale(scale, scale);
    }

    destroy() {
        this.iconBin.remove_all_transitions();
        this.actor.destroy();
    }
}

// ---------- the dock ----------

class MacifyDock extends Applet.Applet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);
        this.orientation = orientation;
        this._setSizes(panelHeight);
        this.actor.add_style_class_name('macify-dock');
        this.panel.actor.add_style_class_name('macify-dock-panel');
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this._items = [];
        this._box = new St.BoxLayout({style_class: 'macify-dock-box', reactive: true, track_hover: true});
        this.actor.add_actor(this._box);
        this._box.connect('motion-event', () => this._magnify());
        this._box.connect('leave-event', () => this._settle());
        this._box.connect('notify::allocation', () => this._queueIconGeometry());

        this._label = new St.Label({style_class: 'macify-dock-label', visible: false});
        Main.uiGroup.add_actor(this._label);
        this._preview = new St.BoxLayout({style_class: 'macify-dock-preview', reactive: true, visible: false});
        Main.uiGroup.add_actor(this._preview);
        this._preview.connect('leave-event', () => this._watchLeave());

        this.badges = new Badges(id => this._items.forEach(item => item.app && item.app.get_id() === id && item.update()));
        this._appSystem = Cinnamon.AppSystem.get_default();
        this._favorites = AppFavorites.getAppFavorites();
        this._signals = [
            [this._appSystem, this._appSystem.connect('app-state-changed', () => this._rebuild())],
            [this._favorites, this._favorites.connect('changed', () => this._rebuild())],
            [global.display, global.display.connect('window-created', () => this._later())],
            [global.window_manager, global.window_manager.connect('destroy', () => this._later())],
        ];
        this._watchTrash();
        this._watchLook();
        this._rebuild();
        // Mint's menu applet may load after the dock.
        this._hideMenuId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._hideMenuId = 0;
            this._mintMenu();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Window changes settle a moment after the signal.
    _later() {
        if (this._laterId)
            return;
        this._laterId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            this._laterId = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    // The glass, as Macify paints it on GNOME: tinted with the wallpaper, dark or light with the
    // appearance. Macify writes the colors to look.json; the theme says which appearance is on.
    _watchLook() {
        this._lookFile = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), 'macify', 'look.json']));
        try {
            this._lookMonitor = this._lookFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._lookMonitor.connect('changed', () => this._readLook());
        } catch (e) {
            this._lookMonitor = null;
        }
        this._themeSettings = new Gio.Settings({schema_id: 'org.cinnamon.theme'});
        this._themeId = this._themeSettings.connect('changed::name', () => this._paintGlass());
        this._readLook();
    }

    _readLook() {
        this._glass = null;
        try {
            const [, bytes] = this._lookFile.load_contents(null);
            this._glass = JSON.parse(new TextDecoder().decode(bytes)).dock || null;
        } catch (e) {
            // No look file yet: the stylesheet's glass.
        }
        this._paintGlass();
    }

    _paintGlass() {
        const spacing = Math.round(this.iconSize * 0.22);
        let style = `spacing: ${spacing}px; padding: 6px ${spacing}px;`;
        const dark = /dark/i.test(this._themeSettings.get_string('name'));
        const glass = this._glass && this._glass[dark ? 'dark' : 'light'];
        if (glass)
            style += ` background-color: ${glass.background}; border-color: ${glass.border};`;
        this._box.set_style(style);
        if (this._divider && glass)
            this._divider.set_style(`background-color: ${glass.separator};`);
    }

    _watchTrash() {
        this._trash = Gio.File.new_for_uri(TRASH);
        try {
            this._trashMonitor = this._trash.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._trashMonitor.connect('changed', () => this._checkTrash());
        } catch (e) {
            this._trashMonitor = null;
        }
        this.trashFull = false;
        this._checkTrash();
    }

    _checkTrash() {
        this._trash.query_info_async('trash::item-count', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null,
            (file, result) => {
                let full = false;
                try {
                    full = file.query_info_finish(result).get_attribute_uint32('trash::item-count') > 0;
                } catch (e) {
                    // no trash yet
                }
                if (full !== this.trashFull) {
                    this.trashFull = full;
                    this._items.forEach(item => item.refreshTrash());
                }
            });
    }

    // Kept apps, then the other open apps, a divider and the Trash. Items are reused, so an app
    // that stays keeps its icon (and its bounce).
    _rebuild() {
        const kept = this._favorites.getFavorites();
        const keptIds = new Set(kept.map(app => app.get_id()));
        const running = this._appSystem.get_running()
            .filter(app => !keptIds.has(app.get_id()) && isOpen(app));
        const wanted = [...kept, ...running];
        const old = new Map(this._items.filter(i => i.app).map(i => [i.app.get_id(), i]));
        const items = wanted.map(app => old.get(app.get_id()) || new DockItem(this, {app}));
        const launchpad = this._items.find(i => i.launchpad) || new DockItem(this, {launchpad: true});
        const trash = this._items.find(i => i.trash) || new DockItem(this, {trash: true});
        for (const item of this._items) {
            if (!items.includes(item) && item !== trash)
                item.destroy();
        }
        this._box.remove_all_children();
        items.forEach(item => {
            this._box.add_child(item.actor);
            item.update();
        });
        this._divider = new St.Widget({style_class: 'macify-dock-divider', y_align: Clutter.ActorAlign.CENTER,
            height: Math.round(this.iconSize * 0.7)});
        this._box.add_child(this._divider);
        this._box.add_child(trash.actor);
        this._box.add_child(launchpad.actor);
        this._items = [...items, trash, launchpad];
        this._paintGlass();
        this._queueIconGeometry();
    }

    // Launchpad is Mint's own app menu, opened from the dock. Its panel button stays in the
    // panel (the menu opens from it) but is not seen.
    _mintMenu() {
        const [menu] = AppletManager.getRunningInstancesForUuid(MINT_MENU);
        if (menu && !menu._macifyHidden) {
            menu._macifyHidden = true;
            menu.actor.opacity = 0;
            menu.actor.reactive = false;
            menu.actor.set_width(1);
        }
        return menu || null;
    }

    openLaunchpad() {
        const menu = this._mintMenu();
        if (menu)
            menu.on_applet_clicked(null);
        else
            Util.spawnCommandLine('cinnamon-menu-editor');
    }

    // Each window learns where its app's icon is: minimizing (the magic lamp) goes there.
    _queueIconGeometry() {
        if (this._geometryId)
            return;
        this._geometryId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._geometryId = 0;
            for (const item of this._items) {
                if (!item.app || !item.actor.mapped)
                    continue;
                const [x, y] = item.actor.get_transformed_position();
                const size = this.iconSize;
                const rect = new Meta.Rectangle({x: Math.round(x + (item.actor.width - size) / 2), y: Math.round(y),
                    width: size, height: size});
                windowsOf(item.app).forEach(win => win.set_icon_geometry(rect));
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---------- magnification ----------

    _magnify() {
        if (this._menuOpen)
            return;
        const [px] = global.get_pointer();
        const size = this.iconSize;
        for (const item of this._items) {
            const [x] = item.actor.get_transformed_position();
            const center = x + item.actor.width / 2;
            const distance = Math.abs(px - center) / (size * REACH);
            const grow = distance >= 1 ? 0 : (Math.cos(distance * Math.PI) + 1) / 2;
            item.setScale(1 + (MAGNIFY - 1) * grow);
        }
        if (this._hovered)
            this._placeLabel(this._hovered);
    }

    _settle() {
        const [px, py] = global.get_pointer();
        const [x, y] = this._box.get_transformed_position();
        if (px >= x && px <= x + this._box.width && py >= y && py <= y + this._box.height)
            return;     // only moved onto a child
        this._items.forEach(item => item.setScale(1));
    }

    // ---------- name and previews ----------

    hovered(item) {
        this._hovered = item;
        this._label.text = item.name;
        this._label.show();
        this._placeLabel(item);
        if (this._previewId)
            GLib.source_remove(this._previewId);
        this._previewId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PREVIEW_DELAY_MS, () => {
            this._previewId = 0;
            if (this._hovered === item && !this._menuOpen)
                this._showPreview(item);
            return GLib.SOURCE_REMOVE;
        });
    }

    unhovered(item) {
        if (this._hovered === item)
            this._hovered = null;
        this._label.hide();
        if (this._previewId) {
            GLib.source_remove(this._previewId);
            this._previewId = 0;
        }
        if (this._preview.visible)
            this._watchLeave();
    }

    _placeLabel(item) {
        const [x, y] = item.iconBin.get_transformed_position();
        const [w] = item.iconBin.get_transformed_size();
        const [lw, lh] = this._label.get_size();
        this._label.set_position(Math.round(x + w / 2 - lw / 2), Math.round(y - lh - 8));
    }

    _showPreview(item) {
        if (!item.app)
            return;
        const windows = windowsOf(item.app);
        if (windows.length < 2) {
            this.hidePreview();
            return;
        }
        this._preview.destroy_all_children();
        for (const win of windows) {
            const actor = win.get_compositor_private();
            if (!actor)
                continue;
            const [w, h] = actor.get_size();
            const scale = Math.min(1, THUMB_W / w, THUMB_H / h);
            const button = new St.Button({style_class: 'macify-dock-thumb', reactive: true, track_hover: true});
            const column = new St.BoxLayout({vertical: true});
            const clone = new Clutter.Clone({source: actor});
            clone.set_size(Math.round(w * scale), Math.round(h * scale));
            column.add_child(clone);
            column.add_child(new St.Label({text: win.get_title() || '', style_class: 'macify-dock-thumb-title'}));
            button.set_child(column);
            button.connect('clicked', () => {
                Main.activateWindow(win, global.get_current_time());
                this.hidePreview();
            });
            this._preview.add_child(button);
        }
        this._label.hide();
        this._preview.show();
        const [x, y] = item.actor.get_transformed_position();
        const [pw, ph] = this._preview.get_size();
        const monitor = Main.layoutManager.primaryMonitor;
        const left = Math.max(monitor.x + 8, Math.min(x + item.actor.width / 2 - pw / 2, monitor.x + monitor.width - pw - 8));
        this._preview.set_position(Math.round(left), Math.round(y - ph - 14));
        this._previewFor = item;
    }

    // The previews stay while the pointer is on them or on their icon.
    _watchLeave() {
        if (this._leaveId)
            return;
        this._leaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LEAVE_POLL_MS, () => {
            const onPreview = this._preview.visible && this._preview.has_pointer;
            const onIcon = this._previewFor && this._hovered === this._previewFor;
            if (onPreview || onIcon)
                return GLib.SOURCE_CONTINUE;
            this._leaveId = 0;
            this.hidePreview();
            return GLib.SOURCE_REMOVE;
        });
    }

    hidePreview() {
        this._preview.hide();
        this._preview.destroy_all_children();
        this._previewFor = null;
    }

    // ---------- right-click menu ----------

    showMenu(item) {
        this.hidePreview();
        this._label.hide();
        if (this._menu)
            this._menu.destroy();
        const menu = this._menu = new PopupMenu.PopupMenu(item.actor, this.orientation);
        menu.actor.add_style_class_name('macify-dock-menu');
        Main.uiGroup.add_actor(menu.actor);
        menu.actor.hide();
        this.menuManager.addMenu(menu);
        const add = (label, action, sensitive = true) => {
            const entry = new PopupMenu.PopupMenuItem(label);
            entry.setSensitive(sensitive);
            entry.connect('activate', action);
            menu.addMenuItem(entry);
        };
        if (item.trash) {
            add('Open', () => Util.spawn(['nemo', TRASH]));
        } else {
            const app = item.app;
            const windows = windowsOf(app);
            for (const win of windows) {
                const entry = new PopupMenu.PopupMenuItem(win.get_title() || app.get_name());
                entry.connect('activate', () => Main.activateWindow(win, global.get_current_time()));
                menu.addMenuItem(entry);
            }
            if (windows.length)
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            add('New Window', () => item.launch());
            const id = app.get_id();
            if (this._favorites.isFavorite(id))
                add('Remove from Dock', () => this._favorites.removeFavorite(id));
            else
                add('Keep in Dock', () => this._favorites.addFavorite(id));
            const info = app.get_app_info();
            const file = info && info.get_filename ? info.get_filename() : null;
            if (file)
                add('Show in Files', () => Util.spawn(['nemo', file]));
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            add('Quit', () => windows.forEach(w => w.delete(global.get_current_time())), windows.length > 0);
        }
        menu.connect('open-state-changed', (_m, open) => {
            this._menuOpen = open;
            if (open)
                this._items.forEach(i => i.setScale(1));
        });
        menu.open(true);
    }

    _setSizes(panelHeight) {
        this.itemHeight = Math.max(24, panelHeight - FRAME);
        this.iconSize = this.itemHeight - 6;     // room for the open-app dot
    }

    // Cinnamon may build the dock before the panel reaches its final height: follow it.
    on_panel_height_changed() {
        this._setSizes(this._panelHeight);
        this._items.forEach(item => item.destroy());
        this._items = [];
        this._rebuild();
    }

    on_applet_removed_from_panel() {
        if (this._geometryId)
            GLib.source_remove(this._geometryId);
        this._signals.forEach(([object, id]) => object.disconnect(id));
        if (this._laterId)
            GLib.source_remove(this._laterId);
        if (this._hideMenuId)
            GLib.source_remove(this._hideMenuId);
        if (this._previewId)
            GLib.source_remove(this._previewId);
        if (this._leaveId)
            GLib.source_remove(this._leaveId);
        if (this._trashMonitor)
            this._trashMonitor.cancel();
        if (this._lookMonitor)
            this._lookMonitor.cancel();
        this._themeSettings.disconnect(this._themeId);
        this.badges.destroy();
        if (this._menu)
            this._menu.destroy();
        this._items.forEach(item => item.destroy());
        this._label.destroy();
        this._preview.destroy();
        this.panel.actor.remove_style_class_name('macify-dock-panel');
        const [menu] = AppletManager.getRunningInstancesForUuid(MINT_MENU);
        if (menu && menu._macifyHidden) {
            menu._macifyHidden = false;
            menu.actor.opacity = 255;
            menu.actor.reactive = true;
            menu.actor.set_width(-1);
        }
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MacifyDock(orientation, panelHeight, instanceId);
}
