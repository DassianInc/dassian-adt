/**
 * The OAuth rules the HTTP server enforces, kept free of I/O so each one is
 * unit-tested (src/__tests__/unit/oauthPolicy.test.ts).
 *
 * WHY (2026-12-28)
 * ----------------
 * A review after the 2026-12-25 probe of Dassian's support systems found the
 * sign-in flow here could be turned against our own users:
 *   1. /oauth/register and /oauth/authorize accepted ANY redirect_uri. A link
 *      to /oauth/authorize with an attacker's redirect_uri showed a genuine
 *      Microsoft sign-in and then the real SAP form, and the code minted from
 *      the victim's SAP password went to the attacker, who could swap it for a
 *      token that works as that person in SAP.
 *   2. PKCE was skipped whenever /oauth/token omitted code_verifier, and the
 *      `plain` method was accepted, so PKCE protected nothing.
 *   3. Only GET /oauth/authorize was behind the Microsoft gate. The POST that
 *      takes SAP usernames and passwords was open to the internet, so anyone
 *      could use it to guess passwords or lock SAP users out.
 *   4. A misconfigured gate failed OPEN and showed the SAP form anyway.
 *   5. The request log printed full query strings, including Microsoft's
 *      authorization code on /oauth/ms-callback.
 */
import { createHash } from 'crypto';

// ─── Redirect URIs ──────────────────────────────────────────────────────────
//
// Allowed:
//   - Claude's connector callbacks, exactly. The only redirect_uri seen in this
//     server's logs from 2026-04-22 to 2026-12-28 was the claude.ai one.
//   - http on a loopback host (localhost, 127.0.0.1, [::1]), any port and path:
//     Claude Code and other native clients listen locally (RFC 8252 §7.3). A
//     code sent there lands on the machine of the person who signed in.
//   - Anything in MCP_EXTRA_REDIRECT_URIS (comma-separated, exact match).
// Refused: everything else, and any URI with a fragment or credentials.

export const ALLOWED_HTTPS_REDIRECTS: readonly string[] = Object.freeze([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
]);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function parseExtraRedirects(raw: string | undefined): string[] {
  return (raw || '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function isAllowedRedirectUri(uri: unknown, extra: readonly string[] = []): boolean {
  if (typeof uri !== 'string' || !uri) return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || uri.includes('#')) return false; // RFC 6749 §3.1.2
  if (u.username || u.password) return false;
  if (u.protocol === 'http:') return LOOPBACK_HOSTS.has(u.hostname);
  if (u.protocol !== 'https:') return false;
  return ALLOWED_HTTPS_REDIRECTS.includes(uri) || extra.includes(uri);
}

/** The first redirect URI in a registration that is not allowed, or null. */
export function firstRefusedRedirect(uris: unknown, extra: readonly string[] = []): string | null {
  if (uris === undefined || uris === null) return null;
  const list = Array.isArray(uris) ? uris : [uris];
  for (const u of list) {
    if (!isAllowedRedirectUri(u, extra)) return typeof u === 'string' ? u : JSON.stringify(u);
  }
  return null;
}

// ─── PKCE ───────────────────────────────────────────────────────────────────
//
// Required on every flow, S256 only (OAuth 2.1). Claude's connector and Claude
// Code both send S256, and the metadata document already advertised only S256.

const PKCE_VALUE = /^[A-Za-z0-9\-._~]{43,128}$/; // RFC 7636 §4.1 / §4.2

/** Why an /oauth/authorize request's PKCE parameters are refused, or null. */
export function authorizePkceError(challenge: string | undefined, method: string | undefined): string | null {
  if (!challenge) return 'code_challenge is required.';
  if (method !== 'S256') return 'code_challenge_method must be S256.';
  if (!PKCE_VALUE.test(challenge)) return 'code_challenge is malformed.';
  return null;
}

/** Whether /oauth/token's code_verifier proves the S256 challenge it was issued for. */
export function verifyPkceS256(verifier: string | undefined, challenge: string | undefined): boolean {
  if (!verifier || !challenge || !PKCE_VALUE.test(verifier)) return false;
  const encoded = createHash('sha256').update(verifier).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return encoded === challenge;
}

// ─── The Microsoft (Entra) gate ─────────────────────────────────────────────
//
// Applies to GET AND POST /oauth/authorize. When the gate is enabled but its
// settings are incomplete, it refuses: showing the SAP form, or accepting SAP
// passwords, without the Microsoft sign-in is the failure this gate exists to
// prevent. With the gate disabled (local and stdio use), nothing changes.

export type GateDecision = 'pass' | 'sign-in' | 'refuse-misconfigured';

export function gateDecision(enabled: boolean, configured: boolean, hasSession: boolean): GateDecision {
  if (!enabled) return 'pass';
  if (!configured) return 'refuse-misconfigured';
  return hasSession ? 'pass' : 'sign-in';
}

// ─── Request-log redaction ──────────────────────────────────────────────────
//
// Values of these keys are replaced with their length, so a sign-in code,
// state or PKCE value never reaches the App Service log stream.

const REDACTED_KEYS = new Set(['code', 'state', 'session_state', 'code_challenge', 'code_verifier', 'client_secret', 'password']);

export function redactQuery(search: string): string {
  if (!search || search === '?') return search;
  const parts = search.replace(/^\?/, '').split('&').map((pair) => {
    const eq = pair.indexOf('=');
    if (eq < 0) return pair;
    const key = pair.slice(0, eq);
    let name = key;
    try { name = decodeURIComponent(key); } catch { /* keep raw */ }
    return REDACTED_KEYS.has(name.toLowerCase()) ? `${key}=<redacted:${pair.length - eq - 1}>` : pair;
  });
  return `?${parts.join('&')}`;
}
