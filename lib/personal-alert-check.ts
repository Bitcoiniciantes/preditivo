import {
  formatAlertPrice,
  groupActivePersonalAlertsByAsset,
  type PersonalPriceAlertItem,
} from "./personal-price-alert.ts";

export type PriceCandle = { time: number; high: number; low: number; close: number };

export type PriceRange = {
  currentPrice: number;
  candles: PriceCandle[];
  /** Início da cobertura efetivamente buscada; se posterior à janela do alerta, a janela não é "fechada". */
  coverageFrom?: number;
  source?: string;
};

export type PersonalAlertCheckDeps = {
  /** Destinatário único dos alertas pessoais. Vazio => erro, sem enviar e sem desarmar. */
  chatId: string;
  fetchAlerts: () => Promise<PersonalPriceAlertItem[]>;
  fetchPriceRange: (group: { market: PersonalPriceAlertItem["market"]; ticker: string; symbol: string }, sinceMs: number) => Promise<PriceRange>;
  sendMessage: (text: string) => Promise<void>;
  /** Marca deliveryState="sending" + triggeredAt/Price/Attempts ANTES de enviar (reivindicação). */
  claimAlert: (id: string, payload: { triggeredAt: number; triggeredPrice: number; deliveryAttempts: number }) => Promise<void>;
  /** Limpa a reivindicação quando o envio falha (alerta volta a poder disparar na próxima rodada). */
  clearClaim: (id: string) => Promise<void>;
  /** Desarma (active=false, deliveryState="sent") depois que o Telegram confirmou a entrega. */
  markDeliveredDisarmed: (id: string, payload: { triggeredAt: number; triggeredPrice: number }) => Promise<void>;
  markLastChecked: (id: string, checkedAt: number) => Promise<void>;
  now?: () => number;
};

export type PersonalAlertCheckSummary = {
  activeCount: number;
  checkedAssets: number;
  touched: number;
  delivered: number;
  /** Reenvios de alertas encontrados em deliveryState="sending" (nunca finalizados sem enviar). */
  resent: number;
  /** Apenas deliveryState="sent" (entrega confirmada) finaliza sem reenviar. */
  finalizedWithoutResend: number;
  failed: number;
  errors: string[];
};

/** Máximo de reivindicações/envios por alerta antes de parar e exigir atenção manual (workflow fica vermelho). */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** Máximo retroativo considerado para toque (evita disparar por toque antigo ao religar o sistema). */
export const MAX_TOUCH_WINDOW_MS = 7 * 24 * 60 * 60_000;

export function touchWindowStart(alert: PersonalPriceAlertItem, now: number): number {
  const createdAt = Number.isFinite(alert.createdAt) && alert.createdAt > 0 ? alert.createdAt : now;
  const lastChecked = Number.isFinite(Number(alert.lastCheckedAt)) && Number(alert.lastCheckedAt) > 0 ? Number(alert.lastCheckedAt) : 0;
  return Math.max(createdAt, lastChecked, now - MAX_TOUCH_WINDOW_MS);
}

export type AlertTouch = { touched: boolean; extremePrice: number | null; referencePrice: number; windowStart: number };

/** Toque = candle (desde windowStart) ou preço atual cruzou o alvo na direção do alerta. */
export function evaluateTouch(alert: PersonalPriceAlertItem, range: PriceRange, now: number): AlertTouch {
  const windowStart = touchWindowStart(alert, now);
  let extreme: number | null = null;
  const consider = (value: unknown) => {
    const price = Number(value);
    if (!Number.isFinite(price) || price <= 0) return;
    if (extreme === null) extreme = price;
    else extreme = alert.direction === "ABOVE" ? Math.max(extreme, price) : Math.min(extreme, price);
  };
  for (const candle of range.candles) {
    if (!Number.isFinite(candle.time) || candle.time < windowStart) continue;
    consider(alert.direction === "ABOVE" ? candle.high : candle.low);
  }
  consider(range.currentPrice);
  const touched = extreme !== null &&
    (alert.direction === "ABOVE" ? extreme >= alert.targetPrice : extreme <= alert.targetPrice);
  const referencePrice = Number.isFinite(range.currentPrice) && range.currentPrice > 0
    ? range.currentPrice
    : (extreme ?? alert.targetPrice);
  return { touched, extremePrice: extreme, referencePrice, windowStart };
}

function localTime(timestamp: number): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(timestamp));
}

export function buildPersonalPriceAlertMessage(
  alert: PersonalPriceAlertItem,
  currentPrice: number,
  extremePrice: number | null,
  now: number,
): string {
  const marketLabel = alert.market === "b3" ? "B3" : alert.market === "stock" ? "Stock (EUA)" : "Cripto";
  const directionLabel = alert.direction === "ABOVE" ? "acima de" : "abaixo de";
  const lines = [
    "🔔 ALERTA DE PREÇO ATINGIDO",
    "",
    `Ativo: ${alert.ticker} (${marketLabel})`,
    `Alvo (${directionLabel}): ${formatAlertPrice(alert.market, alert.targetPrice)}`,
    `Preço atual: ${formatAlertPrice(alert.market, currentPrice)}`,
  ];
  if (extremePrice !== null && Number.isFinite(extremePrice) && extremePrice !== currentPrice) {
    lines.push(`${alert.direction === "ABOVE" ? "Máxima" : "Mínima"} observada: ${formatAlertPrice(alert.market, extremePrice)}`);
  }
  lines.push(`Horário: ${localTime(now)}`, "", "Alerta desarmado automaticamente após este disparo.");
  return lines.join("\n");
}

async function withRetry(operation: () => Promise<void>, attempts: number): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await operation();
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 150));
    }
  }
  throw lastError;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "falha desconhecida";
}

export async function checkPersonalAlerts(
  deps: PersonalAlertCheckDeps,
): Promise<PersonalAlertCheckSummary> {
  const chatId = String(deps.chatId ?? "").trim();
  if (!chatId) {
    // Sem destinatário configurado: nunca enviar para assinantes (broadcast) e nunca desarmar.
    throw new Error("TELEGRAM_CHAT_ID não configurado: alertas pessoais não serão enviados nem desarmados");
  }
  const now = deps.now ?? Date.now;
  const allAlerts = await deps.fetchAlerts();
  const groups = groupActivePersonalAlertsByAsset(allAlerts);
  const summary: PersonalAlertCheckSummary = {
    activeCount: allAlerts.filter((item) => item.active === true).length,
    checkedAssets: groups.length,
    touched: 0,
    delivered: 0,
    resent: 0,
    finalizedWithoutResend: 0,
    failed: 0,
    errors: [],
  };

  for (const group of groups) {
    let range: PriceRange;
    try {
      const since = Math.min(...group.alerts.map((alert) => touchWindowStart(alert, now())));
      range = await deps.fetchPriceRange({ market: group.market, ticker: group.ticker, symbol: group.symbol }, since);
    } catch (error) {
      summary.failed += 1;
      summary.errors.push(`Cotação de ${group.ticker}: ${errorText(error)}`);
      continue;
    }

    for (const alert of group.alerts) {
      const label = `${alert.ticker} (${alert.id})`;
      try {
        if (alert.deliveryState === "sent") {
          // Execução anterior enviou e registrou, mas o desarme final não persistiu: só finalizar, sem reenviar.
          await withRetry(() => deps.markDeliveredDisarmed(alert.id, {
            triggeredAt: alert.triggeredAt ?? now(),
            triggeredPrice: alert.triggeredPrice ?? range.currentPrice,
          }), 3);
          summary.finalizedWithoutResend += 1;
          continue;
        }
        if (alert.deliveryState === "sending") {
          // "sending" NÃO prova entrega (pode ser queda entre a reivindicação e o envio):
          // nunca finalizar nesse estado. Reenvia até o limite de tentativas (preferindo duplicar a
          // perder o alerta), sempre registrando erro para o workflow ficar vermelho. Ao atingir o
          // limite, para de enviar, não desarma e exige atenção manual.
          const attempts = alert.deliveryAttempts ?? 1;
          const resendTouch = evaluateTouch(alert, range, now());
          if (attempts >= MAX_DELIVERY_ATTEMPTS) {
            summary.failed += 1;
            summary.errors.push(
              `${label}: deliveryState="sending" sem confirmação após ${attempts} tentativas (limite ${MAX_DELIVERY_ATTEMPTS}); não finalizado, intervenção manual necessária`,
            );
            continue;
          }
          summary.touched += 1;
          summary.errors.push(
            `${label}: deliveryState="sending" de execução anterior sem confirmação (tentativa ${attempts}/${MAX_DELIVERY_ATTEMPTS}); reenviando`,
          );
          const resendTriggeredAt = alert.triggeredAt ?? now();
          const resendTriggeredPrice = resendTouch.extremePrice ?? alert.triggeredPrice ?? resendTouch.referencePrice;
          await deps.claimAlert(alert.id, {
            triggeredAt: resendTriggeredAt,
            triggeredPrice: resendTriggeredPrice,
            deliveryAttempts: attempts + 1,
          });
          // Sem clearClaim aqui: se este envio falhar, as tentativas persistem e o limite é respeitado.
          await deps.sendMessage(buildPersonalPriceAlertMessage(alert, resendTouch.referencePrice, resendTouch.extremePrice, resendTriggeredAt));
          summary.resent += 1;
          await withRetry(() => deps.markDeliveredDisarmed(alert.id, {
            triggeredAt: resendTriggeredAt,
            triggeredPrice: resendTriggeredPrice,
          }), 3);
          summary.delivered += 1;
          continue;
        }

        const touch = evaluateTouch(alert, range, now());
        if (!touch.touched) {
          const coverageComplete = range.coverageFrom === undefined || range.coverageFrom <= touch.windowStart;
          if (coverageComplete) {
            try {
              await deps.markLastChecked(alert.id, now());
            } catch (error) {
              summary.errors.push(`${label}: falha ao registrar lastCheckedAt: ${errorText(error)}`);
            }
          }
          continue;
        }

        summary.touched += 1;
        const triggeredAt = now();
        const triggeredPrice = touch.extremePrice ?? touch.referencePrice;
        // 1) Reivindicar antes de enviar: se este PATCH falhar, nada é enviado.
        await deps.claimAlert(alert.id, { triggeredAt, triggeredPrice, deliveryAttempts: 1 });
        // 2) Enviar. Se falhar, desfazer a reivindicação para a próxima rodada tentar de novo.
        try {
          await deps.sendMessage(buildPersonalPriceAlertMessage(alert, touch.referencePrice, touch.extremePrice, triggeredAt));
        } catch (error) {
          try {
            await deps.clearClaim(alert.id);
          } catch {
            // Reivindicação restante fica "sending": a próxima rodada reenvia (até o limite), nunca finaliza sem entrega.
          }
          throw error;
        }
        // 3) Só desarma após o Telegram confirmar. Se o desarme falhar, "sending" será reenviado até o limite na próxima rodada.
        await withRetry(() => deps.markDeliveredDisarmed(alert.id, { triggeredAt, triggeredPrice }), 3);
        summary.delivered += 1;
      } catch (error) {
        summary.failed += 1;
        summary.errors.push(`${label}: ${errorText(error)}`);
      }
    }
  }

  return summary;
}
