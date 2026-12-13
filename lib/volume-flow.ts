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
  const qv = candle.quoteVolume;
  const bqv = candle.buyQuoteVolume;
  const sqv = candle.sellQuoteVolume;
  
  if (
    typeof qv !== "number" ||
    !Number.isFinite(qv) ||
    qv <= 0 ||
    typeof bqv !== "number" ||
    !Number.isFinite(bqv) ||
    bqv < 0 ||
    typeof sqv !== "number" ||
    !Number.isFinite(sqv) ||
    sqv < 0
  ) {
    return false;
  }

  // buyQuoteVolume não pode exceder quoteVolume total
  if (bqv > qv) return false;

  // Consistência: buy + sell ≈ quote (tolerância de 1% + epsilon numérico)
  const sum = bqv + sqv;
  const diff = Math.abs(sum - qv);
  const tolerance = qv * 0.01 + 1e-6;
  return diff <= tolerance;
}

/**
 * Decide elegibilidade do subpainel de Volume C/V:
 * exige ativo cripto online (não estático/ação/ETF/commodity/B3) e cobertura
 * mínima de >= 90% dos candles com fluxo financeiro válido.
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
  
  const validCount = candles.filter((candle) => hasValidQuoteBuySellVolume(candle)).length;
  const coverage = validCount / candles.length;
  return coverage >= 0.9;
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
 * Para cada candle `i`, calcula a média dos **20 candles válidos anteriores** (i-20 .. i-1),
 * excluindo o próprio candle `i`. Retorna `null` quando não há 20 candles válidos anteriores.
 */
export function computeQuoteVolumeSma(
  candles: readonly Pick<Candle, "quoteVolume">[],
  period = 20,
): Array<number | null> {
  const n = candles.length;
  const out: Array<number | null> = new Array(n).fill(null);
  if (n < 1 || period < 1) return out;

  for (let i = 0; i < n; i += 1) {
    if (i < period) {
      // Não há 20 candles anteriores válidos
      out[i] = null;
      continue;
    }
    // Soma os `period` candles anteriores (i - period .. i - 1), excluindo o candle atual `i`
    const start = i - period;
    let sum = 0;
    let count = 0;
    for (let j = start; j < i; j += 1) {
      const qv = candles[j].quoteVolume;
      if (typeof qv === "number" && Number.isFinite(qv) && qv > 0) {
        sum += qv;
        count += 1;
      }
    }
    // Exige exatamente `period` candles válidos
    if (count === period) {
      out[i] = sum / count;
    } else {
      out[i] = null;
    }
  }
  return out;
}
