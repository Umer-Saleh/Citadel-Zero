/**
 * Thin wrapper over fetch. Attaches the bearer token, parses JSON,
 * turns non-2xx responses into thrown errors carrying the server's
 * machine-readable code, and transparently refreshes an expired
 * access token.
 */

import { DEMO_MODE } from '../lib/demo';
import { demoFetch } from './demoWait';

const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';

function fetchApi(path, options) {
  return DEMO_MODE ? demoFetch(BASE + path, options) : fetch(BASE + path, options);
}

// Both tokens live in memory only, like the DEK. localStorage would
// survive a refresh — which is exactly what we don't want, since it
// would also survive an attacker reading it from another script.
let accessToken = null;
let refreshToken = null;

// The single in-flight refresh, or null. See refreshOnce below.
let refreshInFlight = null;

// Called when a refresh fails: the session is gone and the app has to
// drop to the unlock screen. VaultContext registers lock() here.
let onSessionLost = () => {};

export function setToken(token) {
  accessToken = token;
}

export function setRefreshToken(token) {
  refreshToken = token;
}

export function clearToken() {
  accessToken = null;
  refreshToken = null;
  refreshInFlight = null;
}

export function setSessionLostHandler(fn) {
  onSessionLost = fn;
}

/** The refresh token, so VaultContext can hand it to logout(). */
export function getRefreshToken() {
  return refreshToken;
}

class ApiError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/**
 * Refresh the access token, at most once concurrently.
 *
 * This matters more than it looks. The app fires several vault
 * requests at once, so when the access token expires they all 401
 * together. If each retried independently, each would POST the same
 * refresh token — and the server's reuse detection would correctly
 * read that as theft and revoke the entire family, logging the user
 * out for the crime of loading their own vault.
 *
 * So the first caller starts the refresh and stores the promise;
 * everyone else awaits that same promise. One rotation, one new
 * token, no false positive.
 */
function refreshOnce() {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    if (!refreshToken) throw new ApiError('NO_REFRESH_TOKEN', 401);

    const res = await fetchApi('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken })
    });

    // A capacity limit tells us nothing about the session's validity.
    if (res.status === 429 || res.status === 503) {
      throw new ApiError('DEMO_BUSY', res.status);
    }
    if (!res.ok) throw new ApiError('SESSION_EXPIRED', 401);

    const data = await res.json();
    accessToken = data.token;
    refreshToken = data.refreshToken;   // rotated — the old one is dead
    return data.token;
  })();

  // Clear the slot however it settles, so the NEXT expiry starts a
  // fresh refresh rather than replaying this promise forever.
  //
  // BOTH arms, not .finally(). `.finally()` returns a NEW promise that
  // adopts the rejection, and nothing awaits that one — so every failed
  // refresh logged an "Uncaught (in promise) SESSION_EXPIRED" beside
  // the handled one. The rejection was never actually unhandled: the
  // promise RETURNED below is awaited and caught by request(). It was
  // the derived promise nobody could see that complained. Passing the
  // same callback to both arms settles it either way.
  const clear = () => { refreshInFlight = null; };
  refreshInFlight.then(clear, clear);

  return refreshInFlight;
}

async function send(method, path, body) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`;

  let res;
  try {
    res = await fetchApi(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    // Network failure, server down, CORS — no HTTP response at all.
    throw new ApiError('NETWORK_ERROR', 0);
  }

  // `data` alone cannot say why it is null. An empty body and an
  // unreadable one both land here, and they mean opposite things: the
  // first is a legitimate 204, the second is a response this app has
  // no way to honour. So the parse failure is reported separately
  // rather than inferred from the value.
  let data = null;
  let parseFailed = false;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { parseFailed = true; }
  }

  return { res, data, parseFailed };
}

/**
 * The 401s that mean "this access token is no good" — and nothing else.
 *
 * requireAuth on the server is the only thing that produces these two:
 * INVALID_TOKEN when a token is expired or does not verify, NO_TOKEN
 * when no bearer arrived at all. A refresh is the right answer to
 * both, and both keep the refresh-and-retry they have always had.
 *
 * Server/test/e2e/auth-401-codes.test.js pins these spellings against
 * the server, precisely because this list reads them.
 */
const TOKEN_ERRORS = ['INVALID_TOKEN', 'NO_TOKEN'];

async function request(method, path, body) {
  let { res, data, parseFailed } = await send(method, path, body);

  // A 401 CARRYING A TOKEN CODE means the access token is no good.
  // Refresh and retry once — the user should never see this happen.
  //
  // THE GATE IS THE BODY'S CODE, NOT THE STATUS, and that distinction
  // is the whole point. The server answers 401 for two unrelated
  // things: a token that is no good, and a credential the user typed
  // wrong — a current password on /api/account/password, a code on
  // /api/account/totp/confirm. Nothing else separates them. Both are
  // 401, neither carries WWW-Authenticate, and the codes above are the
  // only field that differs.
  //
  // Keying on the status alone treated "wrong password" as "expired
  // token", so one wrong attempt spent FOUR requests from the auth
  // bucket — the kdf-params lookup, the rejected attempt, a refresh,
  // then the identical attempt rejected identically. Production allows
  // six per address per fifteen minutes, so two wrong attempts locked
  // a real user out of their own account, and the second one usually
  // said "Too many attempts" where it should have said the password
  // was wrong. It also rotated a refresh token per attempt, and when
  // the bucket ran out ON the refresh rather than on the attempt, the
  // failed refresh below read as a dead session: the vault locked
  // mid-edit and unsaved work went with it. All of that for a typo.
  //
  // An ALLOWLIST rather than a list of credential codes to skip: a new
  // credential failure added to the server later must not silently
  // inherit the retry. The cost of that choice is that a 401 this
  // client cannot read — an opaque one from some future gateway — is
  // now surfaced rather than retried. Nothing produces one today: the
  // API is reached through Caddy, which only reverse-proxies /api/*
  // with no auth of its own, so requireAuth and the services are the
  // only sources of a 401.
  //
  // `data?.error` and not `data.error`: a 401 whose body would not
  // parse leaves data null, and an unreadable body is not a token
  // code.
  //
  // There is no `retried` flag, and the comment here used to claim one.
  // The bound on looping is simpler: there is exactly ONE re-send
  // below, and whatever it answers is what the caller gets. A retry
  // that 401s again falls straight through to the throw.
  if (res.status === 401 && TOKEN_ERRORS.includes(data?.error)
      && refreshToken && !path.startsWith('/api/auth/')) {
    try {
      await refreshOnce();
    } catch (err) {
      if (err?.code === 'DEMO_BUSY') throw err;
      // The refresh token is dead too — expired, revoked, or the
      // family was killed by reuse detection. Nothing left to try.
      clearToken();
      onSessionLost();
      throw new ApiError('SESSION_EXPIRED', 401);
    }

    ({ res, data, parseFailed } = await send(method, path, body));
  }

  if (!res.ok) {
    throw new ApiError(data?.error || 'REQUEST_FAILED', res.status);
  }

  // A 2xx carrying a body this app could not read.
  //
  // Checked AFTER !res.ok, so an error status with an unreadable body
  // still reports the server's own status and takes the branch above —
  // that path already worked and is untouched.
  //
  // The condition is a body that was present and would not parse, NOT
  // a null `data`. Logout answers 204 with no body at all and must
  // keep returning null; a blanket null check would break it.
  //
  // Returning null here instead is what made a gateway's 200 look like
  // a success with no fields: callers destructure the result, so they
  // either threw a raw TypeError with no code and no status, or read
  // undefined out of an object that was never sent. One refusal here
  // costs every caller nothing and spares them both.
  if (parseFailed) {
    throw new ApiError('REQUEST_FAILED', res.status);
  }

  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  delete: (path) => request('DELETE', path),
  ApiError
};
