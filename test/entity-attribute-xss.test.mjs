/**
 * Entity attributes must be shown as text. A name or unit that contains
 * markup must not run as script in the page that hosts the card, and must
 * not be able to call services on the home-assistant element.
 *
 * These tests fail while that markup is inserted with innerHTML.
 *
 * Dashboard-config strings (icon, line color, threshold colors, range
 * labels, grid labels) are not covered. Only a dashboard editor supplies
 * those, and that editor can already add a script resource.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    throw new Error(
      "Chrome is required. Set CHROME_PATH to the browser executable."
    );
  }
  return found;
}

const CARD_URL = new URL("../src/trend-graph-card.js", import.meta.url);
const CARD_SOURCE = readFileSync(fileURLToPath(CARD_URL), "utf8");

const ENTITY = "sensor.bird_of_paradise_soil_moisture";

function markup(kind) {
  // Text-node breakout plus an element whose error handler uses the
  // viewer's home-assistant element, the same object Lovelace passes
  // to the card.
  return `</span><img id="xss-${kind}" src="x" alt="marker-${kind}" onerror="var ha=document.querySelector('home-assistant'); var seen=ha&&ha.hass&&ha.hass.states?Object.keys(ha.hass.states):[]; window.__xssHits.push({kind:'${kind}', seen:seen}); ha.hass.callService('light','turn_on',{entity_id:'light.kitchen'});">`;
}

async function renderCard(page, config, attributes) {
  await page.setContent("<!DOCTYPE html><html><body></body></html>");
  await page.addScriptTag({ content: CARD_SOURCE });
  const hits = await page.evaluate(
    async ({ config, attributes, entity }) => {
      window.__xssHits = [];
      window.__serviceCalls = [];
      const ha = document.createElement("home-assistant");
      const hass = {
        states: {
          [entity]: {
            entity_id: entity,
            state: "42.5",
            attributes,
          },
          "light.kitchen": {
            entity_id: "light.kitchen",
            state: "off",
            attributes: { friendly_name: "Kitchen" },
          },
        },
        callApi() {
          return Promise.resolve([
            [{ state: "42.5", last_changed: new Date().toISOString() }],
          ]);
        },
        callWS(msg) {
          if (msg && msg.type === "recorder/statistics_during_period") {
            const id = (msg.statistic_ids && msg.statistic_ids[0]) || entity;
            return Promise.resolve({
              [id]: [{ start: new Date().toISOString(), mean: 42.5 }],
            });
          }
          return Promise.resolve({});
        },
        callService(domain, service, serviceData) {
          window.__serviceCalls.push({ domain, service, serviceData });
          return Promise.resolve({ context: { id: "ctx" } });
        },
      };
      ha.hass = hass;
      document.body.appendChild(ha);

      // Lovelace creates the card, calls setConfig, then assigns hass.
      const card = document.createElement("trend-graph-card");
      document.body.appendChild(card);
      card.setConfig(config);
      card.hass = hass;

      // The current value is rendered only after hass state is applied.
      const started = Date.now();
      while (Date.now() - started < 4000) {
        const root = card.shadowRoot;
        const text = (root && root.textContent) || "";
        if (text.includes("42.5") || window.__xssHits.length > 0) break;
        await new Promise((r) => setTimeout(r, 20));
      }

      const root = card.shadowRoot;
      return {
        hits: window.__xssHits,
        calls: window.__serviceCalls,
        text: (root && root.textContent) || "",
        injectedIds: ["xss-name", "xss-unit"]
          .filter((id) => root && root.querySelector("#" + id))
          .concat(
            ["xss-name", "xss-unit"].filter((id) => document.getElementById(id))
          ),
      };
    },
    { config, attributes, entity: ENTITY }
  );
  return hits;
}

function assertShownAsText(result, rawValues) {
  assert.deepEqual(
    {
      hits: result.hits,
      calls: result.calls,
      injectedIds: result.injectedIds,
    },
    { hits: [], calls: [], injectedIds: [] },
    "entity markup was executed or parsed as HTML"
  );
  for (const raw of rawValues) {
    assert.ok(
      result.text.includes(raw),
      "entity attribute was not shown as text"
    );
  }
}

test("friendly name from entity state is text, not script", async () => {
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage();
    const name = markup("name");
    const result = await renderCard(
      page,
      { entity: ENTITY },
      { friendly_name: name, unit_of_measurement: "°C" }
    );
    assertShownAsText(result, [name]);
  } finally {
    await browser.close();
  }
});

test("unit of measurement is text when a custom title hides the name", async () => {
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage();
    const unit = markup("unit");
    const result = await renderCard(
      page,
      { entity: ENTITY, title: "Bird of Paradise" },
      { friendly_name: "Bird of Paradise", unit_of_measurement: unit }
    );
    assertShownAsText(result, [unit]);
    assert.ok(
      result.text.includes("Bird of Paradise"),
      "custom title should still be visible"
    );
  } finally {
    await browser.close();
  }
});

test("name and unit stay text when history is loaded from statistics", async () => {
  const browser = await chromium.launch({
    executablePath: chromePath(),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const page = await browser.newPage();
    const name = markup("name");
    const unit = markup("unit");
    const result = await renderCard(
      page,
      { entity: ENTITY, data_source: "statistics" },
      { friendly_name: name, unit_of_measurement: unit }
    );
    assertShownAsText(result, [name, unit]);
  } finally {
    await browser.close();
  }
});
