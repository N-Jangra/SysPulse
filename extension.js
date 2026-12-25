// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {parseCpuStat, cpuPercent, parseMeminfo, parseLoadavg, parseTemperature, parseNvidiaSmi, formatBytes} from './sampler.js';

const BAR_WIDTH = 284;
const COLORS = {
    dark: {ok: '#33d17a', warn: '#f6d32d', hot: '#ff7800', crit: '#e01b24'},
    light: {ok: '#26a269', warn: '#c68a00', hot: '#e66100', crit: '#c01c28'},
};

// Resolves to null when the file cannot be read or the read is cancelled.
function readText(path, cancellable) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
            try {
                const [, bytes] = file.load_contents_finish(result);
                resolve(new TextDecoder().decode(bytes));
            } catch (_) { resolve(null); }
        });
    });
}

async function discoverTemperatureSensors(cancellable) {
    const sensors = [];
    let dirs;
    try { dirs = Gio.File.new_for_path('/sys/class/thermal').enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null); } catch (_) { dirs = null; }
    if (dirs) {
        let info;
        while ((info = dirs.next_file(null))) {
            const name = info.get_name();
            if (!name.startsWith('thermal_zone')) continue;
            const root = `/sys/class/thermal/${name}`;
            const type = (await readText(`${root}/type`, cancellable) ?? name).trim().replaceAll('_', ' ');
            sensors.push({path: `${root}/temp`, name: `${type} · ${name}`});
        }
        dirs.close(null);
    }
    try {
        const hw = Gio.File.new_for_path('/sys/class/hwmon').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let device;
        while ((device = hw.next_file(null))) {
            const base = `/sys/class/hwmon/${device.get_name()}`;
            let entries;
            try { entries = Gio.File.new_for_path(base).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null); } catch (_) { continue; }
            const names = [];
            let entry;
            while ((entry = entries.next_file(null))) names.push(entry.get_name());
            entries.close(null);
            const indices = [...new Set(names.flatMap(name => {
                const match = /^temp(\d+)_input$/.exec(name);
                return match ? [Number(match[1])] : [];
            }))].sort((a, b) => a - b);
            for (const i of indices) {
                const label = (await readText(`${base}/temp${i}_label`, cancellable) ?? '').trim();
                const chip = (await readText(`${base}/name`, cancellable) ?? '').trim() || device.get_name();
                sensors.push({path: `${base}/temp${i}_input`, name: `${chip}${label ? ` · ${label}` : ` · temp${i}`}`});
            }
        }
        hw.close(null);
    } catch (_) { /* No accessible hwmon sensors */ }
    const unique = new Map();
    for (const sensor of sensors) {
        let identity = sensor.path;
        if (!unique.has(identity)) unique.set(identity, sensor);
    }
    return [...unique.values()].sort((a, b) => {
        const priority = name => /cpu|package|tctl|x86_pkg|coretemp|gpu/i.test(name) ? 0 : 1;
        return priority(a.name) - priority(b.name);
    }).slice(0, 32);
}

// Asynchronous, so a slow sensor driver cannot stall the Shell.
function readTemperatures(sensors, cancellable, callback) {
    const results = new Array(sensors.length).fill(null);
    let remaining = sensors.length;
    if (!remaining) callback([]);
    sensors.forEach((sensor, i) => {
        Gio.File.new_for_path(sensor.path).load_contents_async(cancellable, (file, result) => {
            try {
                const [, bytes] = file.load_contents_finish(result);
                const temp = parseTemperature(new TextDecoder().decode(bytes));
                if (temp !== null && temp > -20 && temp < 200) results[i] = {name: sensor.name, temp};
            } catch (_) { /* unreadable or cancelled */ }
            if (--remaining === 0) callback(results.filter(Boolean));
        });
    });
}

function spawnOutput(argv, pending, callback) {
    try {
        const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const job = {proc, cancellable: new Gio.Cancellable(), timeout: 0};
        job.timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            job.timeout = 0;
            try { proc.force_exit(); } catch (_) { /* Process already exited */ }
            job.cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });
        pending.add(job);
        proc.communicate_utf8_async(null, job.cancellable, (p, result) => {
            if (job.timeout) GLib.source_remove(job.timeout);
            job.timeout = 0;
            pending.delete(job);
            try { const [, output] = p.communicate_utf8_finish(result); callback(p.get_successful() ? output : null); } catch (_) { callback(null); }
        });
    } catch (_) { callback(null); }
}

// runtime_status files of the NVIDIA display devices, to avoid waking a sleeping GPU.
async function discoverNvidiaPowerFiles(cancellable) {
    const files = [];
    try {
        const devices = Gio.File.new_for_path('/sys/bus/pci/devices').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = devices.next_file(null))) {
            const root = `/sys/bus/pci/devices/${info.get_name()}`;
            if ((await readText(`${root}/vendor`, cancellable))?.trim() === '0x10de' &&
                (await readText(`${root}/class`, cancellable))?.startsWith('0x03'))
                files.push(`${root}/power/runtime_status`);
        }
        devices.close(null);
    } catch (_) { /* No PCI information: query as usual */ }
    return files;
}

export default class SysPulseExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._destroyed = false;
        this._cpu = null;
        this._cpuSnapshots = [];
        this._gpu = null;
        this._memory = null;
        this._load = null;
        this._light = false;
        this._menuIsOpen = false;
        this._lastGpuQuery = 0;
        this._timer = 0;
        this._pending = new Set();
        this._sensorCancellable = new Gio.Cancellable();
        this._temperaturesInFlight = false;
        this._gpuInFlight = false;
        this._gpuAsleep = false;
        this._gpuStaysAwake = false;
        this._hasNvidiaSmi = GLib.find_program_in_path('nvidia-smi') !== null;
        this._gpuPowerFiles = [];
        this._temperatures = [];
        this._temperatureSensors = [];
        this._sampleInFlight = false;
        this._cpuCount = Math.max(1, GLib.get_num_processors());
        this._createIndicator();
        this._systemSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._schemeSignal = this._systemSettings.connect('changed::color-scheme', () => this._applyTheme());
        this._settingsSignal = this._settings.connect('changed', (_s, key) => this._onSettingsChanged(key));
        this._applyTheme();
        this._restartTimer();
        this._discoverHardware();
    }

    async _discoverHardware() {
        const cancellable = this._sensorCancellable;
        const powerFiles = await discoverNvidiaPowerFiles(cancellable);
        const sensors = await discoverTemperatureSensors(cancellable);
        if (cancellable.is_cancelled()) return;
        this._gpuPowerFiles = powerFiles;
        const pkg = sensors.find(s => /package|tctl|tdie|x86.pkg/i.test(s.name));
        const cores = sensors.filter(s => /cpu|coretemp|k10temp|core/i.test(s.name)).slice(0, 16);
        // Never present an unrelated sensor (disk, Wi-Fi) as the CPU temperature.
        this._temperatureSensors = pkg ? [pkg] : cores.length ? cores : sensors.filter(s => /acpitz/i.test(s.name)).slice(0, 1);
        this._sample();
    }

    _createIndicator() {
        this._menuOpenSignal = 0;
        this._barLayout = null;
        this._rowLayout = null;
        this._indicator = new PanelMenu.Button(0.5, 'SysPulse', false);
        this._indicator.add_style_class_name('syspulse-indicator');
        this._indicatorContent = new St.BoxLayout({style_class: 'syspulse-indicator-content', y_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._indicator.add_child(this._indicatorContent);

        this._menuBox = new St.BoxLayout({vertical: true, style_class: 'syspulse-menu'});
        this._buildHeader();
        this._card = new St.BoxLayout({vertical: true, style_class: 'syspulse-card'});
        this._menuBox.add_child(this._card);
        const footer = new St.BoxLayout({style_class: 'syspulse-footer'});
        this._updated = new St.Label({text: 'Waiting for readings', style_class: 'syspulse-footer-text', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        footer.add_child(this._updated);
        this._intervalLabel = new St.Label({text: `${this._settings.get_uint('interval-seconds')}s interval`, style_class: 'syspulse-footer-text', y_align: Clutter.ActorAlign.CENTER});
        footer.add_child(this._intervalLabel);
        this._menuBox.add_child(footer);

        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'syspulse-content-item'});
        item.remove_style_class_name('popup-inactive-menu-item');
        item.add_child(this._menuBox);
        this._indicator.menu.addMenuItem(item);
        this._indicator.menu.box.add_style_class_name('syspulse-box');
        this._placeIndicator(this._settings.get_string('indicator-position'));
        this._menuOpenSignal = this._indicator.menu.connect('open-state-changed', (_menu, open) => {
            this._menuIsOpen = open;
            if (!open) {
                // A reading that is no longer refreshed must not drive the status dot.
                if (!this._needsGpu()) { this._gpu = null; this._updateIndicator(); }
                return;
            }
            this._render();
            if (GLib.get_monotonic_time() - this._lastGpuQuery > 3_000_000) { this._lastGpuQuery = 0; this._sample(); }
        });
    }

    _buildHeader() {
        const header = new St.BoxLayout({style_class: 'syspulse-header'});
        const title = new St.BoxLayout({style_class: 'syspulse-title-group', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        title.add_child(new St.Label({text: 'System Resources', style_class: 'syspulse-heading', y_align: Clutter.ActorAlign.CENTER}));
        this._healthBadge = new St.Label({text: 'Normal', style_class: 'syspulse-health normal', y_align: Clutter.ActorAlign.CENTER});
        title.add_child(this._healthBadge);
        header.add_child(title);
        const actions = new St.BoxLayout({style_class: 'syspulse-header-actions', y_align: Clutter.ActorAlign.CENTER});
        const button = (icon, name, cb) => {
            const b = new St.Button({style_class: 'syspulse-icon-button', can_focus: true, child: new St.Icon({icon_name: icon, icon_size: 15})});
            b.accessible_name = name;
            b.connect('clicked', cb);
            actions.add_child(b);
        };
        button('view-refresh-symbolic', 'Refresh readings', () => { this._lastGpuQuery = 0; this._sample(); });
        button('emblem-system-symbolic', 'Open preferences', () => this.openPreferences());
        header.add_child(actions);
        this._menuBox.add_child(header);
    }

    _applyTheme() {
        if (!this._indicator) return;
        const choice = this._settings.get_string('color-scheme');
        const system = this._systemSettings?.get_string('color-scheme') ?? 'prefer-dark';
        this._light = choice === 'light' || (choice === 'system' && system === 'prefer-light');
        for (const actor of [this._indicator.menu.box, this._indicator.menu.actor]) {
            if (this._light) actor.add_style_class_name('sp-light');
            else actor.remove_style_class_name('sp-light');
        }
        this._updateIndicator();
        if (this._menuIsOpen) this._render();
    }

    _placeIndicator(placement) {
        const statusArea = Main.panel.statusArea;
        const anchors = {
            'before-activities': ['left', statusArea.activities, false],
            'after-activities': ['left', statusArea.activities, true],
            'before-calendar': ['center', statusArea.dateMenu, false],
            'after-calendar': ['center', statusArea.dateMenu, true],
            'before-quick-settings': ['right', statusArea.quickSettings, false],
            'start-of-right': ['right', null, false],
        };
        const [boxName, anchor, after] = anchors[placement] ?? anchors['after-activities'];
        const box = boxName === 'left' ? Main.panel._leftBox : boxName === 'center' ? Main.panel._centerBox : Main.panel._rightBox;
        let child = anchor;
        while (child && child.get_parent?.() !== box) child = child.get_parent?.() ?? null;
        const children = box?.get_children?.() ?? [];
        let position = child ? children.indexOf(child) : -1;
        if (placement === 'start-of-right') position = 0;
        else if (position < 0) position = boxName === 'right' ? children.length : 0;
        else if (after) position++;
        Main.panel.addToStatusArea(this.uuid, this._indicator, position, boxName);
    }

    _onSettingsChanged(key) {
        if (key === 'indicator-position') {
            if (this._indicator) {
                if (this._menuOpenSignal) this._indicator.menu.disconnect(this._menuOpenSignal);
                this._indicator.destroy();
                this._indicator = null;
            }
            this._createIndicator();
            this._applyTheme();
            return;
        }
        if (key === 'color-scheme') this._applyTheme();
        if (key === 'interval-seconds') this._restartTimer();
        if (key === 'show-gpu' || key === 'topbar-preset') { this._lastGpuQuery = 0; this._sample(); }
        this._updateIndicator();
        if (this._menuIsOpen) this._render();
    }

    _cpuTemperature() {
        // Package sensor when present; otherwise the hottest CPU core.
        return this._temperatures.length ? Math.max(...this._temperatures.map(t => t.temp)) : null;
    }

    _gpuInfo() {
        return this._gpu?.find(item => Number.isFinite(item.utilization) || Number.isFinite(item.temperature)) ?? null;
    }

    _gpuTemperature() {
        const t = this._gpuInfo()?.temperature;
        return Number.isFinite(t) ? t : null;
    }

    _bytes(value) {
        return formatBytes(value, this._settings.get_string('unit-system') === 'decimal' ? 1000 : 1024);
    }

    _ramPercent() {
        return this._memory ? 100 * this._memory.used / this._memory.total : null;
    }

    _levelColor(pct) {
        const c = this._light ? COLORS.light : COLORS.dark;
        return pct >= 85 ? c.crit : pct >= 70 ? c.hot : pct >= 50 ? c.warn : c.ok;
    }

    _healthClass() {
        const gpu = this._gpuInfo()?.utilization;
        const values = [this._cpu, this._ramPercent(), gpu].filter(Number.isFinite);
        const temps = [this._cpuTemperature(), this._gpuTemperature()].filter(Number.isFinite);
        if (values.some(v => v >= 90) || temps.some(t => t >= 90)) return 'hot';
        if (values.some(v => v >= 75) || temps.some(t => t >= 80)) return 'warm';
        return 'normal';
    }

    _updateIndicator() {
        if (!this._indicatorContent || !this._settings) return;
        const preset = this._settings.get_string('topbar-preset');
        const pct = v => Number.isFinite(v) ? `${Math.round(v)}%` : '—';
        const deg = v => Number.isFinite(v) ? ` ${Math.round(v)}°` : '';
        const cpuT = this._cpuTemperature();
        const gpu = this._gpuInfo();
        const segments = [];
        segments.push(['CPU', pct(this._cpu) + (preset === 'full' ? deg(cpuT) : '')]);
        segments.push(['RAM', pct(this._ramPercent())]);
        if (preset === 'balanced' && Number.isFinite(cpuT)) segments.push(['', `${Math.round(cpuT)}°`]);
        if (preset === 'full' && !gpu && this._gpuAsleep) segments.push(['GPU', 'off']);
        if (preset === 'full' && gpu) segments.push(['GPU', pct(gpu.utilization) + deg(gpu.temperature)]);

        const color = (this._light ? COLORS.light : COLORS.dark)[{normal: 'ok', warm: 'warn', hot: 'crit'}[this._healthClass()]];
        const font = this._settings.get_string('indicator-font-family');
        const weight = this._settings.get_boolean('indicator-font-bold') ? 'bold' : 'normal';
        const size = this._settings.get_uint('indicator-font-size');
        const safeFont = font === 'system' ? 'inherit' : `'${font.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
        const style = `font-family: ${safeFont}; font-weight: ${weight}; font-size: ${size}px;`;

        const layout = JSON.stringify([style, segments.map(([name]) => name)]);
        if (this._barLayout !== layout) {
            this._barLayout = layout;
            this._indicatorContent.destroy_all_children();
            const mk = (text, cls) => {
                const label = new St.Label({text, style_class: cls, y_align: Clutter.ActorAlign.CENTER});
                label.set_style(style);
                return label;
            };
            this._dot = new St.Widget({style_class: 'syspulse-indicator-dot', y_align: Clutter.ActorAlign.CENTER});
            this._dotColor = null;
            this._indicatorContent.add_child(this._dot);
            this._barValues = segments.map(([name, value], i) => {
                if (i > 0) this._indicatorContent.add_child(mk('·', 'syspulse-tb-sep'));
                const seg = new St.BoxLayout({style_class: 'syspulse-tb-segment', y_align: Clutter.ActorAlign.CENTER});
                if (name) seg.add_child(mk(name, 'syspulse-tb-muted'));
                const label = mk(value, 'syspulse-tb-value');
                seg.add_child(label);
                this._indicatorContent.add_child(seg);
                return label;
            });
        }
        if (this._dotColor !== color) {
            this._dotColor = color;
            this._dot.set_style(`background-color: ${color};`);
        }
        segments.forEach(([, value], i) => {
            if (this._barValues[i].text !== value) this._barValues[i].text = value;
        });
        this._indicatorContent.accessible_name = segments.map(([n, v]) => `${n} ${v}`.trim()).join(', ');
    }

    _restartTimer() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
        if (this._destroyed) return;
        const seconds = this._settings.get_uint('interval-seconds');
        this._intervalLabel.text = `${seconds}s interval`;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._sample(); return GLib.SOURCE_CONTINUE;
        });
    }

    _needsGpu() {
        return this._settings.get_boolean('show-gpu') && this._menuIsOpen || this._settings.get_string('topbar-preset') === 'full';
    }

    async _sample() {
        if (this._destroyed || this._sampleInFlight) return;
        this._sampleInFlight = true;
        const cancellable = this._sensorCancellable;
        const [stat, meminfo, loadavg] = await Promise.all(
            ['/proc/stat', '/proc/meminfo', '/proc/loadavg'].map(path => readText(path, cancellable)));
        // Cancelled by disable(), even if the extension has been enabled again since.
        if (cancellable.is_cancelled()) return;
        this._sampleInFlight = false;
        const cpu = parseCpuStat(stat ?? '');
        // Average over the last ~2 intervals so the reading is steady, like System Monitor's graph.
        if (cpu) {
            this._cpuSnapshots.push(cpu);
            if (this._cpuSnapshots.length > 3) this._cpuSnapshots.shift();
        }
        this._cpu = this._cpuSnapshots.length > 1 ? cpuPercent(this._cpuSnapshots[0], this._cpuSnapshots[this._cpuSnapshots.length - 1]) : null;
        this._memory = parseMeminfo(meminfo ?? '');
        this._load = parseLoadavg(loadavg ?? '');
        this._sampleTemperatures();
        this._updatedAt = new Date();
        this._refresh();

        this._sampleGpu();
    }

    _sampleTemperatures() {
        if (this._temperaturesInFlight) return;
        this._temperaturesInFlight = true;
        const cancellable = this._sensorCancellable;
        readTemperatures(this._temperatureSensors, cancellable, temperatures => {
            if (cancellable.is_cancelled()) return;
            this._temperaturesInFlight = false;
            this._temperatures = temperatures;
            this._refresh();
        });
    }

    async _sampleGpu() {
        if (!this._needsGpu()) { this._gpu = null; return; }
        if (!this._hasNvidiaSmi) { this._gpu = []; return; }
        const cancellable = this._sensorCancellable;
        const states = await Promise.all(this._gpuPowerFiles.map(path => readText(path, cancellable)));
        // The menu or a setting may have changed while the files were read.
        if (cancellable.is_cancelled() || !this._needsGpu()) return;
        const asleep = states.length > 0 && states.every(state => state?.trim() === 'suspended');
        if (asleep !== this._gpuAsleep) {
            this._gpuAsleep = asleep;
            if (asleep) { this._gpu = null; this._gpuStaysAwake = false; }
            else this._lastGpuQuery = 0; // something woke it: read it now
            this._refresh();
        }
        if (asleep || this._gpuInFlight) return;
        const now = GLib.get_monotonic_time();
        // With the menu closed, an idle GPU gets one longer pause so it can suspend. If it is
        // still awake afterwards, something else is holding it and normal polling resumes.
        const pause = !this._menuIsOpen && !this._gpuStaysAwake && this._gpuPowerFiles.length > 0 &&
            this._gpuInfo()?.utilization === 0;
        const minGap = this._menuIsOpen ? 2_000_000 : pause ? 20_000_000 : 10_000_000;
        if (now - this._lastGpuQuery < minGap - 500_000) return;
        if (pause) this._gpuStaysAwake = true;
        this._lastGpuQuery = now;
        this._gpuInFlight = true;
        const pending = this._pending;
        spawnOutput(['nvidia-smi', '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'], pending, output => {
            // Ignore results that arrive after disable(), even if re-enabled since.
            if (this._destroyed || pending !== this._pending) return;
            this._gpuInFlight = false;
            this._gpu = !this._needsGpu() ? null : output ? parseNvidiaSmi(output) : [];
            // Work on the GPU ends the current idle stretch, so it may be paused again later.
            if (this._gpuInfo()?.utilization > 0) this._gpuStaysAwake = false;
            this._refresh();
        });
    }

    _refresh() {
        this._updateIndicator();
        if (this._menuIsOpen) this._render();
    }

    _addRow(row) {
        row.hasBar = row.bars !== false && Number.isFinite(row.pct);
        this._nextRows.push(row);
    }

    _buildRow({label, tag, parts, hasBar}) {
        const actor = new St.BoxLayout({vertical: true, style_class: 'syspulse-row'});
        const line = new St.BoxLayout({style_class: 'syspulse-line'});
        const left = new St.BoxLayout({x_expand: true, style_class: 'syspulse-label-group', y_align: Clutter.ActorAlign.CENTER});
        left.add_child(new St.Label({text: label, style_class: 'syspulse-label', y_align: Clutter.ActorAlign.CENTER}));
        const widgets = {actor, tag: null, fill: null};
        if (tag) {
            widgets.tag = new St.Label({style_class: 'syspulse-tag', y_align: Clutter.ActorAlign.CENTER});
            left.add_child(widgets.tag);
        }
        line.add_child(left);
        const right = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        widgets.parts = parts.map(([, muted]) => {
            const part = new St.Label({style_class: muted ? 'syspulse-value-muted' : 'syspulse-value', y_align: Clutter.ActorAlign.CENTER});
            right.add_child(part);
            return part;
        });
        line.add_child(right);
        actor.add_child(line);
        if (hasBar) {
            const track = new St.BoxLayout({style_class: 'syspulse-bar-track', x_expand: true, height: 3});
            widgets.fill = new St.Widget({style_class: 'syspulse-bar-fill', y_expand: true});
            track.add_child(widgets.fill);
            actor.add_child(track);
        }
        this._card.add_child(actor);
        return widgets;
    }

    // Rebuild only when the set of rows changes; otherwise just update values.
    _applyRows() {
        const layout = JSON.stringify(this._nextRows.map(r => [r.label, Boolean(r.tag), r.parts.map(p => p[1]), r.hasBar]));
        if (this._rowLayout !== layout) {
            this._rowLayout = layout;
            this._card.destroy_all_children();
            this._rows = this._nextRows.map(row => this._buildRow(row));
        }
        this._nextRows.forEach(({label, tag, parts, pct}, i) => {
            const w = this._rows[i];
            if (w.tag) w.tag.text = tag;
            parts.forEach(([text], j) => { w.parts[j].text = text; });
            if (w.fill) {
                w.fill.set_width(Math.max(3, Math.round(BAR_WIDTH * Math.min(100, Math.max(0, pct)) / 100)));
                w.fill.set_style(`background-color: ${this._levelColor(pct)};`);
            }
            w.actor.accessible_name = `${label}: ${parts.map(p => p[0]).join('')}`;
        });
    }

    _render() {
        if (!this._card) return;
        this._nextRows = [];
        const health = this._healthClass();
        this._healthBadge.text = health === 'hot' ? 'High Load' : health === 'warm' ? 'Elevated' : 'Normal';
        for (const c of ['normal', 'warm', 'hot']) this._healthBadge.remove_style_class_name(c);
        this._healthBadge.add_style_class_name(health);
        const s = this._settings;
        const bars = s.get_boolean('show-bars');
        const sep = [' · ', true];
        const temp = t => Number.isFinite(t) ? [sep, [`${t.toFixed(0)} °C`, false]] : [];

        this._addRow({label: 'CPU', parts: [[Number.isFinite(this._cpu) ? `${Math.round(this._cpu)}%` : '—', false], ...temp(this._cpuTemperature())], pct: this._cpu, bars});

        const m = this._memory;
        if (m) {
            const ram = 100 * m.used / m.total;
            this._addRow({label: 'RAM', tag: `cache ${this._bytes(m.cache)}`, parts: [[`${this._bytes(m.used)} / ${this._bytes(m.total)} `, false], [`(${Math.round(ram)}%)`, true]], pct: ram, bars});
            if (s.get_boolean('show-swap') && m.swapTotal > 0) {
                const swap = 100 * m.swapUsed / m.swapTotal;
                this._addRow({label: 'Swap', parts: [[`${this._bytes(m.swapUsed)} / ${this._bytes(m.swapTotal)} `, false], [`(${Math.round(swap)}%)`, true]], pct: swap, bars});
            }
        } else this._addRow({label: 'RAM', parts: [['—', false]]});

        if (s.get_boolean('show-gpu')) {
            const g = this._gpuInfo();
            if (g) {
                const vram = Number.isFinite(g.used) && Number.isFinite(g.total) ? `${this._bytes(g.used)} / ${this._bytes(g.total)}` : null;
                this._addRow({label: 'GPU', tag: vram, parts: [[Number.isFinite(g.utilization) ? `${Math.round(g.utilization)}%` : '—', false], ...temp(g.temperature)], pct: g.utilization, bars});
            } else this._addRow({label: 'GPU', parts: [[this._gpuAsleep ? 'Asleep' : this._gpu === null ? 'Reading…' : 'Unavailable', true]]});
        }

        if (s.get_boolean('show-load')) {
            const l = this._load;
            const parts = l ? [[l[0].toFixed(2), false], sep, [l[1].toFixed(2), false], sep, [l[2].toFixed(2), false]] : [['—', false]];
            this._addRow({label: 'Load', tag: '1 / 5 / 15m', parts, bars: false});
        }

        this._applyRows();
        this._updated.text = this._updatedAt ? `Updated ${this._updatedAt.toLocaleTimeString()}` : 'Waiting for readings';
    }

    disable() {
        this._destroyed = true;
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
        this._sensorCancellable?.cancel();
        for (const job of this._pending) {
            if (job.timeout) GLib.source_remove(job.timeout);
            job.timeout = 0;
            job.cancellable.cancel();
            job.proc.force_exit();
        }
        this._pending = new Set();
        if (this._settingsSignal) this._settings.disconnect(this._settingsSignal);
        this._settingsSignal = 0;
        if (this._systemSettings && this._schemeSignal) this._systemSettings.disconnect(this._schemeSignal);
        this._schemeSignal = 0;
        if (this._menuOpenSignal && this._indicator) this._indicator.menu.disconnect(this._menuOpenSignal);
        this._settings = null;
        this._systemSettings = null;
        if (this._indicator) this._indicator.destroy();
        this._indicator = null;
        this._indicatorContent = null;
        this._menuBox = null;
        this._card = null;
        this._updated = null;
        this._intervalLabel = null;
        this._healthBadge = null;
        this._dot = null;
        this._barValues = null;
        this._rows = null;
        this._nextRows = null;
        this._sensorCancellable = null;
    }
}
