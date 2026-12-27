import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, CtHttpError } from './errors.js';
import { ensureGroup, groupRoleIds, GroupWithoutRolesError } from './groups.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fake(roles: number[] = [100, 101]) {
    const calls: string[] = [];
    return {
        calls,
        defaultRole: vi.fn(async (type: number) => (calls.push(`role of type ${type}`), 8)),
        createGroup: vi.fn(async (name: string, type: number) => (calls.push(`create ${name} (${type})`), 40)),
        addMember: vi.fn(async (group: number, person: number, role: number) => void calls.push(`add ${person} to ${group} as ${role}`)),
        groupRoles: vi.fn(async (groupId: number) => roles.map((id) => ({ id, groupId, name: `r${id}`, isDefault: false }))),
    };
}

describe('ensureGroup', () => {
    it('creates a group of the given type, names it before adding members, and adds each member once', async () => {
        const ct = fake();
        const result = await ensureGroup(ct, { kind: 'new', name: '  Team A ' }, { groupTypeId: 3, members: [1, 2, 1], onCreated: (id) => ct.calls.push(`created ${id}`) });
        expect(ct.calls).toEqual(['role of type 3', 'create Team A (3)', 'created 40', 'add 1 to 40 as 8', 'add 2 to 40 as 8']);
        expect(result).toEqual({ groupId: 40, created: true, roleIds: [100, 101] });
    });
    it('uses an existing group as it is', async () => {
        const ct = fake();
        const onCreated = vi.fn();
        expect(await ensureGroup(ct, { kind: 'existing', groupId: 12 }, { groupTypeId: 3, members: [1], onCreated })).toEqual({ groupId: 12, created: false, roleIds: [100, 101] });
        expect(ct.calls).toEqual([]);
        expect(onCreated).not.toHaveBeenCalled();
    });
    it('refuses an empty name before any request', async () => {
        const ct = fake();
        await expect(ensureGroup(ct, { kind: 'new', name: '  ' }, { groupTypeId: 3 })).rejects.toThrow('name');
        expect(ct.calls).toEqual([]);
    });
    it('waits for a new group whose roles can’t be read yet (403)', async () => {
        const ct = fake();
        ct.groupRoles.mockRejectedValueOnce(new CtForbiddenError()).mockRejectedValueOnce(new CtForbiddenError());
        const result = ensureGroup(ct, { kind: 'new', name: 'A' }, { groupTypeId: 3 });
        await vi.advanceTimersByTimeAsync(3000);
        expect((await result).roleIds).toEqual([100, 101]);
        expect(ct.createGroup).toHaveBeenCalledTimes(1);
    });
    it('a group without roles is an error of its own; a missing one passes the 404 on', async () => {
        await expect(ensureGroup(fake([]), { kind: 'existing', groupId: 12 }, { groupTypeId: 3 })).rejects.toBeInstanceOf(GroupWithoutRolesError);
        const ct = fake();
        ct.groupRoles.mockRejectedValue(new CtHttpError(404));
        await expect(ensureGroup(ct, { kind: 'existing', groupId: 12 }, { groupTypeId: 3 })).rejects.toMatchObject({ status: 404 });
    });
});

describe('groupRoleIds', () => {
    it('lists the roles; none for a group that is gone; anything else is passed on', async () => {
        const ct = fake();
        expect(await groupRoleIds(ct, 12)).toEqual([100, 101]);
        ct.groupRoles.mockRejectedValueOnce(new CtHttpError(404));
        expect(await groupRoleIds(ct, 12)).toEqual([]);
        for (const error of [new CtHttpError(500), new CtForbiddenError()]) {
            ct.groupRoles.mockRejectedValueOnce(error);
            await expect(groupRoleIds(ct, 12)).rejects.toBe(error);
        }
    });
});
