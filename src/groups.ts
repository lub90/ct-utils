import type { CtApi } from './api.js';
import { CtHttpError } from './errors.js';
import { withRightsRetry } from './rights.js';

export type GroupChoice = { kind: 'new'; name: string } | { kind: 'existing'; groupId: number };

/** A group has no role, so no right can be granted to it. */
export class GroupWithoutRolesError extends Error {
    constructor(groupId: number) {
        super(`Group ${groupId} has no role to grant rights to`);
        this.name = 'GroupWithoutRolesError';
    }
}

/** The IDs of a group's roles; `[]` for a group that is gone (404). */
export async function groupRoleIds(ct: Pick<CtApi, 'groupRoles'>, groupId: number): Promise<number[]> {
    try {
        return (await ct.groupRoles(groupId)).map((r) => r.id);
    } catch (e) {
        if (e instanceof CtHttpError && e.status === 404) return [];
        throw e;
    }
}

export interface EnsureGroupOptions {
    /** The ChurchTools group type of a new group. */
    groupTypeId: number;
    /** The members of a new group; an existing one keeps its own. */
    members?: readonly number[];
    /** Gets a new group's ID right after it exists, before members are added, so a failed run can still name it. */
    onCreated?: (groupId: number) => void;
}

/**
 * Creates the group or checks the chosen one, and returns the roles that rights go to. A new group gets each of
 * `members` with the group type's default role: without a role even its members can't read it. An existing group is
 * used as it is (members, status and type unchanged). A group without roles is a `GroupWithoutRolesError`.
 */
export async function ensureGroup(
    ct: Pick<CtApi, 'defaultRole' | 'createGroup' | 'addMember' | 'groupRoles'>,
    choice: GroupChoice,
    options: EnsureGroupOptions,
): Promise<{ groupId: number; created: boolean; roleIds: number[] }> {
    let groupId: number;
    if (choice.kind === 'existing') {
        groupId = choice.groupId;
    } else {
        const name = choice.name.trim();
        if (name === '') throw new Error('A new group needs a name');
        const role = await ct.defaultRole(options.groupTypeId);
        groupId = await ct.createGroup(name, options.groupTypeId);
        options.onCreated?.(groupId);
        for (const personId of new Set(options.members ?? [])) await ct.addMember(groupId, personId, role);
    }
    // Rights are cached for a few seconds: a group just created may not be readable yet (403).
    const roleIds = (await withRightsRetry(() => ct.groupRoles(groupId))).map((r) => r.id);
    if (roleIds.length === 0) throw new GroupWithoutRolesError(groupId);
    return { groupId, created: choice.kind === 'new', roleIds };
}
