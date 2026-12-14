import test from "node:test";
import assert from "node:assert/strict";

import {
  createPersonalAlertId,
  findDuplicateActiveAlert,
  groupActivePersonalAlertsByAsset,
  hasCrossedPersonalTarget,
  normalizeAlertTicker,
  parseAlertPrice,
  parsePersonalPriceAlert,
  parsePersonalPriceAlertsMap,
  personalPriceAlertItemUrl,
  resolveAlertDirection,
  resolveProviderSymbol,
} from "../lib/personal-price-alert.ts";

test("resolveProviderSymbol avoids duplicating USDT and .SA", () => {
  assert.equal(resolveProviderSymbol("crypto", "btc"), "BTCUSDT");
  assert.equal(resolveProviderSymbol("crypto", "BTCUSDT"), "BTCUSDT");
  assert.equal(resolveProviderSymbol("crypto", "eth/usdt"), "ETHUSDT");
  assert.equal(resolveProviderSymbol("stock", "nvda"), "NVDA");
  assert.equal(resolveProviderSymbol("b3", "petr4"), "PETR4.SA");
  assert.equal(resolveProviderSymbol("b3", "PETR4.SA"), "PETR4.SA");
  assert.equal(normalizeAlertTicker("b3", " vale3 "), "VALE3");
});

test("parseAlertPrice supports dot, comma, and thousands separators", () => {
  assert.equal(parseAlertPrice("85000"), 85000);
  assert.equal(parseAlertPrice("38,50"), 38.5);
  assert.equal(parseAlertPrice("38.50"), 38.5);
  assert.equal(parseAlertPrice("85.000,75"), 85000.75);
  assert.equal(parseAlertPrice("85,000.75"), 85000.75);
  // Milhar com ponto único e sem centavos é milhar, não decimal:
  assert.equal(parseAlertPrice("48.000"), 48000);
  assert.equal(parseAlertPrice("85.000"), 85000);
  assert.equal(parseAlertPrice("1.000"), 1000);
  assert.equal(parseAlertPrice("1.000.000"), 1000000);
  // Decimais de verdade continuam decimais:
  assert.equal(parseAlertPrice("0.125"), 0.125);
  assert.equal(parseAlertPrice("38.50"), 38.5);
  assert.equal(parseAlertPrice("38,50"), 38.5);
  assert.equal(parseAlertPrice("9,01"), 9.01);
  assert.equal(parseAlertPrice("1.2345"), 1.2345);
  assert.equal(parseAlertPrice("0"), null);
  assert.equal(parseAlertPrice("-10"), null);
  assert.equal(parseAlertPrice("abc"), null);
});

test("resolveAlertDirection and hasCrossedPersonalTarget work deterministically", () => {
  assert.equal(resolveAlertDirection(100, 90), "ABOVE");
  assert.equal(resolveAlertDirection(80, 90), "BELOW");

  const above = { active: true, targetPrice: 100, direction: "ABOVE" };
  assert.equal(hasCrossedPersonalTarget(above, 99.99), false);
  assert.equal(hasCrossedPersonalTarget(above, 100), true);
  assert.equal(hasCrossedPersonalTarget(above, 105), true);

  const below = { active: true, targetPrice: 80, direction: "BELOW" };
  assert.equal(hasCrossedPersonalTarget(below, 80.01), false);
  assert.equal(hasCrossedPersonalTarget(below, 80), true);
  assert.equal(hasCrossedPersonalTarget(below, 75), true);

  assert.equal(hasCrossedPersonalTarget({ ...above, active: false }, 120), false);
});

test("parsePersonalPriceAlert validates schema", () => {
  const valid = parsePersonalPriceAlert({
    market: "b3",
    ticker: "petr4",
    targetPrice: 38.5,
    direction: "BELOW",
    active: true,
    createdAt: 1700000000000,
  });
  assert.deepEqual(valid, {
    market: "b3",
    ticker: "PETR4",
    targetPrice: 38.5,
    direction: "BELOW",
    active: true,
    createdAt: 1700000000000,
    triggeredAt: null,
    triggeredPrice: null,
    deliveryState: null,
    lastCheckedAt: null,
    deliveryAttempts: null,
  });
  assert.equal(parsePersonalPriceAlert(null), null);
  assert.equal(parsePersonalPriceAlert({ market: "invalid", ticker: "BTC", targetPrice: 10, direction: "ABOVE" }), null);
});

test("parsePersonalPriceAlertsMap and groupActivePersonalAlertsByAsset deduplicate quotes for same asset", () => {
  const map = {
    a1: {
      market: "crypto",
      ticker: "BTC",
      targetPrice: 100000,
      direction: "ABOVE",
      active: true,
      createdAt: 1000,
    },
    a2: {
      market: "crypto",
      ticker: "BTCUSDT",
      targetPrice: 80000,
      direction: "BELOW",
      active: true,
      createdAt: 2000,
    },
    a3: {
      market: "b3",
      ticker: "PETR4",
      targetPrice: 38.5,
      direction: "BELOW",
      active: true,
      createdAt: 3000,
    },
    a4: {
      market: "stock",
      ticker: "NVDA",
      targetPrice: 150,
      direction: "ABOVE",
      active: false,
      createdAt: 4000,
    },
    bad: { market: "unknown" },
  };

  const parsed = parsePersonalPriceAlertsMap(map);
  assert.equal(parsed.length, 4);
  assert.deepEqual(parsed.map((item) => item.id), ["a4", "a3", "a2", "a1"]);

  const groups = groupActivePersonalAlertsByAsset(parsed);
  assert.equal(groups.length, 2);

  const btcGroup = groups.find((g) => g.key === "crypto:BTCUSDT");
  assert.ok(btcGroup);
  assert.equal(btcGroup.alerts.length, 2);
  assert.deepEqual(btcGroup.alerts.map((a) => a.id), ["a2", "a1"]);

  const b3Group = groups.find((g) => g.key === "b3:PETR4.SA");
  assert.ok(b3Group);
  assert.equal(b3Group.alerts.length, 1);
  assert.equal(b3Group.alerts[0].id, "a3");
});

test("findDuplicateActiveAlert only matches active alerts with same asset, target and direction", () => {
  const alerts = parsePersonalPriceAlertsMap({
    a1: { market: "b3", ticker: "petr4", targetPrice: 38.5, direction: "BELOW", active: true, createdAt: 1000 },
    a2: { market: "b3", ticker: "PETR4", targetPrice: 38.5, direction: "BELOW", active: false, createdAt: 2000 },
    a3: { market: "crypto", ticker: "BTC", targetPrice: 48000, direction: "ABOVE", active: true, createdAt: 3000 },
  });
  assert.equal(findDuplicateActiveAlert(alerts, { market: "b3", ticker: "PETR4", targetPrice: 38.5, direction: "BELOW" })?.id, "a1");
  assert.equal(findDuplicateActiveAlert(alerts, { market: "b3", ticker: "PETR4", targetPrice: 38.51, direction: "BELOW" }), null);
  assert.equal(findDuplicateActiveAlert(alerts, { market: "b3", ticker: "PETR4", targetPrice: 38.5, direction: "ABOVE" }), null);
  assert.equal(findDuplicateActiveAlert(alerts, { market: "crypto", ticker: "btcusdt", targetPrice: 48000, direction: "ABOVE" })?.id, "a3");
});

test("parsePersonalPriceAlert keeps deliveryState and lastCheckedAt", () => {
  const parsed = parsePersonalPriceAlert({
    market: "crypto", ticker: "BTC", targetPrice: 100, direction: "ABOVE", active: true,
    createdAt: 1000, deliveryState: "sending", lastCheckedAt: 5000,
  });
  assert.equal(parsed.deliveryState, "sending");
  assert.equal(parsed.lastCheckedAt, 5000);
  const invalid = parsePersonalPriceAlert({
    market: "crypto", ticker: "BTC", targetPrice: 100, direction: "ABOVE", active: true,
    createdAt: 1000, deliveryState: "bogus", lastCheckedAt: "x",
  });
  assert.equal(invalid.deliveryState, null);
  assert.equal(invalid.lastCheckedAt, null);
});

test("createPersonalAlertId and personalPriceAlertItemUrl generate valid RTDB item URLs", () => {
  const id1 = createPersonalAlertId();
  const id2 = createPersonalAlertId();
  assert.notEqual(id1, id2);
  assert.match(id1, /^[a-z0-9_]+$/);
  assert.ok(personalPriceAlertItemUrl(id1).endsWith(`/termometro/personal_price_alerts/${id1}.json`));
});
