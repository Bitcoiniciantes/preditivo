import { staticAssets } from "./config.ts";
import { inferAssetMarket, isB3Asset, type ChartMarket } from "./market-search.ts";
import type { Candle } from "./types";

/** Verifica se o candle possui volume real de compras e vendas (agressor). */
export function hasValidBuySellVolume(candle: Partial<Candle> | null | undefined): boolean {
  if (!candle) return false;
  return (
    typeof candle.volume === "number" &&
    Number.isFinite(candle.volume) &&
    candle.volume > 0 &&
    typeof candle.buyVolume === "number" &&
    Number.isFinite(candle.buyVolume) &&
    candle.buyVolume >= 0 &&
    typeof candle.sellVolume === "number" &&
    Number.isFinite(candle.sellVolume) &&
    candle.sellVolume >= 0
  );
}

/** Verifica se o candle possui volume financeiro real de compras e vendas em USDT. */
export function hasValidQuoteBuySellVolume(candle: Partial<Candle> | null | undefined): boolean {
  if (!candle) return false;
  return (
    typeof candle.quoteVolume === "number" &&
    Number.isFinite(candle.quoteVolume) &&
    candle.quoteVolume > 0 &&
    typeof candle.buyQuoteVolume === "number" &&
    Number.isFinite(candle.buyQuoteVolume) &&
    candle.buyQuoteVolume >= 0 &&
    typeof candle.sellQuoteVolume === "number" &&
    Number.isFinite(candle.sellQuoteVolume) &&
    candle.sellQuoteVolume >= 0
  );
}

/**
 * Decide elegibilidade do subpainel de Volume C/V:
 * exige ativo cripto online (não estático/ação/ETF/commodity/B3) e presença
 * efetiva de `quoteVolume`, `buyQuoteVolume` e `sellQuoteVolume` numéricos válidos.
 */
export function hasRealBuySellVolume(
  candles: readonly Partial<Candle>[],
  asset: string,
  market?: ChartMarket,
): boolean {
  const cleanAsset = String(asset || "").trim().toUpperCase();
  if (!cleanAsset || !candles.length) return false;
  if (staticAssets[cleanAsset] || isB3Asset(cleanAsset)) return false;
  if (market && market !== "CRIPTO") return false;
  if (!market && inferAssetMarket(cleanAsset) !== "CRIPTO") return false;
  return candles.some((candle) => hasValidQuoteBuySellVolume(candle));
}

/** Atualiza ou anexa o último candle com dados reais de stream `@kline` da Binance. */
export function applyKlineToCandles(candles: readonly Candle[], payload: unknown): Candle[] {
  let body = payload;
  if (typeof payload === "string") {
    try {
      body = JSON.parse(payload);
    } catch {
      return [...candles];
    }
  }
  if (!body || typeof body !== "object") return [...candles];
  const root = body as { k?: unknown; data?: { k?: unknown } };
  const rawKline = (root.k ?? root.data?.k) as
    | {
        t?: unknown;
        o?: unknown;
        h?: unknown;
        l?: unknown;
        c?: unknown;
        v?: unknown;
        V?: unknown;
        q?: unknown;
        Q?: unknown;
      }
    | undefined;
  if (!rawKline || typeof rawKline !== "object") return [...candles];

  const time = Number(rawKline.t);
  const open = Number(rawKline.o);
  const high = Number(rawKline.h);
  const low = Number(rawKline.l);
  const close = Number(rawKline.c);
  const totalVolume = Number(rawKline.v);
  if (![time, open, high, low, close, totalVolume].every(Number.isFinite) || totalVolume < 0) {
    return [...candles];
  }

  const rawTakerBuy = Number.parseFloat(String(rawKline.V));
  const hasRealFlow =
    totalVolume > 0 && Number.isFinite(rawTakerBuy) && rawTakerBuy >= 0;
  const buyVolume = hasRealFlow ? Math.min(totalVolume, rawTakerBuy) : undefined;
  const sellVolume =
    hasRealFlow && buyVolume !== undefined ? Math.max(0, totalVolume - buyVolume) : undefined;

  const rawQuoteVol = Number.parseFloat(String(rawKline.q));
  const rawBuyQuote = Number.parseFloat(String(rawKline.Q));
  const hasRealQuoteFlow =
    Number.isFinite(rawQuoteVol) &&
    rawQuoteVol > 0 &&
    Number.isFinite(rawBuyQuote) &&
    rawBuyQuote >= 0;
  const quoteVolume = hasRealQuoteFlow ? rawQuoteVol : undefined;
  const buyQuoteVolume = hasRealQuoteFlow ? Math.min(rawQuoteVol, rawBuyQuote) : undefined;
  const sellQuoteVolume =
    hasRealQuoteFlow && buyQuoteVolume !== undefined
      ? Math.max(0, rawQuoteVol - buyQuoteVolume)
      : undefined;

  const next = [...candles];
  const last = next[next.length - 1];

  if (last && time < last.time) return next;

  if (last && time === last.time) {
    next[next.length - 1] = {
      ...last,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: totalVolume,
      ...(Number.isFinite(rawTakerBuy) ? { takerBuyVolume: rawTakerBuy } : {}),
      ...(buyVolume !== undefined && sellVolume !== undefined
        ? { buyVolume, sellVolume }
        : {}),
      ...(quoteVolume !== undefined && buyQuoteVolume !== undefined && sellQuoteVolume !== undefined
        ? { quoteVolume, buyQuoteVolume, sellQuoteVolume }
        : {}),
    };
    return next;
  }

  next.push({
    time,
    open,
    high: Math.max(high, open, close),
    low: Math.min(low, open, close),
    close,
    volume: totalVolume,
    ...(Number.isFinite(rawTakerBuy) ? { takerBuyVolume: rawTakerBuy } : {}),
    ...(buyVolume !== undefined && sellVolume !== undefined
      ? { buyVolume, sellVolume }
      : {}),
    ...(quoteVolume !== undefined && buyQuoteVolume !== undefined && sellQuoteVolume !== undefined
      ? { quoteVolume, buyQuoteVolume, sellQuoteVolume }
      : {}),
  });
  return next;
}

/** Acumula volume agressor real de `@aggTrade` (`m === false` compra, `m === true` venda) no candle aberto. */
export function applyAggTradeToCandles(candles: readonly Candle[], payload: unknown): Candle[] {
  if (!candles.length) return [];
  let body = payload;
  if (typeof payload === "string") {
    try {
      body = JSON.parse(payload);
    } catch {
      return [...candles];
    }
  }
  if (!body || typeof body !== "object") return [...candles];
  const root = body as { p?: unknown; q?: unknown; m?: unknown; data?: { p?: unknown; q?: unknown; m?: unknown } };
  const trade = (root.data && typeof root.data === "object" ? root.data : root) as {
    p?: unknown;
    q?: unknown;
    m?: unknown;
  };

  const price = Number(trade.p);
  const qty = Number(trade.q);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0 || typeof trade.m !== "boolean") {
    return [...candles];
  }

  const next = [...candles];
  const last = next[next.length - 1];
  const prevBuy = typeof last.buyVolume === "number" && Number.isFinite(last.buyVolume) ? last.buyVolume : 0;
  const prevSell = typeof last.sellVolume === "number" && Number.isFinite(last.sellVolume) ? last.sellVolume : 0;
  const buyVolume = trade.m === false ? prevBuy + qty : prevBuy;
  const sellVolume = trade.m === true ? prevSell + qty : prevSell;

  const notional = price * qty;
  const prevQuote = typeof last.quoteVolume === "number" && Number.isFinite(last.quoteVolume) ? last.quoteVolume : 0;
  const prevBuyQuote =
    typeof last.buyQuoteVolume === "number" && Number.isFinite(last.buyQuoteVolume) ? last.buyQuoteVolume : 0;
  const prevSellQuote =
    typeof last.sellQuoteVolume === "number" && Number.isFinite(last.sellQuoteVolume) ? last.sellQuoteVolume : 0;
  const quoteVolume = prevQuote + notional;
  const buyQuoteVolume = trade.m === false ? prevBuyQuote + notional : prevBuyQuote;
  const sellQuoteVolume = trade.m === true ? prevSellQuote + notional : prevSellQuote;

  next[next.length - 1] = {
    ...last,
    close: price,
    high: Math.max(last.high, price),
    low: Math.min(last.low, price),
    volume: (Number.isFinite(last.volume) ? last.volume : 0) + qty,
    takerBuyVolume: buyVolume,
    buyVolume,
    sellVolume,
    quoteVolume,
    buyQuoteVolume,
    sellQuoteVolume,
  };
  return next;
}

/** Atualiza o preço do último candle sem apagar `buyVolume`/`sellVolume` acumulados. */
export function mergeLivePriceIntoCandles(candles: readonly Candle[], livePrice: number): Candle[] {
  if (!candles.length || !Number.isFinite(livePrice) || livePrice <= 0) return [...candles];
  const next = [...candles];
  const last = next[next.length - 1];
  next[next.length - 1] = {
    ...last,
    close: livePrice,
    high: Math.max(last.high, livePrice),
    low: Math.min(last.low, livePrice),
  };
  return next;
}

const ptBrCompactFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const ptBrSuffixFormatter = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 2,
});

/** Formata volumes de forma compacta em pt-BR (`k`, `M`, `B`, `T` e vírgula decimal). */
export function formatCompactVolumePtBr(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000_000) return `${sign}${ptBrSuffixFormatter.format(abs / 1_000_000_000_000)}T`;
  if (abs >= 1_000_000_000) return `${sign}${ptBrSuffixFormatter.format(abs / 1_000_000_000)}B`;
  if (abs >= 1_000_000) return `${sign}${ptBrSuffixFormatter.format(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}${ptBrSuffixFormatter.format(abs / 1_000)}k`;
  return `${sign}${ptBrCompactFormatter.format(abs)}`;
}

/** Formata volume financeiro em dólar/USDT de forma compacta em pt-BR (`$42,85B`, `-$890,40M`). */
export function formatCompactUsdVolumePtBr(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  return `${sign}$${formatCompactVolumePtBr(Math.abs(value))}`;
}

/**
 * Calcula a Média Móvel Simples (SMA) de `quoteVolume` sobre a série completa.
 * No início da série (< `period` candles), usa a média acumulada disponível a partir do 2º candle.
 */
export function computeQuoteVolumeSma(
  candles: readonly Pick<Candle, "quoteVolume">[],
  period = 20,
): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < 2 || period < 1) return out;

  for (let i = 1; i < n; i += 1) {
    const start = Math.max(0, i - period + 1);
    let sum = 0;
    let count = 0;
    for (let j = start; j <= i; j += 1) {
      const qv = candles[j].quoteVolume;
      if (typeof qv === "number" && Number.isFinite(qv) && qv > 0) {
        sum += qv;
        count += 1;
      }
    }
    if (count >= 2) {
      out[i] = sum / count;
    }
  }
  return out;
}
