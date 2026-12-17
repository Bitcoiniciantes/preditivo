"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatChartPrice,
  formatVisibleExtremesPct,
  mountChartEngine,
  type ChartDrawMode,
  type ChartEngineInstance,
  type ChartOverlayContext,
  type ChartReadout,
  type ChartScaleMode,
  type ChartWindowStats,
} from "../lib/chart-engine";
import { neighboringAsset } from "../lib/asset-navigation";
import { displayAsset } from "../lib/config";
import type { ChartMarket } from "../lib/market-search";
import {
  createMarkersSyncController,
  type MarkersSyncController,
  type SyncStatus,
} from "../lib/markers-sync";
import type { Candle } from "../lib/types";
import { hasRealBuySellVolume } from "../lib/volume-flow";
import { useGlobalAlerts } from "./GlobalAlertContext";

type Props = {
  asset: string;
  assetName?: string;
  ticker?: string;
  market?: ChartMarket;
  assets?: string[];
  onSelectAsset?: (asset: string) => void;
  onSearchAsset?: (query: string, market: ChartMarket) => boolean | void;
  periods?: readonly string[];
  onChangePeriod?: (period: string) => void;
  candles: Candle[];
  currentPrice: number;
  currency: string;
  loading: boolean;
  errorMessage?: string;
  period: string;
  resistance: number;
  support: number;
};

type ChartTheme = "dark" | "light";

const CHART_THEME_KEY = "preditivo:chart-theme";
const POLL_INTERVAL_MS = 30_000;

function formatOhlcDate(time: number, period: string): string {
  const options: Intl.DateTimeFormatOptions =
    period === "15M" || period === "1H" || period === "4H"
      ? { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }
      : { day: "2-digit", month: "short", year: "2-digit" };
  return new Date(time).toLocaleString("pt-BR", { ...options, timeZone: "America/Sao_Paulo" });
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: string; isContentEditable?: boolean };
  const tag = String(node.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(node.isContentEditable);
}

export default function PriceStructureChart({
  asset,
  assetName,
  ticker,
  market = "CRIPTO",
  assets = [],
  onSelectAsset,
  onSearchAsset,
  periods = [],
  onChangePeriod,
  candles,
  currentPrice,
  currency,
  loading,
  errorMessage = "",
  period,
  resistance,
  support,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ChartEngineInstance | null>(null);
  const syncRef = useRef<MarkersSyncController | null>(null);

  const [theme, setTheme] = useState<ChartTheme>("dark");
  const [scale, setScale] = useState<ChartScaleMode>("auto");
  const [drawMode, setDrawMode] = useState<ChartDrawMode>(null);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [readout, setReadout] = useState<ChartReadout | null>(null);
  const [visibleStats, setVisibleStats] = useState<{ stats: ChartWindowStats | null; currency: string }>({
    stats: null,
    currency,
  });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFsVolume, setShowFsVolume] = useState(true);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("ready");
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const [searchMarket, setSearchMarket] = useState<ChartMarket>(market);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFeedback, setSearchFeedback] = useState("");
  const [assetPopoverOpen, setAssetPopoverOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const assetPopoverRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSearchMarket(market);
  }, [market]);

  const markerAsset = ticker || asset;

  // Refs sempre atualizadas para o motor imperativo sem remontar o canvas
  const overlayDataRef = useRef({
    support,
    resistance,
    currentPrice,
    currency,
    theme,
  });
  const markerAssetRef = useRef(markerAsset);
  const isFullscreenRef = useRef(false);
  const prevContextRef = useRef<{ assetKey: string; period: string } | null>(null);
  const bodyScrollLockRef = useRef<{ scrollY: number; active: boolean }>({ scrollY: 0, active: false });

  // Extremos cronológicos da janela visível (Topo-Fundo / Fundo-Topo): o motor
  // publica a cada draw(); aqui coalescemos em 1 frame (rAF) e deduplicamos pela
  // chave (direction, pct, maxHigh, minLow) para não re-renderizar no pan/zoom.
  const visibleStatsKeyRef = useRef("");
  const visibleStatsRafRef = useRef<number | null>(null);
  const visibleStatsPendingRef = useRef<{ stats: ChartWindowStats | null; currency: string; key: string } | null>(
    null,
  );
  const handleWindowStats = useCallback((stats: ChartWindowStats | null, statsCurrency: string) => {
    const key = stats
      ? [statsCurrency, stats.direction, stats.pct, stats.maxHigh, stats.minLow].join("|")
      : `${statsCurrency}|`;
    visibleStatsPendingRef.current = { stats, currency: statsCurrency, key };
    if (visibleStatsRafRef.current != null) return;
    visibleStatsRafRef.current = window.requestAnimationFrame(() => {
      visibleStatsRafRef.current = null;
      const pending = visibleStatsPendingRef.current;
      if (!pending || pending.key === visibleStatsKeyRef.current) return;
      visibleStatsKeyRef.current = pending.key;
      setVisibleStats({ stats: pending.stats, currency: pending.currency });
    });
  }, []);

  useEffect(() => {
    return () => {
      if (visibleStatsRafRef.current != null) window.cancelAnimationFrame(visibleStatsRafRef.current);
      visibleStatsRafRef.current = null;
    };
  }, []);

  // Troca de ativo/timeframe zera o indicador até o motor publicar a nova janela.
  useEffect(() => {
    visibleStatsKeyRef.current = "";
    visibleStatsPendingRef.current = null;
    setVisibleStats({ stats: null, currency });
  }, [markerAsset, period]);

  useEffect(() => {
    overlayDataRef.current = { support, resistance, currentPrice, currency, theme };
    engineRef.current?.draw();
  }, [support, resistance, currentPrice, currency, theme]);

  useEffect(() => {
    markerAssetRef.current = markerAsset;
  }, [markerAsset]);

  // Motor global de alertas: o GRÁFICO é a fonte dos níveis. Envia S/R ao
  // motor via updateLevels (que congela enquanto o alerta estiver ativo).
  // Preserva o comportamento original de desenhar os níveis vivos recebidos por props.
  const { alertConfigs, updateLevels, toggleAlert } = useGlobalAlerts();
  const isAlertEnabled = alertConfigs[asset]?.enabled ?? false;

  useEffect(() => {
    if (support > 0 && resistance > 0) {
      updateLevels(asset, support, resistance, period);
    }
  }, [asset, support, resistance, period, updateLevels]);

  // Hidratação segura de tema, showFsVolume e detecção de dispositivo touch (somente client)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(CHART_THEME_KEY);
      if (saved === "light" || saved === "dark") {
        setTheme(saved);
      }
    } catch {
      // localStorage indisponível
    }

    try {
      const savedVolume = window.localStorage.getItem("chartV2:showFsVolume");
      if (savedVolume === "false") {
        setShowFsVolume(false);
      }
    } catch {
      // localStorage indisponível
    }

    const mq = window.matchMedia?.("(hover: none) and (pointer: coarse)");
    const updateTouch = () => {
      setIsTouchDevice(Boolean(mq?.matches || window.innerWidth <= 768));
    };
    updateTouch();
    mq?.addEventListener?.("change", updateTouch);
    window.addEventListener("resize", updateTouch);
    return () => {
      mq?.removeEventListener?.("change", updateTouch);
      window.removeEventListener("resize", updateTouch);
    };
  }, []);

  // Instância encapsulada do controlador de sync V2 (sem vazar entre montagens/HMR)
  useEffect(() => {
    const controller = createMarkersSyncController({
      onRemoteDrawings(targetAsset, drawings) {
        if (targetAsset === markerAssetRef.current) {
          engineRef.current?.setDrawings(drawings);
        }
      },
      onSyncStatusChange(targetAsset, status) {
        if (targetAsset === markerAssetRef.current) {
          setSyncStatus(status);
        }
      },
    });
    syncRef.current = controller;
    return () => {
      controller.destroy();
      if (syncRef.current === controller) {
        syncRef.current = null;
      }
    };
  }, []);

  // Montagem única do motor Canvas 2D (zero remount no tick ao vivo)
  useEffect(() => {
    const panel = containerRef.current;
    if (!panel) return;

    const drawOverlay = ({ ctx, width, bottom, plot, low, high, y, reserveYAxisY }: ChartOverlayContext) => {
      const {
        support: sup,
        resistance: res,
        currentPrice: cur,
        currency: curCcy,
        theme: activeTheme,
      } = overlayDataRef.current;

      const isLight = activeTheme === "light";
      const resColor = isLight ? "#d92b4b" : "#ff5b67";
      const supColor = isLight ? "#008f5a" : "#2ee8c2";
      const priceColor = isLight ? "#1d6fe2" : "#4aa8ff";

      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(0, 0, plot, bottom);
        ctx.clip();

        const drawLevelLine = (value: number, stroke: string) => {
          if (!(value > 0) || !Number.isFinite(value)) return;
          if (value < low || value > high) return;
          const py = y(value);
          if (!Number.isFinite(py) || py < 0 || py > bottom) return;
          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.25;
          ctx.moveTo(0, py);
          ctx.lineTo(plot, py);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        };

        drawLevelLine(res, resColor);
        drawLevelLine(sup, supColor);
        drawLevelLine(cur, priceColor);
      } finally {
        ctx.restore();
      }

      // Badges ancorados no eixo Y (preço atual + resistência + suporte), sem colisão
      const placedYs: number[] = [];
      const resolveBadgeY = (rawY: number): number => {
        const clamped = Math.max(9, Math.min(bottom - 9, rawY));
        let candidate = clamped;
        const collides = (pos: number) => placedYs.some((other) => Math.abs(other - pos) < 18);
        if (collides(candidate)) {
          for (const offset of [18, -18, 36, -36]) {
            const shifted = Math.max(9, Math.min(bottom - 9, clamped + offset));
            if (!collides(shifted)) {
              candidate = shifted;
              break;
            }
          }
        }
        placedYs.push(candidate);
        reserveYAxisY?.(candidate);
        return candidate;
      };

      const drawAxisBadge = (value: number, bgColor: string, fgColor: string, prefix = "") => {
        if (!(value > 0) || !Number.isFinite(value) || value < low || value > high) return;
        const rawY = y(value);
        if (!Number.isFinite(rawY) || rawY < 0 || rawY > bottom) return;
        const py = resolveBadgeY(rawY);
        const text = `${prefix}${formatChartPrice(value, curCcy, (high - low) / 5)}`;
        ctx.save();
        ctx.font = "700 9.5px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = bgColor;
        ctx.fillRect(plot + 1, py - 8.5, width - plot - 1, 17);
        ctx.fillStyle = fgColor;
        ctx.fillText(text, (plot + width) / 2, py, width - plot - 4);
        ctx.restore();
      };

      drawAxisBadge(cur, priceColor, "#ffffff");
      drawAxisBadge(res, resColor, "#ffffff", "R ");
      drawAxisBadge(sup, supColor, isLight ? "#ffffff" : "#07100c", "S ");
    };

    const engine = mountChartEngine(panel, {
      kind: "crypto",
      candles: [],
      currency: overlayDataRef.current.currency,
      limit: 300,
      compact: true,
      nonNegative: true,
      allowTouchDrawing: () => isFullscreenRef.current,
      overlay: drawOverlay,
      onWindowStats: handleWindowStats,
      onReadoutChange: setReadout,
      onScaleChange: setScale,
      onDrawModeChange: setDrawMode,
      onSelectionChange: setSelectedDrawingId,
      onDrawingsChange(nextDrawings) {
        const currentAsset = markerAssetRef.current;
        void syncRef.current?.push(currentAsset, nextDrawings);
      },
    });

    engineRef.current = engine;
    return () => {
      engine.destroy();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, [handleWindowStats]);

  const isEligibleCrypto = hasRealBuySellVolume(candles, ticker || asset, market);
  const showVolumePanel = isFullscreen && isEligibleCrypto && showFsVolume;

  // Atualização imperativa de candles (reseta viewport APENAS quando ativo ou período muda)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const prev = prevContextRef.current;
    const contextChanged = !prev || prev.assetKey !== markerAsset || prev.period !== period;
    prevContextRef.current = { assetKey: markerAsset, period };
    engine.update({ candles, currency, nonNegative: true, showVolume: showVolumePanel }, contextChanged);
  }, [candles, currency, markerAsset, period, showVolumePanel]);

  // Carga local + sync remoto V2 por ativo (sem timeframe) + polling discreto
  useEffect(() => {
    const controller = syncRef.current;
    const engine = engineRef.current;
    if (!controller || !engine) return;

    const local = controller.loadLocal(markerAsset);
    engine.setDrawings(local);
    setSyncStatus(controller.getStatus(markerAsset));
    void controller.pull(markerAsset);

    const onVisibility = () => {
      if (!document.hidden) {
        void controller.pull(markerAsset);
      }
    };
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void controller.pull(markerAsset);
      }
    }, POLL_INTERVAL_MS);

    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      controller.abortPendingPull();
    };
  }, [markerAsset]);

  // Fecha popovers compactos (ativos/busca e menu ⋮) ao clicar fora ou pressionar Esc
  useEffect(() => {
    if (!assetPopoverOpen && !moreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (assetPopoverOpen && assetPopoverRef.current && !assetPopoverRef.current.contains(target)) {
        const trigger = containerRef.current?.querySelector(".chartV2AssetTrigger, .chartV2SearchBtn");
        if (!trigger || !trigger.contains(target)) {
          setAssetPopoverOpen(false);
        }
      }
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAssetPopoverOpen(false);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, [assetPopoverOpen, moreMenuOpen]);

  // Atalhos globais seguros (Esc para sair de tela cheia/desenho, Delete/Backspace para apagar desenho)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      const engine = engineRef.current;
      if (e.key === "Escape") {
        if (engine?.getDrawMode()) {
          engine.setDrawMode(null);
          e.preventDefault();
          return;
        }
        if (isFullscreen) {
          const fsEl =
            document.fullscreenElement ||
            (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement;
          if (!fsEl) {
            setIsFullscreen(false);
            e.preventDefault();
          }
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && engine?.getSelectedDrawingId()) {
        if (engine.deleteSelectedDrawing()) {
          e.preventDefault();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen]);

  // Sincronização da Fullscreen API nativa + lock de scroll no body compatível com iOS
  useEffect(() => {
    const onFsChange = () => {
      const container = containerRef.current;
      const fsEl =
        document.fullscreenElement ||
        (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement;
      if (container && fsEl === container) {
        setIsFullscreen(true);
      } else if (!fsEl) {
        setIsFullscreen(false);
      }
      window.requestAnimationFrame(() => engineRef.current?.draw());
    };

    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
    };
  }, []);

  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
    if (isFullscreen) {
      if (!bodyScrollLockRef.current.active) {
        const scrollY = window.scrollY;
        bodyScrollLockRef.current = { scrollY, active: true };
        document.documentElement.classList.add("chartFullscreenLock");
        document.body.classList.add("chartFullscreenLock");
        document.body.style.top = `-${scrollY}px`;
      }
    } else {
      if (isTouchDevice) {
        engineRef.current?.setDrawMode(null);
      }
      setAssetPopoverOpen(false);
      setMoreMenuOpen(false);
      if (bodyScrollLockRef.current.active) {
        const { scrollY } = bodyScrollLockRef.current;
        bodyScrollLockRef.current = { scrollY: 0, active: false };
        document.documentElement.classList.remove("chartFullscreenLock");
        document.body.classList.remove("chartFullscreenLock");
        document.body.style.top = "";
        window.scrollTo({ top: scrollY, behavior: "auto" });
      }
    }

    const frame = window.requestAnimationFrame(() => engineRef.current?.draw());
    return () => window.cancelAnimationFrame(frame);
  }, [isFullscreen, isTouchDevice]);

  useEffect(() => {
    return () => {
      if (bodyScrollLockRef.current.active) {
        const { scrollY } = bodyScrollLockRef.current;
        bodyScrollLockRef.current = { scrollY: 0, active: false };
        document.documentElement.classList.remove("chartFullscreenLock");
        document.body.classList.remove("chartFullscreenLock");
        document.body.style.top = "";
        window.scrollTo({ top: scrollY, behavior: "auto" });
      }
    };
  }, []);

  const handleToggleTheme = () => {
    const next: ChartTheme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      window.localStorage.setItem(CHART_THEME_KEY, next);
    } catch {
      // ignorar
    }
  };

  const handleScaleChange = (next: ChartScaleMode) => {
    setScale(next);
    engineRef.current?.setScale(next);
  };

  const handleGoToNow = () => {
    engineRef.current?.goToNow();
  };

  const handleEnterFullscreen = async () => {
    isFullscreenRef.current = true;
    setIsFullscreen(true);
    const el = containerRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    try {
      if (el?.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el?.webkitRequestFullscreen) {
        await el.webkitRequestFullscreen();
      }
    } catch {
      // Fallback CSS (.is-chart-fullscreen) já ativo — principal no iOS Safari
    }
  };

  const handleExitFullscreen = async () => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      }
    } catch {
      // ignorar
    } finally {
      isFullscreenRef.current = false;
      setIsFullscreen(false);
    }
  };

  const handleToggleFullscreen = () => {
    if (isFullscreen) {
      void handleExitFullscreen();
    } else {
      void handleEnterFullscreen();
    }
  };

  const handleToggleDrawMode = (mode: "hline" | "ray") => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setDrawMode(engine.getDrawMode() === mode ? null : mode);
  };

  const handleDeleteDrawings = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setDrawMode(null);
    if (!engine.deleteSelectedDrawing()) {
      engine.clearDrawings();
    }
  };

  // ‹/› (barra superior em tela cheia e rodapé): seleciona o ativo vizinho na
  // lista de chips, com wrap-around; fora da lista, › = primeiro e ‹ = último.
  const stepAsset = (delta: number) => {
    if (!assets.length || !onSelectAsset) return;
    const next = neighboringAsset(assets, ticker || asset, delta);
    if (next) onSelectAsset(next);
  };

  // Ao trocar de ativo, rola suavemente a lista de chips (tela cheia) para o
  // chip ativo ficar visível no viewport horizontal da barra.
  useEffect(() => {
    const chip = containerRef.current?.querySelector<HTMLElement>(".chartV2FsAssetList .chartV2Chip.active");
    chip?.scrollIntoView?.({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [markerAsset]);

  const handleFullscreenSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onSearchAsset) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchFeedback("Digite o código do ativo");
      return;
    }
    const ok = onSearchAsset(trimmed, searchMarket);
    if (ok === false) {
      setSearchFeedback("Código de ativo inválido");
      return;
    }
    setSearchFeedback("");
    setAssetPopoverOpen(false);
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const handleOpenAssetPopover = (focusSearch = false) => {
    setMoreMenuOpen(false);
    setAssetPopoverOpen((prev) => {
      const next = focusSearch ? true : !prev;
      if (next && focusSearch) {
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      }
      return next;
    });
  };

  const fsSearchPlaceholder =
    searchMarket === "B3" ? "PETR4" : searchMarket === "STOCKS" ? "NVDA" : "BTC";
  const fsStatusMessage = searchFeedback || errorMessage;
  const hasCandles = candles.length >= 2;
  const visibleDirection = visibleStats.stats?.direction ?? "flat";
  const visibleLabel = visibleStats.stats?.label ?? "Topo-Fundo";
  const visiblePctText = visibleStats.stats
    ? formatVisibleExtremesPct(visibleStats.stats.direction, visibleStats.stats.pct)
    : "0,00%";
  const visibleMaxText = visibleStats.stats
    ? formatChartPrice(visibleStats.stats.maxHigh, visibleStats.currency)
    : "—";
  const visibleMinText = visibleStats.stats
    ? formatChartPrice(visibleStats.stats.minLow, visibleStats.currency)
    : "—";

  return (
    <div
      ref={containerRef}
      className={`priceChart realPriceChart chartV2 ${isFullscreen ? "is-chart-fullscreen" : ""}`}
      data-chart-theme={theme}
      aria-busy={loading}
    >
      <div className="chartV2Toolbar">
        <div className="chartV2Identity">
          <strong>{asset}</strong>
          {assetName && (
            <em className="chartV2AssetName" title={assetName}>
              {assetName}
            </em>
          )}
          <span>
            {period} · {currency}
          </span>
          {syncStatus === "unavailable" && (
            <span className="chartV2SyncWarn" role="status">
              Sync indisponível
            </span>
          )}
        </div>

        <div className="chartV2CompactLeft">
          <button
            type="button"
            className={`chartV2Btn chartV2AssetTrigger ${assetPopoverOpen ? "active" : ""}`}
            aria-expanded={assetPopoverOpen}
            aria-haspopup="dialog"
            onClick={() => handleOpenAssetPopover(false)}
          >
            <span>{asset}</span>
            <span aria-hidden="true"> ▾</span>
          </button>

          {periods.length > 0 && onChangePeriod && (
            <div className="chartV2CompactPeriods" role="group" aria-label="Timeframe">
              {periods.map((p) => (
                <button
                  key={`compact-period-${p}`}
                  type="button"
                  className={`chartV2PeriodGhost ${period === p ? "active" : ""}`}
                  aria-pressed={period === p}
                  onClick={() => onChangePeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="chartV2Actions">
          {!isTouchDevice && (
            <div className="chartV2DrawGroup" role="group" aria-label="Ferramentas de desenho">
              <button
                type="button"
                className={`chartV2Btn ${drawMode === "hline" ? "active" : ""}`}
                aria-pressed={drawMode === "hline"}
                onClick={() => handleToggleDrawMode("hline")}
                title="Linha horizontal (1 clique)"
              >
                Linha H
              </button>
              <button
                type="button"
                className={`chartV2Btn ${drawMode === "ray" ? "active" : ""}`}
                aria-pressed={drawMode === "ray"}
                onClick={() => handleToggleDrawMode("ray")}
                title="Raio / linha de tendência (2 cliques)"
              >
                Raio
              </button>
              <button
                type="button"
                className="chartV2Btn"
                onClick={handleDeleteDrawings}
                title={selectedDrawingId ? "Apagar desenho selecionado" : "Limpar desenhos do ativo"}
              >
                Apagar
              </button>
            </div>
          )}

          {isFullscreen && (
            <div className="chartV2MobDrawGroup" role="group" aria-label="Ferramentas de desenho">
              <button
                type="button"
                className={`chartV2Btn chartV2MobDrawBtn ${drawMode === "hline" ? "active" : ""}`}
                aria-pressed={drawMode === "hline"}
                onClick={() => handleToggleDrawMode("hline")}
                title="Linha horizontal (1 toque)"
              >
                Linha H
              </button>
              <button
                type="button"
                className={`chartV2Btn chartV2MobDrawBtn ${drawMode === "ray" ? "active" : ""}`}
                aria-pressed={drawMode === "ray"}
                onClick={() => handleToggleDrawMode("ray")}
                title="Raio / linha de tendência (2 toques)"
              >
                Raio
              </button>
            </div>
          )}

          {(onSearchAsset || (assets.length > 0 && onSelectAsset)) && (
            <button
              type="button"
              className={`chartV2Btn chartV2SearchBtn ${assetPopoverOpen ? "active" : ""}`}
              aria-label="Buscar ativo"
              aria-expanded={assetPopoverOpen}
              title="Buscar ou trocar ativo"
              onClick={() => handleOpenAssetPopover(true)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
          )}

          <button
            type="button"
            className="chartV2Btn chartV2ThemeBtn"
            onClick={handleToggleTheme}
            aria-pressed={theme === "dark"}
            aria-label={theme === "dark" ? "Ativar modo claro no gráfico" : "Ativar modo escuro no gráfico"}
            title={theme === "dark" ? "Modo claro (Dia)" : "Modo escuro (Noite)"}
          >
            {theme === "dark" ? "☀" : "☾"}
          </button>

          <select
            className="chartV2Select"
            data-scale
            aria-label="Escala de preços"
            value={scale}
            onChange={(e) => handleScaleChange(e.target.value === "manual" ? "manual" : "auto")}
          >
            <option value="auto">Auto</option>
            <option value="manual">Manual</option>
          </select>

          <button type="button" className="chartV2Btn" data-now onClick={handleGoToNow}>
            Agora
          </button>

          <button
            type="button"
            onClick={() => toggleAlert(asset)}
            className={`alertToggleBtn ${isAlertEnabled ? "active" : ""}`}
            aria-pressed={isAlertEnabled}
            aria-label={
              isAlertEnabled
                ? "Desativar alertas de suporte e resistência"
                : "Ativar alertas de suporte e resistência"
            }
            title={
              isAlertEnabled
                ? "Desativar alertas de suporte e resistência"
                : "Ativar alertas de suporte e resistência"
            }
          >
            <span aria-hidden="true">{isAlertEnabled ? "🔔" : "🔕"}</span>
            <span className="alertToggleLabel"> Alertas</span>
          </button>

          <button
            type="button"
            className={`chartV2Btn ${isFullscreen ? "chartV2ExitBtn" : ""}`}
            data-fullscreen
            onClick={handleToggleFullscreen}
          >
            {isFullscreen ? "Sair" : "Tela cheia"}
          </button>

          <div className="chartV2MoreWrap" ref={moreMenuRef}>
            <button
              type="button"
              className={`chartV2Btn chartV2MoreBtn ${moreMenuOpen ? "active" : ""}`}
              aria-label={isFullscreen ? "Configurações do gráfico" : "Mais opções do gráfico"}
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
              title={isFullscreen ? "Configurações" : "Mais opções"}
              onClick={() => {
                setAssetPopoverOpen(false);
                setMoreMenuOpen((v) => !v);
              }}
            >
              {isFullscreen ? (
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              ) : (
                "⋮"
              )}
            </button>

            {moreMenuOpen && (
              <div className="chartV2MoreMenu" role="menu" aria-label="Configurações do gráfico">
                {isFullscreen && (
                  <button
                    type="button"
                    role="menuitem"
                    className={`chartV2MoreItem ${isAlertEnabled ? "active" : ""}`}
                    onClick={() => {
                      toggleAlert(asset);
                      setMoreMenuOpen(false);
                    }}
                  >
                    <span>Alertas S/R</span>
                    <small>{isAlertEnabled ? "🔔 Ativo" : "🔕 Inativo"}</small>
                  </button>
                )}
                {isFullscreen && isEligibleCrypto && (
                  <button
                    type="button"
                    role="menuitem"
                    className={`chartV2MoreItem ${showFsVolume ? "active" : ""}`}
                    onClick={() => {
                      setShowFsVolume((v) => {
                        const next = !v;
                        try {
                          window.localStorage.setItem("chartV2:showFsVolume", String(next));
                        } catch {
                          // ignorar
                        }
                        return next;
                      });
                      setMoreMenuOpen(false);
                    }}
                  >
                    <span>Vol C/V</span>
                    <small>{showFsVolume ? "Ativo" : "Oculto"}</small>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="chartV2MoreItem"
                  onClick={() => {
                    handleToggleTheme();
                    setMoreMenuOpen(false);
                  }}
                >
                  <span>Tema</span>
                  <small>{theme === "dark" ? "☀ Claro" : "☾ Escuro"}</small>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`chartV2MoreItem ${scale === "manual" ? "active" : ""}`}
                  onClick={() => {
                    handleScaleChange(scale === "manual" ? "auto" : "manual");
                    setMoreMenuOpen(false);
                  }}
                >
                  <span>Escala</span>
                  <small>{scale === "manual" ? "Manual" : "Auto"}</small>
                </button>
                {isFullscreen && (
                  <button
                    type="button"
                    role="menuitem"
                    className="chartV2MoreItem danger"
                    onClick={() => {
                      handleDeleteDrawings();
                      setMoreMenuOpen(false);
                    }}
                  >
                    <span>Apagar</span>
                    <small>{selectedDrawingId ? "Selecionado" : "Todos"}</small>
                  </button>
                )}
                {!isFullscreen && (
                  <button
                    type="button"
                    role="menuitem"
                    className="chartV2MoreItem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleToggleFullscreen();
                    }}
                  >
                    <span>Tela cheia</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {isFullscreen && (
            <button
              type="button"
              className="chartV2Btn chartV2MobCloseBtn"
              onClick={handleExitFullscreen}
              aria-label="Fechar tela cheia"
              title="Fechar tela cheia"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {assetPopoverOpen && (
        <div
          ref={assetPopoverRef}
          className="chartV2AssetPopover"
          role="dialog"
          aria-label="Selecionar ou buscar ativo"
        >
          {onSearchAsset && (
            <form className="chartV2FsSearch" onSubmit={handleFullscreenSearch}>
              <select
                className="chartV2Select chartV2FsMarket"
                aria-label="Mercado da busca"
                value={searchMarket}
                onChange={(e) => {
                  setSearchMarket(e.target.value as ChartMarket);
                  setSearchFeedback("");
                }}
              >
                <option value="CRIPTO">CRIPTO</option>
                <option value="STOCKS">STOCKS</option>
                <option value="B3">B3</option>
              </select>
              <input
                ref={searchInputRef}
                className="chartV2FsInput"
                type="search"
                aria-label="Buscar ativo"
                placeholder={fsSearchPlaceholder}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value.toUpperCase());
                  if (searchFeedback) setSearchFeedback("");
                }}
                enterKeyHint="search"
                autoCapitalize="characters"
                spellCheck={false}
                autoComplete="off"
              />
              <button type="submit" className="chartV2Btn chartV2FsSubmit">
                Ir
              </button>
            </form>
          )}

          {onSearchAsset && (loading ? (
            <span className="chartV2FsStatus loading" role="status" aria-live="polite">
              Carregando…
            </span>
          ) : fsStatusMessage ? (
            <span className="chartV2FsStatus error" role="alert">
              {fsStatusMessage}
            </span>
          ) : null)}

          {assets.length > 0 && onSelectAsset && (
            <div className="chartV2PopoverAssets" role="list" aria-label="Ativos favoritos">
              {assets.map((item) => {
                const active = item === (ticker || asset);
                return (
                  <button
                    key={`popover-asset-${item}`}
                    type="button"
                    className={`chartV2Chip ${active ? "active" : ""}`}
                    aria-pressed={active}
                    onClick={() => {
                      onSelectAsset(item);
                      setAssetPopoverOpen(false);
                    }}
                  >
                    {displayAsset(item)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {isFullscreen && (
        <div className="chartV2FsBar" role="toolbar" aria-label="Controles em tela cheia">
          {onSearchAsset && (
            <form className="chartV2FsSearch" onSubmit={handleFullscreenSearch}>
              <select
                className="chartV2Select chartV2FsMarket"
                aria-label="Mercado da busca"
                value={searchMarket}
                onChange={(e) => {
                  setSearchMarket(e.target.value as ChartMarket);
                  setSearchFeedback("");
                }}
              >
                <option value="CRIPTO">CRIPTO</option>
                <option value="STOCKS">STOCKS</option>
                <option value="B3">B3</option>
              </select>
              <input
                className="chartV2FsInput"
                type="search"
                aria-label="Buscar ativo na tela cheia"
                placeholder={fsSearchPlaceholder}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value.toUpperCase());
                  if (searchFeedback) setSearchFeedback("");
                }}
                enterKeyHint="search"
                autoCapitalize="characters"
                spellCheck={false}
                autoComplete="off"
              />
              <button type="submit" className="chartV2Btn chartV2FsSubmit">
                Ir
              </button>
            </form>
          )}

          {onSearchAsset && (loading ? (
            <span className="chartV2FsStatus loading" role="status" aria-live="polite">
              Carregando…
            </span>
          ) : fsStatusMessage ? (
            <span className="chartV2FsStatus error" role="alert">
              {fsStatusMessage}
            </span>
          ) : null)}

          {assets.length > 0 && onSelectAsset && (
            <div className="chartV2FsAssets">
              <button
                type="button"
                className="chartV2Btn"
                onClick={() => stepAsset(-1)}
                aria-label="Ativo anterior"
              >
                ‹
              </button>
              <div className="chartV2FsAssetList">
                {assets.map((item) => {
                  const active = item === (ticker || asset);
                  return (
                    <button
                      key={`fs-asset-${item}`}
                      type="button"
                      className={`chartV2Chip ${active ? "active" : ""}`}
                      aria-pressed={active}
                      onClick={() => onSelectAsset(item)}
                    >
                      {displayAsset(item)}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                className="chartV2Btn"
                onClick={() => stepAsset(1)}
                aria-label="Próximo ativo"
              >
                ›
              </button>
            </div>
          )}

          {periods.length > 0 && onChangePeriod && (
            <div className="chartV2FsPeriods" role="group" aria-label="Timeframe em tela cheia">
              {periods.map((p) => (
                <button
                  key={`fs-period-${p}`}
                  type="button"
                  className={`chartV2Chip ${period === p ? "active" : ""}`}
                  aria-pressed={period === p}
                  onClick={() => onChangePeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}

          {isEligibleCrypto && (
            <button
              type="button"
              className={`chartV2Chip chartV2VolToggle ${showFsVolume ? "active" : ""}`}
              aria-pressed={showFsVolume}
              onClick={() => setShowFsVolume((v) => !v)}
              title="Alternar subpainel de Volume de Compras e Vendas"
            >
              Vol C/V
            </button>
          )}
        </div>
      )}

      <div className="chartV2CanvasWrap">
        <div className="chartV2Ohlc" aria-live="polite">
          {readout ? (
            <>
              <span className="chartV2OhlcTime">
                {formatOhlcDate(readout.time, period)}
                {readout.pinned ? " · Fixado" : ""}
              </span>
              <dl>
                <div>
                  <dt>Máx</dt>
                  <dd className="chartV2OhlcMax">{formatChartPrice(readout.high, currency)}</dd>
                </div>
                <div>
                  <dt>Mín</dt>
                  <dd className="chartV2OhlcMin">{formatChartPrice(readout.low, currency)}</dd>
                </div>
              </dl>
              <span className="chartV2OhlcCurrency">· {currency}</span>
            </>
          ) : (
            <span className="chartV2OhlcTime">
              {loading ? "Carregando candles reais…" : "Histórico insuficiente para desenhar o gráfico"}
            </span>
          )}
        </div>

        {isFullscreen && (
          <div className="chartV2FsWatermark" aria-hidden="true">
            <span className="chartV2FsWatermarkTicker">{asset}</span>
            {assetName && (
              <>
                <span className="chartV2FsWatermarkSep"> · </span>
                <span className="chartV2FsWatermarkName">{assetName}</span>
              </>
            )}
          </div>
        )}
        <canvas
          tabIndex={0}
          aria-label={`Gráfico de candles de ${asset} no período ${period}`}
        />
        {isFullscreen && assets.length > 0 && onSelectAsset && (
          <>
            <button
              type="button"
              className="chartV2TimeAxisNavBtn prev"
              onClick={() => stepAsset(-1)}
              aria-label="Ativo anterior"
              title="Ativo anterior"
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                <polygon points="7.5,1 2,5 7.5,9" />
              </svg>
            </button>
            <button
              type="button"
              className="chartV2TimeAxisNavBtn next"
              onClick={() => stepAsset(1)}
              aria-label="Próximo ativo"
              title="Próximo ativo"
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                <polygon points="2.5,1 8,5 2.5,9" />
              </svg>
            </button>
          </>
        )}
        {!hasCandles && (
          <div className="chartV2EmptyOverlay">
            <span>{loading ? "Carregando candles reais…" : "Histórico insuficiente para desenhar o gráfico"}</span>
          </div>
        )}
      </div>

      <div className="chartV2Footer" role="region" aria-label="Controles do gráfico">
        {periods.length > 0 && onChangePeriod && (
          <div className="chartV2FooterPeriods" role="group" aria-label="Timeframe">
            {periods.map((p) => (
              <button
                key={`footer-period-${p}`}
                type="button"
                className={`chartV2Chip ${period === p ? "active" : ""}`}
                aria-pressed={period === p}
                onClick={() => onChangePeriod(p)}
              >
                {p}
              </button>
            ))}
          </div>
        )}
        <div
          className="chartV2VisibleExtremes"
          role="status"
          aria-label={`${visibleLabel}: ${visiblePctText} · Máxima ${visibleMaxText} · Mínima ${visibleMinText}`}
        >
          <span className="chartV2VisibleExtremesLabel">{visibleLabel}:</span>
          <span className={`chartV2VisibleExtremesPct ${visibleDirection}`}>{visiblePctText}</span>
          <span className="chartV2VisibleExtremesValues">
            · ↑ {visibleMaxText} ↓ {visibleMinText}
          </span>
        </div>
        {assets.length > 0 && onSelectAsset && (
          <div className="chartV2FooterNav" role="group" aria-label="Navegar entre ativos">
            <button
              type="button"
              className="chartV2FooterNavBtn"
              onClick={() => stepAsset(-1)}
              aria-label="Ativo anterior"
              title="Ativo anterior"
            >
              ‹
            </button>
            <button
              type="button"
              className="chartV2FooterNavBtn"
              onClick={() => stepAsset(1)}
              aria-label="Próximo ativo"
              title="Próximo ativo"
            >
              ›
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
