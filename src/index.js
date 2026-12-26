// One Cloudflare Worker serves the family recipe book:
//   /                 the website (files in site/), for signed-in family members
//   /api/*            the website's data
//   /s/<link>         one recipe a family member shared outside the family (no sign-in)
//   /mcp              the "Family recipes" connector that each person adds to their Claude
//   /authorize, /oauth/*, /.well-known/*   the sign-in handshake for that connector
import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { mcpHandler } from './mcp.js';
import { handleAuthorize } from './authorize.js';
import { handleApi } from './api.js';
import { accessEmail } from './access.js';
import { ensureReady } from './setup.js';
import { saveSnapshot } from './backup.js';
import { sharePage } from './share.js';

const site = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/authorize') return handleAuthorize(request, env);
    if (pathname.startsWith('/api/')) return handleApi(request, env);
    // A recipe someone chose to share outside the family: open to anyone with the link.
    if (pathname.startsWith('/s/') && request.method === 'GET') return sharePage(env.DB, pathname.slice(3));
    // The site's files are behind Cloudflare Access too; this is a second lock.
    if (!(await accessEmail(request, env))) return new Response('Sign in through the family recipe book address.', { status: 401 });
    // Never let the browser reuse a saved copy without asking: each reuse is checked here,
    // so a signed-out visitor is sent to the Cloudflare login instead of an empty page.
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    out.headers.set('cache-control', 'private, no-cache');
    return out;
  },
};

let provider;
function getProvider(env) {
  const base = (env.SITE_URL || '').replace(/\/$/, '');
  return (provider ||= new OAuthProvider({
    apiRoute: '/mcp',
    apiHandler: mcpHandler,
    defaultHandler: site,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: ['recipes', 'offline_access'],
    requiredScopes: ['recipes'],
    resourceMetadata: { resource: `${base}/mcp`, resource_name: 'Family recipe book' },
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 60 * 60, // an hour; a removed person's Claude is also refused on the very next call
    refreshTokenIdleTTL: 60 * 60 * 24 * 60, // stays connected while used; expires after 60 idle days
  }));
}

export default {
  async fetch(request, env, ctx) {
    await ensureReady(env);
    return getProvider(env).fetch(request, env, ctx);
  },
  // Daily backup (the schedule is in wrangler.jsonc under "triggers").
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureReady(env).then(() => saveSnapshot(env)));
  },
};
