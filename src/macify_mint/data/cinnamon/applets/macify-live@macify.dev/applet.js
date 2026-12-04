// Macify Live Activities for Cinnamon: a pill in the middle of the menu bar that grows with a
// springy animation when something happens, like macOS.
// - Music or video playing in any app (MPRIS): artwork, title and moving audio bars. A click
//   opens Now Playing (artwork, progress, controls, a volume per playing app and the system
//   volume); scrolling over the pill changes the volume.
// - Plugging or unplugging the charger, fully charged, battery low (20 % and 10 %).
// - Losing or getting back the connection.
// - Dictado, if installed: listening (the bars follow your voice), writing, or recording a
//   transcription with its time. A click stops it.
// Everything comes from system signals; nothing is polled except the song position, and only
// while Now Playing is open.

const Applet = imports.ui.applet;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Cvc = imports.gi.Cvc;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Pango = imports.gi.Pango;
const PopupMenu = imports.ui.popupMenu;
const Signals = imports.signals;
const Slider = imports.ui.slider;
const St = imports.gi.St;

const EVENT_MS = 3500;
const QUIET_START_MS = 6000;    // right after login, no notice for how things already were
const VOLUME_STEP = 0.05;
const MAX_TEXT = 44;
const BARS_STEP_MS = 167;
const RESTING_BARS = [0.55, 0.95, 0.7, 0.45];
const BAR_COLOR = {red: 48, green: 209, blue: 88, alpha: 255};
const VOICE_COLOR = {red: 255, green: 69, blue: 58, alpha: 255};
const UPOWER_STATE = {CHARGING: 1, DISCHARGING: 2, FULL: 4};

const MPRIS = 'org.mpris.MediaPlayer2';
const MPRIS_PREFIX = `${MPRIS}.`;
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const PAUSED_MS = 30000;        // a paused player stays at hand for half a minute

const DICTADO = 'dev.dictado.Dictado';
const DICTADO_PATH = '/dev/dictado/Dictado';
const DICTADO_IFACE = 'dev.dictado.Dictado1';

function unpack(variant) {
    return variant && variant.deepUnpack ? variant.deepUnpack() : variant;
}

function clip(text) {
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

function clock(microseconds) {
    const seconds = Math.max(0, Math.floor(microseconds / 1e6));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = String(seconds % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// ---------- media players (MPRIS) ----------

class Player {
    constructor(busName, onChange) {
        this.busName = busName;
        this.status = 'Stopped';
        this.appName = busName.slice(MPRIS_PREFIX.length).split('.')[0];
        this._onChange = onChange;
        this._cancellable = new Gio.Cancellable();
        Gio.DBusProxy.new(Gio.DBus.session, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES, null, busName, MPRIS_PATH,
            PLAYER_IFACE, this._cancellable, (_o, result) => {
                try {
                    this._proxy = Gio.DBusProxy.new_finish(result);
                } catch (e) {
                    return;
                }
                this._proxy.connect('g-properties-changed', () => this._read());
                this._read();
            });
        Gio.DBus.session.call(busName, MPRIS_PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [MPRIS, 'Identity']), null, Gio.DBusCallFlags.NONE, -1, this._cancellable,
            (bus, result) => {
                try {
                    this.appName = bus.call_finish(result).deepUnpack()[0].deepUnpack() || this.appName;
                    this._onChange();
                } catch (e) {
                    // no name: the bus one stays
                }
            });
    }

    _property(name) {
        return this._proxy ? unpack(this._proxy.get_cached_property(name)) : undefined;
    }

    _read() {
        const before = this.status;
        this.status = this._property('PlaybackStatus') || 'Stopped';
        const meta = this._property('Metadata') || {};
        this.title = unpack(meta['xesam:title']) || '';
        const artist = unpack(meta['xesam:artist']);
        this.artist = Array.isArray(artist) ? artist.join(', ') : (artist || '');
        this.length = Number(unpack(meta['mpris:length']) || 0);
        this.trackId = unpack(meta['mpris:trackid']) || null;
        const art = unpack(meta['mpris:artUrl']);
        this.art = art && art.startsWith('file://') ? new Gio.FileIcon({file: Gio.File.new_for_uri(art)}) : null;
        this.canSeek = Boolean(this._property('CanSeek')) && this.length > 0;
        this.canNext = this._property('CanGoNext') !== false;
        this.canPrevious = this._property('CanGoPrevious') !== false;
        if (this.status === 'Playing') {
            this.playedAt = GLib.get_monotonic_time();
            this._stopLinger();
        } else if (before === 'Playing') {
            this._stopLinger();
            this.lingering = true;
            this._lingerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PAUSED_MS, () => {
                this._lingerId = 0;
                this.lingering = false;
                this._onChange();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._onChange();
    }

    _stopLinger() {
        if (this._lingerId)
            GLib.source_remove(this._lingerId);
        this._lingerId = 0;
        this.lingering = false;
    }

    get visible() {
        return Boolean(this._proxy) && (this.status === 'Playing' || this.lingering);
    }

    _call(method, args = null) {
        if (this._proxy)
            this._proxy.call(method, args, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    playPause() {
        this._call('PlayPause');
    }

    next() {
        this._call('Next');
    }

    previous() {
        this._call('Previous');
    }

    // Position does not announce changes: it has to be asked.
    fetchPosition(callback) {
        Gio.DBus.session.call(this.busName, MPRIS_PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']), null, Gio.DBusCallFlags.NONE, -1, this._cancellable,
            (bus, result) => {
                try {
                    callback(Number(bus.call_finish(result).deepUnpack()[0].deepUnpack()));
                } catch (e) {
                    callback(null);
                }
            });
    }

    seek(fraction) {
        if (this.canSeek && this.trackId)
            this._call('SetPosition', new GLib.Variant('(ox)', [this.trackId, Math.round(fraction * this.length)]));
    }

    destroy() {
        this._stopLinger();
        this._cancellable.cancel();
        this._proxy = null;
    }
}

class MediaPlayers {
    constructor() {
        this._players = new Map();
        this._subscription = Gio.DBus.session.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
            'NameOwnerChanged', '/org/freedesktop/DBus', MPRIS, Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_c, _s, _p, _i, _sig, params) => {
                const [name, , owner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;
                if (owner)
                    this._add(name);
                else
                    this._remove(name);
            });
        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames',
            null, null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    bus.call_finish(result).deepUnpack()[0].filter(n => n.startsWith(MPRIS_PREFIX)).forEach(n => this._add(n));
                } catch (e) {
                    global.logError(`Macify: MPRIS: ${e.message}`);
                }
            });
    }

    _add(name) {
        if (!this._players.has(name))
            this._players.set(name, new Player(name, () => this.emit('changed')));
    }

    _remove(name) {
        const player = this._players.get(name);
        if (!player)
            return;
        if (this._selected === player)
            this._selected = null;
        player.destroy();
        this._players.delete(name);
        this.emit('changed');
    }

    // Playing or recently paused, the last one played first.
    get visible() {
        return [...this._players.values()].filter(p => p.visible)
            .sort((a, b) => (b.playedAt || 0) - (a.playedAt || 0));
    }

    // The one under control: the one picked, or the last one that played.
    get active() {
        const visible = this.visible;
        return visible.includes(this._selected) ? this._selected : visible[0] || null;
    }

    select(player) {
        this._selected = player;
        this.emit('changed');
    }

    destroy() {
        Gio.DBus.session.signal_unsubscribe(this._subscription);
        this._players.forEach(player => player.destroy());
        this._players.clear();
    }
}
Signals.addSignalMethods(MediaPlayers.prototype);

// ---------- Dictado ----------

class DictadoStatus {
    constructor() {
        this.dictation = 'idle';        // idle | recording | processing
        this.transcription = 'idle';    // idle | recording
        this.started = 0;
        this.level = 0;
        const bus = Gio.DBus.session;
        this._signals = [
            bus.signal_subscribe(DICTADO, DICTADO_IFACE, 'StateChanged', DICTADO_PATH, null, Gio.DBusSignalFlags.NONE,
                (...args) => this._onState(args[5].deepUnpack())),
            bus.signal_subscribe(DICTADO, DICTADO_IFACE, 'Level', DICTADO_PATH, null, Gio.DBusSignalFlags.NONE,
                (...args) => {
                    this.level = Math.max(0, Math.min(1, args[5].deepUnpack()[0]));
                    this.emit('level');
                }),
        ];
        this._watch = Gio.bus_watch_name(Gio.BusType.SESSION, DICTADO, Gio.BusNameWatcherFlags.NONE,
            () => this._readState(), () => this._onState(['idle', 'idle']));
    }

    _readState() {
        Gio.DBus.session.call(DICTADO, DICTADO_PATH, 'org.freedesktop.DBus.Properties', 'GetAll',
            new GLib.Variant('(s)', [DICTADO_IFACE]), null, Gio.DBusCallFlags.NO_AUTO_START, 3000, null,
            (bus, result) => {
                try {
                    const props = bus.call_finish(result).deepUnpack()[0];
                    this.started = Number(unpack(props.TranscriptionStarted) || 0);
                    this._onState([unpack(props.Dictation) || 'idle', unpack(props.Transcription) || 'idle']);
                } catch (e) {
                    // no service: idle
                }
            });
    }

    _onState([dictation, transcription]) {
        if (transcription === 'recording' && !this.started)
            this.started = Date.now();
        if (transcription !== 'recording')
            this.started = 0;
        if (dictation !== 'recording')
            this.level = 0;
        this.dictation = dictation;
        this.transcription = transcription;
        this.emit('changed');
    }

    // A click on the island: finish the dictation (and type it) or stop the transcription.
    stop() {
        const method = this.dictation === 'recording' ? 'StopDictation'
            : this.transcription === 'recording' ? 'StopTranscription' : null;
        if (method) {
            Gio.DBus.session.call(DICTADO, DICTADO_PATH, DICTADO_IFACE, method, null, null,
                Gio.DBusCallFlags.NO_AUTO_START, 5000, null, null);
        }
    }

    destroy() {
        this._signals.forEach(id => Gio.DBus.session.signal_unsubscribe(id));
        Gio.bus_unwatch_name(this._watch);
    }
}
Signals.addSignalMethods(DictadoStatus.prototype);

// ---------- Now Playing ----------

function textLabel(style) {
    const label = new St.Label({style_class: style, x_expand: true});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

function iconButton(icon, size, action) {
    const button = new St.Button({style_class: 'macify-np-button', reactive: true, can_focus: true, track_hover: true});
    button.set_child(new St.Icon({icon_name: icon, icon_type: St.IconType.SYMBOLIC, icon_size: size}));
    button.connect('clicked', action);
    return button;
}

function slider(onChange) {
    const control = new Slider.Slider(0);
    control.actor.add_style_class_name('macify-np-slider');
    control.actor.x_expand = true;
    control.connect('value-changed', (_s, value) => !control._macifySyncing && onChange(value));
    return control;
}

function setSlider(control, value) {
    if (control._dragging)
        return;
    control._macifySyncing = true;
    control.setValue(Math.max(0, Math.min(1, value)));
    control._macifySyncing = false;
}

class NowPlaying {
    constructor(menu, live) {
        this._live = live;
        this._player = null;
        const item = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false});
        item.actor.add_style_class_name('macify-np');
        const box = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'macify-np-box'});

        // With several apps playing (a course and the music), pick which one to control.
        this._sources = new St.BoxLayout({style_class: 'macify-np-sources'});

        const header = new St.BoxLayout({style_class: 'macify-np-header'});
        this._art = new St.Icon({style_class: 'macify-np-art', icon_size: 56, icon_name: 'audio-x-generic'});
        const titles = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._title = textLabel('macify-np-title');
        this._artist = textLabel('macify-np-artist');
        this._app = textLabel('macify-np-app');
        [this._title, this._artist, this._app].forEach(l => titles.add_actor(l));
        header.add_actor(this._art);
        header.add_actor(titles);

        this._progress = slider(() => {});
        this._progress.connect('drag-end', () => this._player && this._player.seek(this._progress._value));
        const times = new St.BoxLayout({style_class: 'macify-np-times'});
        this._elapsed = new St.Label({style_class: 'macify-np-time', x_expand: true});
        this._remaining = new St.Label({style_class: 'macify-np-time'});
        times.add_actor(this._elapsed);
        times.add_actor(this._remaining);

        const controls = new St.BoxLayout({style_class: 'macify-np-controls', x_align: Clutter.ActorAlign.CENTER});
        this._previous = iconButton('media-skip-backward-symbolic', 20, () => this._player && this._player.previous());
        this._play = iconButton('media-playback-pause-symbolic', 26, () => this._player && this._player.playPause());
        this._next = iconButton('media-skip-forward-symbolic', 20, () => this._player && this._player.next());
        [this._previous, this._play, this._next].forEach(b => controls.add_actor(b));

        // One volume per app that is playing, without touching the system volume.
        this._streams = new St.BoxLayout({vertical: true, style_class: 'macify-np-streams'});

        this._volumeRow = new St.BoxLayout({style_class: 'macify-np-volume'});
        this._volume = slider(value => live.setLevel(value * live.maxLevel));
        this._volumeRow.add_actor(new St.Icon({icon_name: 'audio-volume-low-symbolic', icon_type: St.IconType.SYMBOLIC,
            icon_size: 16, y_align: Clutter.ActorAlign.CENTER}));
        this._volumeRow.add_actor(this._volume.actor);
        this._volumeRow.add_actor(new St.Label({text: 'System', style_class: 'macify-np-volume-label',
            y_align: Clutter.ActorAlign.CENTER}));

        [this._sources, header, this._progress.actor, times, controls, this._streams, this._volumeRow]
            .forEach(w => box.add_actor(w));
        item.addActor(box, {expand: true, span: -1});
        menu.addMenuItem(item);
        menu.connect('open-state-changed', (_m, open) => (open ? this._startTicking() : this._stopTicking()));
    }

    show(player, players) {
        this._player = player;
        if (!player)
            return;
        this._sources.destroy_all_children();
        this._sources.visible = players.length > 1;
        for (const other of players) {
            const button = new St.Button({label: other.appName, style_class: 'macify-np-source', reactive: true,
                can_focus: true, track_hover: true});
            button.change_style_pseudo_class('checked', other === player);
            button.connect('clicked', () => this._live.players.select(other));
            this._sources.add_actor(button);
        }
        if (player.art)
            this._art.gicon = player.art;
        else
            this._art.icon_name = 'audio-x-generic';
        this._title.text = player.title || player.appName;
        this._artist.text = player.artist;
        this._artist.visible = Boolean(player.artist);
        this._app.text = player.appName;
        this._play.child.icon_name = player.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        for (const [button, can] of [[this._previous, player.canPrevious], [this._next, player.canNext]]) {
            button.reactive = can;
            button.opacity = can ? 255 : 90;
        }
        this._progress.actor.reactive = player.canSeek;
    }

    // Each sound an app is making (a browser tab, a player, a call) with its own volume.
    _syncStreams() {
        this._streams.destroy_all_children();
        const control = this._live.mixer;
        if (!control || control.get_state() !== Cvc.MixerControlState.READY)
            return;
        const appSystem = Cinnamon.AppSystem.get_default();
        const norm = control.get_vol_max_norm();
        for (const stream of control.get_sink_inputs()) {
            if (stream.is_event_stream)
                continue;
            const row = new St.BoxLayout({style_class: 'macify-np-volume macify-np-stream'});
            const id = stream.get_application_id();
            const app = id ? appSystem.lookup_app(`${id}.desktop`) : null;
            const icon = app ? app.create_icon_texture(16)
                : new St.Icon({icon_name: stream.get_icon_name() || 'audio-x-generic-symbolic', icon_size: 16});
            const column = new St.BoxLayout({vertical: true, x_expand: true});
            const name = textLabel('macify-np-stream-name');
            const appName = app ? app.get_name() : (stream.get_description() || stream.get_name() || 'App');
            const title = stream.get_name();
            name.text = title && title !== appName && !/^playback$/i.test(title) ? `${title} · ${appName}` : appName;
            const level = slider(value => {
                stream.volume = Math.round(value * norm);
                if (stream.is_muted && value > 0)
                    stream.change_is_muted(false);
                stream.push_volume();
            });
            setSlider(level, stream.is_muted ? 0 : stream.volume / norm);
            column.add_actor(name);
            column.add_actor(level.actor);
            row.add_actor(icon);
            row.add_actor(column);
            this._streams.add_actor(row);
        }
        this._streams.visible = this._streams.get_n_children() > 0;
    }

    _tick() {
        const player = this._player;
        setSlider(this._volume, this._live.level / this._live.maxLevel);
        this._volumeRow.visible = this._live.hasSink;
        if (!player || !player.length) {
            this._progress.actor.visible = false;
            this._elapsed.text = this._remaining.text = '';
            return;
        }
        this._progress.actor.visible = true;
        player.fetchPosition(position => {
            if (position === null)
                return;
            setSlider(this._progress, position / player.length);
            this._elapsed.text = clock(position);
            this._remaining.text = `−${clock(player.length - position)}`;
        });
    }

    _startTicking() {
        this._syncStreams();
        this._tick();
        if (!this._tickId) {
            this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._tick();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _stopTicking() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
    }

    destroy() {
        this._stopTicking();
    }
}

// ---------- the island ----------

class MacifyLive extends Applet.Applet {
    constructor(orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);
        this.actor.add_style_class_name('macify-live');
        this._startedAt = GLib.get_monotonic_time();
        this._event = null;
        this._timers = new Set();

        this.pill = new St.BoxLayout({style_class: 'macify-island', reactive: true, track_hover: true,
            y_align: Clutter.ActorAlign.CENTER});
        this.pill.set_pivot_point(0.5, 0.5);
        this.icon = new St.Icon({style_class: 'macify-island-icon', icon_size: 16, y_align: Clutter.ActorAlign.CENTER});
        this.label = new St.Label({style_class: 'macify-island-label', y_align: Clutter.ActorAlign.CENTER});
        this.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        // Plain actors: small styled St widgets get a broken height inside Cinnamon's panel.
        this.bars = new Clutter.Actor({width: 4 * 3 + 3 * 2, height: 12, y_align: Clutter.ActorAlign.CENTER});
        this.barActors = RESTING_BARS.map((scale, i) => {
            const bar = new Clutter.Actor({x: i * 5, y: 0, width: 3, height: 12,
                background_color: new Clutter.Color(BAR_COLOR)});
            bar.set_pivot_point(0.5, 1);
            bar.scale_y = scale;
            this.bars.add_child(bar);
            return bar;
        });
        [this.icon, this.label, this.bars].forEach(w => this.pill.add_actor(w));
        this.actor.add_actor(this.pill);
        this.actor.hide();

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menu.actor.add_style_class_name('macify-np-menu');
        this.menuManager.addMenu(this.menu);

        this.players = new MediaPlayers();
        this._nowPlaying = new NowPlaying(this.menu, this);
        this._playersId = this.players.connect('changed', () => this._render());
        this._dictado = new DictadoStatus();
        this._dictadoIds = [this._dictado.connect('changed', () => this._render()),
            this._dictado.connect('level', () => this._showLevel())];
        this.actor.connect('scroll-event', (_a, event) => this._onScroll(event));
        this.pill.connect('enter-event', () => this._wakeBars());

        this._soundSettings = new Gio.Settings({schema_id: 'org.cinnamon.desktop.sound'});
        this.mixer = new Cvc.MixerControl({name: 'Macify Live Activities'});
        this.mixer.open();
        this._watchPower();
        this._watchNetwork();
    }

    on_applet_clicked() {
        if (this._clickAction)
            this._clickAction();
        else if (this.players.active)
            this.menu.toggle();
    }

    // ---------- system volume ----------

    get hasSink() {
        return this.mixer.get_state() === Cvc.MixerControlState.READY && Boolean(this.mixer.get_default_sink());
    }

    get maxLevel() {
        const norm = this.mixer.get_vol_max_norm();
        return (this._soundSettings.get_boolean('allow-amplified-volume') ? this.mixer.get_vol_max_amplified() : norm) / norm;
    }

    get level() {
        if (!this.hasSink)
            return 0;
        const sink = this.mixer.get_default_sink();
        return sink.is_muted ? 0 : sink.volume / this.mixer.get_vol_max_norm();
    }

    setLevel(value) {
        if (!this.hasSink)
            return;
        const sink = this.mixer.get_default_sink();
        const level = Math.max(0, Math.min(this.maxLevel, value));
        sink.volume = Math.round(level * this.mixer.get_vol_max_norm());
        sink.change_is_muted(level <= 0);
        sink.push_volume();
    }

    _onScroll(event) {
        if (!this.players.active || !this.hasSink)
            return Clutter.EVENT_PROPAGATE;
        const direction = event.get_scroll_direction();
        if (direction === Clutter.ScrollDirection.UP)
            this.setLevel(this.level + VOLUME_STEP);
        else if (direction === Clutter.ScrollDirection.DOWN)
            this.setLevel(this.level - VOLUME_STEP);
        return Clutter.EVENT_STOP;
    }

    // ---------- what the pill shows ----------

    _render() {
        const player = this.players.active;
        const event = this._event;
        const voice = this._dictado;
        const dictating = !event && voice.dictation !== 'idle';
        const recording = !event && !dictating && voice.transcription === 'recording';
        const busy = dictating || recording;
        if ((!player || busy || event) && this.menu.isOpen)
            this.menu.close();
        this._clickAction = busy ? () => voice.stop() : null;
        this._voiceLook(dictating ? voice.dictation : recording ? 'rec' : null);
        this._tickRec(recording);
        if (event) {
            this._show(event.icon, event.text, false);
        } else if (dictating) {
            const listening = voice.dictation === 'recording';
            this._show(listening ? 'audio-input-microphone-symbolic' : 'document-edit-symbolic',
                listening ? 'Listening…' : 'Writing…', listening);
        } else if (recording) {
            this._show('media-record-symbolic', this._recText(), false);
        } else if (player) {
            this._nowPlaying.show(player, this.players.visible);
            const text = [player.title, player.artist].filter(Boolean).join(' — ') || player.appName;
            this._show(player.art || 'audio-x-generic-symbolic', text, player.status === 'Playing');
            this._wakeBars();
        } else {
            this._hide();
        }
    }

    _voiceLook(state) {
        for (const key of ['recording', 'processing', 'rec']) {
            if (key === state)
                this.pill.add_style_class_name(`macify-island-voice-${key}`);
            else
                this.pill.remove_style_class_name(`macify-island-voice-${key}`);
        }
        const color = new Clutter.Color(state === 'recording' ? VOICE_COLOR : BAR_COLOR);
        this.barActors.forEach(bar => (bar.background_color = color));
    }

    // The bars follow your voice (Dictado sends the level ~10 times a second).
    _showLevel() {
        if (this._dictado.dictation !== 'recording' || !this.bars.visible)
            return;
        this._stopBars();
        const level = Math.min(1, this._dictado.level * 2.5);
        this.barActors.forEach((bar, i) => {
            bar.scale_y = Math.max(0.15, Math.min(1, level * (0.6 + 0.4 * Math.abs(Math.sin(i * 1.7 + level * 9)))));
        });
    }

    _recText() {
        const started = this._dictado.started;
        const seconds = started ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0;
        return `REC · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    }

    _tickRec(on) {
        if (on && !this._recId) {
            this._recId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                if (this._dictado.transcription !== 'recording') {
                    this._recId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this.label.text = this._recText();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!on && this._recId) {
            GLib.source_remove(this._recId);
            this._recId = 0;
        }
    }

    _show(icon, text, moving) {
        if (icon instanceof Gio.Icon)
            this.icon.gicon = icon;
        else
            this.icon.icon_name = icon;
        const changed = this.label.text !== clip(text);
        this.label.text = clip(text);
        this.bars.visible = moving;
        if (!moving)
            this._restBars();
        const pill = this.pill;
        if (this.actor.visible && this._hiding) {
            this._hiding = false;
            pill.remove_all_transitions();
            pill.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        } else if (!this.actor.visible) {
            this.actor.show();
            pill.opacity = 0;
            pill.scale_x = 0.55;
            pill.scale_y = 0.7;
            pill.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: 420, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        } else if (changed) {
            this.label.opacity = 0;
            this.label.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            pill.scale_x = 0.94;
            pill.ease({scale_x: 1, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        }
    }

    _hide() {
        this._restBars();
        if (!this.actor.visible || this._hiding)
            return;
        this._hiding = true;
        this.pill.ease({
            opacity: 0, scale_x: 0.6, scale_y: 0.8, duration: 220, mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (this._hiding && this.pill.opacity === 0)
                    this.actor.hide();
                this._hiding = false;
            },
        });
    }

    // ---------- audio bars ----------
    // One timer changes them 6 times a second while something plays; paused, they rest.

    _wakeBars() {
        if (this._barsId || !this.bars.visible || !this.actor.visible)
            return;
        this._barsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, BARS_STEP_MS, () => {
            if (!this.bars.visible || !this.actor.visible || this._dictado.dictation === 'recording') {
                this._barsId = 0;
                if (this._dictado.dictation !== 'recording')
                    this._restBars();
                return GLib.SOURCE_REMOVE;
            }
            this.barActors.forEach(bar => (bar.scale_y = 0.25 + Math.random() * 0.75));
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopBars() {
        if (this._barsId)
            GLib.source_remove(this._barsId);
        this._barsId = 0;
    }

    _restBars() {
        this._stopBars();
        this.barActors.forEach((bar, i) => (bar.scale_y = RESTING_BARS[i]));
    }

    // ---------- system notices ----------

    _later(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    _flash(icon, text) {
        if ((GLib.get_monotonic_time() - this._startedAt) / 1000 < QUIET_START_MS)
            return;
        this._event = {icon, text};
        this._render();
        if (this._eventId) {
            GLib.source_remove(this._eventId);
            this._timers.delete(this._eventId);
        }
        this._eventId = this._later(EVENT_MS, () => {
            this._eventId = 0;
            this._event = null;
            this._render();
        });
    }

    _watchPower() {
        Gio.DBusProxy.new(Gio.DBus.system, Gio.DBusProxyFlags.NONE, null, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device', null, (_o, result) => {
                try {
                    this._power = Gio.DBusProxy.new_finish(result);
                } catch (e) {
                    return;
                }
                this._powerState = unpack(this._power.get_cached_property('State'));
                this._powerId = this._power.connect('g-properties-changed', () => this._readPower());
            });
    }

    _readPower() {
        if (!unpack(this._power.get_cached_property('IsPresent')))
            return;
        const state = unpack(this._power.get_cached_property('State'));
        const percent = Math.round(unpack(this._power.get_cached_property('Percentage')) || 0);
        const level = Math.min(100, Math.round(percent / 10) * 10);
        const before = this._powerState;
        this._powerState = state;
        if (state !== before) {
            if (state === UPOWER_STATE.CHARGING)
                this._flash(`battery-level-${level}-charging-symbolic`, `Charging · ${percent}%`);
            else if (state === UPOWER_STATE.FULL)
                this._flash('battery-level-100-charged-symbolic', 'Fully Charged');
            else if (state === UPOWER_STATE.DISCHARGING && before !== undefined)
                this._flash(`battery-level-${level}-symbolic`, `On Battery · ${percent}%`);
        }
        // Battery low: once at 20 % and once at 10 %.
        if (state === UPOWER_STATE.DISCHARGING) {
            const step = percent <= 10 ? 10 : percent <= 20 ? 20 : 0;
            if (step && step !== this._lowWarned) {
                this._lowWarned = step;
                this._flash(`battery-level-${step}-symbolic`, `Battery Low · ${percent}%`);
            }
        } else {
            this._lowWarned = 0;
        }
    }

    _watchNetwork() {
        this._monitor = Gio.NetworkMonitor.get_default();
        this._online = this._monitor.network_available;
        this._networkId = this._monitor.connect('network-changed', () => {
            // Wait for it to settle: changing networks sends several signals in a row.
            if (this._networkTimer) {
                GLib.source_remove(this._networkTimer);
                this._timers.delete(this._networkTimer);
            }
            this._networkTimer = this._later(1200, () => {
                this._networkTimer = 0;
                const online = this._monitor.network_available;
                if (online !== this._online) {
                    this._online = online;
                    this._flash(online ? 'network-wireless-signal-excellent-symbolic' : 'network-wireless-offline-symbolic',
                        online ? 'Connected' : 'Offline');
                }
            });
        });
    }

    on_applet_removed_from_panel() {
        this._timers.forEach(id => GLib.source_remove(id));
        this._timers.clear();
        this._tickRec(false);
        this._stopBars();
        if (this._power && this._powerId)
            this._power.disconnect(this._powerId);
        this._monitor.disconnect(this._networkId);
        this.players.disconnect(this._playersId);
        this.players.destroy();
        this._dictadoIds.forEach(id => this._dictado.disconnect(id));
        this._dictado.destroy();
        this._nowPlaying.destroy();
        this.mixer.close();
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MacifyLive(orientation, panelHeight, instanceId);
}
