# How SysPulse works

SysPulse is one GNOME Shell extension with no background service.

| File | Role |
|---|---|
| `extension.js` | Finds sensors, samples on a timer, draws the top bar item and menu |
| `sampler.js` | Parses the kernel and `nvidia-smi` text and formats sizes; no GNOME imports, so it is tested with Node |
| `prefs.js` | The preferences window |
| `schemas/` | Setting names, defaults and ranges |

## Each update

| Reading | Source |
|---|---|
| CPU | `/proc/stat`, compared over the last two intervals |
| RAM and swap | `/proc/meminfo` |
| Load | `/proc/loadavg` |
| Temperature | `/sys/class/hwmon` and `/sys/class/thermal`, read asynchronously so a slow driver cannot stall the Shell |
| GPU | `nvidia-smi`, only when needed |

Sensors are found once, when the extension is enabled.

The menu is redrawn only while it is open. Labels and rows are rebuilt only when
their layout changes; otherwise only their values are updated.

## The GPU

On hybrid laptops, asking `nvidia-smi` can wake a sleeping GPU, so SysPulse:

- queries only while the menu is open with the GPU row on, or in the Full preset;
- reads the card's `power/runtime_status` first, and skips a suspended card;
- with the menu closed, pauses once for 20 s when the GPU is idle, so that it can
  suspend. If it stays awake, the 10 s interval resumes;
- runs one query at a time, and ends one that takes more than 3 s.

## Settings keys

The schema is `org.gnome.shell.extensions.syspulse`.

| Key | Values | Default |
|---|---|---|
| `topbar-preset` | `minimal`, `balanced`, `full` | `balanced` |
| `indicator-position` | `before-activities`, `after-activities`, `before-calendar`, `after-calendar`, `before-quick-settings`, `start-of-right` | `after-activities` |
| `indicator-font-family` | a font name, or `system` | `system` |
| `indicator-font-size` | 8 to 24 | 13 |
| `indicator-font-bold` | true, false | false |
| `interval-seconds` | 1 to 30 | 2 |
| `unit-system` | `binary`, `decimal` | `binary` |
| `color-scheme` | `system`, `dark`, `light` | `system` |
| `show-bars`, `show-swap`, `show-gpu`, `show-load` | true, false | true |

## Turning it off

Disabling the extension stops the timer, cancels pending reads, ends any
`nvidia-smi` still running and removes the top bar item.
