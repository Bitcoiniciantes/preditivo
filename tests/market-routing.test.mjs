import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && context.parentURL) {
        const candidate = resolve(fileURLToPath(context.parentURL), "..", `${specifier}.ts`);
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
      throw err;
    }
  },
});

const { fetchMarket, fetchMultiRsi, fetchReverseRsiMarket } = await import("../lib/api.ts");
const { isCryptoAsset, isStockAsset } = await import("../lib/config.ts");

function makeCandles(count = 65) {
  const dayMs = 86_400_000;
  const start = Date.now() - (count + 5) * dayMs;
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + i * 0.5;
    return {
      time: start + i * dayMs,
      open: base,
      high: base + 1,
      low: base - 1,
      close: base + 0.25,
      volume: 1_000_000,
    };
  });
}

function makeBinanceKlines(count = 65) {
  const dayMs = 86_400_000;
  const start = Date.now() - (count + 5) * dayMs;
  return Array.from({ length: count }, (_, i) => {
    const base = 100 + i * 0.5;
    const t = start + i * dayMs;
    return [t, String(base), String(base + 1), String(base - 1), String(base + 0.25), "1000", t + dayMs - 1];
  });
}

function installFetchEnv(handler) {
  const calls = [];
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;

  globalThis.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: { pathname: "/" },
  };
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    calls.push(url);
    return handler(url);
  };

  return {
    calls,
    restore() {
      globalThis.window = previousWindow;
      globalThis.fetch = previousFetch;
    },
  };
}

test("isCryptoAsset e isStockAsset classificam cripto vs ações/estáticos/B3 corretamente", () => {
  for (const crypto of ["BTC", "ETH", "LINK", "AVAX", "PAXG"]) {
    assert.equal(isCryptoAsset(crypto), true, `${crypto} deveria ser cripto`);
    assert.equal(isStockAsset(crypto), false, `${crypto} não deveria ser stock`);
  }

  for (const nonCrypto of ["MSTR", "PRATA", "COBRE", "URANIO", "NVDA", "AAPL", "TSLA", "PETR4.SA", "^BVSP"]) {
    assert.equal(isCryptoAsset(nonCrypto), false, `${nonCrypto} não deveria ir à Binance`);
  }

  for (const stock of ["MSTR", "PRATA", "COBRE", "URANIO", "NVDA", "AAPL", "TSLA"]) {
    assert.equal(isStockAsset(stock), true, `${stock} deveria ser stock`);
  }
});

test("fetchMarket para MSTR, PRATA, COBRE e URANIO roteia para o Worker com URL exata nos 6 períodos e não chama a Binance", async () => {
  const candles = makeCandles(65);
  const periods = ["15M", "1H", "4H", "1D", "1S", "1M"];
  const expected = [
    ["MSTR", "MSTR"],
    ["PRATA", "SI=F"],
    ["COBRE", "HG=F"],
    ["URANIO", "URNM"],
  ];

  for (const [asset, workerSymbol] of expected) {
    for (const period of periods) {
      const expectedUrl =
        `https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(workerSymbol)}&period=${encodeURIComponent(period)}`;
      const env = installFetchEnv((url) => {
        if (url === expectedUrl) {
          return new Response(JSON.stringify({ candles }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`URL inesperada para ${asset} (${period}): ${url}`);
      });

      try {
        const result = await fetchMarket(asset, period);
        assert.equal(result.asset, asset);
        assert.equal(result.pair, `${asset}/USD`);
        assert.deepEqual(env.calls, [expectedUrl]);
        assert.ok(!env.calls.some((u) => /binance/i.test(u)));
        assert.ok(!env.calls.some((u) => /asset=(PRATA|COBRE|URANIO)\b/.test(u)));
      } finally {
        env.restore();
      }
    }
  }
});

test("fetchMarket para MSTR, PRATA, COBRE e URANIO faz fallback para snapshot local se Worker falhar", async () => {
  const candles = makeCandles(65);
  const allPeriods = { "15M": candles, "1H": candles, "4H": candles, "1D": candles, "1S": candles, "1M": candles };
  const expected = [
    ["MSTR", "mstr", "MSTR"],
    ["PRATA", "prata", "SI=F"],
    ["COBRE", "cobre", "HG=F"],
    ["URANIO", "uranio", "URNM"],
  ];

  for (const [asset, file, workerSymbol] of expected) {
    const expectedWorkerUrl =
      `https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(workerSymbol)}&period=1D`;
    const env = installFetchEnv((url) => {
      if (url === expectedWorkerUrl) {
        return new Response(JSON.stringify({ error: "fail" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith(`/data/${file}.json?v=`)) {
        return new Response(
          JSON.stringify({
            source: "Yahoo Finance • atualização programada",
            updatedAt: Date.now(),
            periods: allPeriods,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`URL inesperada para ${asset}: ${url}`);
    });

    try {
      const result = await fetchMarket(asset, "1D");
      assert.equal(result.asset, asset);
      assert.equal(result.pair, `${asset}/USD`);
      assert.equal(env.calls[0], expectedWorkerUrl);
      assert.match(env.calls[1], new RegExp(`^/data/${file}\\.json\\?v=`));
      assert.ok(!env.calls.some((u) => /binance/i.test(u)));
    } finally {
      env.restore();
    }
  }
});

test("fetchMarket('NVDA', '1D') e fetchMarket('PETR4.SA', '1D') vão direto ao Worker sem chamar a Binance", async () => {
  const candles = makeCandles(65);
  for (const [asset, pair] of [
    ["NVDA", "NVDA/USD"],
    ["PETR4.SA", "PETR4.SA/BRL"],
  ]) {
    const env = installFetchEnv((url) => {
      if (
        url.includes(
          `bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(asset)}&period=1D`,
        )
      ) {
        return new Response(JSON.stringify({ candles }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`URL inesperada para ${asset}: ${url}`);
    });

    try {
      const result = await fetchMarket(asset, "1D");
      assert.equal(result.asset, asset);
      assert.equal(result.pair, pair);
      assert.equal(env.calls.length, 1);
      assert.ok(!env.calls.some((u) => /binance/i.test(u)));
    } finally {
      env.restore();
    }
  }
});

test("fetchMarket('BTC', '1D') consulta Binance klines?symbol=BTCUSDT e não chama o Worker", async () => {
  const klines = makeBinanceKlines(65);
  const env = installFetchEnv((url) => {
    if (url.startsWith("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=120")) {
      return new Response(JSON.stringify(klines), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchMarket("BTC", "1D");
    assert.equal(result.asset, "BTC");
    assert.equal(result.pair, "BTC/USDT");
    assert.equal(env.calls.length, 1);
    assert.ok(!env.calls.some((u) => /workers\.dev/i.test(u)));
  } finally {
    env.restore();
  }
});

test("fetchMultiRsi('NVDA') com ou sem hint vai direto ao Worker e não chama a Binance", async () => {
  const candles = makeCandles(65);
  for (const hint of ["STOCKS", undefined]) {
    const env = installFetchEnv((url) => {
      if (url.includes("bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=NVDA&period=")) {
        return new Response(JSON.stringify({ candles }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`URL inesperada (hint=${String(hint)}): ${url}`);
    });

    try {
      const result = await fetchMultiRsi("NVDA", undefined, hint);
      assert.equal(result.rows.length, 6);
      assert.equal(env.calls.length, 6);
      assert.ok(env.calls.every((u) => u.includes("workers.dev/api/candles?asset=NVDA&period=")));
      assert.ok(!env.calls.some((u) => /binance|NVDAUSDT/i.test(u)));
    } finally {
      env.restore();
    }
  }
});

test("fetchMultiRsi('PETR4.SA', undefined, 'B3') vai direto ao Worker e não chama a Binance", async () => {
  const candles = makeCandles(65);
  const env = installFetchEnv((url) => {
    if (url.includes("bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=PETR4.SA&period=")) {
      return new Response(JSON.stringify({ candles }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchMultiRsi("PETR4.SA", undefined, "B3");
    assert.equal(result.rows.length, 6);
    assert.equal(env.calls.length, 6);
    assert.ok(env.calls.every((u) => u.includes("workers.dev/api/candles?asset=PETR4.SA&period=")));
    assert.ok(!env.calls.some((u) => /binance/i.test(u)));
  } finally {
    env.restore();
  }
});

test("fetchMultiRsi para MSTR, PRATA, COBRE e URANIO usa URL exata do Worker nos 6 períodos e faz fallback para snapshot local sem chamar a Binance", async () => {
  const candles = makeCandles(65);
  const periodList = ["15M", "1H", "4H", "1D", "1S", "1M"];
  const periods = {
    "15M": candles,
    "1H": candles,
    "4H": candles,
    "1D": candles,
    "1S": candles,
    "1M": candles,
  };
  const assets = [
    ["MSTR", "mstr", "MSTR"],
    ["PRATA", "prata", "SI=F"],
    ["COBRE", "cobre", "HG=F"],
    ["URANIO", "uranio", "URNM"],
  ];

  for (const [asset, file, workerSymbol] of assets) {
    // 1) Worker disponível: verifica URL exata para os 6 períodos
    const envOk = installFetchEnv((url) => {
      if (url.startsWith(`/data/${file}.json?v=`)) {
        return new Response(
          JSON.stringify({
            source: "Yahoo Finance • atualização programada",
            updatedAt: Date.now(),
            periods,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (
        url.startsWith(
          `https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(workerSymbol)}&period=`,
        )
      ) {
        return new Response(JSON.stringify({ candles }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`URL inesperada para ${asset}: ${url}`);
    });

    try {
      const result = await fetchMultiRsi(asset, undefined, "STOCKS");
      assert.equal(result.rows.length, 6);
      assert.ok(!envOk.calls.some((u) => /binance/i.test(u)));
      assert.ok(!envOk.calls.some((u) => /asset=(PRATA|COBRE|URANIO)\b/.test(u)));
      for (const p of periodList) {
        const expectedUrl =
          `https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(workerSymbol)}&period=${p}`;
        assert.ok(envOk.calls.includes(expectedUrl), `Faltou chamada exata ${expectedUrl}`);
      }
    } finally {
      envOk.restore();
    }

    // 2) Worker falhando: verifica fallback para snapshot local sem Binance
    const envFallback = installFetchEnv((url) => {
      if (url.startsWith(`/data/${file}.json?v=`)) {
        return new Response(
          JSON.stringify({
            source: "Yahoo Finance • atualização programada",
            updatedAt: Date.now(),
            periods,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (
        url.startsWith(
          `https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(workerSymbol)}&period=`,
        )
      ) {
        return new Response(JSON.stringify({ error: "fail" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`URL inesperada no fallback para ${asset}: ${url}`);
    });

    try {
      const result = await fetchMultiRsi(asset, undefined, "STOCKS");
      assert.equal(result.rows.length, 6);
      assert.ok(envFallback.calls.some((u) => u.startsWith(`/data/${file}.json?v=`)));
      assert.ok(!envFallback.calls.some((u) => /binance/i.test(u)));
      assert.ok(!envFallback.calls.some((u) => /asset=(PRATA|COBRE|URANIO)\b/.test(u)));
    } finally {
      envFallback.restore();
    }
  }
});

test("fetchMultiRsi('BTC', undefined, 'CRIPTO') consulta Binance com limit=240 e não chama o Worker", async () => {
  const klines = makeBinanceKlines(65);
  const env = installFetchEnv((url) => {
    if (
      url.startsWith("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=") &&
      url.endsWith("&limit=240")
    ) {
      return new Response(JSON.stringify(klines), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchMultiRsi("BTC", undefined, "CRIPTO");
    assert.equal(result.rows.length, 6);
    assert.equal(env.calls.length, 6);
    assert.ok(env.calls.every((u) => u.includes("data-api.binance.vision/api/v3/klines?symbol=BTCUSDT") && u.endsWith("&limit=240")));
    assert.ok(!env.calls.some((u) => /workers\.dev/i.test(u)));
  } finally {
    env.restore();
  }
});

test("fetchReverseRsiMarket para NVDA e MSTR vai direto ao Worker sem chamar a Binance", async () => {
  const candles = makeCandles(65);
  for (const asset of ["NVDA", "MSTR"]) {
    const env = installFetchEnv((url) => {
      if (url.includes(`bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${asset}&period=1D`)) {
        return new Response(JSON.stringify({ candles }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`URL inesperada para ${asset}: ${url}`);
    });

    try {
      const result = await fetchReverseRsiMarket(asset, "1D", "stock");
      assert.equal(result.asset, asset);
      assert.equal(result.pair, `${asset}/USD`);
      assert.equal(env.calls.length, 1);
      assert.ok(!env.calls.some((u) => /binance/i.test(u)));
    } finally {
      env.restore();
    }
  }
});

test("fetchReverseRsiMarket('BTC', '1D', 'crypto') consulta Binance com limit=300 e não chama o Worker", async () => {
  const klines = makeBinanceKlines(65);
  const env = installFetchEnv((url) => {
    if (url.startsWith("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=300")) {
      return new Response(JSON.stringify(klines), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  });

  try {
    const result = await fetchReverseRsiMarket("BTC", "1D", "crypto");
    assert.equal(result.asset, "BTC");
    assert.equal(result.pair, "BTC/USDT");
    assert.equal(env.calls.length, 1);
    assert.ok(!env.calls.some((u) => /workers\.dev/i.test(u)));
  } finally {
    env.restore();
  }
});

test("app/page.tsx filtra ticker/24hr por cripto e repassa selectedMarketHint", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /assets\.filter\(isCryptoAsset\)\.map\(/);
  assert.match(page, /fetchMultiRsi\(ticker,controller\.signal,selectedMarketHint\)/);
  assert.match(page, /loadMarket\(ticker,itemPeriod,controller\.signal,selectedMarketHint\)/);
});
