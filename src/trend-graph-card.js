/*!
 * trend-graph-card
 * A configurable, dependency-free trend graph card for Home Assistant Lovelace.
 *
 * MIT License — https://github.com/quarksoft/trend-graph-card
 */

const CARD_VERSION = "0.1.0";

const DEFAULTS = {
  hours_to_show: 168,
  ranges: null,
  y_min: null,
  y_max: null,
  y_ticks: 5,
  grid: {
    major_every: "24h",
    major_label: "ddd",
    minor_every: "6h",
    show_y_lines: true,
  },
  line: { width: 2, smoothing: true, color: "var(--primary-color)" },
  color_thresholds: null,
  fill: "fade",
  show: {
    current_value: true,
    extrema: true,
    average_line: false,
    threshold_bands: false,
  },
  tap_action: { action: "more-info" },
  data_source: "auto",
};

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

function parseDuration(s) {
  if (typeof s === "number") return s * HOUR_MS;
  const m = String(s).match(/^(\d+)\s*(h|d|m)?$/i);
  if (!m) return 24 * HOUR_MS;
  const n = parseInt(m[1], 10);
  const unit = (m[2] || "h").toLowerCase();
  if (unit === "d") return n * DAY_MS;
  if (unit === "m") return n * 60 * 1000;
  return n * HOUR_MS;
}

function fmt(date, pattern) {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n) => String(n).padStart(2, "0");
  return pattern
    .replace(/ddd/g, days[date.getDay()])
    .replace(/MMM/g, months[date.getMonth()])
    .replace(/DD/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()));
}

function deepMerge(target, source) {
  if (!source) return target;
  const out = Array.isArray(target) ? [...target] : { ...target };
  for (const k of Object.keys(source)) {
    if (source[k] && typeof source[k] === "object" && !Array.isArray(source[k]) && typeof out[k] === "object") {
      out[k] = deepMerge(out[k], source[k]);
    } else {
      out[k] = source[k];
    }
  }
  return out;
}

function colorForValue(v, thresholds, fallback) {
  if (!thresholds || !thresholds.length) return fallback;
  let c = thresholds[0].color;
  for (const t of thresholds) if (v >= t.value) c = t.color;
  return c;
}

class TrendGraphCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = null;
    this._hass = null;
    this._activeRange = null;
    this._history = null;
    this._fetching = false;
    this._lastFetchKey = null;
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error("trend-graph-card: `entity` is required");
    }
    this._config = deepMerge(DEFAULTS, config);
    this._activeRange = this._config.ranges ? this._config.ranges[0] : this._config.hours_to_show;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._maybeFetch();
  }

  getCardSize() {
    return 4;
  }

  static getStubConfig() {
    return { entity: "sensor.temperature" };
  }

  async _maybeFetch() {
    if (!this._hass || !this._config) return;
    const eid = this._config.entity;
    const hours = this._activeRange;
    const key = `${eid}|${hours}`;
    if (key === this._lastFetchKey && this._history) return;
    if (this._fetching) return;
    this._fetching = true;
    try {
      const end = new Date();
      const start = new Date(end.getTime() - hours * HOUR_MS);
      const src = this._config.data_source === "auto" ? (hours > 168 ? "statistics" : "history") : this._config.data_source;
      let points;
      if (src === "statistics") {
        const resp = await this._hass.callWS({
          type: "recorder/statistics_during_period",
          start_time: start.toISOString(),
          end_time: end.toISOString(),
          statistic_ids: [eid],
          period: hours > 720 ? "hour" : "5minute",
          types: ["mean"],
        });
        const arr = (resp && resp[eid]) || [];
        points = arr.map((p) => ({ t: new Date(p.start).getTime(), v: p.mean })).filter((p) => p.v != null);
      } else {
        const path = `history/period/${start.toISOString()}?filter_entity_id=${encodeURIComponent(eid)}&end_time=${encodeURIComponent(end.toISOString())}&minimal_response&no_attributes`;
        const resp = await this._hass.callApi("GET", path);
        const arr = (resp && resp[0]) || [];
        points = arr
          .map((s) => ({ t: new Date(s.last_changed || s.last_updated).getTime(), v: parseFloat(s.state) }))
          .filter((p) => !Number.isNaN(p.v));
      }
      this._history = { points, fetched: Date.now(), hours };
      this._lastFetchKey = key;
      this._render();
    } catch (e) {
      this._history = { points: [], error: String(e), hours: this._activeRange };
      this._render();
    } finally {
      this._fetching = false;
    }
  }

  _onRangeClick(h) {
    this._activeRange = h;
    this._history = null;
    this._lastFetchKey = null;
    this._render();
    this._maybeFetch();
  }

  _emitMoreInfo() {
    const ev = new Event("hass-more-info", { bubbles: true, composed: true });
    ev.detail = { entityId: this._config.entity };
    this.dispatchEvent(ev);
  }

  _render() {
    if (!this._config) return;
    const cfg = this._config;
    const state = this._hass && this._hass.states[cfg.entity];
    const friendlyName = (state && state.attributes && state.attributes.friendly_name) || cfg.entity;
    const unit = cfg.unit || (state && state.attributes && state.attributes.unit_of_measurement) || "";
    const title = cfg.title || friendlyName;
    const current = state ? parseFloat(state.state) : NaN;

    const W = 800, H = 220, PAD_L = 38, PAD_R = 12, PAD_T = 10, PAD_B = 22;
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;

    const pts = (this._history && this._history.points) || [];
    const now = Date.now();
    const tStart = now - this._activeRange * HOUR_MS;
    const tEnd = now;

    let yMin = cfg.y_min;
    let yMax = cfg.y_max;
    if (yMin == null || yMax == null) {
      if (pts.length) {
        const vs = pts.map((p) => p.v);
        const dataMin = Math.min(...vs);
        const dataMax = Math.max(...vs);
        const pad = (dataMax - dataMin) * 0.1 || 1;
        if (yMin == null) yMin = dataMin - pad;
        if (yMax == null) yMax = dataMax + pad;
      } else {
        yMin = 0;
        yMax = 100;
      }
    }

    const x = (t) => PAD_L + ((t - tStart) / (tEnd - tStart)) * innerW;
    const y = (v) => PAD_T + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

    // Y axis labels
    const yTicks = [];
    for (let i = 0; i <= cfg.y_ticks; i++) {
      const v = yMin + ((yMax - yMin) * i) / cfg.y_ticks;
      yTicks.push({ v, y: y(v) });
    }

    // Grid lines: major + minor
    const majorMs = parseDuration(cfg.grid.major_every);
    const minorMs = parseDuration(cfg.grid.minor_every);
    const gridLines = [];
    // align majors to local midnight when major_every is 24h
    let firstMajor;
    if (majorMs === DAY_MS) {
      const d = new Date(tStart);
      d.setHours(0, 0, 0, 0);
      firstMajor = d.getTime();
      if (firstMajor < tStart) firstMajor += DAY_MS;
    } else {
      firstMajor = Math.ceil(tStart / majorMs) * majorMs;
    }
    for (let t = firstMajor; t <= tEnd; t += majorMs) {
      gridLines.push({ t, major: true });
    }
    for (let t = Math.ceil(tStart / minorMs) * minorMs; t <= tEnd; t += minorMs) {
      if ((t - firstMajor) % majorMs !== 0) gridLines.push({ t, major: false });
    }

    // Build path
    const lineColor = (cfg.color_thresholds && pts.length) ? colorForValue(pts[pts.length - 1].v, cfg.color_thresholds, cfg.line.color) : cfg.line.color;
    let pathD = "";
    let areaD = "";
    if (pts.length) {
      const smooth = cfg.line.smoothing;
      pts.forEach((p, i) => {
        const px = x(p.t), py = y(p.v);
        if (i === 0) {
          pathD += `M ${px.toFixed(1)} ${py.toFixed(1)}`;
        } else if (smooth) {
          const prev = pts[i - 1];
          const cx = (x(prev.t) + px) / 2;
          pathD += ` Q ${cx.toFixed(1)} ${y(prev.v).toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)}`;
        } else {
          pathD += ` L ${px.toFixed(1)} ${py.toFixed(1)}`;
        }
      });
      const first = pts[0], last = pts[pts.length - 1];
      areaD = `${pathD} L ${x(last.t).toFixed(1)} ${(PAD_T + innerH).toFixed(1)} L ${x(first.t).toFixed(1)} ${(PAD_T + innerH).toFixed(1)} Z`;
    }

    // Extrema
    let extrema = [];
    if (cfg.show.extrema && pts.length) {
      const vs = pts.map((p) => p.v);
      const minV = Math.min(...vs), maxV = Math.max(...vs);
      const minP = pts.find((p) => p.v === minV);
      const maxP = pts.find((p) => p.v === maxV);
      extrema = [{ p: minP, kind: "min" }, { p: maxP, kind: "max" }];
    }

    // Average line
    let avgY = null;
    if (cfg.show.average_line && pts.length) {
      const avg = pts.reduce((s, p) => s + p.v, 0) / pts.length;
      avgY = y(avg);
    }

    // Threshold band rects
    let bands = "";
    if (cfg.show.threshold_bands && cfg.color_thresholds && cfg.color_thresholds.length) {
      const sorted = [...cfg.color_thresholds].sort((a, b) => a.value - b.value);
      for (let i = 0; i < sorted.length; i++) {
        const lo = sorted[i].value;
        const hi = i + 1 < sorted.length ? sorted[i + 1].value : yMax;
        if (hi <= yMin || lo >= yMax) continue;
        const yLo = y(Math.max(lo, yMin));
        const yHi = y(Math.min(hi, yMax));
        bands += `<rect x="${PAD_L}" y="${yHi.toFixed(1)}" width="${innerW}" height="${(yLo - yHi).toFixed(1)}" fill="${sorted[i].color}" opacity="0.08"/>`;
      }
    }

    // Range toggle
    const rangePill = cfg.ranges
      ? `<div class="ranges">${cfg.ranges.map((h) => `<button data-h="${h}" class="${h === this._activeRange ? "active" : ""}">${h < 24 ? h + "h" : (h / 24) + "d"}</button>`).join("")}</div>`
      : "";

    const css = `
      :host { display: block; }
      ha-card { padding: 12px; }
      .hdr { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
      .title { font-weight: 500; font-size: 1.05em; color: var(--primary-text-color); }
      .icon { margin-right: 4px; }
      .current { font-size: 1.4em; font-weight: 600; color: ${lineColor}; }
      .unit { font-size: 0.75em; opacity: 0.7; margin-left: 2px; }
      .ranges { display: inline-flex; gap: 2px; }
      .ranges button { background: var(--ha-card-background, var(--card-background-color)); border: 1px solid var(--divider-color); color: var(--primary-text-color); padding: 2px 8px; border-radius: 4px; font-size: 0.75em; cursor: pointer; }
      .ranges button.active { background: var(--primary-color); color: var(--text-primary-color); border-color: var(--primary-color); }
      svg { width: 100%; height: auto; display: block; }
      .grid-minor { stroke: var(--divider-color); stroke-width: 0.5; stroke-dasharray: 2 3; opacity: 0.4; }
      .grid-major { stroke: var(--divider-color); stroke-width: 1; opacity: 0.6; }
      .grid-y { stroke: var(--divider-color); stroke-width: 0.5; opacity: 0.3; }
      .axis-label { fill: var(--secondary-text-color); font-size: 10px; font-family: var(--paper-font-body1_-_font-family, sans-serif); }
      .day-label { fill: var(--secondary-text-color); font-size: 9px; }
      .line { fill: none; stroke: ${lineColor}; stroke-width: ${cfg.line.width}; stroke-linejoin: round; stroke-linecap: round; }
      .area { fill: ${lineColor}; opacity: 0.18; }
      .extrema { fill: ${lineColor}; }
      .extrema-label { fill: var(--primary-text-color); font-size: 9px; }
      .avg { stroke: var(--secondary-text-color); stroke-dasharray: 3 3; stroke-width: 1; opacity: 0.6; }
      .empty { fill: var(--secondary-text-color); font-size: 12px; }
    `;

    const headerHtml = `
      <div class="hdr">
        <div>
          ${cfg.icon ? `<ha-icon class="icon" icon="${cfg.icon}"></ha-icon>` : ""}
          <span class="title">${title}</span>
        </div>
        <div>
          ${cfg.show.current_value && !Number.isNaN(current) ? `<span class="current">${current.toFixed(1)}<span class="unit">${unit}</span></span>` : ""}
          ${rangePill}
        </div>
      </div>
    `;

    const gridYHtml = cfg.grid.show_y_lines
      ? yTicks.map((t) => `<line class="grid-y" x1="${PAD_L}" x2="${W - PAD_R}" y1="${t.y.toFixed(1)}" y2="${t.y.toFixed(1)}"/>`).join("")
      : "";

    const gridXHtml = gridLines
      .map((g) => {
        const px = x(g.t).toFixed(1);
        const cls = g.major ? "grid-major" : "grid-minor";
        const label = g.major && cfg.grid.major_label ? `<text class="day-label" x="${px}" y="${(H - 4).toFixed(1)}" text-anchor="middle">${fmt(new Date(g.t), cfg.grid.major_label)}</text>` : "";
        return `<line class="${cls}" x1="${px}" x2="${px}" y1="${PAD_T}" y2="${(PAD_T + innerH).toFixed(1)}"/>${label}`;
      })
      .join("");

    const yLabelHtml = yTicks.map((t) => `<text class="axis-label" x="${PAD_L - 4}" y="${(t.y + 3).toFixed(1)}" text-anchor="end">${t.v.toFixed(0)}</text>`).join("");

    const dataHtml = pts.length
      ? `${cfg.fill === "fade" || cfg.fill === "solid" ? `<path class="area" d="${areaD}"/>` : ""}<path class="line" d="${pathD}"/>${extrema.map((e) => `<circle class="extrema" cx="${x(e.p.t).toFixed(1)}" cy="${y(e.p.v).toFixed(1)}" r="2.5"/>`).join("")}`
      : `<text class="empty" x="${(PAD_L + innerW / 2).toFixed(1)}" y="${(PAD_T + innerH / 2).toFixed(1)}" text-anchor="middle">${this._history && this._history.error ? "Error loading data" : (this._history ? "No data in range" : "Loading…")}</text>`;

    const avgHtml = avgY != null ? `<line class="avg" x1="${PAD_L}" x2="${W - PAD_R}" y1="${avgY.toFixed(1)}" y2="${avgY.toFixed(1)}"/>` : "";

    this.shadowRoot.innerHTML = `
      <style>${css}</style>
      <ha-card>
        ${headerHtml}
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          ${bands}
          ${gridYHtml}
          ${gridXHtml}
          ${avgHtml}
          ${dataHtml}
          ${yLabelHtml}
        </svg>
      </ha-card>
    `;

    // Wire interactions
    this.shadowRoot.querySelectorAll(".ranges button").forEach((btn) => {
      btn.addEventListener("click", (e) => this._onRangeClick(parseInt(btn.dataset.h, 10)));
    });
    const card = this.shadowRoot.querySelector("ha-card");
    if (card && cfg.tap_action && cfg.tap_action.action === "more-info") {
      card.style.cursor = "pointer";
      card.addEventListener("click", (e) => {
        if (e.target.tagName === "BUTTON") return;
        this._emitMoreInfo();
      });
    }
  }
}

customElements.define("trend-graph-card", TrendGraphCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "trend-graph-card",
  name: "Trend Graph Card",
  description: "Configurable, dependency-free trend graph card with day/hour gridlines, color thresholds and range toggle.",
  preview: false,
});

console.info(`%c TREND-GRAPH-CARD %c v${CARD_VERSION} `, "color:white;background:#3aa53a;font-weight:700", "color:#3aa53a;background:white;font-weight:700");
