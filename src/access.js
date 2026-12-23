// Who is signed in, as proven by Cloudflare Access (email one-time PIN).
// Access puts a signed token on every request it lets through; we check the
// signature ourselves so nothing can be faked by calling the Worker directly.

let certs = { at: 0, keys: [] };

const b64urlBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

async function signingKeys(team) {
  if (Date.now() - certs.at < 10 * 60 * 1000 && certs.keys.length) return certs.keys;
  const r = await fetch(`${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('Could not load Access signing keys');
  certs = { at: Date.now(), keys: (await r.json()).keys || [] };
  return certs.keys;
}

function tokenFrom(request) {
  const h = request.headers.get('cf-access-jwt-assertion');
  if (h) return h;
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : '';
}

export function isLocal(request) {
  const host = new URL(request.url).hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

// Returns the signed-in email (lowercase) or null.
export async function accessEmail(request, env) {
  // Local testing only (`wrangler dev` with DEV_USER_EMAIL in .dev.vars). Never set it in Cloudflare.
  if (env.DEV_USER_EMAIL && isLocal(request)) return env.DEV_USER_EMAIL.toLowerCase();

  const token = tokenFrom(request);
  const team = (env.ACCESS_TEAM_DOMAIN || '').replace(/\/$/, '');
  if (!token || !team || !env.ACCESS_AUD) return null;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  try {
    const header = b64urlJson(h);
    const jwk = (await signingKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk || header.alg !== 'RS256') return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(s), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const claims = b64urlJson(p);
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(env.ACCESS_AUD) || claims.iss !== team || !(claims.exp * 1000 > Date.now())) return null;
    return String(claims.email || '').toLowerCase() || null;
  } catch {
    return null;
  }
}
