import { checkPersonalAlerts } from "../lib/personal-alert-check.ts";
import { patchPersonalPriceAlert, readPersonalPriceAlerts } from "../lib/firebase-history.ts";
import { resolveProviderSymbol } from "../lib/personal-price-alert.ts";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID?.trim() || "";
const WORKER_QUOTES_URL = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/quotes";
const WORKER_CANDLES_URL = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles";

async function fetchJson(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12_000) });
      const body = await response.json().catch(() => null);
      if (response.ok) return body;
      const retryAfterSeconds = Number(body?.parameters?.retry_after);
      const error = new Error(`HTTP ${response.status}`);
      error.retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? Math.min(retryAfterSeconds * 1000, 30_000)
        : attempt * 750;
      throw error;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(error?.retryAfterMs ?? attempt * 750, 30_000)));
      }
    }
  }
  throw lastError;
}

function telegramUrl(method) {
  return `https://api.telegram.org/bot${TOKEN}/${method}`;
}

async function sendTelegramMessage(text) {
  const result = await fetchJson(telegramUrl("sendMessage"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text, disable_web_page_preview: true }),
  });
  if (!result?.ok) throw new Error("Telegram recusou a mensagem");
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function toCandles(rows) {
  if (!Array.isArray(rows)) return [];
  const candles = [];
  for (const row of rows) {
    const time = Number(row?.time);
    const high = finiteNumber(row?.high);
    const low = finiteNumber(row?.low);
    const close = finiteNumber(row?.close);
    if (Number.isFinite(time) && high !== null && low !== null && close !== null) {
      candles.push({ time, high, low, close });
    }
  }
  return candles.sort((a, b) => a.time - b.time);
}

async function fetchCryptoRange(symbol, sinceMs) {
  const windowMs = Date.now() - sinceMs;
  const interval = windowMs <= 16 * 60 * 60_000 ? "1m" : "15m";
  const klines = await fetchJson(
    `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&startTime=${Math.max(0, Math.floor(sinceMs))}&limit=1000`,
  );
  const candles = (Array.isArray(klines) ? klines : []).flatMap((row) => {
    if (!Array.isArray(row) || row.length < 5) return [];
    const [time, , high, low, close] = row.map(Number);
    if (![time, high, low, close].every(Number.isFinite) || high <= 0 || low <= 0 || close <= 0) return [];
    return [{ time, high, low, close }];
  });
  let currentPrice = candles.at(-1)?.close ?? null;
  try {
    const body = await fetchJson(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`);
    currentPrice = finiteNumber(body?.price) ?? currentPrice;
  } catch {
    // usa o fechamento do último candle
  }
  if (currentPrice === null) throw new Error(`Preço indisponível na Binance para ${symbol}`);
  return { currentPrice, candles, coverageFrom: candles[0]?.time, source: `Binance klines ${interval}` };
}

async function fetchWorkerSpot(symbol) {
  try {
    const body = await fetchJson(`${WORKER_QUOTES_URL}?assets=${encodeURIComponent(symbol)}&window=24h`, {}, 2);
    const first = Array.isArray(body?.quotes) ? body.quotes[0] : null;
    const price = finiteNumber(first?.price);
    if (price !== null) return price;
  } catch {
    // fallback para candles do Worker
  }
  const candleBody = await fetchJson(`${WORKER_CANDLES_URL}?asset=${encodeURIComponent(symbol)}&period=1D`, {}, 2);
  const candles = Array.isArray(candleBody?.candles) ? candleBody.candles : [];
  return finiteNumber(candles.at(-1)?.close);
}

async function fetchYahooCandles(symbol) {
  const body = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=5m`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; TermometroTelegramAlerts/1.0)", Accept: "application/json" },
  }, 2);
  const result = body?.chart?.result?.[0];
  const timestamps = Array.isArray(result?.timestamp) ? result.timestamp : [];
  const quote = result?.indicators?.quote?.[0] ?? {};
  const candles = [];
  for (let index = 0; index < timestamps.length; index += 1) {
    const high = finiteNumber(quote.high?.[index]);
    const low = finiteNumber(quote.low?.[index]);
    const close = finiteNumber(quote.close?.[index]);
    if (high !== null && low !== null && close !== null) {
      candles.push({ time: Number(timestamps[index]) * 1000, high, low, close });
    }
  }
  return { candles, regularPrice: finiteNumber(result?.meta?.regularMarketPrice) };
}

async function fetchStockRange(symbol, sinceMs) {
  let currentPrice = null;
  let lastError = null;
  try {
    currentPrice = await fetchWorkerSpot(symbol);
  } catch (error) {
    lastError = error;
  }

  let candles = [];
  try {
    const body = await fetchJson(`${WORKER_CANDLES_URL}?asset=${encodeURIComponent(symbol)}&period=15M`, {}, 2);
    candles = toCandles(body?.candles);
  } catch (error) {
    lastError = error;
  }

  const coverageFrom = candles[0]?.time;
  const hasCoverageGap = candles.length === 0 || coverageFrom === undefined || coverageFrom > sinceMs;
  let yahooRegularPrice = null;
  if (hasCoverageGap) {
    try {
      const yahoo = await fetchYahooCandles(symbol);
      yahooRegularPrice = yahoo.regularPrice;
      if (yahoo.candles.length) {
        const byTime = new Map(candles.map((candle) => [candle.time, candle]));
        for (const candle of yahoo.candles) byTime.set(candle.time, candle);
        candles = [...byTime.values()].sort((a, b) => a.time - b.time);
      }
    } catch (error) {
      lastError = error;
    }
  }

  currentPrice = currentPrice ?? yahooRegularPrice ?? candles.at(-1)?.close ?? null;
  if (currentPrice === null) {
    throw new Error(`Preço indisponível para ${symbol}${lastError ? ` (${lastError.message})` : ""}`);
  }
  return {
    currentPrice,
    candles,
    coverageFrom: candles[0]?.time ?? Date.now(),
    source: candles.length ? "Worker candles 15M (+Yahoo reserva)" : "Worker quotes (spot)",
  };
}

async function fetchPriceRange(group, sinceMs) {
  const symbol = resolveProviderSymbol(group.market, group.ticker) || group.symbol;
  if (!symbol) throw new Error(`Ticker inválido: ${group.ticker}`);
  if (group.market === "crypto") {
    try {
      return await fetchCryptoRange(symbol, sinceMs);
    } catch (error) {
      // Última reserva: apenas o preço spot (sem candles) — toque vira cruzamento pontual.
      const body = await fetchJson(`https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`);
      const price = finiteNumber(body?.price);
      if (price === null) throw error;
      return { currentPrice: price, candles: [], coverageFrom: Date.now(), source: "Binance ticker (spot)" };
    }
  }
  return fetchStockRange(symbol, sinceMs);
}

async function main() {
  if (!TOKEN) throw new Error("TELEGRAM_BOT_TOKEN não configurado");

  const summary = await checkPersonalAlerts({
    chatId: CHAT_ID,
    fetchAlerts: readPersonalPriceAlerts,
    fetchPriceRange,
    sendMessage: sendTelegramMessage,
    claimAlert: (id, payload) => patchPersonalPriceAlert(id, {
      deliveryState: "sending",
      triggeredAt: payload.triggeredAt,
      triggeredPrice: payload.triggeredPrice,
      deliveryAttempts: payload.deliveryAttempts,
    }),
    clearClaim: (id) => patchPersonalPriceAlert(id, {
      deliveryState: null,
      triggeredAt: null,
      triggeredPrice: null,
      deliveryAttempts: null,
    }),
    markDeliveredDisarmed: (id, payload) => patchPersonalPriceAlert(id, {
      active: false,
      deliveryState: "sent",
      triggeredAt: payload.triggeredAt,
      triggeredPrice: payload.triggeredPrice,
    }),
    markLastChecked: (id, checkedAt) => patchPersonalPriceAlert(id, { lastCheckedAt: checkedAt }),
  });

  console.log(
    `Alertas pessoais: ${summary.activeCount} ativos, ${summary.checkedAssets} ativos verificados, ${summary.touched} tocados, ${summary.delivered} entregues, ${summary.resent} reenvios de sending abandonado, ${summary.finalizedWithoutResend} finalizados sem reenvio (sent), ${summary.failed} falhas`,
  );
  if (summary.errors.length) {
    for (const error of summary.errors) console.error(`[alerta pessoal] ${error}`);
    // Qualquer falha deixa o workflow vermelho (exit != 0), mas os demais alertas já foram processados.
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error(`Alertas pessoais indisponíveis: ${error instanceof Error ? error.message : "falha desconhecida"}`);
  process.exit(1);
}
