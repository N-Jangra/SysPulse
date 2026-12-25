import assert from 'node:assert/strict';
import {cpuPercent, formatBytes, parseCpuCores, parseCpuStat, parseLoadavg, parseMeminfo, parseNvidiaSmi, parseTemperature} from '../sampler.js';

const before = parseCpuStat('cpu  100 0 50 800 10 0 0 0 0 0\ncpu0 40 0 20 400 5 0 0 0 0 0');
const after = parseCpuStat('cpu  150 0 70 860 20 0 0 0 0 0');
assert.deepEqual(before, {total: 960, idle: 810});
assert.equal(cpuPercent(before, after), 50);
assert.equal(cpuPercent(null, after), null);
assert.equal(cpuPercent(before, {total: 900, idle: 800}), null);
assert.deepEqual(parseCpuCores('cpu0 10 0 5 80 5\ncpu1 invalid'), [{name: 'cpu0', total: 100, idle: 85}]);

const memory = parseMeminfo('MemTotal:       1000 kB\nMemAvailable:    250 kB\nSwapTotal:        500 kB\nSwapFree:         100 kB\n');
assert.deepEqual(memory, {total: 1024000, used: 768000, available: 256000, cache: 0, swapTotal: 512000, swapUsed: 409600});
assert.deepEqual(parseMeminfo('MemTotal: 100 kB\nMemFree: 25 kB\nBuffers: 5 kB\nCached: 10 kB'), {total: 102400, used: 61440, available: 40960, cache: 15360, swapTotal: 0, swapUsed: 0});
assert.equal(parseMeminfo('MemAvailable: 20 kB'), null);
assert.equal(parseMeminfo('MemTotal: 100 kB\nMemFree: 10 kB\nCached: 20 kB\nSReclaimable: 10 kB').used, 61440);
assert.equal(formatBytes(5e9, 1000), '5.0 GB');
assert.equal(formatBytes(1024 ** 3), '1.0 GiB');
assert.deepEqual(parseLoadavg('0.20 0.40 0.60 1/100 1234'), [0.2, 0.4, 0.6]);
assert.equal(parseLoadavg('invalid input'), null);
assert.equal(parseTemperature('42000\n'), 42);
assert.equal(parseTemperature('not a temperature'), null);
assert.deepEqual(parseNvidiaSmi('NVIDIA Example, 31, 512, 4096, 55\nSecond GPU, N/A, N/A, N/A, N/A'), [
    {name: 'NVIDIA Example', utilization: 31, used: 512 * 1024 ** 2, total: 4096 * 1024 ** 2, temperature: 55},
    {name: 'Second GPU', utilization: NaN, used: null, total: null, temperature: null},
]);
assert.equal(formatBytes(1024), '1.0 KiB');
console.log('Sampler tests passed.');
