import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { neighboringAsset, neighboringAssetIndex } from "../lib/asset-navigation.ts";

// Navegação ‹/› de ativos: vizinho circular na lista de chips (wrap-around nas
// pontas; ativo fora da lista — digitado manualmente — cai nas extremidades).

const ASSETS = ["BTC", "ETH", "LINK", "AVAX", "PAXG", "MSTR", "PRATA", "COBRE", "URANIO"];

test("meio da lista: › avança e ‹ retrocede um ativo", () => {
  assert.equal(neighboringAsset(ASSETS, "LINK", 1), "AVAX");
  assert.equal(neighboringAsset(ASSETS, "LINK", -1), "ETH");
  assert.equal(neighboringAssetIndex(2, ASSETS.length, 1), 3);
  assert.equal(neighboringAssetIndex(2, ASSETS.length, -1), 1);
});

test("wrap-around: › no último vai para o primeiro; ‹ no primeiro vai para o último", () => {
  assert.equal(neighboringAsset(ASSETS, "URANIO", 1), "BTC");
  assert.equal(neighboringAsset(ASSETS, "BTC", -1), "URANIO");
  assert.equal(neighboringAssetIndex(ASSETS.length - 1, ASSETS.length, 1), 0);
  assert.equal(neighboringAssetIndex(0, ASSETS.length, -1), ASSETS.length - 1);
});

test("ativo fora da lista (digitado manualmente): › = primeiro, ‹ = último", () => {
  assert.equal(neighboringAsset(ASSETS, "DOGE", 1), "BTC");
  assert.equal(neighboringAsset(ASSETS, "DOGE", -1), "URANIO");
  assert.equal(neighboringAsset(ASSETS, null, 1), "BTC");
  assert.equal(neighboringAsset(ASSETS, undefined, -1), "URANIO");
  assert.equal(neighboringAssetIndex(-1, ASSETS.length, 1), 0);
  assert.equal(neighboringAssetIndex(-1, ASSETS.length, -1), ASSETS.length - 1);
});

test("lista vazia ou unitária", () => {
  assert.equal(neighboringAsset([], "BTC", 1), null);
  assert.equal(neighboringAssetIndex(0, 0, 1), null);
  assert.equal(neighboringAsset(["BTC"], "BTC", 1), "BTC");
  assert.equal(neighboringAsset(["BTC"], "BTC", -1), "BTC");
});

test("integração: rodapé tem ‹/› via stepAsset e barra superior segue intacta", async () => {
  const comp = await readFile(new URL("../app/PriceStructureChart.tsx", import.meta.url), "utf8");
  const footer = comp.slice(comp.indexOf("chartV2FooterNav"));
  assert.match(comp, /neighboringAsset\(assets, ticker \|\| asset, delta\)/, "stepAsset usa a função pura");
  assert.match(footer, /onClick=\{\(\) => stepAsset\(-1\)\}/, "rodapé ‹ chama stepAsset(-1)");
  assert.match(footer, /onClick=\{\(\) => stepAsset\(1\)\}/, "rodapé › chama stepAsset(1)");
  assert.match(footer, /aria-label="Ativo anterior"/);
  assert.match(footer, /aria-label="Próximo ativo"/);
  // Barra superior (tela cheia): botões < e > continuam existindo com o mesmo handler.
  assert.match(comp, /chartV2FsAssetList[\s\S]*?stepAsset\(-1\)/, "‹ superior preservado");
  assert.match(comp, /stepAsset\(1\)[\s\S]*?chartV2FsAssetList|chartV2FsAssets[\s\S]*?stepAsset\(1\)/, "› superior preservado");
  // Posição: nav DEPOIS do indicador dentro do rodapé.
  const footerBlock = comp.slice(comp.indexOf('<div className="chartV2Footer">'));
  assert.ok(
    footerBlock.indexOf("chartV2VisibleExtremes") < footerBlock.indexOf("chartV2FooterNav"),
    "nav de ativos fica à direita do indicador Topo-Fundo/Fundo-Topo",
  );
});
