/**
 * Cron Trigger (a cada 5 min) que dispara o workflow "Alertas pessoais Telegram"
 * via workflow_dispatch da API do GitHub.
 *
 * Segredos/bindings esperados (wrangler secret put):
 *   GITHUB_DISPATCH_TOKEN  PAT (fine-grained, só este repo, permissão Actions: Read and write)
 * Opcionais:
 *   GITHUB_REPOSITORY      "dono/repo" (default: Bitcoiniciantes/preditivo)
 *   GITHUB_WORKFLOW        arquivo do workflow (default: telegram-personal-alerts.yml)
 *   GITHUB_REF             branch (default: main — workflow_dispatch só funciona na branch padrão)
 */
async function dispatch(env) {
  const token = String(env.GITHUB_DISPATCH_TOKEN ?? "").trim();
  if (!token) throw new Error("GITHUB_DISPATCH_TOKEN não configurado neste Worker");

  const repository = String(env.GITHUB_REPOSITORY ?? "Bitcoiniciantes/preditivo").trim();
  const workflow = String(env.GITHUB_WORKFLOW ?? "telegram-personal-alerts.yml").trim();
  const ref = String(env.GITHUB_REF ?? "main").trim();
  const url = `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "personal-alerts-dispatch",
    },
    body: JSON.stringify({ ref }),
  });

  if (response.status !== 204) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`GitHub recusou o disparo (HTTP ${response.status}): ${detail}`);
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(dispatch(env));
  },
  async fetch() {
    return new Response("personal-alerts-dispatch ok");
  },
};
