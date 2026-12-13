import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  formatVisibleExtremesPct,
  summarizeCandles,
  summarizeVisibleExtremes,
} from "../lib/chart-engine.ts";

// Extremos cronológicos da janela visível (Topo-Fundo / Fundo-Topo):
// direção derivada da ordem temporal entre minLow e maxHigh do slice visível.

const candle = (open, high, low, close) => ({ time: 0, open, high, low, close, volume: 1 });

test("alta (minIdx < maxIdx): 62535.24 → 87395.67 = +39,75% (Fundo-Topo:)", () => {
  const stats = summarizeVisibleExtremes([
    candle(63_000, 64_000, 62_535.24, 63_800),
    candle(63_800, 71_000, 63_100, 70_500),
    candle(70_500, 87_395.67, 69_900, 86_000),
  ]);
  assert.equal(stats.minLow, 62_535.24);
  assert.equal(stats.maxHigh, 87_395.67);
  assert.ok(stats.minIdx < stats.maxIdx);
  assert.equal(stats.direction, "up");
  assert.equal(stats.label, "Fundo-Topo");
  assert.equal(formatVisibleExtremesPct(stats.direction, stats.pct), "+39,75%");
});

test("queda (maxIdx < minIdx): 446.50 → 404.10 = -9,50% (Topo-Fundo:)", () => {
  const stats = summarizeVisibleExtremes([
    candle(445, 446.5, 440, 442),
    candle(442, 444, 425, 428),
    candle(428, 430, 404.1, 406),
  ]);
  assert.equal(stats.maxHigh, 446.5);
  assert.equal(stats.minLow, 404.1);
  assert.ok(stats.maxIdx < stats.minIdx);
  assert.equal(stats.direction, "down");
  assert.equal(stats.label, "Topo-Fundo");
  assert.equal(formatVisibleExtremesPct(stats.direction, stats.pct), "-9,50%");
});

test("série plana (maxHigh === minLow): 0,00% neutro com rótulo Topo-Fundo:", () => {
  const stats = summarizeVisibleExtremes([
    candle(100, 100, 100, 100),
    candle(100, 100, 100, 100),
    candle(100, 100, 100, 100),
  ]);
  assert.equal(stats.maxHigh, stats.minLow);
  assert.equal(stats.direction, "flat");
  assert.equal(stats.pct, 0);
  assert.equal(stats.label, "Topo-Fundo");
  assert.equal(formatVisibleExtremesPct(stats.direction, stats.pct), "0,00%");
});

test("candle único (minIdx === maxIdx): desempate por close >= open", () => {
  const up = summarizeVisibleExtremes([candle(100, 110, 100, 110)]);
  assert.equal(up.minIdx, 0);
  assert.equal(up.maxIdx, 0);
  assert.equal(up.direction, "up");
  assert.equal(up.label, "Fundo-Topo");
  assert.equal(formatVisibleExtremesPct(up.direction, up.pct), "+10,00%");

  const down = summarizeVisibleExtremes([candle(110, 110, 100, 100)]);
  assert.equal(down.direction, "down");
  assert.equal(down.label, "Topo-Fundo");
  assert.equal(formatVisibleExtremesPct(down.direction, down.pct), "-9,09%");

  // Doji (close === open) conta como alta no desempate.
  const doji = summarizeVisibleExtremes([candle(100, 105, 95, 100)]);
  assert.equal(doji.direction, "up");
  assert.equal(doji.label, "Fundo-Topo");
});

test("slice vazio retorna null; summarizeCandles expõe os mesmos extremos", () => {
  assert.equal(summarizeVisibleExtremes([]), null);
  assert.equal(summarizeCandles([]), null);

  const stats = summarizeCandles([
    candle(50, 55, 48, 52),
    candle(52, 60, 51, 58),
  ]);
  assert.equal(stats.low, stats.minLow);
  assert.equal(stats.high, stats.maxHigh);
  assert.equal(stats.direction, "up");
  assert.equal(stats.label, "Fundo-Topo");
});

test("integração: motor publica onWindowStats e componente renderiza no rodapé com pct +30%", async () => {
  const [engine, comp, css] = await Promise.all([
    readFile(new URL("../lib/chart-engine.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/PriceStructureChart.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  // Motor: publishStats deduplicado por (direction, pct, maxHigh, minLow) a cada draw (rAF no pan/zoom).
  assert.match(engine, /stats\.direction, stats\.pct, stats\.maxHigh, stats\.minLow/);
  assert.match(engine, /onWindowStats/);
  // Componente: consome o callback com throttle rAF + dedupe e exibe rótulo/percentual/extremos.
  assert.match(comp, /onWindowStats: handleWindowStats/);
  assert.match(comp, /requestAnimationFrame/);
  assert.match(comp, /chartV2VisibleExtremes/);
  assert.match(comp, /formatVisibleExtremesPct/);
  // Tipografia: percentual 30% maior que o rodapé, exclusivamente no span do valor.
  assert.match(css, /\.chartV2VisibleExtremesPct \{\s*font-size: 1\.3em;\s*font-weight: 700;\s*line-height: 1;/);
  assert.match(css, /\.chartV2VisibleExtremes \{[^}]*align-items: baseline;/);
});
