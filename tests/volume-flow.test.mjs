import assert from "node:assert/strict";
import test from "node:test";
import { computeChartLayout, mountChartEngine } from "../lib/chart-engine.ts";
import {
  applyAggTradeToCandles,
  applyKlineToCandles,
  computeQuoteVolumeSma,
  formatCompactUsdVolumePtBr,
  formatCompactVolumePtBr,
  hasRealBuySellVolume,
  mergeLivePriceIntoCandles,
} from "../lib/volume-flow.ts";

function makeCryptoCandles(count = 10, withFlow = true) {
  const base = 1_700_000_000_000;
  return Array.from({ length: count }, (_, i) => {
    const open = 100 + i;
    const close = open + (i % 2 === 0 ? 2 : -1);
    const volume = 1000 + i * 100;
    const buyVolume = withFlow ? volume * 0.6 : undefined;
    const sellVolume = withFlow ? volume - buyVolume : undefined;
    const quoteVolume = withFlow ? volume * close : undefined;
    const buyQuoteVolume = withFlow && quoteVolume !== undefined ? quoteVolume * 0.6 : undefined;
    const sellQuoteVolume =
      withFlow && quoteVolume !== undefined && buyQuoteVolume !== undefined
        ? quoteVolume - buyQuoteVolume
        : undefined;
    return {
      time: base + i * 3_600_000,
      open,
      high: Math.max(open, close) + 1,
      low: Math.min(open, close) - 1,
      close,
      volume,
      ...(withFlow
        ? { buyVolume, sellVolume, quoteVolume, buyQuoteVolume, sellQuoteVolume }
        : {}),
    };
  });
}

test("elegibilidade: somente cripto online com buyVolume/sellVolume reais é elegível", () => {
  const withFlow = makeCryptoCandles(10, true);
  const withoutFlow = makeCryptoCandles(10, false);

  assert.equal(hasRealBuySellVolume(withFlow, "BTC", "CRIPTO"), true);
  assert.equal(hasRealBuySellVolume(withFlow, "ETH"), true);
  assert.equal(hasRealBuySellVolume(withoutFlow, "BTC", "CRIPTO"), false);
  assert.equal(hasRealBuySellVolume(withFlow, "MSTR", "STOCKS"), false);
  assert.equal(hasRealBuySellVolume(withFlow, "PRATA", "STOCKS"), false);
  assert.equal(hasRealBuySellVolume(withFlow, "NVDA", "STOCKS"), false);
  assert.equal(hasRealBuySellVolume(withFlow, "PETR4", "B3"), false);
  assert.equal(hasRealBuySellVolume([], "BTC", "CRIPTO"), false);
});

test("tempo real @kline lê k.V, k.q e k.Q preservando dados em ticks parciais", () => {
  const candles = makeCryptoCandles(5, true);
  const lastTime = candles[candles.length - 1].time;

  const updated = applyKlineToCandles(candles, {
    k: {
      t: lastTime,
      o: "104",
      h: "110",
      l: "103",
      c: "108",
      v: "2500",
      V: "1500",
      q: "270000",
      Q: "162000",
    },
  });

  assert.equal(updated.length, 5);
  assert.equal(updated[4].volume, 2500);
  assert.equal(updated[4].buyVolume, 1500);
  assert.equal(updated[4].sellVolume, 1000);
  assert.equal(updated[4].quoteVolume, 270000);
  assert.equal(updated[4].buyQuoteVolume, 162000);
  assert.equal(updated[4].sellQuoteVolume, 108000);
  assert.equal(updated[4].close, 108);

  const partial = mergeLivePriceIntoCandles(updated, 109.5);
  assert.equal(partial[4].close, 109.5);
  assert.equal(partial[4].volume, 2500);
  assert.equal(partial[4].quoteVolume, 270000);
  assert.equal(partial[4].buyQuoteVolume, 162000);
  assert.equal(partial[4].sellQuoteVolume, 108000);
});

test("tempo real @aggTrade acumula notional (price * qty) em quoteVolume sem quebrar candle.volume", () => {
  const candles = makeCryptoCandles(3, true);
  const initialBuy = candles[2].buyVolume;
  const initialSell = candles[2].sellVolume;
  const initialVol = candles[2].volume;
  const initialQuote = candles[2].quoteVolume;
  const initialBuyQuote = candles[2].buyQuoteVolume;
  const initialSellQuote = candles[2].sellQuoteVolume;

  const afterBuy = applyAggTradeToCandles(candles, { p: "105", q: "50", m: false });
  assert.equal(afterBuy[2].buyVolume, initialBuy + 50);
  assert.equal(afterBuy[2].sellVolume, initialSell);
  assert.equal(afterBuy[2].volume, initialVol + 50);
  assert.equal(afterBuy[2].quoteVolume, initialQuote + 5250);
  assert.equal(afterBuy[2].buyQuoteVolume, initialBuyQuote + 5250);
  assert.equal(afterBuy[2].sellQuoteVolume, initialSellQuote);

  const afterSell = applyAggTradeToCandles(afterBuy, { p: "104", q: "30", m: true });
  assert.equal(afterSell[2].buyVolume, initialBuy + 50);
  assert.equal(afterSell[2].sellVolume, initialSell + 30);
  assert.equal(afterSell[2].volume, initialVol + 80);
  assert.equal(afterSell[2].quoteVolume, initialQuote + 5250 + 3120);
  assert.equal(afterSell[2].buyQuoteVolume, initialBuyQuote + 5250);
  assert.equal(afterSell[2].sellQuoteVolume, initialSellQuote + 3120);
});

test("formatação compacta pt-BR de volume e dólar ($)", () => {
  assert.equal(formatCompactVolumePtBr(850), "850");
  assert.equal(formatCompactVolumePtBr(12_500), "12,5k");
  assert.equal(formatCompactVolumePtBr(2_340_000), "2,34M");
  assert.equal(formatCompactVolumePtBr(1_500_000_000), "1,5B");

  assert.equal(formatCompactUsdVolumePtBr(850), "$850");
  assert.equal(formatCompactUsdVolumePtBr(890_400_000), "$890,4M");
  assert.equal(formatCompactUsdVolumePtBr(42_850_000_000), "$42,85B");
  assert.equal(formatCompactUsdVolumePtBr(-1_500_000_000_000), "-$1,5T");
});

test("computeQuoteVolumeSma calcula média acumulada no início e SMA(20) completa sem NaN", () => {
  const candles = Array.from({ length: 25 }, (_, i) => ({
    quoteVolume: (i + 1) * 1_000,
  }));
  const sma = computeQuoteVolumeSma(candles, 20);
  assert.equal(sma.length, 25);
  assert.equal(sma[0], null);
  assert.equal(sma[1], 1_500); // média de 1000 e 2000
  assert.equal(sma[19], 10_500); // média de 1000..20000
  assert.equal(sma[24], 15_500); // média de 6000..25000
  assert.ok(sma.slice(1).every((v) => typeof v === "number" && Number.isFinite(v)));
});

test("computeChartLayout isola painel de preço e colapsa volume quando inativo", () => {
  const off = computeChartLayout(600, false);
  assert.equal(off.volumeHeight, 0);
  assert.equal(off.gap, 0);
  assert.equal(off.priceBottom, off.usableBottom);
  assert.equal(off.priceHeight, 570);

  const on = computeChartLayout(600, true);
  assert.ok(on.volumeHeight >= 68);
  assert.equal(on.gap, 6);
  assert.equal(on.priceBottom + on.gap + on.volumeHeight, on.usableBottom);
  assert.equal(on.volumeTop, on.priceBottom + on.gap);
  assert.equal(on.volumeBottom, on.usableBottom);
});

test("mountChartEngine preserva marcações (Linha H e Raio) ao alternar showVolume", () => {
  const ops = [];
  const ctxStub = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillRect(x, y, w, h) {
      ops.push({ x, y, w, h });
    },
    fillText() {},
    arc() {},
    fill() {},
    setLineDash() {},
    measureText: (t) => ({ width: String(t).length * 6 }),
  };
  const canvas = {
    clientWidth: 800,
    clientHeight: 500,
    width: 800,
    height: 500,
    style: {},
    getContext: () => ctxStub,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
  };
  const panel = {
    querySelector: (sel) => (sel === "canvas" ? canvas : null),
    getAttribute: () => "dark",
  };

  const candles = makeCryptoCandles(20, true);
  const engine = mountChartEngine(panel, {
    candles,
    currency: "USD",
    showVolume: false,
  });

  const drawings = [
    { id: "h1", type: "hline", price: 110.5 },
    { id: "r1", type: "ray", t1: candles[2].time, p1: 102, t2: candles[10].time, p2: 112 },
  ];
  engine.setDrawings(drawings);
  assert.deepEqual(engine.getDrawings().map((d) => d.id), ["h1", "r1"]);

  ops.length = 0;
  engine.update({ candles, currency: "USD", showVolume: true }, false);
  const withVolumeRects = ops.length;
  assert.ok(withVolumeRects > 20, "deve desenhar barras no subpainel de volume");

  const afterToggle = engine.getDrawings();
  assert.equal(afterToggle[0].price, 110.5);
  assert.equal(afterToggle[1].p1, 102);
  assert.equal(afterToggle[1].p2, 112);

  engine.update({ candles, currency: "USD", showVolume: false }, false);
  assert.equal(engine.getDrawings()[0].price, 110.5);
  engine.destroy();
});

test("barra única de volume usa cor do vencedor do fluxo real (ignora direção do preço)", () => {
  const volumeRects = [];
  const ctxStub = {
    fillStyle: "",
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillRect(x, y, w, h) {
      if (y >= 360 && w <= 10) {
        volumeRects.push({ x, y, w, h, fillStyle: this.fillStyle });
      }
    },
    fillText() {},
    arc() {},
    fill() {},
    setLineDash() {},
    measureText: (t) => ({ width: String(t).length * 6 }),
  };
  const canvas = {
    clientWidth: 800,
    clientHeight: 500,
    width: 800,
    height: 500,
    style: {},
    getContext: () => ctxStub,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
  };
  const panel = {
    querySelector: (sel) => (sel === "canvas" ? canvas : null),
    getAttribute: () => "dark",
  };

  const base = 1_700_000_000_000;
  // Candle 0: preço caiu (close < open), mas compra venceu (buyQuoteVolume > sellQuoteVolume) -> barra VERDE
  // Candle 1: preço subiu (close > open), mas venda venceu (sellQuoteVolume > buyQuoteVolume) -> barra VERMELHA
  const candles = [
    {
      time: base,
      open: 110,
      high: 112,
      low: 100,
      close: 102,
      volume: 10,
      quoteVolume: 100_000,
      buyQuoteVolume: 70_000,
      sellQuoteVolume: 30_000,
    },
    {
      time: base + 3_600_000,
      open: 102,
      high: 115,
      low: 101,
      close: 112,
      volume: 10,
      quoteVolume: 100_000,
      buyQuoteVolume: 25_000,
      sellQuoteVolume: 75_000,
    },
  ];

  const engine = mountChartEngine(panel, {
    candles,
    currency: "USD",
    showVolume: true,
  });

  // Exatamente 1 barra por candle (2 barras no total)
  assert.equal(volumeRects.length, 2);
  assert.equal(volumeRects[0].fillStyle, "rgba(38, 166, 154, 0.78)");
  assert.equal(volumeRects[1].fillStyle, "rgba(184, 82, 61, 0.82)");
  assert.equal(Math.round(volumeRects[0].h), Math.round(volumeRects[1].h));

  engine.destroy();
});

test("HUD exibe valores em $ e destaca razão >= 2,0x MA20 em âmbar (detecção de flush)", () => {
  const texts = [];
  const ctxStub = {
    fillStyle: "",
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillRect() {},
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, fillStyle: this.fillStyle });
    },
    arc() {},
    fill() {},
    setLineDash() {},
    measureText: (t) => ({ width: String(t).length * 6 }),
  };
  const canvas = {
    clientWidth: 800,
    clientHeight: 500,
    width: 800,
    height: 500,
    style: {},
    getContext: () => ctxStub,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
  };
  const panel = {
    querySelector: (sel) => (sel === "canvas" ? canvas : null),
    getAttribute: () => "dark",
  };

  const candles = makeCryptoCandles(25, true);
  // Último candle com pico de 3x a média anterior (flush)
  candles[24] = {
    ...candles[24],
    quoteVolume: 1_000_000,
    buyQuoteVolume: 300_000,
    sellQuoteVolume: 700_000,
  };

  const engine = mountChartEngine(panel, {
    candles,
    currency: "USD",
    showVolume: true,
  });

  const maSeg = texts.find((t) => t.text.includes("x MA20"));
  assert.ok(maSeg, "HUD deve exibir razão contra MA20");
  assert.equal(maSeg.fillStyle, "#fbbf24", "razão >= 2,0x deve destacar em âmbar");
  assert.ok(texts.some((t) => t.text.startsWith("Vol C: $")), "HUD deve formatar em $");

  engine.destroy();
});

test("régua horizontal com snap no topo da barra + badge no eixo Y apenas com crosshair ativo", () => {
  const listeners = new Map();
  const texts = [];
  const arcs = [];
  const ctxStub = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillRect() {},
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y });
    },
    arc(x, y, r) {
      arcs.push({ x, y, r });
    },
    fill() {},
    setLineDash() {},
    measureText: (t) => ({ width: String(t).length * 6 }),
  };
  const canvas = {
    clientWidth: 800,
    clientHeight: 500,
    width: 800,
    height: 500,
    style: {},
    getContext: () => ctxStub,
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
  };
  const panel = {
    querySelector: (sel) => (sel === "canvas" ? canvas : null),
    getAttribute: () => "dark",
  };

  const candles = makeCryptoCandles(20, true);
  const engine = mountChartEngine(panel, {
    candles,
    currency: "USD",
    showVolume: true,
  });

  // Passivo (sem hover): sem ponto de foco e sem badge no eixo Y do volume (eixo Y tem apenas preço + max/50% = 2 textos de volume)
  assert.equal(arcs.length, 0);
  const passiveAxisTexts = texts.filter((t) => t.x > 710 && t.y > 360);
  assert.equal(passiveAxisTexts.length, 2, "modo passivo deve mostrar apenas max e 50% no eixo Y do volume");

  // Hover no painel de preço: ativa snap no topo da barra, marcador arc(2.5) e badge no eixo Y do volume
  const move = listeners.get("pointermove");
  move({ clientX: 120, clientY: 150, pointerType: "mouse", pointerId: 1 });
  texts.length = 0;
  arcs.length = 0;
  engine.draw();

  assert.equal(arcs.length, 1, "deve desenhar marcador no topo da barra em foco");
  assert.equal(arcs[0].r, 2.5);
  const activeAxisTexts = texts.filter((t) => t.x > 710 && t.y > 360);
  assert.equal(activeAxisTexts.length, 3, "hover ativo deve adicionar o badge de volume total no eixo Y");

  // Hover diretamente sobre o subpainel de volume também ativa snap + badge
  move({ clientX: 180, clientY: 420, pointerType: "mouse", pointerId: 1 });
  texts.length = 0;
  arcs.length = 0;
  engine.draw();

  assert.equal(arcs.length, 1);
  assert.equal(texts.filter((t) => t.x > 710 && t.y > 360).length, 3);

  engine.destroy();
});
