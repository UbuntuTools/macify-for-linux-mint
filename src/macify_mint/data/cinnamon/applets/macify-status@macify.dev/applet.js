// Macify Status for Cinnamon: the right side of the macOS menu bar.
//
//     Battery · Bluetooth · Wi-Fi · Sound · Control Center      (the clock is Mint's own)
//
// Each icon is its own button with its own menu, like on a Mac, and they share one menu
// manager: with a menu open, sliding over the next icon opens its menu.
// - Battery: percentage, power source, time left and Energy Mode (power-profiles-daemon).
// - Bluetooth: switch and paired devices (BlueZ); shown only when the computer has Bluetooth.
// - Wi-Fi: switch, current and nearby networks (NetworkManager). Saved networks connect at once;
//   for a new one, NetworkManager asks for the password itself (Macify never sees passwords).
// - Sound: volume, output devices, microphone switch, level and input devices (Cinnamon's mixer).
// - Control Center: Airplane Mode, Do Not Disturb, Dark Mode, Night Shift and display brightness:
//   the things that do not have their own icon.
// A part the computer lacks (no battery, no Bluetooth, no audio) hides its icon.

const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Cvc = imports.gi.Cvc;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const NM = imports.gi.NM;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Util = imports.misc.util;

const MAX_NETWORKS = 8;
const VOLUME_ICONS = ['audio-volume-muted-symbolic', 'audio-volume-low-symbolic',
    'audio-volume-medium-symbolic', 'audio-volume-high-symbolic'];
const SCROLL_STEP = 0.05;

// ---------- menu pieces ----------

// A bold title with an optional value on the right ("Battery      87%").
function header(menu, title) {
    const item = new PopupMenu.PopupBaseMenuItem({reactive: false});
    item.actor.add_style_class_name('macify-status-header');
    // Information, not an option: without the grey St gives to items that do not react.
    item.actor.remove_style_pseudo_class('insensitive');
    const label = new St.Label({text: title, style_class: 'macify-status-title'});
    const value = new St.Label({text: '', style_class: 'macify-status-value'});
    item.addActor(label, {expand: true});
    item.addActor(value, {align: St.Align.END});
    menu.addMenuItem(item);
    value.titleLabel = label;
    return value;
}

// Grey text: information, not an option.
function infoRow(menu, text = '') {
    const item = new PopupMenu.PopupMenuItem(text, {reactive: false});
    item.actor.add_style_class_name('macify-status-info');
    menu.addMenuItem(item);
    return item;
}

function sectionTitle(menu, text) {
    const item = new PopupMenu.PopupMenuItem(text, {reactive: false});
    item.actor.add_style_class_name('macify-status-section');
    menu.addMenuItem(item);
    return item;
}

function separator(menu) {
    const item = new PopupMenu.PopupSeparatorMenuItem();
    menu.addMenuItem(item);
    return item;
}

function settingsItem(menu, label, command) {
    const item = new PopupMenu.PopupMenuItem(label);
    item.connect('activate', () => Util.spawnCommandLine(command));
    menu.addMenuItem(item);
    return item;
}

// A row with the macOS check mark (✓) on the left when chosen, and an optional icon.
function choiceItem(text, chosen, icon = null) {
    const item = new PopupMenu.PopupBaseMenuItem();
    item.actor.add_style_class_name('macify-status-choice');
    const check = new St.Icon({icon_name: 'object-select-symbolic', icon_type: St.IconType.SYMBOLIC,
        style_class: 'popup-menu-icon macify-status-check'});
    check.opacity = chosen ? 255 : 0;
    item.addActor(check, {span: 0});
    if (icon)
        item.addActor(new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, style_class: 'popup-menu-icon'}), {span: 0});
    item.addActor(new St.Label({text, style_class: 'macify-status-choice-label'}), {expand: true});
    return item;
}

function systemProxy(name, path, iface, callback) {
    Gio.DBusProxy.new(Gio.DBus.system, Gio.DBusProxyFlags.NONE, null, name, path, iface, null, (_o, result) => {
        try {
            callback(Gio.DBusProxy.new_finish(result));
        } catch (e) {
            // Not on this computer (no battery, no power-profiles-daemon): that part stays hidden.
        }
    });
}

function cached(proxy, name) {
    const value = proxy ? proxy.get_cached_property(name) : null;
    return value ? value.deepUnpack() : undefined;
}

function setProperty(proxy, iface, name, variant) {
    proxy.call('org.freedesktop.DBus.Properties.Set', new GLib.Variant('(ssv)', [iface, name, variant]),
        Gio.DBusCallFlags.NONE, -1, null, null);
}

// The little jump of an icon when its value changes, like macOS.
function bump(icon) {
    if (!icon.mapped || icon._macifyBump)
        return;
    icon._macifyBump = true;
    icon.set_pivot_point(0.5, 0.5);
    icon.ease({
        scale_x: 1.22, scale_y: 1.22, duration: 90, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        onComplete: () => icon.ease({
            scale_x: 1, scale_y: 1, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_BACK,
            onComplete: () => (icon._macifyBump = false),
        }),
    });
}

// ---------- a button in the bar with its menu ----------

class StatusButton {
    constructor(applet, name, icon) {
        this.button = new St.Button({style_class: 'macify-status-button', reactive: true, can_focus: true,
            track_hover: true, accessible_name: name});
        this.icon = new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, style_class: 'macify-status-icon'});
        this.button.set_child(this.icon);
        this.menu = new PopupMenu.PopupMenu(this.button, applet.orientation);
        this.menu.box.add_style_class_name('macify-status-menu');
        Main.uiGroup.add_actor(this.menu.actor);
        this.menu.actor.hide();
        applet.menuManager.addMenu(this.menu);
        this.menu.connect('open-state-changed', (_m, open) => {
            this.button.change_style_pseudo_class('checked', open);
            if (open && this.onOpen)
                this.onOpen();
        });
        this.button.connect('clicked', () => this.menu.toggle());
        applet.actor.add_actor(this.button);
    }

    set visible(shown) {
        this.button.visible = shown;
        if (!shown && this.menu.isOpen)
            this.menu.close();
    }

    destroy() {
        this.menu.destroy();
        this.button.destroy();
    }
}

// ---------- Battery ----------

const UPOWER = ['org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device'];
const PROFILES = ['org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles',
    'org.freedesktop.UPower.PowerProfiles'];
const ENERGY_MODES = [['power-saver', 'Low Power'], ['balanced', 'Automatic'], ['performance', 'High Power']];
const STATE = {CHARGING: 1, DISCHARGING: 2, EMPTY: 3, FULL: 4, PENDING_CHARGE: 5, PENDING_DISCHARGE: 6};

// 3570 s -> "1:00" (the total minutes are rounded, not each part).
function duration(seconds) {
    const minutes = Math.round(seconds / 60);
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

class Battery extends StatusButton {
    constructor(applet) {
        super(applet, 'Battery', 'battery-full-symbolic');
        this.visible = false;
        const menu = this.menu;
        this._percent = header(menu, 'Battery');
        this._source = infoRow(menu);
        this._time = infoRow(menu);
        separator(menu);
        this._modes = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._modes);
        this._modesSeparator = separator(menu);
        settingsItem(menu, 'Battery Settings…', 'cinnamon-settings power');
        this._ids = [];
        systemProxy(...UPOWER, proxy => {
            this._battery = proxy;
            this._ids.push([proxy, proxy.connect('g-properties-changed', () => this._update())]);
            this._update();
        });
        systemProxy(...PROFILES, proxy => {
            this._profiles = proxy;
            this._ids.push([proxy, proxy.connect('g-properties-changed', () => this._update())]);
            this._update();
        });
    }

    _update() {
        const present = Boolean(cached(this._battery, 'IsPresent'));
        this.visible = present;
        if (!present)
            return;
        const state = cached(this._battery, 'State');
        const percent = Math.round(cached(this._battery, 'Percentage') || 0);
        this.icon.icon_name = cached(this._battery, 'IconName') || 'battery-full-symbolic';
        this._percent.text = `${percent}%`;
        const plugged = [STATE.CHARGING, STATE.FULL, STATE.PENDING_CHARGE].includes(state);
        this._source.label.text = `Power Source: ${plugged ? 'Power Adapter' : 'Battery'}`;
        const toEmpty = cached(this._battery, 'TimeToEmpty') || 0;
        const toFull = cached(this._battery, 'TimeToFull') || 0;
        let time = '';
        if (state === STATE.FULL)
            time = 'Fully Charged';
        else if (state === STATE.CHARGING && toFull > 0)
            time = `${duration(toFull)} until full`;
        else if (state === STATE.DISCHARGING && toEmpty > 0)
            time = `${duration(toEmpty)} remaining`;
        this._time.label.text = time;
        this._time.actor.visible = Boolean(time);
        this._updateModes();
    }

    // "Energy Mode" with the modes this computer has and a check on the active one.
    _updateModes() {
        const available = (cached(this._profiles, 'Profiles') || []).map(p => {
            const profile = p.Profile;
            return profile && profile.deepUnpack ? profile.deepUnpack() : profile;
        });
        const active = cached(this._profiles, 'ActiveProfile');
        this._modes.removeAll();
        const modes = ENERGY_MODES.filter(([profile]) => available.includes(profile));
        this._modes.actor.visible = this._modesSeparator.actor.visible = modes.length > 0;
        if (!modes.length)
            return;
        sectionTitle(this._modes, 'Energy Mode');
        for (const [profile, label] of modes) {
            const item = choiceItem(label, profile === active);
            item.connect('activate', () => setProperty(this._profiles, PROFILES[2], 'ActiveProfile',
                new GLib.Variant('s', profile)));
            this._modes.addMenuItem(item);
        }
    }

    destroy() {
        this._ids.forEach(([proxy, id]) => proxy.disconnect(id));
        super.destroy();
    }
}

// ---------- Bluetooth (BlueZ) ----------

const ADAPTER = 'org.bluez.Adapter1';
const DEVICE = 'org.bluez.Device1';

class Bluetooth extends StatusButton {
    constructor(applet) {
        super(applet, 'Bluetooth', 'bluetooth-disabled-symbolic');
        this.visible = false;
        const menu = this.menu;
        header(menu, 'Bluetooth');
        this._switch = new PopupMenu.PopupSwitchMenuItem('Bluetooth', false);
        this._switch.connect('toggled', (_i, on) => this.setPowered(on));
        menu.addMenuItem(this._switch);
        separator(menu);
        this._devicesTitle = sectionTitle(menu, 'Devices');
        this._devices = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._devices);
        this._empty = infoRow(menu);
        separator(menu);
        settingsItem(menu, 'Bluetooth Settings…', 'blueberry');
        this.onOpen = () => this._refresh();
        this._ids = [];
        Gio.DBusObjectManagerClient.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusObjectManagerClientFlags.NONE,
            'org.bluez', '/', null, null, (_o, result) => {
                try {
                    this._manager = Gio.DBusObjectManagerClient.new_for_bus_finish(result);
                } catch (e) {
                    return;     // no BlueZ: no Bluetooth icon
                }
                for (const signal of ['object-added', 'object-removed', 'interface-added', 'interface-removed',
                    'interface-proxy-properties-changed'])
                    this._ids.push(this._manager.connect(signal, () => this._sync()));
                this._sync();
            });
    }

    _interfaces(name) {
        if (!this._manager)
            return [];
        return this._manager.get_objects().map(o => o.get_interface(name)).filter(Boolean);
    }

    get adapter() {
        return this._interfaces(ADAPTER)[0] || null;
    }

    get powered() {
        return Boolean(cached(this.adapter, 'Powered'));
    }

    setPowered(on) {
        const adapter = this.adapter;
        if (adapter && on !== this.powered)
            setProperty(adapter, ADAPTER, 'Powered', new GLib.Variant('b', on));
    }

    // The bar is kept up to date always (it is cheap); the list only with the menu open.
    _sync() {
        this.visible = Boolean(this.adapter);
        this.icon.icon_name = this.powered ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic';
        if (this.onChange)
            this.onChange();
        if (this.menu.isOpen)
            this._refresh();
    }

    _refresh() {
        const powered = this.powered;
        this._switch.setToggleState(powered);
        this._devices.removeAll();
        const devices = this._interfaces(DEVICE)
            .filter(d => cached(d, 'Paired'))
            .map(d => ({proxy: d, alias: cached(d, 'Alias') || cached(d, 'Address') || '',
                icon: cached(d, 'Icon'), connected: Boolean(cached(d, 'Connected'))}))
            .sort((a, b) => b.connected - a.connected || a.alias.localeCompare(b.alias));
        if (powered) {
            for (const device of devices) {
                const item = choiceItem(device.alias, device.connected,
                    device.icon ? `${device.icon}-symbolic` : 'bluetooth-active-symbolic');
                item.connect('activate', () => device.proxy.call(device.connected ? 'Disconnect' : 'Connect',
                    null, Gio.DBusCallFlags.NONE, 30000, null, null));
                this._devices.addMenuItem(item);
            }
        }
        const listed = powered && devices.length > 0;
        this._devicesTitle.actor.visible = listed;
        this._empty.actor.visible = !listed;
        this._empty.label.text = powered ? 'No devices' : 'Turn on Bluetooth to connect devices';
    }

    destroy() {
        if (this._manager)
            this._ids.forEach(id => this._manager.disconnect(id));
        super.destroy();
    }
}

// ---------- Wi-Fi and network (NetworkManager) ----------

const SECURED = NM['80211ApSecurityFlags'];

function ssidText(ssid) {
    return ssid ? NM.utils_ssid_to_utf8(ssid.get_data()) : '';
}

function signalIcon(strength) {
    const level = strength < 20 ? 'none' : strength < 40 ? 'weak' : strength < 50 ? 'ok' : strength < 80 ? 'good' : 'excellent';
    return `network-wireless-signal-${level}-symbolic`;
}

function isEnterprise(ap) {
    const enterprise = SECURED.KEY_MGMT_802_1X;
    return (ap.get_wpa_flags() & enterprise) !== 0 || (ap.get_rsn_flags() & enterprise) !== 0;
}

function isSecured(ap) {
    return ap.get_wpa_flags() !== SECURED.NONE || ap.get_rsn_flags() !== SECURED.NONE ||
        (ap.get_flags() & NM['80211ApFlags'].PRIVACY) !== 0;
}

class Network extends StatusButton {
    constructor(applet) {
        super(applet, 'Wi-Fi', 'network-wireless-offline-symbolic');
        const menu = this.menu;
        this._title = header(menu, '').titleLabel;
        this._switch = new PopupMenu.PopupSwitchMenuItem('Wi-Fi', false);
        this._switch.connect('toggled', (_i, on) => this.setWifi(on));
        menu.addMenuItem(this._switch);
        this._wifiSeparator = separator(menu);
        this._networks = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._networks);
        this._wired = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._wired);
        separator(menu);
        this._settings = settingsItem(menu, 'Network Settings…', 'cinnamon-settings network');
        this.onOpen = () => this._refresh(true);
        this._ids = [];
        this._deviceIds = [];
        NM.Client.new_async(null, (_o, result) => {
            try {
                this._client = NM.Client.new_finish(result);
            } catch (e) {
                global.logError(`Macify: NetworkManager: ${e.message}`);
                return;
            }
            for (const signal of ['notify::wireless-enabled', 'notify::primary-connection', 'notify::state',
                'notify::active-connections', 'device-added', 'device-removed'])
                this._ids.push(this._client.connect(signal, () => this._sync()));
            this._sync();
        });
    }

    get client() {
        return this._client || null;
    }

    get wifiDevice() {
        return this._client ? this._client.get_devices().find(d => d instanceof NM.DeviceWifi) || null : null;
    }

    setWifi(on) {
        this._client.dbus_set_property(NM.DBUS_PATH, NM.DBUS_INTERFACE, 'WirelessEnabled',
            new GLib.Variant('b', on), -1, null, null);
    }

    // The icon follows the active access point's signal, so watch it too.
    _watchDevice() {
        const device = this.wifiDevice;
        const ap = device ? device.get_active_access_point() : null;
        if (device === this._device && ap === this._ap)
            return;
        this._deviceIds.forEach(([object, id]) => object.disconnect(id));
        this._deviceIds = [];
        this._device = device;
        this._ap = ap;
        if (device)
            this._deviceIds.push([device, device.connect('notify::active-access-point', () => this._sync())]);
        if (ap)
            this._deviceIds.push([ap, ap.connect('notify::strength', () => this._sync())]);
    }

    _sync() {
        this._watchDevice();
        const client = this._client;
        const wifi = this.wifiDevice;
        const primary = client.get_primary_connection();
        const type = primary ? primary.get_connection_type() : '';
        let icon;
        if (type === '802-11-wireless' && this._ap)
            icon = signalIcon(this._ap.get_strength());
        else if (type === '802-3-ethernet')
            icon = 'network-wired-symbolic';
        else if (type === 'vpn' || type === 'wireguard')
            icon = 'network-vpn-symbolic';
        else if (wifi)
            icon = client.wireless_enabled ? 'network-wireless-offline-symbolic' : 'network-wireless-disabled-symbolic';
        else
            icon = client.get_state() >= NM.State.CONNECTED_LOCAL ? 'network-wired-symbolic' : 'network-offline-symbolic';
        this.icon.icon_name = icon;
        if (this.onChange)
            this.onChange();
        if (this.menu.isOpen)
            this._refresh();
    }

    _refresh(scan = false) {
        const client = this._client;
        if (!client)
            return;
        const device = this.wifiDevice;
        // Like macOS: the Wi-Fi menu when there is Wi-Fi; otherwise a plain network menu.
        this._title.text = device ? 'Wi-Fi' : 'Network';
        this._switch.actor.visible = this._wifiSeparator.actor.visible = Boolean(device);
        this._switch.setToggleState(Boolean(client.wireless_enabled));
        this._settings.label.text = device ? 'Wi-Fi Settings…' : 'Network Settings…';
        this._networks.removeAll();
        this._refreshWired();
        if (!device || !client.wireless_enabled)
            return;
        if (scan)
            device.request_scan_async(null, () => this.menu.isOpen && this._refresh(false));
        const active = device.get_active_access_point();
        const seen = new Map();
        for (const ap of device.get_access_points()) {
            const name = ssidText(ap.get_ssid());
            if (name && (!seen.has(name) || seen.get(name).get_strength() < ap.get_strength()))
                seen.set(name, ap);
        }
        const activeName = active ? ssidText(active.get_ssid()) : null;
        const networks = [...seen.entries()]
            .sort(([a, x], [b, y]) => (b === activeName) - (a === activeName) || y.get_strength() - x.get_strength())
            .slice(0, MAX_NETWORKS);
        for (const [name, ap] of networks) {
            const item = choiceItem(name, name === activeName, signalIcon(ap.get_strength()));
            if (isSecured(ap)) {
                item.addActor(new St.Icon({icon_name: 'network-wireless-encrypted-symbolic', icon_type: St.IconType.SYMBOLIC,
                    style_class: 'popup-menu-icon'}), {align: St.Align.END});
            }
            item.connect('activate', () => this._connect(device, ap, name));
            this._networks.addMenuItem(item);
        }
    }

    // Wired connections (Ethernet), with the check when connected.
    _refreshWired() {
        this._wired.removeAll();
        const wired = this._client.get_devices().filter(d => d instanceof NM.DeviceEthernet);
        for (const device of wired) {
            const connected = device.get_state() === NM.DeviceState.ACTIVATED;
            const item = choiceItem(wired.length > 1 ? `Ethernet (${device.get_iface()})` : 'Ethernet', connected,
                'network-wired-symbolic');
            item.connect('activate', () => {
                if (connected)
                    device.disconnect_async(null, null);
                else
                    this._client.activate_connection_async(null, device, null, null, null);
            });
            this._wired.addMenuItem(item);
        }
    }

    // A saved network connects; a new one is created just for this person (no admin password)
    // and NetworkManager asks for its password; enterprise (802.1X) ones open the settings.
    _connect(device, ap, name) {
        const client = this._client;
        const saved = device.filter_connections(client.get_connections())
            .find(c => ssidText(c.get_setting_wireless() ? c.get_setting_wireless().get_ssid() : null) === name);
        const done = (finish) => (object, result) => {
            try {
                object[finish](result);
            } catch (e) {
                global.log(`Macify: Wi-Fi ${name}: ${e.message}`);
            }
        };
        if (saved) {
            client.activate_connection_async(saved, device, null, null, done('activate_connection_finish'));
        } else if (isEnterprise(ap)) {
            Util.spawnCommandLine('nm-connection-editor --create --type=802-11-wireless');
        } else {
            const connection = new NM.SimpleConnection();
            const setting = new NM.SettingConnection();
            setting.add_permission('user', GLib.get_user_name(), null);
            connection.add_setting(setting);
            client.add_and_activate_connection_async(connection, device, ap.get_path(), null,
                done('add_and_activate_connection_finish'));
        }
    }

    destroy() {
        if (this._client)
            this._ids.forEach(id => this._client.disconnect(id));
        this._deviceIds.forEach(([object, id]) => object.disconnect(id));
        super.destroy();
    }
}

// ---------- Sound (Cinnamon's mixer) ----------

function deviceLabel(device) {
    const origin = device.get_origin();
    return origin ? `${device.get_description()} — ${origin}` : device.get_description();
}

class Sound extends StatusButton {
    constructor(applet) {
        super(applet, 'Sound', 'audio-volume-high-symbolic');
        this.visible = false;
        this._soundSettings = new Gio.Settings({schema_id: 'org.cinnamon.desktop.sound'});
        const menu = this.menu;
        header(menu, 'Sound');
        this._slider = new PopupMenu.PopupSliderMenuItem(0);
        this._slider.actor.add_style_class_name('macify-status-slider');
        this._slider.connect('value-changed', (_s, value) => !this._syncing && this.setLevel(value * this.maxLevel));
        menu.addMenuItem(this._slider);
        separator(menu);
        this._outputsTitle = sectionTitle(menu, 'Output');
        this._outputs = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._outputs);
        this._inputSeparator = separator(menu);
        this._inputsTitle = sectionTitle(menu, 'Input');
        this._micSwitch = new PopupMenu.PopupSwitchMenuItem('Microphone', true);
        this._micSwitch.connect('toggled', (_i, on) => {
            const source = this._control.get_default_source();
            if (source)
                source.change_is_muted(!on);
        });
        menu.addMenuItem(this._micSwitch);
        this._micSlider = new PopupMenu.PopupSliderMenuItem(0);
        this._micSlider.actor.add_style_class_name('macify-status-slider');
        this._micSlider.connect('value-changed', (_s, value) => !this._syncing && this._setMicLevel(value));
        menu.addMenuItem(this._micSlider);
        this._inputs = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._inputs);
        separator(menu);
        settingsItem(menu, 'Sound Settings…', 'cinnamon-settings sound');
        this.onOpen = () => this._refresh();

        // Scrolling over the icon changes the volume.
        this.button.connect('scroll-event', (_a, event) => {
            const direction = event.get_scroll_direction();
            if (direction === Clutter.ScrollDirection.UP)
                this.setLevel(this.level + SCROLL_STEP);
            else if (direction === Clutter.ScrollDirection.DOWN)
                this.setLevel(this.level - SCROLL_STEP);
            return Clutter.EVENT_STOP;
        });

        this._control = new Cvc.MixerControl({name: 'Macify Volume Control'});
        this._ids = ['state-changed', 'default-sink-changed', 'default-source-changed', 'output-added',
            'output-removed', 'input-added', 'input-removed']
            .map(signal => this._control.connect(signal, () => this._watch()));
        this._control.open();
    }

    get _sink() {
        return this._control.get_state() === Cvc.MixerControlState.READY ? this._control.get_default_sink() : null;
    }

    // 1 is 100 %; with "Allow volume above 100%" in Sound settings, the top is higher.
    get maxLevel() {
        const norm = this._control.get_vol_max_norm();
        const amplified = this._soundSettings.get_boolean('allow-amplified-volume');
        return (amplified ? this._control.get_vol_max_amplified() : norm) / norm;
    }

    get level() {
        const sink = this._sink;
        if (!sink)
            return 0;
        return sink.is_muted ? 0 : sink.volume / this._control.get_vol_max_norm();
    }

    setLevel(value) {
        const sink = this._sink;
        if (!sink)
            return;
        const level = Math.max(0, Math.min(this.maxLevel, value));
        sink.volume = Math.round(level * this._control.get_vol_max_norm());
        sink.change_is_muted(level <= 0);
        sink.push_volume();
    }

    _watch() {
        const sink = this._sink;
        if (sink !== this._watched) {
            if (this._watched)
                this._watchIds.forEach(id => this._watched.disconnect(id));
            this._watched = sink;
            this._watchIds = sink ? ['notify::volume', 'notify::is-muted']
                .map(signal => sink.connect(signal, () => this._changed())) : [];
        }
        this.visible = Boolean(sink);
        this._changed(false);
        if (this.menu.isOpen)
            this._refresh();
    }

    _changed(animate = true) {
        const level = this.level;
        this.icon.icon_name = VOLUME_ICONS[level <= 0 ? 0 : Math.min(3, Math.ceil(level * 3))];
        if (this.menu.isOpen && !this._slider._dragging) {
            this._syncing = true;
            this._slider.setValue(level / this.maxLevel);
            this._syncing = false;
        }
        if (animate)
            bump(this.icon);
    }

    _setMicLevel(value) {
        const source = this._control.get_default_source();
        if (!source)
            return;
        source.volume = Math.round(value * this._control.get_vol_max_norm());
        if (source.is_muted && value > 0)
            source.change_is_muted(false);
        source.push_volume();
    }

    _devices(streams) {
        return streams.map(stream => this._control.lookup_device_from_stream(stream)).filter(Boolean);
    }

    _refresh() {
        if (this._control.get_state() !== Cvc.MixerControlState.READY)
            return;
        this._syncing = true;
        this._slider.setValue(this.level / this.maxLevel);
        this._syncing = false;
        this._outputs.removeAll();
        const sink = this._control.get_default_sink();
        const active = sink ? this._control.lookup_device_from_stream(sink) : null;
        const outputs = this._devices(this._control.get_sinks());
        for (const device of outputs) {
            const item = choiceItem(deviceLabel(device), Boolean(active) && device.get_id() === active.get_id());
            item.connect('activate', () => this._control.change_output(device));
            this._outputs.addMenuItem(item);
        }
        this._outputsTitle.actor.visible = outputs.length > 0;
        this._refreshInputs();
    }

    _refreshInputs() {
        const source = this._control.get_default_source();
        const devices = this._devices(this._control.get_sources());
        const shown = Boolean(source) || devices.length > 0;
        [this._inputSeparator, this._inputsTitle, this._micSwitch, this._micSlider]
            .forEach(item => (item.actor.visible = shown));
        this._inputs.removeAll();
        if (!shown)
            return;
        this._syncing = true;
        this._micSwitch.setToggleState(Boolean(source) && !source.is_muted);
        this._micSlider.setValue(source ? source.volume / this._control.get_vol_max_norm() : 0);
        this._syncing = false;
        this._micSlider.actor.visible = Boolean(source);
        if (devices.length < 2)
            return;     // one microphone: nothing to choose
        const active = source ? this._control.lookup_device_from_stream(source) : null;
        for (const device of devices) {
            const item = choiceItem(deviceLabel(device), Boolean(active) && device.get_id() === active.get_id());
            item.connect('activate', () => this._control.change_input(device));
            this._inputs.addMenuItem(item);
        }
    }

    destroy() {
        if (this._watched)
            this._watchIds.forEach(id => this._watched.disconnect(id));
        this._ids.forEach(id => this._control.disconnect(id));
        this._control.close();
        super.destroy();
    }
}

// ---------- Control Center ----------

function settingsFor(schema) {
    const source = Gio.SettingsSchemaSource.get_default();
    return source.lookup(schema, true) ? new Gio.Settings({schema_id: schema}) : null;
}

// Dark Mode switches every toolkit together, like Macify's own setup does.
const THEME_KEYS = [['org.cinnamon.desktop.interface', 'gtk-theme'], ['org.cinnamon.theme', 'name'],
    ['org.cinnamon.desktop.wm.preferences', 'theme'], ['org.gnome.desktop.interface', 'gtk-theme']];
const SCHEME_KEYS = [['org.x.apps.portal', 'color-scheme'], ['org.gnome.desktop.interface', 'color-scheme']];

class Tile {
    constructor(name, icon, toggle) {
        this.button = new St.Button({style_class: 'macify-cc-tile', reactive: true, can_focus: true,
            track_hover: true, x_expand: true, x_fill: true});
        const box = new St.BoxLayout({style_class: 'macify-cc-tile-box'});
        this._circle = new St.Bin({style_class: 'macify-cc-tile-circle'});
        this._circle.set_child(new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, style_class: 'macify-cc-tile-icon'}));
        box.add_actor(this._circle);
        const texts = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER});
        texts.add_actor(new St.Label({text: name, style_class: 'macify-cc-tile-name'}));
        this._state = new St.Label({text: '', style_class: 'macify-cc-tile-state'});
        texts.add_actor(this._state);
        box.add_actor(texts);
        this.button.set_child(box);
        this.button.connect('clicked', () => {
            const on = !this.on;
            toggle(on);
            this.active = on;
        });
        this.on = false;
        this.shown = true;
    }

    set active(on) {
        this.on = on;
        this.button.change_style_pseudo_class('checked', on);
        this._state.text = on ? 'On' : 'Off';
    }
}

class ControlCenter extends StatusButton {
    constructor(applet, network, bluetooth) {
        super(applet, 'Control Center', 'macify-control-center-symbolic');
        this._network = network;
        this._bluetooth = bluetooth;
        this._notifications = settingsFor('org.cinnamon.desktop.notifications');
        this._color = settingsFor('org.cinnamon.settings-daemon.plugins.color');
        this._portal = settingsFor('org.x.apps.portal');

        // Reactive (so the tiles get clicks and are not greyed) but not an option itself.
        const grid = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false});
        grid.actor.add_style_class_name('macify-cc-grid-item');
        this._grid = new St.BoxLayout({vertical: true, style_class: 'macify-cc-grid', x_expand: true});
        this._airplane = new Tile('Airplane Mode', 'airplane-mode-symbolic', on => this._setAirplane(on));
        this._focus = new Tile('Do Not Disturb', 'notifications-disabled-symbolic',
            on => this._notifications.set_boolean('display-notifications', !on));
        this._dark = new Tile('Dark Mode', 'weather-clear-night-symbolic', on => this._setDark(on));
        this._night = new Tile('Night Shift', 'night-light-symbolic',
            on => this._color.set_boolean('night-light-enabled', on));
        this._tiles = [this._airplane, this._focus, this._dark, this._night];
        grid.addActor(this._grid, {expand: true, span: -1});
        this.menu.addMenuItem(grid);

        // Display brightness, when the screen has a backlight.
        this._brightnessTitle = sectionTitle(this.menu, 'Display');
        this._brightness = new PopupMenu.PopupSliderMenuItem(0);
        this._brightness.actor.add_style_class_name('macify-status-slider');
        this._brightness.connect('value-changed', (_s, value) => !this._syncing && this._setBrightness(value));
        this.menu.addMenuItem(this._brightness);
        this._showBrightness(false);
        separator(this.menu);
        settingsItem(this.menu, 'System Settings…', 'cinnamon-settings');

        Gio.DBusProxy.new(Gio.DBus.session, Gio.DBusProxyFlags.NONE, null, 'org.cinnamon.SettingsDaemon.Power',
            '/org/cinnamon/SettingsDaemon/Power', 'org.cinnamon.SettingsDaemon.Power.Screen', null, (_o, result) => {
                try {
                    this._screen = Gio.DBusProxy.new_finish(result);
                } catch (e) {
                    this._screen = null;
                }
            });
        this.onOpen = () => this._refresh();
    }

    // Two tiles per row, only those this computer has.
    _layoutTiles() {
        for (const tile of this._tiles) {
            const parent = tile.button.get_parent();
            if (parent)
                parent.remove_actor(tile.button);
        }
        this._grid.destroy_all_children();
        const shown = this._tiles.filter(tile => tile.shown);
        for (let i = 0; i < shown.length; i += 2) {
            const row = new St.BoxLayout({style_class: 'macify-cc-row', x_expand: true});
            shown.slice(i, i + 2).forEach(tile => row.add(tile.button, {expand: true, x_fill: true}));
            this._grid.add_actor(row);
        }
    }

    _showBrightness(shown) {
        this._brightnessTitle.actor.visible = this._brightness.actor.visible = shown;
    }

    _refresh() {
        const client = this._network.client;
        const bluetooth = this._bluetooth.adapter;
        const radios = Boolean(this._network.wifiDevice) || Boolean(bluetooth);
        this._airplane.shown = radios;
        this._airplane.active = radios && !(client && client.wireless_enabled) && !this._bluetooth.powered;
        this._focus.active = this._notifications ? !this._notifications.get_boolean('display-notifications') : false;
        this._focus.shown = Boolean(this._notifications);
        this._dark.active = this._isDark();
        this._dark.shown = true;
        this._night.shown = Boolean(this._color);
        this._layoutTiles();
        this._night.active = this._color ? this._color.get_boolean('night-light-enabled') : false;
        this._refreshBrightness();
    }

    _refreshBrightness() {
        if (!this._screen) {
            this._showBrightness(false);
            return;
        }
        this._screen.call('GetPercentage', null, Gio.DBusCallFlags.NONE, 2000, null, (proxy, result) => {
            try {
                const [percent] = proxy.call_finish(result).deepUnpack();
                this._syncing = true;
                this._brightness.setValue(percent / 100);
                this._syncing = false;
                this._showBrightness(true);
            } catch (e) {
                this._showBrightness(false);    // no backlight (a desktop monitor or a virtual machine)
            }
        });
    }

    _setBrightness(value) {
        // Never fully dark: the screen would look switched off.
        const percent = Math.max(1, Math.round(value * 100));
        this._screen.call('SetPercentage', new GLib.Variant('(u)', [percent]), Gio.DBusCallFlags.NONE, 2000, null, null);
    }

    // Airplane Mode turns off every radio: Wi-Fi and mobile data (NetworkManager) and Bluetooth.
    _setAirplane(on) {
        const client = this._network.client;
        if (client) {
            for (const property of ['WirelessEnabled', 'WwanEnabled']) {
                client.dbus_set_property(NM.DBUS_PATH, NM.DBUS_INTERFACE, property,
                    new GLib.Variant('b', !on), -1, null, null);
            }
        }
        this._bluetooth.setPowered(!on);
    }

    _isDark() {
        return this._portal ? this._portal.get_string('color-scheme') === 'prefer-dark'
            : /dark/i.test(new Gio.Settings({schema_id: 'org.cinnamon.desktop.interface'}).get_string('gtk-theme'));
    }

    _setDark(on) {
        const variant = on ? 'Dark' : 'Light';
        for (const [schema, key] of THEME_KEYS) {
            const settings = settingsFor(schema);
            const theme = settings ? settings.get_string(key) : '';
            if (/WhiteSur-(Dark|Light)/.test(theme))
                settings.set_string(key, theme.replace(/WhiteSur-(Dark|Light)/, `WhiteSur-${variant}`));
        }
        for (const [schema, key] of SCHEME_KEYS) {
            const settings = settingsFor(schema);
            if (settings)
                settings.set_string(key, on ? 'prefer-dark' : 'prefer-light');
        }
    }
}

// ---------- the applet ----------

class MacifyStatus extends Applet.Applet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.orientation = orientation;
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);
        this.actor.add_style_class_name('macify-status');
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        const battery = new Battery(this);
        const bluetooth = new Bluetooth(this);
        const network = new Network(this);
        const sound = new Sound(this);
        const controlCenter = new ControlCenter(this, network, bluetooth);
        this._parts = [battery, bluetooth, network, sound, controlCenter];
    }

    on_applet_removed_from_panel() {
        this._parts.forEach(part => part.destroy());
        this._parts = [];
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MacifyStatus(orientation, panelHeight, instanceId);
}
