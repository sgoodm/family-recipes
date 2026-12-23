// The page a person sees once, when they connect "Family recipes" in their Claude.
// Cloudflare Access has already checked their email with a one-time code.
import { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider';
import { accessEmail } from './access.js';
import { getMember } from './recipes.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title, body, status = 200, headers = new Headers()) => {
  headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{margin:0;font:17px/1.55 system-ui,sans-serif;background:#fff;color:#1d1512}
header{background:#b3261e;color:#fff;padding:22px 20px}header b{font:800 22px Georgia,serif}
main{max-width:560px;margin:0 auto;padding:24px 20px}h1{font:800 32px/1.1 Georgia,serif;margin:0 0 12px}
.note{background:#f6f1ee;border-radius:12px;padding:12px 16px}.warn{background:#f2b632;border-radius:12px;padding:12px 16px}
button{font:inherit;font-weight:700;min-height:48px;padding:8px 20px;border-radius:10px;border:2px solid #b3261e;background:#b3261e;color:#fff;cursor:pointer;margin-right:8px}
button.alt{background:#fff;color:#b3261e}
@media(prefers-color-scheme:dark){body{background:#16110f;color:#f4ece8}.note{background:#2b221e}button.alt{background:#16110f}}
</style></head><body><header><b>Family recipe book</b></header><main><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers });
};

export async function handleAuthorize(request, env) {
  const oauth = env.OAUTH_PROVIDER;
  const email = await accessEmail(request, env);
  if (!email) return page('Sign in first', '<p>Open this page from the family recipe book site so you are signed in, then try connecting again.</p>', 401);
  const member = await getMember(env, email);
  if (!member) return page('Not on the family list', `<p>${esc(email)} isn’t on the family recipe list yet. Ask the family admin to add you, then connect again.</p>`, 403);

  try {
    if (request.method === 'GET') {
      const authRequest = await oauth.parseAuthRequest(request);
      const d = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      const who = d.clientDomain ? `published by <b>${esc(d.clientDomain)}</b>` : 'which registered itself';
      return page('Connect your Claude?', `
<p>Hi ${esc(member.name)}. <b>${esc(d.clientName || 'An app')}</b>, ${who}, wants to use the family recipe book as you.</p>
<p class="note">It will be able to search and read every recipe, add new ones, and change existing ones. Changes keep the old version. Access goes to <b>${esc(d.redirectHost)}</b>.</p>
${d.redirectIsLoopback ? '<p class="warn"><b>This sends access to an app on your own computer.</b> Continue only if you just started connecting from it.</p>' : ''}
<form method="post">
<input type="hidden" name="handle" value="${esc(consent.handle)}">
<p><button name="decision" value="approve">Connect</button><button class="alt" name="decision" value="deny">Cancel</button></p>
</form>`, 200, consent.headers);
    }

    if (request.method === 'POST') {
      const form = await request.formData();
      const handle = String(form.get('handle') || '');
      if (form.get('decision') !== 'approve') {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(request, handle);
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: email,
        metadata: { name: member.name, household: member.household },
        scope: approved.request.scope,
        props: { email },
      });
      approved.headers.set('Location', redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return new Response('Method not allowed', { status: 405 });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const msg = error instanceof AuthorizationError ? error.description : 'This app could not be verified.';
      return page('That didn’t work', `<p>${esc(msg)}</p><p>Go back to Claude and try connecting again.</p>`, 400);
    }
    throw error;
  }
}
