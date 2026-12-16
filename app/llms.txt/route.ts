import { listedModuleIds } from '@/lib/modules/catalog';
import { legalPaths, localeUrl, sourceRepositoryUrl, supportEmail } from '@/lib/site';
import { parseHost } from '@/lib/tenant/host';
import en from '@/messages/en.json';
import et from '@/messages/et.json';

// The same image serves dev and production; resolve the root at request time.
export const dynamic = 'force-dynamic';

/**
 * llms.txt (llmstxt.org): a plain summary of Staatus for AI assistants. Built
 * from the landing page's own strings and free-access terms, so it never says more
 * than the page does. Apex only, like every public page.
 */
export async function GET(request: Request) {
  if (parseHost(request.headers.get('host'), process.env.APP_ROOT_DOMAIN ?? '').kind !== 'apex') {
    return new Response('Not found', { status: 404 });
  }
  const { Landing: l, Pricing: p, Billing: b, PublicLegal: legal } = en;
  const documents = Object.keys(legalPaths) as (keyof typeof legalPaths)[];
  const body = [
    '# Staatus',
    '',
    `> ${l.summary}`,
    '',
    l.heroSubtitle,
    '',
    `In Estonian: ${et.Landing.summary}`,
    '',
    '## Features',
    '',
    ...([1, 2, 3] as const).map((n) => `- ${l[`workflowStep${n}Title`]}: ${l[`workflowStep${n}Body`]}`),
    `- ${l.rulesTitle}: ${l.rulesBody}`,
    `- ${l.employeeTitle} ${l.employeeBody} ${l.employeeNotifications}`,
    `- ${l.attendanceTitle}: ${l.attendanceBody}`,
    '',
    '## Pricing',
    '',
    `${p.intro} ${p.setup}`,
    '',
    ...listedModuleIds.map(id => `- ${b[id]}: ${b[`${id}Description`]}`),
    '',
    '## Links',
    '',
    `- [${p.title}](${localeUrl('/', 'en')}#pricing)`,
    `- [${l.heroCta}](${localeUrl('/register', 'en')})`,
    `- [${l.footerSource}](${sourceRepositoryUrl})`,
    ...documents.map((doc) => `- [${legal[doc].title.replaceAll('­', '')}](${localeUrl(legalPaths[doc], 'en')})`),
    '',
    '## In Estonian',
    '',
    `- [${et.Landing.pageTitle}](${localeUrl('/', 'et')})`,
    `- [${et.Landing.heroCta}](${localeUrl('/register', 'et')})`,
    ...documents.map((doc) => `- [${et.PublicLegal[doc].title.replaceAll('­', '')}](${localeUrl(legalPaths[doc], 'et')})`),
    '',
    '## Company',
    '',
    `${legal.company}. Contact: ${supportEmail()}.`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=900' } });
}
