# personal-alerts-dispatch (Cloudflare Worker)

Cron Trigger `*/5 * * * *` que chama `workflow_dispatch` do workflow
`Alertas pessoais Telegram (preço-alvo)` (`.github/workflows/telegram-personal-alerts.yml`).

Por que assim: o `schedule` do GitHub Actions é *best-effort* (atrasa/descarta; na prática
o cron de 30 min rodava ~2x/dia). O Cron Trigger do Cloudflare é pontual. A checagem em si
roda no GitHub (repo é público ⇒ minutos de Actions padrão são gratuitos/ilimitados),
com `concurrency` para nunca sobrepor execuções.

Alternativa equivalente: colar o handler `scheduled` no Worker existente
`bitcoiniciantes-ia` e adicionar o cron `*/5 * * * *` nele — este Worker separado existe
para não tocar no Worker de produção.

## Configuração (uma vez)

1. **GitHub → Settings → Secrets → Actions** (repo `Bitcoiniciantes/preditivo`):
   - `TELEGRAM_BOT_TOKEN` (já existe)
   - `TELEGRAM_CHAT_ID` — **criar**: seu chat_id numérico. Envie `/start` ao bot, depois
     abra `https://api.telegram.org/bot<TOKEN>/getUpdates` e copie `message.chat.id`.
     Sem este segredo, a checagem **falha de propósito** (não envia nem desarma).
   - `FIREBASE_SERVICE_ACCOUNT_JSON` — opcional (enquanto o RTDB aceitar escrita pública;
     ver proposta de regras em `ALERTA_PESSOAL_TELEGRAM.md`).
2. **GitHub → Settings → Developer settings → Fine-grained tokens**: token só para este repo,
   permissão **Actions: Read and write**, expiração longa. Anote o valor (não vai para o código).
3. **Deploy deste Worker**:
   ```
   cd services/personal-alert-dispatch
   npx wrangler secret put GITHUB_DISPATCH_TOKEN   # cole o PAT do passo 2
   npx wrangler deploy
   ```
4. **Teste**: GitHub → Actions → "Alertas pessoais Telegram (preço-alvo)" → Run workflow.
   O run deve ficar verde. Depois, force um toque de teste armando um alerta com alvo já
   praticamente encostado (ex.: BTC ≥ preço atual) e aguarde ≤5 min.

> `workflow_dispatch` só funciona na branch padrão (`main`): este código precisa estar
> mergeado na `main` para o disparo automático funcionar.
