# Alerta pessoal de preço (Telegram) — arquitetura e configuração

Fluxo: `app/TelegramPriceAlertBell.tsx` → Firebase RTDB
(`termometro/personal_price_alerts`) → a cada 5 min o **Cron Trigger do Cloudflare**
(`services/personal-alert-dispatch/`) faz `workflow_dispatch` → workflow
`Alertas pessoais Telegram (preço-alvo)` roda `scripts/check-personal-price-alerts.mjs`
(core em `lib/personal-alert-check.ts`) → Telegram **somente** para `TELEGRAM_CHAT_ID`.

O monitor antigo (`scripts/monitor-telegram-alerts.mjs`) **não** checa mais alertas pessoais.
O `schedule` do GitHub não é usado: é *best-effort* (atrasa/descarta) e na prática rodava ~2x/dia
em vez de `*/30`. O repo é público, então os minutos de Actions padrão são gratuitos e
288 disparos/dia (~20 s cada) cabem com folga.

Comportamento da checagem (a cada 5 min):

- Sem `TELEGRAM_CHAT_ID`: **erro** (workflow vermelho) — não envia nada, não desarma nada, nunca usa broadcast.
- Toque detectado pela **máxima/mínima dos candles desde a última checagem** (nunca antes da
  criação do alerta; janela máxima de 7 dias). B3/ações: Worker (`/api/quotes` + `/api/candles`),
  mesma fonte da tela, com Yahoo como reserva. Cripto: Binance klines (+ ticker).
- Sequência por alerta: **reivindica** (`deliveryState="sending"`, `deliveryAttempts`) → envia →
  **só desarma após o Telegram confirmar**. Falha no envio desfaz a reivindicação. Um `sending`
  abandonado (queda entre a reivindicação e o envio, por exemplo) **nunca é finalizado**:
  `sending` não prova entrega — a rodada seguinte **reenvia** (duplicado aceitável, alerta não se
  perde), incrementando `deliveryAttempts`, até o limite de **3 tentativas**; ao atingir o limite,
  para de enviar, não desarma e exige atenção manual. Toda rodada com `sending` abandonado fica
  **vermelha**. Só `deliveryState="sent"` (entrega confirmada e registrada) finaliza sem reenviar.
- Erros são por alerta/ativo (um não interrompe os outros), mas **qualquer erro deixa o workflow
  vermelho** (`exit 1`) ao final.
- Alertas já armados continuam válidos: campos novos (`deliveryState`, `lastCheckedAt`) são
  adicionados por PATCH parcial, sem reescrever os existentes.

## Passo a passo (uma vez, manual)

1. **Segredo `TELEGRAM_CHAT_ID`** (GitHub → Settings → Secrets → Actions → New repository secret):
   envie `/start` ao bot; abra `https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getUpdates`;
   copie `message.chat.id` (número). Sem isso o workflow fica vermelho de propósito.
2. **PAT do GitHub** (Settings → Developer settings → Fine-grained personal access tokens):
   apenas este repositório, permissão **Actions: Read and write**. Guarde o valor.
3. **Deploy do Worker de cron** (não é automático — sem deploy/push foi feito por este código):
   ```
   cd services/personal-alert-dispatch
   npx wrangler secret put GITHUB_DISPATCH_TOKEN   # cole o PAT do passo 2
   npx wrangler deploy
   ```
   Alternativa: colar o handler `scheduled` de `src/index.js` no Worker existente
   `bitcoiniciantes-ia` e adicionar o cron `*/5 * * * *` nele.
4. **Merge na `main`**: `workflow_dispatch` (e, portanto, o disparo automático) só funciona na
   branch padrão a partir do código já mergeado.
5. **Teste**: Actions → "Alertas pessoais Telegram (preço-alvo)" → Run workflow (deve ficar verde).
   Depois arme um alerta de teste praticamente encostado no preço e aguarde ≤5 min.

Opcionais: `FIREBASE_SERVICE_ACCOUNT_JSON` (credencial de serviço; hoje o RTDB aceita o acesso
sem autenticação — ver proposta abaixo). `FIREBASE_DATABASE_URL` já está fixo no workflow.

## Proposta para o Firebase (NÃO aplicada — aguarda aprovação)

Hoje `termometro/personal_price_alerts` é legível/gravável sem autenticação: qualquer pessoa
com a URL lê, apaga e altera os alertas. Correção em duas fases:

- **Fase 1 (regras)**: negar acesso público ao nó, mantendo o restante:
  ```json
  {
    "rules": {
      ".read": false,
      ".write": false,
      "termometro": {
        "personal_price_alerts": { ".read": false, ".write": false }
      }
    }
  }
  ```
  ⚠️ Isso **quebra** a tela (que arma/remove pelo navegador) e a checagem sem credencial.
- **Fase 2 (antes de aplicar a fase 1)**: a checagem passa a usar `FIREBASE_SERVICE_ACCOUNT_JSON`
  (já suportado em `lib/firebase-history.ts`); a tela passa a armar/remover por um endpoint do
  Worker `bitcoiniciantes-ia` (ex.: `POST /api/personal-alerts`) autenticado com token do dono
  guardado no navegador, e o Worker grava no Firebase com sua própria credencial de serviço.
  Só então as regras públicas podem ser fechadas.
