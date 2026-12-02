import { getTranslations } from 'next-intl/server';
import { CopyAddress } from '@/components/landing/copy-address';

/**
 * "Connect an agent": the copy-paste MCP configuration for the
 * tenant's own `/api/mcp` URL, one disclosure per client. RSC — the
 * exclusive accordion is the native `<details name>`; the only client leaf
 * is the copy button the landing already ships.
 */
const TOKEN = '<your token>';
const clients = ['claudeDesktop', 'claudeCode', 'cursor', 'other'] as const;

export function mcpEndpoint(subdomain: string): string {
  return `https://${subdomain}.${process.env.APP_ROOT_DOMAIN ?? ''}/api/mcp`;
}

export function agentSnippets(endpoint: string): Record<(typeof clients)[number], string> {
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  return {
    claudeDesktop: json({
      mcpServers: { staatus: { command: 'npx', args: ['-y', 'mcp-remote', endpoint, '--header', `Authorization: Bearer ${TOKEN}`] } },
    }),
    claudeCode: `claude mcp add --transport http staatus ${endpoint} --header "Authorization: Bearer ${TOKEN}"`,
    cursor: json({ mcpServers: { staatus: { url: endpoint, headers: { Authorization: `Bearer ${TOKEN}` } } } }),
    other: `${endpoint}\nAuthorization: Bearer ${TOKEN}`,
  };
}

export async function AgentConnect({ subdomain }: { subdomain: string }) {
  const t = await getTranslations('AgentConnect');
  const endpoint = mcpEndpoint(subdomain);
  const snippets = agentSnippets(endpoint);
  return (
    <section aria-labelledby="agent-connect">
      <h3 id="agent-connect" className="text-lg font-medium">{t('title')}</h3>
      <p className="mt-2 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('description', { placeholder: TOKEN })}</p>
      <div className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800">
        {clients.map((client, index) => (
          <details key={client} name="agent-connect" open={index === 0} className="py-1">
            <summary id={`agent-connect-${client}`} className="flex min-h-11 w-fit cursor-pointer touch-manipulation items-center rounded-md text-sm font-medium underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
              {t(`clients.${client}`)}
            </summary>
            <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t(`where.${client}`)}</p>
            {/* Wrapped rather than scrolled: on a phone a sideways scroll hid the token header with no sign there was more. Copy takes the exact text. */}
            <pre className="mt-2 rounded-md border border-zinc-200 bg-zinc-100 p-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] dark:border-zinc-800 dark:bg-zinc-900"><code>{snippets[client]}</code></pre>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <CopyAddress address={snippets[client]} label={t('copy')} copied={t('copied')} error={t('copyError')} />
            </div>
          </details>
        ))}
      </div>
      <p className="mt-4 max-w-prose text-sm leading-6 text-zinc-600 dark:text-zinc-400">{t('scopes')}</p>
    </section>
  );
}
