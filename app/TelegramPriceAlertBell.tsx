"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  PERSONAL_PRICE_ALERTS_URL,
  alertCurrencyLabel,
  createPersonalAlertId,
  findDuplicateActiveAlert,
  formatAlertPrice,
  normalizeAlertTicker,
  parseAlertPrice,
  parsePersonalPriceAlertsMap,
  personalPriceAlertItemUrl,
  resolveAlertDirection,
  resolveProviderSymbol,
  type PersonalAlertMarket,
  type PersonalPriceAlert,
  type PersonalPriceAlertItem,
} from "../lib/personal-price-alert";

const WORKER_QUOTES_URL = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/quotes";
const WORKER_CANDLES_URL = "https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles";

const MARKETS: Array<{ id: PersonalAlertMarket; label: string; shortLabel: string; placeholder: string }> = [
  { id: "crypto", label: "Cripto", shortLabel: "CRIPTO", placeholder: "BTC" },
  { id: "stock", label: "Stock (EUA)", shortLabel: "EUA", placeholder: "NVDA" },
  { id: "b3", label: "B3", shortLabel: "B3", placeholder: "PETR4" },
];

async function fetchCurrentPriceBrowser(
  market: PersonalAlertMarket,
  ticker: string,
): Promise<number> {
  const symbol = resolveProviderSymbol(market, ticker);
  if (!symbol) throw new Error("Informe um ticker válido.");

  if (market === "crypto") {
    const res = await fetch(
      `https://data-api.binance.vision/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`,
      { cache: "no-store" },
    );
    const body = await res.json().catch(() => null);
    const price = Number(body?.price);
    if (!res.ok || !Number.isFinite(price) || price <= 0) {
      throw new Error(`Par ${symbol} não encontrado na Binance.`);
    }
    return price;
  }

  try {
    const res = await fetch(
      `${WORKER_QUOTES_URL}?assets=${encodeURIComponent(symbol)}&window=24h`,
      { cache: "no-store" },
    );
    const body = await res.json().catch(() => null);
    const first = Array.isArray(body?.quotes) ? body.quotes[0] : null;
    const price = Number(first?.price);
    if (res.ok && Number.isFinite(price) && price > 0) return price;
  } catch {
    // fallback para candles
  }

  const candleRes = await fetch(
    `${WORKER_CANDLES_URL}?asset=${encodeURIComponent(symbol)}&period=1D`,
    { cache: "no-store" },
  );
  const candleBody = await candleRes.json().catch(() => null);
  const candles = Array.isArray(candleBody?.candles) ? candleBody.candles : [];
  const lastClose = Number(candles.at(-1)?.close);
  if (!candleRes.ok || !Number.isFinite(lastClose) || lastClose <= 0) {
    throw new Error(`Cotação de ${symbol} não encontrada.`);
  }
  return lastClose;
}

function marketShortLabel(market: PersonalAlertMarket): string {
  return MARKETS.find((item) => item.id === market)?.shortLabel ?? market.toUpperCase();
}

export function TelegramPriceAlertBell() {
  const [open, setOpen] = useState(false);
  const [alerts, setAlerts] = useState<PersonalPriceAlertItem[]>([]);
  const [market, setMarket] = useState<PersonalAlertMarket>("crypto");
  const [ticker, setTicker] = useState("");
  const [targetInput, setTargetInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [mounted, setMounted] = useState(false);
  const [anchorPos, setAnchorPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    let active = true;
    fetch(PERSONAL_PRICE_ALERTS_URL, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        setAlerts(parsePersonalPriceAlertsMap(data));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const updateAnchor = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setAnchorPos({
        top: Math.round(rect.bottom + 12),
        left: Math.round(rect.left + rect.width / 2),
      });
    };

    updateAnchor();

    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    window.addEventListener("resize", updateAnchor);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener("resize", updateAnchor);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeMarketMeta = MARKETS.find((item) => item.id === market) ?? MARKETS[0];
  const parsedTargetPreview = parseAlertPrice(targetInput);
  const activeAlerts = alerts.filter((item) => item.active === true);
  const activeCount = activeAlerts.length;

  async function handleArm(event: React.FormEvent) {
    event.preventDefault();
    setFeedback(null);

    const normalizedTicker = normalizeAlertTicker(market, ticker);
    if (!normalizedTicker) {
      setFeedback({ kind: "error", text: "Digite o ticker do ativo." });
      return;
    }

    const parsedTarget = parseAlertPrice(targetInput);
    if (parsedTarget === null) {
      setFeedback({ kind: "error", text: "Informe um preço-alvo válido." });
      return;
    }

    setBusy(true);
    try {
      const currentPrice = await fetchCurrentPriceBrowser(market, normalizedTicker);
      const direction = resolveAlertDirection(parsedTarget, currentPrice);
      const duplicate = findDuplicateActiveAlert(alerts, {
        market,
        ticker: normalizedTicker,
        targetPrice: parsedTarget,
        direction,
      });
      if (duplicate) {
        setFeedback({
          kind: "error",
          text: `Já existe um alerta ativo idêntico (${normalizedTicker} ${direction === "ABOVE" ? "≥" : "≤"} ${formatAlertPrice(market, parsedTarget)}).`,
        });
        return;
      }
      const id = createPersonalAlertId();
      const payload: PersonalPriceAlert = {
        market,
        ticker: normalizedTicker,
        targetPrice: parsedTarget,
        direction,
        active: true,
        createdAt: Date.now(),
      };

      const res = await fetch(personalPriceAlertItemUrl(id), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(
          res.status === 401 || res.status === 403
            ? "Firebase bloqueou a escrita (verifique as Regras do RTDB)."
            : `Erro ao salvar no Firebase (HTTP ${res.status}).`,
        );
      }

      setAlerts((prev) => [{ ...payload, id }, ...prev]);
      setTicker("");
      setTargetInput("");
      setFeedback({
        kind: "ok",
        text: `${normalizedTicker} armado (${direction === "ABOVE" ? "≥" : "≤"} ${formatAlertPrice(market, parsedTarget)} · atual ${formatAlertPrice(market, currentPrice)}).`,
      });
    } catch (error) {
      setFeedback({
        kind: "error",
        text: error instanceof Error ? error.message : "Não foi possível armar o alerta.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item: PersonalPriceAlertItem) {
    setRemovingId(item.id);
    setFeedback(null);
    try {
      const res = await fetch(personalPriceAlertItemUrl(item.id), {
        method: "DELETE",
      });
      if (!res.ok) {
        throw new Error(`Erro ao remover alerta (HTTP ${res.status}).`);
      }
      setAlerts((prev) => prev.filter((entry) => entry.id !== item.id));
    } catch (error) {
      setFeedback({
        kind: "error",
        text: error instanceof Error ? error.message : "Falha ao remover o alerta.",
      });
    } finally {
      setRemovingId(null);
    }
  }

  const backdropStyle = anchorPos
    ? ({
        "--tg-bell-top": `${anchorPos.top}px`,
        "--tg-bell-left": `${anchorPos.left}px`,
      } as CSSProperties)
    : undefined;

  return (
    <div className="tgBellWrap">
      <button
        ref={buttonRef}
        type="button"
        className={`tgBellButton ${activeCount > 0 ? "armed" : ""}`}
        aria-label={
          activeCount > 0
            ? `${activeCount} ${activeCount === 1 ? "alerta Telegram ativo" : "alertas Telegram ativos"}`
            : "Configurar alertas de preço no Telegram"
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        title={
          activeCount > 0
            ? `${activeCount} ${activeCount === 1 ? "alerta armado" : "alertas armados"} no Telegram`
            : "Alertas pessoais de preço no Telegram"
        }
        onClick={() => setOpen((prev) => !prev)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {activeCount > 0 && (
          <span className="tgBellCount" aria-hidden="true">
            {activeCount > 99 ? "99+" : activeCount}
          </span>
        )}
      </button>

      {open && mounted &&
        createPortal(
          <div
            className="tgBellBackdrop"
            style={backdropStyle}
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(false);
            }}
          >
            <div
              className="tgBellPopover"
              role="dialog"
              aria-modal="true"
              aria-label="Alertas de preço no Telegram"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="tgBellHead">
                <div>
                  <span>ALERTAS TELEGRAM · 24/7</span>
                  <strong>Preço-alvo pessoal</strong>
                </div>
                <button
                  type="button"
                  className="tgBellClose"
                  onClick={() => setOpen(false)}
                  aria-label="Fechar"
                >
                  ×
                </button>
              </div>

              <form className="tgBellForm" onSubmit={handleArm}>
                <div className="tgBellMarkets" role="radiogroup" aria-label="Mercado">
                  {MARKETS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={market === item.id}
                      className={market === item.id ? "active" : ""}
                      onClick={() => {
                        setMarket(item.id);
                        setFeedback(null);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <label className="tgBellField">
                  <span>TICKER</span>
                  <input
                    type="text"
                    value={ticker}
                    onChange={(e) => setTicker(e.target.value.toUpperCase())}
                    placeholder={activeMarketMeta.placeholder}
                    autoCapitalize="characters"
                    spellCheck={false}
                    autoComplete="off"
                    disabled={busy}
                  />
                </label>

                <label className="tgBellField">
                  <span>PREÇO-ALVO ({alertCurrencyLabel(market)})</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={targetInput}
                    onChange={(e) => setTargetInput(e.target.value)}
                    placeholder={market === "b3" ? "38,50" : market === "stock" ? "140.00" : "85000"}
                    autoComplete="off"
                    disabled={busy}
                  />
                  {parsedTargetPreview !== null && (
                    <small className="tgBellParsedHint">
                      Interpretado: {formatAlertPrice(market, parsedTargetPreview)}
                    </small>
                  )}
                </label>

                <div className="tgBellActions">
                  <button type="submit" className="tgBellSubmit" disabled={busy}>
                    {busy ? "Consultando..." : "Armar Alerta"}
                  </button>
                </div>
              </form>

              {feedback && (
                <p className={`tgBellFeedback ${feedback.kind}`} role="status">
                  {feedback.text}
                </p>
              )}

              <div className="tgBellListSection">
                <div className="tgBellListHead">
                  <span>ALERTAS ATIVOS</span>
                  <span className="tgBellListBadge">{activeCount}</span>
                </div>
                {activeCount === 0 ? (
                  <p className="tgBellEmpty">Nenhum alerta armado.</p>
                ) : (
                  <ul className="tgBellList">
                    {activeAlerts.map((item) => (
                      <li key={item.id} className="tgBellRow">
                        <span className={`tgBellTag ${item.market}`}>{marketShortLabel(item.market)}</span>
                        <b className="tgBellTicker">{item.ticker}</b>
                        <span className={`tgBellTarget ${item.direction === "ABOVE" ? "up" : "down"}`}>
                          {item.direction === "ABOVE" ? "≥" : "≤"} {formatAlertPrice(item.market, item.targetPrice)}
                        </span>
                        <button
                          type="button"
                          className="tgBellRowDelete"
                          onClick={() => handleDelete(item)}
                          disabled={removingId === item.id}
                          aria-label={`Remover alerta de ${item.ticker}`}
                          title="Remover alerta"
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
