import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolveWsUrl } from "../lib/useMarketStream.ts";

test("resolveWsUrl usa ws://localhost:3001 em localhost/127.0.0.1 quando vazio", () => {
  assert.equal(resolveWsUrl("", "localhost"), "ws://localhost:3001");
  assert.equal(resolveWsUrl("", "127.0.0.1"), "ws://localhost:3001");
  assert.equal(resolveWsUrl("   ", "[::1]"), "ws://localhost:3001");
});

test("resolveWsUrl respeita URL customizada em localhost", () => {
  assert.equal(resolveWsUrl("ws://localhost:4001", "localhost"), "ws://localhost:4001");
  assert.equal(resolveWsUrl("wss://stream.exemplo.com", "127.0.0.1"), "wss://stream.exemplo.com");
});

test("resolveWsUrl retorna null em produção quando URL está vazia", () => {
  assert.equal(resolveWsUrl("", "termometropreditivo.pages.dev"), null);
  assert.equal(resolveWsUrl("   ", "termometropreditivo.pages.dev"), null);
});

test("resolveWsUrl bloqueia ws://localhost em produção mesmo se configurado por engano", () => {
  assert.equal(resolveWsUrl("ws://localhost:3001", "termometropreditivo.pages.dev"), null);
  assert.equal(resolveWsUrl("ws://localhost:3001/", "termometropreditivo.pages.dev"), null);
  assert.equal(resolveWsUrl("ws://127.0.0.1:3001", "termometropreditivo.pages.dev"), null);
  assert.equal(resolveWsUrl("wss://localhost:3001/ws", "termometropreditivo.pages.dev"), null);
});

test("resolveWsUrl permite URL wss:// de produção em termometropreditivo.pages.dev", () => {
  assert.equal(
    resolveWsUrl("wss://bitcoiniciantes-market.a.run.app", "termometropreditivo.pages.dev"),
    "wss://bitcoiniciantes-market.a.run.app",
  );
});

test("MarketStreamProvider não tem fallback hardcoded para ws://localhost:3001", async () => {
  const provider = await readFile(new URL("../app/MarketStreamProvider.tsx", import.meta.url), "utf8");
  assert.ok(
    !/WS_URL\s*=.*ws:\/\/localhost:3001/.test(provider),
    "WS_URL não deve fazer fallback para ws://localhost:3001",
  );
});
