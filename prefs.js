// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import PangoCairo from 'gi://PangoCairo';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const POSITIONS = ['before-activities', 'after-activities', 'before-calendar', 'after-calendar', 'before-quick-settings', 'start-of-right'];
const POSITION_NAMES = ['Left of Activities', 'Right of Activities', 'Left of calendar', 'Right of calendar', 'Left of Quick Settings', 'Far left of the right side'];
export default class SysPulsePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(560, 760);
        const page = new Adw.PreferencesPage({title: 'SysPulse', icon_name: 'utilities-system-monitor-symbolic'});
        const toggle = (group, key, title, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle, active: settings.get_boolean(key)});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };

        const bar = new Adw.PreferencesGroup({title: 'Top bar'});
        bar.add(this._combo(settings, 'topbar-preset', 'Preset', ['minimal', 'balanced', 'full'], ['Minimal: CPU, RAM', 'Balanced: CPU, RAM, temperature', 'Full: CPU, RAM, GPU with temperatures']));
        bar.add(this._combo(settings, 'indicator-position', 'Position', POSITIONS, POSITION_NAMES));
        bar.add(this._fontFamilyRow(settings));
        bar.add(this._spin(settings, 'indicator-font-size', 'Font size (pixels)', 8, 24));
        toggle(bar, 'indicator-font-bold', 'Bold text');
        page.add(bar);

        const menu = new Adw.PreferencesGroup({title: 'Menu', description: 'CPU and RAM are always shown.'});
        toggle(menu, 'show-bars', 'Progress bars');
        toggle(menu, 'show-swap', 'Swap');
        toggle(menu, 'show-gpu', 'GPU and VRAM', 'Uses nvidia-smi; only queried while needed.');
        toggle(menu, 'show-load', 'Load average');
        page.add(menu);

        const general = new Adw.PreferencesGroup({title: 'General'});
        general.add(this._spin(settings, 'interval-seconds', 'Update interval (seconds)', 1, 30));
        general.add(this._combo(settings, 'unit-system', 'Memory units', ['binary', 'decimal'], ['GiB (1024-based)', 'GB (1000-based)']));
        general.add(this._combo(settings, 'color-scheme', 'Color scheme', ['system', 'dark', 'light'], ['Follow system', 'Dark', 'Light']));
        page.add(general);
        window.add(page);
    }
    _combo(settings, key, title, ids, labels) {
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels)});
        row.set_selected(Math.max(0, ids.indexOf(settings.get_string(key))));
        row.connect('notify::selected', () => { const value = ids[row.get_selected()]; if (value && value !== settings.get_string(key)) settings.set_string(key, value); });
        settings.connect(`changed::${key}`, () => { const i = ids.indexOf(settings.get_string(key)); if (i >= 0 && row.get_selected() !== i) row.set_selected(i); });
        return row;
    }
    _entry(settings, key, title, subtitle) {
        const row = new Adw.EntryRow({title}); row.set_text(settings.get_string(key)); row.set_tooltip_text(subtitle);
        row.connect('apply', () => {
            if (row.get_text() !== settings.get_string(key)) settings.set_string(key, row.get_text());
        });
        settings.connect(`changed::${key}`, () => { if (row.get_text() !== settings.get_string(key)) row.set_text(settings.get_string(key)); });
        return row;
    }
    _spin(settings, key, title, min, max) {
        const row = new Adw.SpinRow({title, adjustment: new Gtk.Adjustment({lower:min, upper:max, step_increment:1, page_increment:5, value:settings.get_uint(key)})});
        row.connect('notify::value', () => settings.set_uint(key, Math.round(row.get_value())));
        settings.connect(`changed::${key}`, () => { if (row.get_value() !== settings.get_uint(key)) row.set_value(settings.get_uint(key)); });
        return row;
    }
    _fontFamilyRow(settings) {
        const fonts = new Set(['system']);
        const map = PangoCairo.FontMap.get_default();
        for (const family of map.list_families()) fonts.add(family.get_name());
        const values = [...fonts].sort((a, b) => a === 'system' ? -1 : b === 'system' ? 1 : a.localeCompare(b));
        return this._combo(settings, 'indicator-font-family', 'Indicator font', values, values.map(value => value === 'system' ? 'System default' : value));
    }
}
