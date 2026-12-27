import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, CtHttpError } from './errors.js';
import { AlreadyChangedError, applyAllPermissions, chunked, mergeGrants, RevokedMoreError, RevokeUnverifiedError, safeRevoke, withRightsRetry } from './rights.js';
import type { DomainRight, PermissionChange } from './types.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('withRightsRetry', () => {
    it('retries a 403 right after granting, waiting 1, 2 and 4 seconds', async () => {
        const call = vi.fn().mockRejectedValueOnce(new CtForbiddenError()).mockRejectedValueOnce(new CtForbiddenError()).mockResolvedValue('ok');
        const result = withRightsRetry(call);
        await vi.advanceTimersByTimeAsync(0);
        expect(call).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(999);
        expect(call).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(call).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1999);
        expect(call).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        await expect(result).resolves.toBe('ok');
        expect(call).toHaveBeenCalledTimes(3);
    });

    it('rethrows the last 403 when every wait is used up', async () => {
        const call = vi.fn().mockRejectedValue(new CtForbiddenError('nope', 'view group'));
        const result = withRightsRetry(call);
        const settled = result.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
        expect(await settled).toMatchObject({ name: 'CtForbiddenError', missing: 'view group' });
        expect(call).toHaveBeenCalledTimes(4);
    });

    it("other errors aren't retried", async () => {
        const call = vi.fn().mockRejectedValue(new CtHttpError(500));
        await expect(withRightsRetry(call)).rejects.toMatchObject({ status: 500 });
        expect(call).toHaveBeenCalledTimes(1);
    });

    it('takes its own waits and its own retry condition', async () => {
        const call = vi.fn().mockRejectedValueOnce(new Error('later')).mockResolvedValue(7);
        const result = withRightsRetry(call, [10], (e) => e instanceof Error && e.message === 'later');
        await vi.advanceTimersByTimeAsync(10);
        await expect(result).resolves.toBe(7);
        const none = vi.fn().mockRejectedValue(new CtForbiddenError());
        await expect(withRightsRetry(none, [])).rejects.toBeInstanceOf(CtForbiddenError);
        expect(none).toHaveBeenCalledTimes(1);
    });
});

describe('chunked', () => {
    it.each([[0, []], [2, [2]], [3, [3]], [4, [3, 1]], [6, [3, 3]]])('%i entries in parts of 3', (n, sizes) => {
        const list = Array.from({ length: n }, (_, i) => i);
        const parts = chunked(list, 3);
        expect(parts.map((p) => p.length)).toEqual(sizes);
        expect(parts.flat()).toEqual(list);
    });
    it.each([0, -1, 1.5, NaN])('refuses the size %s', (size) => {
        expect(() => chunked([1], size)).toThrow();
    });
});

const grant = (domainId: number, authId: number, dataId?: number[]): PermissionChange => ({ domainType: 'group_role', domainId, operation: 'save', authId, ...(dataId ? { dataId } : {}) });

describe('mergeGrants', () => {
    it('one entry per domain and right, with every ID once, in the order they appear', () => {
        expect(mergeGrants([grant(1, 10, [1]), grant(1, 11), grant(2, 10, [5]), grant(1, 10, [2, 1]), grant(1, 11)])).toEqual([grant(1, 10, [1, 2]), grant(1, 11), grant(2, 10, [5])]);
    });
    it('keeps the IDs of a right that is granted without IDs, too', () => {
        expect(mergeGrants([grant(1, 10), grant(1, 10, [1])])).toEqual([grant(1, 10, [1])]);
        expect(mergeGrants([grant(1, 10, [1]), grant(1, 10)])).toEqual([grant(1, 10, [1])]);
    });
    it('keeps a person and a group role with the same ID apart', () => {
        const person: PermissionChange = { ...grant(1, 10, [2]), domainType: 'person' };
        expect(mergeGrants([grant(1, 10, [1]), person])).toEqual([grant(1, 10, [1]), person]);
    });
    it.each(['replace', 'delete'] as const)('refuses %s and leaves the input alone', (operation) => {
        const input = [grant(1, 10, [1]), { ...grant(1, 10, [2]), operation }];
        const before = structuredClone(input);
        expect(() => mergeGrants(input)).toThrow(operation);
        expect(input).toEqual(before);
    });
});

describe('applyAllPermissions', () => {
    it('sends at most 100 changes per call, in order; a 403 repeats only that call', async () => {
        const changes = Array.from({ length: 201 }, (_, i) => grant(i + 1, 10));
        const sent: number[][] = [];
        let refuse = true;
        const applyPermissions = async (part: PermissionChange[]) => {
            if (sent.length === 1 && refuse) {
                refuse = false;
                throw new CtForbiddenError();
            }
            sent.push(part.map((c) => c.domainId));
        };
        const done = applyAllPermissions({ applyPermissions }, changes);
        await vi.runAllTimersAsync();
        await done;
        expect(sent.map((p) => p.length)).toEqual([100, 100, 1]);
        expect(sent.flat()).toEqual(changes.map((c) => c.domainId));
    });
    it('sends nothing for no changes', async () => {
        const applyPermissions = vi.fn();
        await applyAllPermissions({ applyPermissions }, []);
        expect(applyPermissions).not.toHaveBeenCalled();
    });
});

describe('safeRevoke', () => {
    /** One role with a selection of right 10; `remove` says what a delete of an ID takes away. */
    function role(selection: number[], remove: (id: number) => number[] = (id) => [id]) {
        let held = [...selection];
        const sent: PermissionChange[] = [];
        const ct = {
            domainPermissions: vi.fn(async (): Promise<DomainRight[]> => [{ authId: 9, dataId: [77] }, { authId: 10, dataId: [...held] }]),
            applyPermissions: vi.fn(async ([c]: PermissionChange[]) => {
                sent.push(c!);
                held = c!.operation === 'delete' ? held.filter((id) => !remove(c!.dataId![0]!).includes(id)) : [...held, ...c!.dataId!];
            }),
        };
        return { ct, sent, held: () => held };
    }
    const DOMAIN = { domainType: 'group_role', domainId: 5 } as const;
    const change = (operation: 'delete' | 'save', dataId: number[]): PermissionChange => ({ ...DOMAIN, operation, authId: 10, dataId });

    it('deletes exactly the one ID', async () => {
        const { ct, sent, held } = role([1, 2, 3]);
        await safeRevoke(ct, DOMAIN, 10, 2);
        expect(sent).toEqual([change('delete', [2])]);
        expect(held()).toEqual([1, 3]);
    });
    it('an ID that is gone already: AlreadyChangedError, nothing sent', async () => {
        const { ct, sent } = role([1, 3]);
        await expect(safeRevoke(ct, DOMAIN, 10, 2)).rejects.toMatchObject({ name: 'AlreadyChangedError', id: 2 });
        // An ID selected for another right doesn't count.
        await expect(safeRevoke(ct, DOMAIN, 10, 77)).rejects.toBeInstanceOf(AlreadyChangedError);
        expect(sent).toEqual([]);
    });
    it('grants back what vanished with it, and says so', async () => {
        const { ct, sent, held } = role([1, 2, 3], () => [1, 2, 3]);
        const error = await safeRevoke(ct, DOMAIN, 10, 2).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RevokedMoreError);
        expect(error).toMatchObject({ id: 2, ids: [1, 3], restored: true });
        expect(sent).toEqual([change('delete', [2]), change('save', [1, 3])]);
        expect(held()).toEqual([1, 3]);
    });
    it('names the IDs it could not grant back', async () => {
        const { ct } = role([1, 2], () => [1, 2]);
        const apply = ct.applyPermissions.getMockImplementation()!;
        const refused = new CtHttpError(500);
        ct.applyPermissions.mockImplementation(async (c) => (c[0]!.operation === 'save' ? Promise.reject(refused) : apply(c)));
        await expect(safeRevoke(ct, DOMAIN, 10, 2)).rejects.toMatchObject({ name: 'RevokedMoreError', ids: [1], restored: false, cause: refused });
    });
    it('a selection that can’t be read back is RevokeUnverifiedError', async () => {
        const { ct } = role([1, 2]);
        const read = ct.domainPermissions.getMockImplementation()!;
        const refused = new CtHttpError(500);
        ct.domainPermissions.mockImplementationOnce(read).mockRejectedValueOnce(refused);
        const error = await safeRevoke(ct, DOMAIN, 10, 2).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RevokeUnverifiedError);
        expect(error).toMatchObject({ cause: refused });
    });
    it('retries only the delete: one that was applied but answered 403 is still read back', async () => {
        const { ct, held } = role([1, 2, 3], () => [1, 2, 3]);
        const apply = ct.applyPermissions.getMockImplementation()!;
        ct.applyPermissions.mockImplementationOnce(async (c) => {
            await apply(c);
            throw new CtForbiddenError();
        });
        const result = safeRevoke(ct, DOMAIN, 10, 2, (call) => withRightsRetry(call)).catch((e: unknown) => e);
        await vi.runAllTimersAsync();
        expect(await result).toMatchObject({ name: 'RevokedMoreError', ids: [1, 3], restored: true });
        expect(held()).toEqual([1, 3]);
    });
    it('passes on a delete ChurchTools refuses', async () => {
        const { ct } = role([1, 2]);
        ct.applyPermissions.mockRejectedValue(new CtForbiddenError());
        await expect(safeRevoke(ct, DOMAIN, 10, 2)).rejects.toBeInstanceOf(CtForbiddenError);
    });
});
