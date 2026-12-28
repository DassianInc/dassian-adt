import { createHash } from 'crypto';
import {
  isAllowedRedirectUri, firstRefusedRedirect, parseExtraRedirects,
  authorizePkceError, verifyPkceS256, gateDecision, redactQuery,
} from '../../oauthPolicy';

/**
 * The sign-in rules of the HTTP server (src/oauthPolicy.ts). Each refused case
 * is something an attacker could put in a link sent to a Dassian user, or
 * submit straight to the server, before 2026-12-28.
 */

const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'; // RFC 7636 appendix B
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('redirect URIs', () => {
  it("allows Claude's connector callbacks exactly", () => {
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedRedirectUri('https://claude.com/api/mcp/auth_callback')).toBe(true);
  });

  it('allows native clients on a loopback port', () => {
    for (const uri of ['http://localhost:8000/cb', 'http://127.0.0.1:53682/callback', 'http://[::1]:3000/x', 'http://localhost/cb']) {
      expect(isAllowedRedirectUri(uri)).toBe(true);
    }
  });

  it('refuses attacker and look-alike addresses', () => {
    for (const uri of [
      'https://evil.example/cb',
      'https://ex.com/cb',
      'https://claude.ai/api/mcp/auth_callback?x=1',
      'https://claude.ai/api/mcp/auth_callback/../evil',
      'https://claude.ai.evil.example/api/mcp/auth_callback',
      'http://claude.ai/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callback#f',
      'https://u:p@claude.ai/api/mcp/auth_callback',
      'http://localhost.evil.example/cb',
      'http://evil.example/cb',
      'javascript:alert(1)',
      '',
      'not a url',
    ]) {
      expect(isAllowedRedirectUri(uri)).toBe(false);
    }
    expect(isAllowedRedirectUri(undefined)).toBe(false);
  });

  it('adds exact https matches from MCP_EXTRA_REDIRECT_URIS only', () => {
    const extra = parseExtraRedirects(' https://new.example/cb ,,');
    expect(extra).toEqual(['https://new.example/cb']);
    expect(isAllowedRedirectUri('https://new.example/cb', extra)).toBe(true);
    expect(isAllowedRedirectUri('https://new.example/cb2', extra)).toBe(false);
  });

  it('refuses a registration on its first bad URI', () => {
    expect(firstRefusedRedirect(['https://claude.ai/api/mcp/auth_callback'])).toBeNull();
    expect(firstRefusedRedirect(['http://localhost:1/cb', 'https://evil.example/cb'])).toBe('https://evil.example/cb');
    expect(firstRefusedRedirect(undefined)).toBeNull();
  });
});

describe('PKCE', () => {
  it('requires an S256 challenge at /oauth/authorize', () => {
    expect(authorizePkceError(CHALLENGE, 'S256')).toBeNull();
    expect(authorizePkceError(undefined, undefined)).toMatch(/required/);
    expect(authorizePkceError(CHALLENGE, 'plain')).toMatch(/S256/);
    expect(authorizePkceError(CHALLENGE, undefined)).toMatch(/S256/);
    expect(authorizePkceError('a', 'S256')).toMatch(/malformed/); // the 2026-10-19 gate test sent this
  });

  it('accepts only the verifier that hashes to the challenge', () => {
    expect(verifyPkceS256(VERIFIER, CHALLENGE)).toBe(true);
    const other = createHash('sha256').update('x'.repeat(43)).digest('base64url');
    expect(verifyPkceS256('x'.repeat(43), other)).toBe(true);
    expect(verifyPkceS256('y'.repeat(43), CHALLENGE)).toBe(false);
  });

  it('fails a MISSING verifier, which used to skip the check', () => {
    expect(verifyPkceS256(undefined, CHALLENGE)).toBe(false);
    expect(verifyPkceS256('', CHALLENGE)).toBe(false);
    expect(verifyPkceS256(VERIFIER, undefined)).toBe(false);
  });

  it('does not accept the plain method (verifier equal to challenge)', () => {
    expect(verifyPkceS256(CHALLENGE, CHALLENGE)).toBe(false);
  });
});

describe('the Microsoft gate', () => {
  it('passes everything when the gate is off (local and stdio use)', () => {
    expect(gateDecision(false, false, false)).toBe('pass');
  });

  it('fails CLOSED when enabled but misconfigured', () => {
    expect(gateDecision(true, false, false)).toBe('refuse-misconfigured');
    expect(gateDecision(true, false, true)).toBe('refuse-misconfigured');
  });

  it('sends a caller without a session to Microsoft, and passes one with a session', () => {
    expect(gateDecision(true, true, false)).toBe('sign-in');
    expect(gateDecision(true, true, true)).toBe('pass');
  });
});

describe('request-log redaction', () => {
  it('hides the Microsoft code and state on /oauth/ms-callback', () => {
    const code = '1.AXgAqhlX2WKOsEWQ0nYDQjUcWTwuSlkH4odMqNaIqJpLja_9AAt4AA';
    const out = redactQuery(`?code=${code}&state=abc.def&session_state=007b`);
    expect(out).toBe(`?code=<redacted:${code.length}>&state=<redacted:7>&session_state=<redacted:4>`);
    expect(out).not.toContain(code.slice(0, 10));
  });

  it('keeps values that help debugging, and hides PKCE values', () => {
    expect(redactQuery('?response_type=code&client_id=x&redirect_uri=https%3A%2F%2Fclaude.ai&code_challenge=abc'))
      .toBe('?response_type=code&client_id=x&redirect_uri=https%3A%2F%2Fclaude.ai&code_challenge=<redacted:3>');
  });

  it('leaves an empty query alone', () => {
    expect(redactQuery('')).toBe('');
  });
});
