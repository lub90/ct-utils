import * as churchtools from '@churchtools/churchtools-client';
import type { ChurchToolsClient as ChurchToolsClientType } from '@churchtools/churchtools-client';

type ChurchToolsClient = ChurchToolsClientType;

// The client package is CommonJS. Bundlers expose its exports by name; Node's ESM loader finds none by name (its
// export list isn't statically detectable) and only offers `module.exports` as `default`. Take whichever is there.
const ChurchToolsClient: typeof ChurchToolsClientType =
    (churchtools as { ChurchToolsClient?: typeof ChurchToolsClientType }).ChurchToolsClient ??
    (churchtools as unknown as { default: { ChurchToolsClient: typeof ChurchToolsClientType } }).default.ChurchToolsClient;

const MIN_RETRY_MS = 60_000;

/** No `baseUrl` was given and there is no browser to derive one from. */
export class MissingBaseUrlError extends Error {
    constructor() {
        super('No ChurchTools base URL: pass baseUrl outside a browser');
        this.name = 'MissingBaseUrlError';
    }
}

/**
 * The ChurchTools base URL (browser only): `window.settings.base_url` inside ChurchTools, the page origin otherwise (then the dev
 * proxy forwards `/api`). No instance URL is ever part of the bundle.
 */
export function instanceBaseUrl(): string {
    if (typeof window === 'undefined') throw new MissingBaseUrlError();
    const settings = (window as { settings?: { base_url?: string } }).settings;
    return settings?.base_url || window.location.origin;
}

function header(headers: unknown, name: string): string | undefined {
    if (!headers || typeof headers !== 'object') return undefined;
    const withGet = headers as { get?: (n: string) => unknown };
    if (typeof withGet.get === 'function') {
        const v = withGet.get(name);
        if (typeof v === 'string') return v;
    }
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === name && typeof value === 'string') return value;
    }
    return undefined;
}

/**
 * How long to wait after a `429`. `Retry-After` may be seconds or an HTTP date, and ChurchTools doesn't necessarily
 * send it. Never below 60 s, the minimum ChurchTools advises (spec ct-extension-info.md, section 7).
 */
export function retryAfterMs(response: { headers?: unknown }, now: number = Date.now()): number {
    const raw = header(response.headers, 'retry-after')?.trim();
    if (!raw) return MIN_RETRY_MS;
    let ms: number;
    if (/^\d+$/.test(raw)) ms = Number(raw) * 1000;
    else {
        const at = Date.parse(raw);
        ms = Number.isNaN(at) ? 0 : at - now;
    }
    return Math.max(MIN_RETRY_MS, ms);
}

/** Options of `createClient`; see there. */
export interface ClientOptions {
    baseUrl?: string;
    loginToken?: string;
    timeoutMs?: number;
}

/** The client's axios instance: `ax` is `private` in its typings but public at runtime (ct-radius uses it the same way). */
interface AxLike {
    defaults: { headers: { common: Record<string, unknown> }; timeout?: number };
    interceptors: { response: { use(onFulfilled?: undefined, onRejected?: (error: unknown) => unknown): number } };
}

type HeaderBag = Record<string, unknown> & { delete?: (name: string) => unknown };

/** Headers that carry the caller's credentials or session; none of them belongs in an error. */
const SESSION_HEADERS = ['Authorization', 'CSRF-Token', 'Cookie'];
const SESSION_HEADER_KEYS = SESSION_HEADERS.map((name) => name.toLowerCase());

function stripSessionHeaders(headers: unknown): void {
    if (!headers || typeof headers !== 'object') return;
    const bag = headers as HeaderBag;
    if (typeof bag.delete === 'function') for (const name of SESSION_HEADERS) bag.delete(name);
    for (const key of Object.keys(bag)) {
        if (SESSION_HEADER_KEYS.includes(key.toLowerCase())) delete bag[key];
    }
    // axios keeps per-method and common defaults in nested objects
    for (const nested of ['common', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
        const inner = bag[nested];
        if (inner && typeof inner === 'object') stripSessionHeaders(inner);
    }
}

/** Removes `key` from `holder`; falls back to `undefined` if it can't be deleted. */
function drop(holder: object | undefined, key: string): void {
    if (!holder || typeof holder !== 'object' || !(key in holder)) return;
    const bag = holder as Record<string, unknown>;
    try {
        delete bag[key];
    } catch {
        /* fall through */
    }
    if (key in bag) {
        try {
            Object.defineProperty(bag, key, { value: undefined, configurable: true, writable: true });
        } catch {
            /* nothing more to do */
        }
    }
}

/** A request's config without the body and the session headers (the config is the error's own copy). */
function scrubConfig(config: unknown): void {
    if (!config || typeof config !== 'object') return;
    drop(config, 'data'); // the request body: passwords, settings
    stripSessionHeaders((config as { headers?: unknown }).headers);
}

interface ErrorLike {
    config?: unknown;
    request?: unknown;
    response?: { config?: unknown; request?: unknown };
    cause?: unknown;
    event?: unknown;
}

/**
 * Removes from a rejected request's error what the request sent: the body and the session headers of its config,
 * the request objects (with the Node http adapter the live `ClientRequest`, which holds every header in several places,
 * socket and agent included), `cause` (client >= 1.7.4 wraps a timeout and keeps the original error, with its config and
 * request, as `cause`) and `event` (a failed XMLHttpRequest's). The status, the answer and the message stay.
 */
function scrubError(error: unknown, seen = new Set<unknown>()): void {
    if (!error || typeof error !== 'object' || seen.has(error)) return;
    seen.add(error);
    const e = error as ErrorLike;
    scrubConfig(e.config);
    scrubConfig(e.response?.config);
    drop(e, 'request');
    drop(e.response, 'request');
    scrubError(e.cause, seen); // in case someone else holds on to it
    drop(e, 'cause');
    drop(e, 'event');
}

/**
 * The one ChurchTools client of the app (browser or Node). Paths passed to it start with `/` and omit `/api` (the client builds
 * `${baseUrl}/api${path}` and strips a trailing slash from the base URL).
 *
 * CSRF: `setLoadCSRFForAPI()` (client >= 1.7.1) makes every REST write fetch `GET /csrftoken` once and send it as
 * `CSRF-Token`. ChurchTools doesn't require it for REST writes yet, but may; sending it is harmless, so it is on.
 *
 * Options: `baseUrl` (browser default: `instanceBaseUrl()`; required outside a browser, else `MissingBaseUrlError`),
 * `loginToken` (sent as `Authorization: Login <token>`, as ct-radius does, without the client's own 401 re-login),
 * `timeoutMs` (per-request timeout). A rejected request never carries what it sent, with or without a login token:
 * an interceptor removes the request body and the `Authorization`, `CSRF-Token` and `Cookie` headers from the error's
 * config, and drops the error's request objects, its `cause` and its `event` before rethrowing (see `scrubError`).
 * The status and the answer stay, so `mapCtError` maps it as before. Note: the client's own debug error logger and
 * `notifyUnauthenticated` callbacks run before this scrub; both are off by default.
 */
export function createClient(options: ClientOptions = {}): ChurchToolsClient {
    const client = new ChurchToolsClient();
    const ax = (client as unknown as { ax: AxLike }).ax;
    client.setBaseUrl(options.baseUrl ?? instanceBaseUrl());
    client.setLoadCSRFForAPI();
    // `X-OnlyAuthenticated: 1`: an expired session answers 401 instead of serving anonymous (empty) data.
    client.setNeedsAuthentication(true);
    if (options.loginToken !== undefined) {
        ax.defaults.headers.common['Authorization'] = 'Login ' + options.loginToken;
    }
    ax.interceptors.response.use(undefined, (error: unknown) => {
        scrubError(error);
        return Promise.reject(error);
    });
    if (options.timeoutMs !== undefined) {
        client.setRequestTimeout(options.timeoutMs); // the client's abort signal (what its requests actually use)
        ax.defaults.timeout = options.timeoutMs; // axios' own timeout, same value
    }
    return client;
}
