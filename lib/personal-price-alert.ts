export const PERSONAL_PRICE_ALERTS_BASE_URL =
  "https://mural-bitcoiniciantes-default-rtdb.firebaseio.com/termometro/personal_price_alerts";
export const PERSONAL_PRICE_ALERTS_URL = `${PERSONAL_PRICE_ALERTS_BASE_URL}.json`;

export type PersonalAlertMarket = "crypto" | "stock" | "b3";
export type PersonalAlertDirection = "ABOVE" | "BELOW";

export type PersonalPriceAlert = {
  market: PersonalAlertMarket;
  ticker: string;
  targetPrice: number;
  direction: PersonalAlertDirection;
  active: boolean;
  createdAt: number;
  triggeredAt?: number | null;
  triggeredPrice?: number | null;
  /** Estado da entrega do disparo: "sending" (reivindicado, envio em curso) ou "sent" (Telegram confirmou). */
  deliveryState?: "sending" | "sent" | null;
  /** Última checagem concluída; janela de toque começa aqui (ou na criação, o que for maior). */
  lastCheckedAt?: number | null;
  /** Quantidade de reivindicações de envio (claim) já feitas; limita reenvios de "sending" abandonado. */
  deliveryAttempts?: number | null;
};

export type PersonalPriceAlertItem = PersonalPriceAlert & {
  id: string;
};

export type PersonalAlertAssetGroup = {
  key: string;
  market: PersonalAlertMarket;
  ticker: string;
  symbol: string;
  alerts: PersonalPriceAlertItem[];
};

export function personalPriceAlertItemUrl(id: string): string {
  return `${PERSONAL_PRICE_ALERTS_BASE_URL}/${encodeURIComponent(id)}.json`;
}

export function createPersonalAlertId(): string {
  const randomPart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}_${randomPart}`;
}

export function normalizeAlertTicker(market: PersonalAlertMarket, raw: string): string {
  const cleaned = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!cleaned) return "";
  if (market === "crypto") {
    return cleaned.replace(/\/USDT$/i, "").replace(/[^A-Z0-9]/g, "");
  }
  if (market === "b3") {
    return cleaned.replace(/[^A-Z0-9.]/g, "");
  }
  return cleaned.replace(/[^A-Z0-9.=^-]/g, "");
}

export function resolveProviderSymbol(market: PersonalAlertMarket, ticker: string): string {
  const normalized = normalizeAlertTicker(market, ticker);
  if (!normalized) return "";
  if (market === "crypto") {
    return normalized.endsWith("USDT") ? normalized : `${normalized}USDT`;
  }
  if (market === "b3") {
    return normalized.endsWith(".SA") ? normalized : `${normalized}.SA`;
  }
  return normalized;
}

function normalizeSingleSeparator(cleaned: string, separator: "," | "."): string {
  const parts = cleaned.split(separator);
  if (parts.length < 2) return cleaned;
  if (parts.length > 2) {
    // Vários separadores: todos como milhar, exceto o último se não tiver 3 dígitos (decimal).
    const last = parts[parts.length - 1];
    if (last.length === 3) return parts.join("");
    return `${parts.slice(0, -1).join("")}.${last}`;
  }
  const [integerPart, fractionPart] = parts;
  // Um único separador seguido de exatamente 3 dígitos é milhar ("48.000" -> 48000),
  // exceto quando a parte inteira é "0" ("0.125" é decimal de verdade).
  // A UI mostra o valor interpretado antes de armar para desfazer ambiguidades restantes ("10.125").
  const isThousands =
    fractionPart.length === 3 && integerPart.length >= 1 && integerPart !== "0" && integerPart !== "-0";
  return isThousands ? `${integerPart}${fractionPart}` : `${integerPart}.${fractionPart}`;
}

export function parseAlertPrice(raw: string): number | null {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[R$US\s]/gi, "");
  if (!cleaned) return null;

  let normalized = cleaned;
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, "").replace(",", ".")
        : cleaned.replace(/,/g, "");
  } else if (lastComma !== -1) {
    normalized = normalizeSingleSeparator(cleaned, ",");
  } else if (lastDot !== -1) {
    normalized = normalizeSingleSeparator(cleaned, ".");
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/** Alerta ativo idêntico (mesmo mercado, ticker normalizado, alvo e direção), se existir. */
export function findDuplicateActiveAlert(
  alerts: PersonalPriceAlertItem[],
  candidate: Pick<PersonalPriceAlert, "market" | "ticker" | "targetPrice" | "direction">,
): PersonalPriceAlertItem | null {
  const symbol = resolveProviderSymbol(candidate.market, candidate.ticker);
  if (!symbol) return null;
  return (
    alerts.find(
      (alert) =>
        alert.active === true &&
        alert.market === candidate.market &&
        // Símbolo do provedor trata "BTC" e "BTCUSDT" (e "PETR4"/"PETR4.SA") como o mesmo ativo.
        resolveProviderSymbol(alert.market, alert.ticker) === symbol &&
        alert.direction === candidate.direction &&
        alert.targetPrice === candidate.targetPrice,
    ) ?? null
  );
}

export function resolveAlertDirection(
  targetPrice: number,
  currentPrice: number,
): PersonalAlertDirection {
  return targetPrice >= currentPrice ? "ABOVE" : "BELOW";
}

export function hasCrossedPersonalTarget(
  alert: Pick<PersonalPriceAlert, "active" | "targetPrice" | "direction"> | null | undefined,
  currentPrice: number,
): boolean {
  if (!alert || alert.active !== true) return false;
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return false;
  if (!Number.isFinite(alert.targetPrice) || alert.targetPrice <= 0) return false;
  return alert.direction === "ABOVE"
    ? currentPrice >= alert.targetPrice
    : currentPrice <= alert.targetPrice;
}

export function parsePersonalPriceAlert(raw: unknown): PersonalPriceAlert | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  const market = candidate.market;
  if (market !== "crypto" && market !== "stock" && market !== "b3") return null;

  const ticker = typeof candidate.ticker === "string" ? normalizeAlertTicker(market, candidate.ticker) : "";
  const targetPrice = Number(candidate.targetPrice);
  const direction = candidate.direction;
  if (!ticker || !Number.isFinite(targetPrice) || targetPrice <= 0) return null;
  if (direction !== "ABOVE" && direction !== "BELOW") return null;

  return {
    market,
    ticker,
    targetPrice,
    direction,
    active: candidate.active === true,
    createdAt: Number.isFinite(Number(candidate.createdAt)) ? Number(candidate.createdAt) : 0,
    triggeredAt: Number.isFinite(Number(candidate.triggeredAt)) ? Number(candidate.triggeredAt) : null,
    triggeredPrice: Number.isFinite(Number(candidate.triggeredPrice)) ? Number(candidate.triggeredPrice) : null,
    deliveryState:
      candidate.deliveryState === "sending" || candidate.deliveryState === "sent"
        ? candidate.deliveryState
        : null,
    lastCheckedAt: Number.isFinite(Number(candidate.lastCheckedAt)) && Number(candidate.lastCheckedAt) > 0
      ? Number(candidate.lastCheckedAt)
      : null,
    deliveryAttempts: Number.isFinite(Number(candidate.deliveryAttempts)) && Number(candidate.deliveryAttempts) > 0
      ? Math.floor(Number(candidate.deliveryAttempts))
      : null,
  };
}

export function parsePersonalPriceAlertsMap(raw: unknown): PersonalPriceAlertItem[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const items: PersonalPriceAlertItem[] = [];
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    const cleanId = id.trim();
    if (!cleanId) continue;
    const parsed = parsePersonalPriceAlert(entry);
    if (!parsed) continue;
    items.push({ ...parsed, id: cleanId });
  }
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export function groupActivePersonalAlertsByAsset(
  alerts: PersonalPriceAlertItem[],
): PersonalAlertAssetGroup[] {
  const groups = new Map<string, PersonalAlertAssetGroup>();
  for (const alert of alerts) {
    if (alert.active !== true) continue;
    const symbol = resolveProviderSymbol(alert.market, alert.ticker);
    if (!symbol) continue;
    const key = `${alert.market}:${symbol}`;
    const existing = groups.get(key);
    if (existing) {
      existing.alerts.push(alert);
    } else {
      groups.set(key, {
        key,
        market: alert.market,
        ticker: alert.ticker,
        symbol,
        alerts: [alert],
      });
    }
  }
  return [...groups.values()];
}

export function alertCurrencyLabel(market: PersonalAlertMarket): string {
  if (market === "b3") return "R$";
  if (market === "crypto") return "USDT";
  return "USD";
}

export function formatAlertPrice(market: PersonalAlertMarket, value: number): string {
  const digits = value < 1 ? 4 : 2;
  const formatted = value.toLocaleString("pt-BR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return market === "b3" ? `R$ ${formatted}` : `${alertCurrencyLabel(market)} ${formatted}`;
}
