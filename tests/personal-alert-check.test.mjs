import test from "node:test";
import assert from "node:assert/strict";

import {
  checkPersonalAlerts,
  evaluateTouch,
  touchWindowStart,
} from "../lib/personal-alert-check.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function makeAlert(overrides = {}) {
  return {
    id: "a1",
    market: "crypto",
    ticker: "BTC",
    targetPrice: 100,
    direction: "BELOW",
    active: true,
    createdAt: NOW - 60 * MIN,
    triggeredAt: null,
    triggeredPrice: null,
    deliveryState: null,
    lastCheckedAt: null,
    deliveryAttempts: null,
    ...overrides,
  };
}

/** Fakes que registram a ordem das chamadas; nada de rede/Firebase/Telegram real. */
function makeDeps({ alerts = [], range = null, failSend = false, failClaim = false, failDisarmTimes = 0, failRange = false } = {}) {
  const calls = [];
  const claims = [];
  let disarmAttempts = 0;
  const deps = {
    chatId: "12345",
    now: () => NOW,
    fetchAlerts: async () => { calls.push("fetchAlerts"); return alerts; },
    fetchPriceRange: async () => {
      calls.push("fetchPriceRange");
      if (failRange) throw new Error("sem cotação");
      return range ?? { currentPrice: 90, candles: [] };
    },
    claimAlert: async (id, payload) => { calls.push(`claim:${id}`); claims.push({ id, ...payload }); if (failClaim) throw new Error("claim falhou"); },
    clearClaim: async (id) => { calls.push(`clearClaim:${id}`); },
    sendMessage: async (text) => { calls.push(`send:${text.split("\n")[2] ?? ""}`); if (failSend) throw new Error("Telegram HTTP 429"); },
    markDeliveredDisarmed: async (id) => {
      calls.push(`disarm:${id}`);
      disarmAttempts += 1;
      if (disarmAttempts <= failDisarmTimes) throw new Error("Firebase HTTP 500");
    },
    markLastChecked: async (id) => { calls.push(`lastChecked:${id}`); },
  };
  return { deps, calls, claims };
}

test("missing chat id: throws without fetching, sending or disarming", async () => {
  const { deps, calls } = makeDeps({ alerts: [makeAlert()] });
  deps.chatId = "";
  await assert.rejects(() => checkPersonalAlerts(deps), /TELEGRAM_CHAT_ID não configurado/);
  assert.deepEqual(calls, []);
});

test("touched alert: claim -> send -> disarm, in this order, and counts as delivered", async () => {
  const { deps, calls } = makeDeps({ alerts: [makeAlert()] });
  const summary = await checkPersonalAlerts(deps);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.failed, 0);
  assert.deepEqual(calls.filter((c) => /^(claim|send|disarm):/.test(c)).map((c) => c.split(":")[0]), ["claim", "send", "disarm"]);
});

test("send failure: does NOT disarm, clears the claim and does not stop other alerts", async () => {
  const first = makeAlert({ id: "a1", ticker: "BTC" });
  // Segundo alerta de outro ativo, também tocado.
  const second = makeAlert({ id: "a2", market: "stock", ticker: "NVDA", targetPrice: 200, direction: "ABOVE" });
  const { deps, calls } = makeDeps({ alerts: [first, second] });
  deps.fetchPriceRange = async (group) => {
    calls.push(`range:${group.ticker}`);
    return group.ticker === "BTC"
      ? { currentPrice: 90, candles: [] }
      : { currentPrice: 250, candles: [] };
  };
  // send falha só para a primeira mensagem (BTC)
  let sendAttempts = 0;
  deps.sendMessage = async (text) => {
    sendAttempts += 1;
    calls.push("send");
    if (text.includes("BTC") && sendAttempts === 1) throw new Error("Telegram HTTP 500");
  };
  const summary = await checkPersonalAlerts(deps);
  assert.equal(summary.delivered, 1, "NVDA deve entregar mesmo com BTC falhando");
  assert.equal(summary.failed, 1);
  assert.ok(calls.includes("clearClaim:a1"), "claim do BTC deve ser desfeito");
  assert.ok(!calls.includes("disarm:a1"), "BTC nunca pode ser desarmado sem entrega");
});

test("claim failure: nothing is sent and the alert stays armed for the next run", async () => {
  const { deps, calls } = makeDeps({ alerts: [makeAlert()], failClaim: true });
  const summary = await checkPersonalAlerts(deps);
  assert.equal(summary.delivered, 0);
  assert.equal(summary.failed, 1);
  assert.ok(!calls.some((c) => c.startsWith("send")), "sem claim persistido, não pode enviar");
  assert.ok(!calls.some((c) => c.startsWith("disarm")));
});

test("disarm failure after send: retries, records error, and next run RESENDS (sending is not proof of delivery)", async () => {
  const alert = makeAlert();
  const first = makeDeps({ alerts: [alert], failDisarmTimes: 99 });
  const summary1 = await checkPersonalAlerts(first.deps);
  assert.equal(summary1.delivered, 0);
  assert.equal(summary1.failed, 1);
  assert.equal(first.calls.filter((c) => c.startsWith("send")).length, 1);
  assert.equal(first.calls.filter((c) => c.startsWith("disarm")).length, 3, "disarme deve ser tentado 3x na rodada");
  assert.equal(first.claims[0].deliveryAttempts, 1);

  // Rodada seguinte: Firebase manteve deliveryState="sending" (claim da rodada anterior).
  // "sending" não prova entrega: a rodada reenvia (duplicado aceitável), desarma só após confirmar,
  // e registra erro para o workflow ficar vermelho.
  const stuck = makeAlert({ deliveryState: "sending", deliveryAttempts: 1, triggeredAt: NOW - 5 * MIN, triggeredPrice: 95 });
  const second = makeDeps({ alerts: [stuck] });
  const summary2 = await checkPersonalAlerts(second.deps);
  assert.equal(second.calls.filter((c) => c.startsWith("send")).length, 1, "sending abandonado deve ser reenviado");
  assert.equal(summary2.resent, 1);
  assert.equal(summary2.delivered, 1);
  assert.equal(summary2.finalizedWithoutResend, 0, "sending nunca é finalizado sem enviar");
  assert.equal(second.claims[0].deliveryAttempts, 2, "reenvio deve incrementar as tentativas");
  assert.ok(summary2.errors.length >= 1, "workflow deve ficar vermelho");
  assert.deepEqual(
    second.calls.filter((c) => /^(claim|send|disarm):/.test(c)).map((c) => c.split(":")[0]),
    ["claim", "send", "disarm"],
  );
});

test("crash between claim and send: abandoned sending is resent, never finalized without sending", async () => {
  // Estado como ficaria no Firebase se o processo caísse logo após o claim (deliveryAttempts=1, envio nunca ocorreu).
  const crashed = makeAlert({ deliveryState: "sending", deliveryAttempts: 1, triggeredAt: NOW - 5 * MIN, triggeredPrice: 99 });
  const { deps, calls, claims } = makeDeps({ alerts: [crashed] });
  const summary = await checkPersonalAlerts(deps);
  assert.equal(calls.filter((c) => c.startsWith("send")).length, 1, "deve tentar enviar de novo");
  assert.equal(claims[0].deliveryAttempts, 2, "nova reivindicação incrementa as tentativas antes do envio");
  assert.equal(claims[0].triggeredAt, NOW - 5 * MIN, "preserva o triggeredAt original da reivindicação");
  assert.equal(summary.resent, 1);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.finalizedWithoutResend, 0);
  assert.ok(summary.errors.length >= 1, "workflow deve ficar vermelho mesmo com o reenvio concluído");
});

test("abandoned sending at the attempt limit: no send, no finalize, workflow red", async () => {
  const exhausted = makeAlert({ deliveryState: "sending", deliveryAttempts: 3, triggeredAt: NOW - 60 * MIN, triggeredPrice: 99 });
  const { deps, calls } = makeDeps({ alerts: [exhausted] });
  const summary = await checkPersonalAlerts(deps);
  assert.equal(calls.filter((c) => c.startsWith("send")).length, 0, "acima do limite não reenvia mais");
  assert.equal(calls.filter((c) => c.startsWith("disarm")).length, 0, "sending nunca é finalizado sem confirmação");
  assert.equal(calls.filter((c) => c.startsWith("claim")).length, 0);
  assert.equal(summary.delivered, 0);
  assert.equal(summary.finalizedWithoutResend, 0);
  assert.equal(summary.failed, 1);
  assert.match(summary.errors[0], /limite|manual/);
});

test("deliveryState=sent still active: only retries the disarm, never resends", async () => {
  const alert = makeAlert({ deliveryState: "sent", triggeredAt: NOW - MIN, triggeredPrice: 95 });
  const { deps, calls } = makeDeps({ alerts: [alert] });
  const summary = await checkPersonalAlerts(deps);
  assert.equal(summary.finalizedWithoutResend, 1);
  assert.deepEqual(calls.filter((c) => /^(send|disarm):/.test(c)), ["disarm:a1"]);
});

test("price fetch failure for one asset is recorded and other assets still process", async () => {
  const btc = makeAlert({ id: "a1", ticker: "BTC" });
  const nvda = makeAlert({ id: "a2", market: "stock", ticker: "NVDA", targetPrice: 200, direction: "ABOVE" });
  const { deps, calls } = makeDeps({ alerts: [btc, nvda] });
  deps.fetchPriceRange = async (group) => {
    if (group.ticker === "BTC") throw new Error("Binance fora");
    return { currentPrice: 250, candles: [] };
  };
  const summary = await checkPersonalAlerts(deps);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.failed, 1);
  assert.match(summary.errors[0], /BTC/);
  assert.ok(calls.some((c) => c.startsWith("disarm:a2")));
});

test("untouched alert: no send/claim, and lastCheckedAt advances when coverage is complete", async () => {
  const { deps, calls } = makeDeps({
    alerts: [makeAlert()],
    range: { currentPrice: 150, candles: [{ time: NOW - 30 * MIN, high: 160, low: 120, close: 150 }] },
  });
  const summary = await checkPersonalAlerts(deps);
  assert.equal(summary.touched, 0);
  assert.deepEqual(calls.filter((c) => !c.startsWith("fetch")), ["lastChecked:a1"]);
});

test("touch uses candle range since creation/last check and ignores pre-creation touches", () => {
  const alert = makeAlert({ createdAt: NOW - 60 * MIN, lastCheckedAt: NOW - 30 * MIN, targetPrice: 100, direction: "BELOW" });
  const candles = [
    { time: NOW - 45 * MIN, high: 120, low: 80, close: 110 }, // antes da última checagem: ignora
    { time: NOW - 20 * MIN, high: 115, low: 105, close: 112 }, // depois: não tocou
  ];
  assert.equal(evaluateTouch(alert, { currentPrice: 112, candles }, NOW).touched, false);

  const withTouch = [...candles, { time: NOW - 10 * MIN, high: 105, low: 99, close: 101 }];
  const touch = evaluateTouch(alert, { currentPrice: 112, candles: withTouch }, NOW);
  assert.equal(touch.touched, true);
  assert.equal(touch.extremePrice, 99);

  // ABOVE usa a máxima; BELOW, a mínima.
  const above = makeAlert({ direction: "ABOVE", targetPrice: 130, createdAt: NOW - 60 * MIN });
  assert.equal(evaluateTouch(above, { currentPrice: 120, candles: [{ time: NOW - MIN, high: 131, low: 110, close: 120 }] }, NOW).touched, true);
  assert.equal(evaluateTouch(above, { currentPrice: 120, candles: [{ time: NOW - MIN, high: 129, low: 110, close: 120 }] }, NOW).touched, false);

  // Toque antes da criação do alerta é ignorado mesmo se for a última checagem conhecida.
  const fresh = makeAlert({ targetPrice: 100, direction: "BELOW", createdAt: NOW - 5 * MIN });
  assert.equal(
    evaluateTouch(fresh, { currentPrice: 150, candles: [{ time: NOW - 60 * MIN, high: 160, low: 50, close: 150 }] }, NOW).touched,
    false,
  );
});

test("touch window start = max(createdAt, lastCheckedAt, now - 7d)", () => {
  assert.equal(touchWindowStart(makeAlert({ createdAt: NOW - 10 * MIN, lastCheckedAt: NOW - 30 * MIN }), NOW), NOW - 10 * MIN);
  assert.equal(touchWindowStart(makeAlert({ createdAt: NOW - 10 * 24 * 60 * MIN, lastCheckedAt: null }), NOW), NOW - 7 * 24 * 60 * MIN);
  assert.equal(touchWindowStart(makeAlert({ createdAt: 0, lastCheckedAt: null }), NOW), NOW);
});

test("spot-only range (no candles) still detects crossing by current price", () => {
  const alert = makeAlert({ targetPrice: 47_000, direction: "BELOW" });
  assert.equal(evaluateTouch(alert, { currentPrice: 46_769, candles: [] }, NOW).touched, true);
  assert.equal(evaluateTouch(alert, { currentPrice: 47_001, candles: [] }, NOW).touched, false);
});
