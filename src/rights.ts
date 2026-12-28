import type { CtApi } from './api.js';
import { CtForbiddenError } from './errors.js';
import type { PermissionChange } from './types.js';

/** ChurchTools caches rights for a few seconds: a call that needs a fresh grant may still answer 403. */
const RIGHTS_WAITS = [1000, 2000, 4000];
const isForbidden = (error: unknown): boolean => error instanceof CtForbiddenError;

/**
 * Runs `call`; while it fails with a retryable error (default: `CtForbiddenError` only), waits the next of `waits`
 * and tries again. After the last wait the error is rethrown. Every other error passes at once.
 */
export async function withRightsRetry<T>(call: () => Promise<T>, waits: readonly number[] = RIGHTS_WAITS, retryOn: (error: unknown) => boolean = isForbidden): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await call();
        } catch (error) {
            const wait = waits[attempt];
            if (wait === undefined || !retryOn(error)) throw error;
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
    }
}

/** ChurchTools' limit for one `applyPermissions` call. */
export const MAX_PERMISSION_CHANGES = 100;

/** Splits a list into parts of at most `size` entries, in order. */
export function chunked<T>(list: readonly T[], size = MAX_PERMISSION_CHANGES): T[][] {
    if (!Number.isSafeInteger(size) || size < 1) throw new Error(`Not a chunk size: ${String(size)}`);
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

/**
 * Merges grants: one entry per domain and right, with the union of the data IDs, in the order they first appear. Only
 * for `save`, which adds to what is assigned; anything else throws, since merging a `replace` or `delete` would
 * change what it does. A right granted once without data IDs (a flag) and once with them keeps the IDs.
 */
export function mergeGrants(changes: readonly PermissionChange[]): PermissionChange[] {
    const merged = new Map<string, PermissionChange>();
    for (const c of changes) {
        if (c.operation !== 'save') throw new Error(`Only save changes can be merged, not ${c.operation}`);
        const key = `${c.domainType}:${c.domainId}:${c.authId}`;
        const before = merged.get(key)?.dataId;
        const dataId = c.dataId === undefined ? before : [...new Set([...(before ?? []), ...c.dataId])];
        merged.set(key, { domainType: c.domainType, domainId: c.domainId, operation: 'save', authId: c.authId, ...(dataId === undefined ? {} : { dataId }) });
    }
    return [...merged.values()];
}

/** Applies any number of changes, in calls of at most `MAX_PERMISSION_CHANGES`, each with `withRightsRetry`. */
export async function applyAllPermissions(ct: Pick<CtApi, 'applyPermissions'>, changes: readonly PermissionChange[]): Promise<void> {
    for (const part of chunked(changes)) await withRightsRetry(() => ct.applyPermissions(part));
}

/** The ID to revoke was no longer selected when read right before: someone changed it meanwhile; nothing was sent. */
export class AlreadyChangedError extends Error {
    readonly id: number;
    constructor(id: number) {
        super(`The right was already changed in ChurchTools: ID ${id} is no longer selected; check again`);
        this.name = 'AlreadyChangedError';
        this.id = id;
    }
}

/** The revoke was sent, but the selection couldn't be read back afterwards (unknown whether more vanished). */
export class RevokeUnverifiedError extends Error {
    constructor(cause: unknown) {
        super('The right was revoked, but the remaining selection couldn’t be read back; check again', { cause });
        this.name = 'RevokeUnverifiedError';
    }
}

/**
 * ChurchTools removed more than the one ID: `ids` vanished with it. `restored`: they were granted back at once;
 * otherwise granting them back failed (`cause`) and they must be granted again by hand.
 */
export class RevokedMoreError extends Error {
    readonly id: number;
    readonly ids: number[];
    readonly restored: boolean;
    constructor(id: number, ids: number[], restored: boolean, cause?: unknown) {
        super(
            restored
                ? `ChurchTools removed more than the revoked ID ${id}: IDs ${ids.join(', ')} vanished and were granted back`
                : `ChurchTools removed more than the revoked ID ${id}: IDs ${ids.join(', ')} vanished and could NOT be granted back; grant them again by hand`,
            cause === undefined ? undefined : { cause },
        );
        this.name = 'RevokedMoreError';
        this.id = id;
        this.ids = ids;
        this.restored = restored;
    }
}

/**
 * The safe way to take one selected ID away: one `delete` of exactly one ID, in a call of its own. Reads the domain's
 * selection right before (the ID gone: `AlreadyChangedError`, nothing sent) and after; any other ID that vanished
 * with it is granted back at once (`save`) and reported (`RevokedMoreError`, `restored` says whether that worked). A
 * selection that can't be read back afterwards is `RevokeUnverifiedError`.
 *
 * `retryDelete` wraps the `delete` call alone (e.g. `withRightsRetry`): retrying the whole function would read the
 * ID as gone after a `delete` that was applied but answered with an error, and skip the read-back.
 */
export async function safeRevoke(
    ct: Pick<CtApi, 'applyPermissions' | 'domainPermissions'>,
    domain: Pick<PermissionChange, 'domainType' | 'domainId'>,
    authId: number,
    id: number,
    retryDelete: (call: () => Promise<void>) => Promise<void> = (call) => call(),
): Promise<void> {
    const { domainType, domainId } = domain;
    const selection = async () => (await ct.domainPermissions(domainType, domainId)).find((x) => x.authId === authId)?.dataId ?? [];
    const before = await selection();
    if (!before.includes(id)) throw new AlreadyChangedError(id);
    await retryDelete(() => ct.applyPermissions([{ domainType, domainId, operation: 'delete', authId, dataId: [id] }]));
    let after: number[];
    try {
        after = await selection();
    } catch (error) {
        throw new RevokeUnverifiedError(error);
    }
    const vanished = before.filter((x) => x !== id && !after.includes(x));
    if (vanished.length === 0) return;
    // This may also re-grant an ID someone removed concurrently: intended, the rule is never to remove more than asked.
    try {
        await ct.applyPermissions([{ domainType, domainId, operation: 'save', authId, dataId: vanished }]);
    } catch (error) {
        throw new RevokedMoreError(id, vanished, false, error);
    }
    throw new RevokedMoreError(id, vanished, true);
}
