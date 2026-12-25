# SysPulse

SysPulse puts your RAM, CPU, GPU temperature and system load in the GNOME top bar, with a clean dropdown for the details. It reads the same kernel counters as GNOME System Monitor, so the numbers agree, but it stays small and always visible.

<p align="center">
  <img src="examples/menu-dark.png" alt="SysPulse menu, dark theme" height="300">
  &nbsp;&nbsp;
  <img src="examples/menu-light.png" alt="SysPulse menu, light theme" height="300">
</p>

**Contents:** [What you see](#what-you-see) · [Install](#install) · [Settings](#settings) · [How accurate is it?](#how-accurate-is-it) · [Resource use](#resource-use-vs-gnome-system-monitor) · [Troubleshooting](#troubleshooting) · [Limitations](#limitations) · [Development](#development)

## What you see

**In the top bar**, pick one of three presets:

| Preset | Shows |
|---|---|
| Minimal | `CPU 14% · RAM 32%` |
| Balanced (default) | `CPU 14% · RAM 32% · 40°` |
| Full | `CPU 14% 40° · RAM 32% · GPU 24% 37°` |

A small status dot shows the overall state: green (Normal), yellow (Elevated: CPU, RAM or GPU at 75% or more, or a temperature of 80 °C or more) or orange (High Load: 90% or 90 °C). A value that cannot be read shows as `—`. In the Full preset a sleeping NVIDIA GPU shows as `GPU off`.

**In the dropdown** (click the top bar item), one card with thin progress bars:

| Row | What it shows |
|---|---|
| CPU | usage and CPU temperature |
| RAM | used and total, percentage, and a `cache` tag |
| Swap | used and total, percentage (hidden when there is no swap) |
| GPU | utilization and temperature, with a VRAM tag (NVIDIA), or `Asleep` while the GPU is suspended |
| Load | load average over 1, 5 and 15 minutes |

The header shows a status badge (Normal, Elevated or High Load) with refresh and settings buttons. The footer shows when the readings were last updated and the update interval. Progress bars turn yellow at 50%, orange at 70% and red at 85%.

## Install

You need GNOME Shell 45, 46 or 50. `glib-compile-schemas` must be available, and `nvidia-smi` for the GPU row. From this folder:

```sh
./scripts/install.sh
gnome-extensions enable syspulse@n-jangra.github.io
```

Then restart GNOME Shell so it loads the extension:

- **X11:** press `Alt+F2`, type `r`, and press `Enter`.
- **Wayland:** `Alt+F2` then `r` is not available, so log out and back in.

To build an installable archive instead:

```sh
./scripts/package.sh
gnome-extensions install --force dist/syspulse@n-jangra.github.io.shell-extension.zip
```

To remove SysPulse:

```sh
gnome-extensions disable syspulse@n-jangra.github.io
rm -r ~/.local/share/gnome-shell/extensions/syspulse@n-jangra.github.io
```

## Settings

Open them from the gear button in the dropdown, or from the Extensions app.

| Group | Options |
|---|---|
| Top bar | preset (Minimal, Balanced, Full), position, font, font size, bold text |
| Menu | progress bars, swap, GPU and VRAM, load average on or off |
| General | update interval (1–30 s), memory units (GiB or GB), color scheme (follow system, dark, light) |

Position choices: left or right of Activities, left or right of the calendar, left of Quick Settings, or the far left of the right side (before the other right-side icons).

## How accurate is it?

SysPulse and GNOME System Monitor read the same Linux sources (`/proc` and `/sys`), so they agree. Small differences come from units, rounding and sampling time.

- **RAM used** follows System Monitor: total − free − buffers − cache (page cache plus reclaimable slab).
- **Units:** GiB (1024-based) by default. Choose GB (1000-based) in settings to read the same numbers as System Monitor.
- **CPU %** is averaged over the last two refreshes, so it is steady instead of jumpy. The first readings after start-up appear after the second sample.
- **CPU temperature** uses the package sensor (for example `coretemp · Package id 0` or `k10temp · Tctl`). Without one, it shows the hottest CPU core, or the `acpitz` zone if there is no core sensor. Disk and Wi-Fi sensors are never shown as the CPU temperature.
- **GPU** values come from `nvidia-smi` (NVIDIA only). With several GPUs, the first one that reports readings is shown.
- **Load average** also counts tasks waiting for disk I/O, so it is not a CPU utilization percentage.

## Resource use vs GNOME System Monitor

SysPulse runs inside the `gnome-shell` process, so it adds no separate program to your system. System Monitor is a separate application that you open when you need it.

Measured on an earlier setup (GNOME Shell 50 has not been measured): an Intel Core i5-12450HX (12 threads), Ubuntu with GNOME Shell 46, NVIDIA RTX 3050 Laptop GPU, default 2 s interval:

| | SysPulse | GNOME System Monitor |
|---|---|---|
| Separate process | None (runs inside `gnome-shell`) | Yes |
| RAM | Low single-digit MB, estimated; it cannot be measured on its own inside `gnome-shell` (whole Shell: about 430 MB) | About 208 MB (measured, window open) |
| CPU per refresh | 0.07 ms to read and parse everything (measured) | n/a |
| CPU over time, menu closed, Minimal or Balanced preset | Under 0.01% of one core | Not running unless you open it |
| CPU over time, Full preset | About 0.3% of one core (GPU query every 10 s); less while an idle GPU is left to sleep | n/a |
| CPU over time, menu open | About 1.5% of one core (GPU query every 2 s) | About 12% of one core (measured, window open) |
| Disk writes / network | None | None |

How the SysPulse numbers add up:

- Every refresh reads `/proc/stat`, `/proc/meminfo`, `/proc/loadavg` and one temperature file. That takes 0.07 ms.
- `nvidia-smi` is the only expensive part: about 0.03 s of CPU per call and a brief 21 MB helper process. It runs only while the menu is open (every 2 s, if the GPU row is enabled) or when the **Full** preset is on (every 10 s), and never while the GPU is suspended. See [how it works](docs/how-it-works.md#the-gpu). With another preset and the menu closed it never runs, so the GPU can stay asleep on hybrid laptops.
- The measured figures cover data collection. Redrawing the small top bar label is not included and is expected to be minor.

## Troubleshooting

- **Nothing changed after install:** restart GNOME Shell (see [Install](#install)). On Wayland that means logging out and back in.
- **GPU row says "Unavailable" or no GPU in the top bar:** the GPU needs an NVIDIA card and `nvidia-smi`. AMD and Intel GPU telemetry are not included.
- **No temperature:** the sensor depends on your hardware and kernel drivers. Check `ls /sys/class/hwmon/*/name`.
- **See errors:** run `journalctl -f -o cat /usr/bin/gnome-shell`.

## Limitations

- NVIDIA GPUs only. NVIDIA-reported dedicated memory is separate from shared system memory used by integrated GPUs.
- Sensor availability and labels depend on hardware and kernel drivers.
- GNOME Shell extensions share the Shell's process. If the Shell becomes unstable, disable the extension.

## Development

```sh
npm test            # sampler unit tests
./scripts/check.sh  # syntax, schema, metadata and tests
```

See [docs/how-it-works.md](docs/how-it-works.md) for how sampling works. `check.sh` needs Node 18 or later; without one it uses the copy inside VS Code, or set `NODE_BIN`.

Files: `extension.js` (indicator and menu), `prefs.js` (preferences), `sampler.js` (parsing and formatting helpers), `stylesheet.css`, `schemas/` (settings), `scripts/` (check, install, package), `test/`, `examples/` (screenshots).

## License

Copyright (C) 2026 Nitin Jangra. SysPulse is free software under the GNU General Public License, version 2 or (at your option) any later version. See [LICENSE](LICENSE).
