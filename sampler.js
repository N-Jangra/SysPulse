// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
// Read-only Linux resource sampling helpers. No external monitoring daemon required.
export function parseCpuStat(text) {
    const line = text.split('\n').find(value => value.startsWith('cpu '));
    if (!line) return null;
    const values = line.trim().split(/\s+/).slice(1).map(Number);
    if (values.length < 4 || values.some(value => !Number.isFinite(value))) return null;
    const idle = values[3] + (values[4] || 0);
    return {total: values.reduce((sum, value) => sum + value, 0), idle};
}

export function parseCpuCores(text) {
    return text.split('\n').flatMap(line => {
        const match = /^(cpu\d+)\s+(.+)$/.exec(line);
        if (!match) return [];
        const values = match[2].trim().split(/\s+/).map(Number);
        if (values.length < 4 || values.some(value => !Number.isFinite(value))) return [];
        return [{name: match[1], total: values.reduce((sum, value) => sum + value, 0), idle: values[3] + (values[4] || 0)}];
    });
}

export function cpuPercent(previous, current) {
    if (!previous || !current) return null;
    const total = current.total - previous.total;
    const idle = current.idle - previous.idle;
    if (total <= 0 || idle < 0 || idle > total) return null;
    return Math.max(0, Math.min(100, (1 - idle / total) * 100));
}

// "Used" follows GNOME System Monitor / libgtop: total - free - buffers - cache (page cache + reclaimable slab).
export function parseMeminfo(text) {
    const values = Object.fromEntries([...text.matchAll(/^([^:]+):\s+(\d+)\s+kB$/gm)].map(match => [match[1], Number(match[2]) * 1024]));
    const total = values.MemTotal;
    if (!total) return null;
    const cache = (values.Buffers || 0) + (values.Cached || 0) + (values.SReclaimable || 0);
    const hasFree = values.MemFree !== undefined;
    const used = hasFree ? total - values.MemFree - cache : total - (values.MemAvailable ?? 0);
    const available = values.MemAvailable ?? (total - used);
    const swapTotal = values.SwapTotal || 0;
    const swapFree = values.SwapFree || 0;
    return {total, used: Math.max(0, Math.min(total, used)), available, cache, swapTotal, swapUsed: Math.max(0, swapTotal - swapFree)};
}

export function parseNvidiaSmi(text) {
    const rows = [];
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const fields = line.split(',').map(value => value.trim());
        if (fields.length < 5 || !fields[0]) continue;
        const [name, utilization, used, total, temperature] = fields;
        const numbers = [utilization, used, total, temperature].map(value => value === 'N/A' || value === '' ? NaN : Number(value));
        if (fields[0].startsWith('NVIDIA-SMI') || fields[0].startsWith('GPU-')) continue;
        rows.push({
            name: fields[0], utilization: numbers[0],
            used: Number.isFinite(numbers[1]) ? numbers[1] * 1024 ** 2 : null,
            total: Number.isFinite(numbers[2]) ? numbers[2] * 1024 ** 2 : null,
            temperature: Number.isFinite(numbers[3]) ? numbers[3] : null,
        });
    }
    return rows;
}

export function parseLoadavg(text) {
    const values = text.trim().split(/\s+/).slice(0, 3).map(Number);
    return values.length === 3 && values.every(Number.isFinite) ? values : null;
}

export function loadPerCpu(load1, cpuCount) {
    return Number.isFinite(load1) && Number.isFinite(cpuCount) && cpuCount > 0 ? load1 / cpuCount : null;
}

export function parseTemperature(text) {
    const value = Number(text.trim());
    if (!Number.isFinite(value)) return null;
    return value > 1000 ? value / 1000 : value;
}

// base 1024 -> KiB/MiB/GiB (default); base 1000 -> kB/MB/GB.
export function formatBytes(bytes, base = 1024) {
    if (!Number.isFinite(bytes)) return '—';
    const decimal = base === 1000;
    const units = decimal ? ['B', 'kB', 'MB', 'GB', 'TB'] : ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = Math.max(0, bytes), index = 0;
    while (value >= base && index < units.length - 1) { value /= base; index++; }
    return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
