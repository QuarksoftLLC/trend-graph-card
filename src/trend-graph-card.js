/*!
 * trend-graph-card
 * A configurable, dependency-free trend graph card for Home Assistant Lovelace.
 *
 * MIT License — https://github.com/QuarksoftLLC/trend-graph-card
 */

const CARD_VERSION = "0.2.0";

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
    major_lines: true,
    minor_lines: true,
    grid_toggles: true,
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

function resolveRange(item) {
  // Returns { label, key, getStart() }
  if (item && typeof item === "object") {
    if (item.since === "midnight" || item.label === "Today") {
      return { label: item.label || "Today", key: "today", getStart: () => { const d = new Date(); d.setHours(0,0,0,0); return d.getTime(); } };
    }
    const hours = item.hours || 24;
    const label = item.label || (hours < 24 ? hours + "h" : (hours/24) + "d");
    return { label, key: "obj:" + label, getStart: () => Date.now() - hours * HOUR_MS };
  }
  if (typeof item === "number") {
    return { label: item < 24 ? item + "h" : (item / 24) + "d", key: "h" + item, getStart: () => Date.now() - item * HOUR_MS };
  }
  const s = String(item).toLowerCase();
  if (s === "today") return { label: "Today", key: "today", getStart: () => { const d = new Date(); d.setHours(0,0,0,0); return d.getTime(); } };
  const m = s.match(/^(\d+)\s*([hd])?$/);
  if (m) {
    const n = parseInt(m[1], 10);
    const u = m[2] || "h";
    const ms = u === "d" ? n * DAY_MS : n * HOUR_MS;
    return { label: u === "d" ? n + "d" : n + "h", key: s, getStart: () => Date.now() - ms };
  }
  return { label: String(item), key: String(item), getStart: () => Date.now() - 24 * HOUR_MS };
}

function fmt(date, pattern) {
  const days = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const pad = (n) => String(n).padStart(2,"0");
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

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Values interpolated into the <style> block: HTML entities are not decoded
// there, so drop characters that could end the declaration, rule or element.
function cssValue(s) {
  return String(s).replace(/[<>{};\\"'@]/g, "");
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
    this._ranges = null;
    this._activeIdx = 0;
    this._showMajor = true;
    this._showMinor = true;
    this._history = null;
    this._fetching = false;
    this._lastFetchKey = null;
  }

  setConfig(config) {
    if (!config || !config.entity) throw new Error("trend-graph-card: `entity` is required");
    this._config = deepMerge(DEFAULTS, config);
    if (this._config.ranges && this._config.ranges.length) {
      this._ranges = this._config.ranges.map(resolveRange);
    } else {
      this._ranges = [resolveRange(this._config.hours_to_show)];
    }
    this._activeIdx = 0;
    this._showMajor = this._config.show.major_lines !== false;
    this._showMinor = this._config.show.minor_lines !== false;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._maybeFetch();
  }

  getCardSize() { return 4; }
  static getStubConfig() { return { entity: "sensor.temperature" }; }

  _activeRange() { return this._ranges[this._activeIdx]; }

  async _maybeFetch() {
    if (!this._hass || !this._config) return;
    const eid = this._config.entity;
    const r = this._activeRange();
    const startMs = r.getStart();
    const endMs = Date.now();
    const key = `${eid}|${r.key}|${Math.floor(startMs/60000)}`;
    if (key === this._lastFetchKey && this._history) return;
    if (this._fetching) return;
    this._fetching = true;
    try {
      const hours = (endMs - startMs) / HOUR_MS;
      const src = this._config.data_source === "auto" ? (hours > 168 ? "statistics" : "history") : this._config.data_source;
      let points;
      if (src === "statistics") {
        const period = hours > 720 ? "hour" : "5minute";
        const resp = await this._hass.callWS({
          type: "recorder/statistics_during_period",
          start_time: new Date(startMs).toISOString(),
          end_time: new Date(endMs).toISOString(),
          statistic_ids: [eid],
          period,
          types: ["mean"],
        });
        const arr = (resp && resp[eid]) || [];
        points = arr.map((p) => ({ t: new Date(p.start).getTime(), v: p.mean })).filter((p) => p.v != null);
      } else {
        const path = `history/period/${new Date(startMs).toISOString()}?filter_entity_id=${encodeURIComponent(eid)}&end_time=${encodeURIComponent(new Date(endMs).toISOString())}&minimal_response&no_attributes`;
        const resp = await this._hass.callApi("GET", path);
        const arr = (resp && resp[0]) || [];
        points = arr
          .map((s) => ({ t: new Date(s.last_changed || s.last_updated).getTime(), v: parseFloat(s.state) }))
          .filter((p) => !Number.isNaN(p.v));
      }
      this._history = { points, fetched: Date.now(), startMs, endMs };
      this._lastFetchKey = key;
      this._render();
    } catch (e) {
      this._history = { points: [], error: String(e), startMs, endMs };
      this._render();
    } finally {
      this._fetching = false;
    }
  }

  _onRangeClick(idx) {
    this._activeIdx = idx;
    this._history = null;
    this._lastFetchKey = null;
    this._render();
    this._maybeFetch();
  }

  _toggleGrid(which) {
    if (which === "major") this._showMajor = !this._showMajor;
    if (which === "minor") this._showMinor = !this._showMinor;
    this._render();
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

    const r = this._activeRange();
    const tStart = (this._history && this._history.startMs) || r.getStart();
    const tEnd = (this._history && this._history.endMs) || Date.now();
    const pts = (this._history && this._history.points) || [];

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
        yMin = 0; yMax = 100;
      }
    }

    const x = (t) => PAD_L + ((t - tStart) / (tEnd - tStart)) * innerW;
    const y = (v) => PAD_T + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

    const yTicks = [];
    for (let i = 0; i <= cfg.y_ticks; i++) {
      const v = yMin + ((yMax - yMin) * i) / cfg.y_ticks;
      yTicks.push({ v, y: y(v) });
    }

    const majorMs = parseDuration(cfg.grid.major_every);
    const minorMs = parseDuration(cfg.grid.minor_every);
    const gridLines = [];
    let firstMajor;
    if (majorMs === DAY_MS) {
      const d = new Date(tStart);
      d.setHours(0,0,0,0);
      firstMajor = d.getTime();
      if (firstMajor < tStart) firstMajor += DAY_MS;
    } else {
      firstMajor = Math.ceil(tStart / majorMs) * majorMs;
    }
    if (this._showMajor) {
      for (let t = firstMajor; t <= tEnd; t += majorMs) gridLines.push({ t, major: true });
    }
    if (this._showMinor) {
      for (let t = Math.ceil(tStart / minorMs) * minorMs; t <= tEnd; t += minorMs) {
        if (((t - firstMajor) % majorMs) !== 0) gridLines.push({ t, major: false });
      }
    }

    const lineColor = cssValue((cfg.color_thresholds && pts.length)
      ? colorForValue(pts[pts.length - 1].v, cfg.color_thresholds, cfg.line.color)
      : cfg.line.color);

    let pathD = "", areaD = "";
    if (pts.length) {
      const smooth = cfg.line.smoothing;
      pts.forEach((p, i) => {
        const px = x(p.t), py = y(p.v);
        if (i === 0) pathD += `M ${px.toFixed(1)} ${py.toFixed(1)}`;
        else if (smooth) {
          const prev = pts[i - 1];
          const cx = (x(prev.t) + px) / 2;
          pathD += ` Q ${cx.toFixed(1)} ${y(prev.v).toFixed(1)} ${px.toFixed(1)} ${py.toFixed(1)}`;
        } else pathD += ` L ${px.toFixed(1)} ${py.toFixed(1)}`;
      });
      const first = pts[0], last = pts[pts.length - 1];
      areaD = `${pathD} L ${x(last.t).toFixed(1)} ${(PAD_T+innerH).toFixed(1)} L ${x(first.t).toFixed(1)} ${(PAD_T+innerH).toFixed(1)} Z`;
    }

    let extrema = [];
    if (cfg.show.extrema && pts.length) {
      const vs = pts.map((p) => p.v);
      const minV = Math.min(...vs), maxV = Math.max(...vs);
      extrema = [
        { p: pts.find((p) => p.v === minV), kind: "min" },
        { p: pts.find((p) => p.v === maxV), kind: "max" },
      ];
    }

    let avgY = null;
    if (cfg.show.average_line && pts.length) {
      const avg = pts.reduce((s, p) => s + p.v, 0) / pts.length;
      avgY = y(avg);
    }

    let bands = "";
    if (cfg.show.threshold_bands && cfg.color_thresholds && cfg.color_thresholds.length) {
      const sorted = [...cfg.color_thresholds].sort((a,b) => a.value - b.value);
      for (let i = 0; i < sorted.length; i++) {
        const lo = sorted[i].value;
        const hi = i + 1 < sorted.length ? sorted[i + 1].value : yMax;
        if (hi <= yMin || lo >= yMax) continue;
        const yLo = y(Math.max(lo, yMin));
        const yHi = y(Math.min(hi, yMax));
        bands += `<rect x="${PAD_L}" y="${yHi.toFixed(1)}" width="${innerW}" height="${(yLo-yHi).toFixed(1)}" fill="${escapeHtml(sorted[i].color)}" opacity="0.08"/>`;
      }
    }

    const rangePill = this._ranges.length > 1
      ? `<div class="ranges">${this._ranges.map((rg,i) => `<button data-i="${i}" class="${i===this._activeIdx?'active':''}">${escapeHtml(rg.label)}</button>`).join("")}</div>`
      : "";

    const gridToggles = cfg.show.grid_toggles
      ? `<div class="toggles">
          <button class="tog ${this._showMajor?'active':''}" data-tog="major" title="Toggle day lines">▮</button>
          <button class="tog ${this._showMinor?'active':''}" data-tog="minor" title="Toggle ${escapeHtml(cfg.grid.minor_every)} lines">┊</button>
        </div>`
      : "";

    const css = `
      :host { display: block; }
      ha-card { padding: 12px; }
      .hdr-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
      .hdr-bot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 4px; margin-bottom: 4px; }
      .title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .title { font-weight: 500; font-size: 1.05em; color: var(--primary-text-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .current { font-size: 1.4em; font-weight: 600; color: ${lineColor}; white-space: nowrap; }
      .unit { font-size: 0.7em; opacity: 0.7; margin-left: 2px; }
      .ranges, .toggles { display: inline-flex; gap: 2px; }
      .ranges button, .toggles button { background: var(--ha-card-background, var(--card-background-color)); border: 1px solid var(--divider-color); color: var(--primary-text-color); padding: 2px 8px; border-radius: 4px; font-size: 0.75em; cursor: pointer; font-family: inherit; }
      .toggles button { padding: 2px 6px; font-size: 0.85em; line-height: 1; }
      .ranges button.active, .toggles button.active { background: var(--primary-color); color: var(--text-primary-color); border-color: var(--primary-color); }
      svg { width: 100%; height: auto; display: block; }
      .grid-minor { stroke: var(--divider-color); stroke-width: 0.5; stroke-dasharray: 2 3; opacity: 0.4; }
      .grid-major { stroke: var(--divider-color); stroke-width: 1; opacity: 0.6; }
      .grid-y { stroke: var(--divider-color); stroke-width: 0.5; opacity: 0.3; }
      .axis-label { fill: var(--secondary-text-color); font-size: 10px; font-family: var(--paper-font-body1_-_font-family, sans-serif); }
      .day-label { fill: var(--secondary-text-color); font-size: 9px; }
      .line { fill: none; stroke: ${lineColor}; stroke-width: ${cssValue(cfg.line.width)}; stroke-linejoin: round; stroke-linecap: round; }
      .area { fill: ${lineColor}; opacity: 0.18; }
      .extrema { fill: ${lineColor}; }
      .avg { stroke: var(--secondary-text-color); stroke-dasharray: 3 3; stroke-width: 1; opacity: 0.6; }
      .empty { fill: var(--secondary-text-color); font-size: 12px; }
    `;

    const headerTop = `
      <div class="hdr-top">
        <div class="title-wrap">
          ${cfg.icon ? `<ha-icon icon="${escapeHtml(cfg.icon)}"></ha-icon>` : ""}
          <span class="title">${escapeHtml(title)}</span>
        </div>
        ${cfg.show.current_value && !Number.isNaN(current) ? `<span class="current">${current.toFixed(1)}<span class="unit">${escapeHtml(unit)}</span></span>` : ""}
      </div>
    `;
    const headerBot = (rangePill || gridToggles) ? `<div class="hdr-bot">${gridToggles}${rangePill}</div>` : "";

    const gridYHtml = cfg.grid.show_y_lines
      ? yTicks.map((t) => `<line class="grid-y" x1="${PAD_L}" x2="${W-PAD_R}" y1="${t.y.toFixed(1)}" y2="${t.y.toFixed(1)}"/>`).join("")
      : "";

    const gridXHtml = gridLines.map((g) => {
      const px = x(g.t).toFixed(1);
      const cls = g.major ? "grid-major" : "grid-minor";
      const label = g.major && cfg.grid.major_label
        ? `<text class="day-label" x="${px}" y="${(H-4).toFixed(1)}" text-anchor="middle">${escapeHtml(fmt(new Date(g.t), cfg.grid.major_label))}</text>`
        : "";
      return `<line class="${cls}" x1="${px}" x2="${px}" y1="${PAD_T}" y2="${(PAD_T+innerH).toFixed(1)}"/>${label}`;
    }).join("");

    const yLabelHtml = yTicks.map((t) => `<text class="axis-label" x="${PAD_L-4}" y="${(t.y+3).toFixed(1)}" text-anchor="end">${t.v.toFixed(0)}</text>`).join("");

    const dataHtml = pts.length
      ? `${cfg.fill === "fade" || cfg.fill === "solid" ? `<path class="area" d="${areaD}"/>` : ""}<path class="line" d="${pathD}"/>${extrema.map((e) => `<circle class="extrema" cx="${x(e.p.t).toFixed(1)}" cy="${y(e.p.v).toFixed(1)}" r="2.5"/>`).join("")}`
      : `<text class="empty" x="${(PAD_L+innerW/2).toFixed(1)}" y="${(PAD_T+innerH/2).toFixed(1)}" text-anchor="middle">${this._history && this._history.error ? "Error loading data" : (this._history ? "No data in range" : "Loading…")}</text>`;

    const avgHtml = avgY != null ? `<line class="avg" x1="${PAD_L}" x2="${W-PAD_R}" y1="${avgY.toFixed(1)}" y2="${avgY.toFixed(1)}"/>` : "";

    this.shadowRoot.innerHTML = `
      <style>${css}</style>
      <ha-card>
        ${headerTop}
        ${headerBot}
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

    this.shadowRoot.querySelectorAll(".ranges button").forEach((btn) => {
      btn.addEventListener("click", () => this._onRangeClick(parseInt(btn.dataset.i, 10)));
    });
    this.shadowRoot.querySelectorAll(".toggles button").forEach((btn) => {
      btn.addEventListener("click", () => this._toggleGrid(btn.dataset.tog));
    });
    const card = this.shadowRoot.querySelector("ha-card");
    if (card && cfg.tap_action && cfg.tap_action.action === "more-info") {
      card.addEventListener("click", (e) => {
        if (e.target.tagName === "BUTTON" || e.target.closest("button")) return;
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
