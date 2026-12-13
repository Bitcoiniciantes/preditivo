// Navegação circular entre ativos (‹/›): índice do vizinho em uma lista
// ordenada, com wrap-around nas pontas. Ativo fora da lista (digitado
// manualmente): próximo = primeiro, anterior = último.

export function neighboringAssetIndex(currentIndex: number, length: number, delta: number): number | null {
  if (!Number.isInteger(length) || length <= 0) return null;
  if (currentIndex < 0 || currentIndex >= length) {
    return delta < 0 ? length - 1 : 0;
  }
  return (((currentIndex + delta) % length) + length) % length;
}

export function neighboringAsset(
  assets: readonly string[],
  currentAsset: string | null | undefined,
  delta: number,
): string | null {
  if (!assets.length) return null;
  const currentIndex = currentAsset ? assets.indexOf(currentAsset) : -1;
  const nextIndex = neighboringAssetIndex(currentIndex, assets.length, delta);
  return nextIndex == null ? null : assets[nextIndex];
}
