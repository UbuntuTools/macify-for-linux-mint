// Macify Magic Lamp for Cinnamon: windows minimize into their Dock icon like the macOS genie.
//
// The window bends as it goes: its bottom rows reach the icon first and narrow to the icon's
// width, the rest follow. Restoring plays it backwards. The icon is where the Dock says the
// window lives (Meta.Window icon geometry); without one, the bottom centre of the screen.
//
// Cinnamon animates minimize in its window manager; while this extension is on, that handler is
// blocked and this one runs instead. Turning the extension off unblocks it.

const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const GObject = imports.gi.GObject;
const Main = imports.ui.main;
const Meta = imports.gi.Meta;

const DURATION_MS = 420;
const FRAME_MS = 16;
const TILES_X = 6;
const TILES_Y = 48;
const LAG = 0.45;           // how much later the top row starts moving than the bottom row

function clamp(value) {
    return Math.max(0, Math.min(1, value));
}

function smooth(value) {
    const t = clamp(value);
    return t * t * (3 - 2 * t);
}

const LampEffect = GObject.registerClass(
class LampEffect extends Clutter.DeformEffect {
    _init(window, icon) {
        super._init();
        this.progress = 0;
        this._window = window;   // {x, y, width, height} on screen
        this._icon = icon;
        this.set_n_tiles(TILES_X, TILES_Y);
    }

    setProgress(progress) {
        this.progress = progress;
        this.invalidate();
    }

    vfunc_deform_vertex(width, height, vertex) {
        const p = this.progress;
        if (p <= 0)
            return;
        const win = this._window;
        const icon = this._icon;
        const u = vertex.tx;
        const v = vertex.ty;
        // Where this row is now and where it ends, on screen.
        const start = win.y + v * win.height;
        const end = icon.y + v * icon.height;
        const k = smooth((p - (1 - v) * LAG) / (1 - LAG));
        const y = start + (end - start) * k * k;
        // The lower the row is on its way to the icon, the closer to the icon's width.
        const travel = Math.max(1, icon.y - win.y);
        const squeeze = smooth(Math.min(1, p * 2.2)) * smooth((y - win.y) / travel);
        const left = win.x + (icon.x - win.x) * squeeze;
        const right = win.x + win.width + (icon.x + icon.width - win.x - win.width) * squeeze;
        const x = left + (right - left) * u;
        vertex.x = (x - win.x) * width / win.width;
        vertex.y = (y - win.y) * height / win.height;
    }
});

function iconRect(actor) {
    const [ok, geom] = actor.meta_window.get_icon_geometry();
    if (ok && geom.width > 0)
        return {x: geom.x, y: geom.y, width: geom.width, height: geom.height};
    const area = actor.meta_window.get_work_area_current_monitor();
    return {x: area.x + area.width / 2 - 24, y: area.y + area.height, width: 48, height: 48};
}

class MagicLamp {
    constructor() {
        this._running = new Map();
        const wm = Main.wm._cinnamonwm;
        this._wm = wm;
        // Cinnamon's own handlers: blocked while the lamp is on.
        this._blocked = ['minimize', 'unminimize']
            .map(signal => GObject.signal_handler_find(wm, {signalId: signal}))
            .filter(id => id);
        this._blocked.forEach(id => GObject.signal_handler_block(wm, id));
        this._ids = [
            wm.connect('minimize', (_wm, actor) => this._animate(actor, true)),
            wm.connect('unminimize', (_wm, actor) => this._animate(actor, false)),
            wm.connect('kill-window-effects', (_wm, actor) => this._finish(actor)),
        ];
    }

    _shouldAnimate(actor) {
        return Main.animations_enabled && global.settings.get_boolean('desktop-effects') &&
            actor.meta_window.get_window_type() === Meta.WindowType.NORMAL;
    }

    _animate(actor, minimizing) {
        Main.soundManager.play('minimize');
        try {
            if (this._shouldAnimate(actor)) {
                this._start(actor, minimizing);
                return;
            }
        } catch (e) {
            global.logError(`Macify Magic Lamp: ${e.message}`);
            this._finish(actor);
        }
        // Never leave a window half minimized: Cinnamon waits for this.
        if (!this._running.has(actor))
            this._complete(actor, minimizing);
    }

    _start(actor, minimizing) {
        this._finish(actor);
        const rect = actor.meta_window.get_buffer_rect();
        actor.set_position(rect.x, rect.y);
        const effect = new LampEffect({x: rect.x, y: rect.y, width: actor.width, height: actor.height}, iconRect(actor));
        actor.add_effect_with_name('macify-magic-lamp', effect);
        // Over the other windows while it moves, as on a Mac.
        const parent = actor.get_parent();
        if (parent)
            parent.set_child_above_sibling(actor, null);
        if (!minimizing) {
            effect.setProgress(1);
            actor.show();
        }
        // Cinnamon's "window effect speed" setting applies here too.
        const duration = DURATION_MS * (Main.wm.window_effect_multiplier || 1) * 1000;
        const started = GLib.get_monotonic_time();
        const run = {effect, minimizing, id: 0};
        run.id = GLib.timeout_add(GLib.PRIORITY_HIGH, FRAME_MS, () => {
            const t = Math.min(1, (GLib.get_monotonic_time() - started) / duration);
            effect.setProgress(minimizing ? t : 1 - t);
            if (t < 1)
                return GLib.SOURCE_CONTINUE;
            run.id = 0;
            this._finish(actor);
            return GLib.SOURCE_REMOVE;
        });
        this._running.set(actor, run);
    }

    _complete(actor, minimizing) {
        if (minimizing)
            this._wm.completed_minimize(actor);
        else
            this._wm.completed_unminimize(actor);
    }

    _finish(actor) {
        const run = this._running.get(actor);
        if (!run)
            return;
        this._running.delete(actor);
        if (run.id)
            GLib.source_remove(run.id);
        actor.remove_effect(run.effect);
        const rect = actor.meta_window.get_buffer_rect();
        actor.set_position(rect.x, rect.y);
        this._complete(actor, run.minimizing);
    }

    destroy() {
        [...this._running.keys()].forEach(actor => this._finish(actor));
        this._ids.forEach(id => this._wm.disconnect(id));
        this._blocked.forEach(id => GObject.signal_handler_unblock(this._wm, id));
    }
}

let lamp = null;

function init(_metadata) {
}

function enable() {
    lamp = new MagicLamp();
}

function disable() {
    if (lamp)
        lamp.destroy();
    lamp = null;
}
