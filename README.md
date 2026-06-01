# trend-graph-card

A configurable, dependency-free trend graph card for [Home Assistant](https://www.home-assistant.io/) Lovelace dashboards.

Designed for the case where you want a **clean, scannable strip chart** with explicit day boundaries and minor-hour ticks — something that looks more like a sparkline-with-context than a fully interactive analytics chart.

- Single JS file, no build step, no external libraries
- Single-entity v1 (multi-series planned for v2)
- Auto-picks the right HA data API (`history` for short ranges, `statistics` for long)
- Vertical gridlines at configurable major + minor intervals (e.g. midnight + every 6h)
- Optional color thresholds, threshold bands, extrema dots, average line, range toggle
- Tap-to-open the standard "more info" history dialog

## Install

### Manual (no HACS)

1. Copy `src/trend-graph-card.js` to `<config>/www/trend-graph-card.js` on your HA host.
2. Add it as a Lovelace resource:
   - **Settings → Dashboards → ⋮ (top right) → Resources → Add Resource**
   - URL: `/local/trend-graph-card.js`
   - Type: JavaScript Module
3. Hard-refresh your dashboard (or "Reset frontend cache" in the Companion App).

### HACS (custom repository)

1. HACS → Frontend → ⋮ → Custom repositories
2. URL: `https://github.com/quarksoft/trend-graph-card` — category: Lovelace
3. Install → reload frontend.

## Minimum config

```yaml
type: custom:trend-graph-card
entity: sensor.bird_of_paradise_soil_moisture
```

That alone gives you the 7-day default view with midnight separators and 6-hour minor ticks.

## Full config schema

```yaml
type: custom:trend-graph-card
entity: sensor.bird_of_paradise_soil_moisture   # required
title: Bird of Paradise                          # optional (default: friendly_name)
icon: mdi:flower                                 # optional
unit: "%"                                        # optional (default: entity unit_of_measurement)

# Time window
hours_to_show: 168                               # default 168 (7 days)
ranges: [24, 48, 168]                            # optional: shows a range toggle; first is active

# Y axis
y_min: 0                                         # default: auto-fit data ±10%
y_max: 100
y_ticks: 5                                       # number of horizontal gridlines

# Grid
grid:
  major_every: 24h                               # solid vertical line interval (Nh or Nd)
  major_label: ddd                               # date-fns-ish format: ddd MMM DD HH mm
  minor_every: 6h                                # dashed minor lines
  show_y_lines: true

# Line styling
line:
  width: 2
  smoothing: true                                # quadratic-bezier smoothing
  color: var(--primary-color)                    # static color (ignored if color_thresholds set)

# Color thresholds (line color tracks the current value)
color_thresholds:
  - { value: 0,  color: "#b94a4a" }
  - { value: 20, color: "#d49b3a" }
  - { value: 40, color: "#3aa53a" }

fill: fade                                       # fade | solid | none

# Optional decorations
show:
  current_value: true                            # big number in header
  extrema: true                                  # dots at the min and max points
  average_line: false                            # horizontal dashed mean line
  threshold_bands: false                         # faint shaded background bands

# Data source
data_source: auto                                # auto | history | statistics
                                                 # auto: history for ≤168h, statistics otherwise

# Action
tap_action:
  action: more-info                              # standard HA action
```

## Example: plant moisture grid

See `examples/plants.yaml` for a one-card-per-row layout matching the screenshots.

## Why another graph card?

- `mini-graph-card` is great but doesn't draw real vertical gridlines.
- `apexcharts-card` does everything but is heavy and config is verbose.
- This card aims for the middle: small, fast, declarative, and good-looking with the **defaults**.

## Roadmap

- [ ] v0.2: multiple series per card (overlay temp + soil)
- [ ] v0.3: configurable tooltips on hover
- [ ] v0.4: editor UI for the visual config flow

## Contributing

PRs welcome. Keep it dependency-free.

## License

MIT
