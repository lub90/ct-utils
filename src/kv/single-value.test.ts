import { describe, expect, it } from 'vitest';
import { MemoryKv } from './memory-kv.js';
import { InvalidNewValueError, RevisionConflictError, RevisionedValue, type ParseResult } from './single-value.js';

interface Value {
    schema: number;
    revision: number;
    color: string;
}
const parse = (raw: unknown): ParseResult<Value> => {
    const v = raw as Value;
    return v.schema === 2 && Number.isInteger(v.revision) && typeof v.color === 'string' && v.color !== ''
        ? { ok: true, value: { schema: v.schema, revision: v.revision, color: v.color } }
        : { ok: false, issues: ['color: bad'] };
};
const parseLegacy = (raw: unknown): ParseResult<{ colour: string }> => {
    const v = raw as { colour?: unknown };
    return typeof v.colour === 'string' ? { ok: true, value: { colour: v.colour } } : { ok: false, issues: ['colour: bad'] };
};
const seeded = (...values: unknown[]) => new MemoryKv({ one: values.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))), other: ['{"x":1}'] });
const plain = (kv: MemoryKv) => new RevisionedValue<Value>(kv, 'one', { schemaVersion: 2, parse });
const withLegacy = (kv: MemoryKv) => new RevisionedValue<Value, { colour: string }>(kv, 'one', { schemaVersion: 2, parse, parseLegacy });
const OK: Value = { schema: 2, revision: 4, color: 'red' };

describe('RevisionedValue.read', () => {
    it.each([
        ['nothing', [], { state: 'missing' }],
        ['a valid value', [OK], { state: 'ok', value: OK }],
        ['a newer schema', [{ schema: 3, revision: 1 }], { state: 'newer', schema: 3 }],
        ['broken JSON', ['nope'], { state: 'invalid', issues: ['(value): not valid JSON'] }],
        ['a list', [[1]], { state: 'invalid', issues: ['(value): not an object'] }],
        ['null', ['null'], { state: 'invalid', issues: ['(value): not an object'] }],
        ['a value that fails the check', [{ ...OK, color: '' }], { state: 'invalid', issues: ['color: bad'] }],
        ['a value without a schema', [{ colour: 'red' }], { state: 'invalid', issues: ['color: bad'] }],
    ])('%s', async (_, values, expected) => {
        expect(await plain(seeded(...values)).read()).toMatchObject(expected);
    });
    it('two values: duplicates with both IDs, whatever they hold', async () => {
        const kv = seeded(OK, 'nope');
        expect(await plain(kv).read()).toEqual({ state: 'duplicates', valueIds: (await kv.values('one')).map((v) => v.id) });
    });
    it('with parseLegacy: a value without a schema is legacy, or invalid with the legacy issues', async () => {
        expect(await withLegacy(seeded({ colour: 'red' })).read()).toMatchObject({ state: 'legacy', value: { colour: 'red' } });
        expect(await withLegacy(seeded({})).read()).toMatchObject({ state: 'invalid', issues: ['colour: bad'] });
        expect(await withLegacy(seeded(OK)).read()).toMatchObject({ state: 'ok' });
    });
});

describe('RevisionedValue.save', () => {
    it('creates at revision 1 and then counts up, always the same single value', async () => {
        const kv = seeded();
        const store = plain(kv);
        expect(await store.save({ color: 'red' }, null)).toEqual({ schema: 2, revision: 1, color: 'red' });
        const [first] = await kv.values('one');
        expect(await store.save({ color: 'blue' }, 1)).toEqual({ schema: 2, revision: 2, color: 'blue' });
        const after = await kv.values('one');
        expect(after).toHaveLength(1);
        expect(after[0]!.id).toBe(first!.id);
        expect(JSON.parse(after[0]!.value)).toEqual({ schema: 2, revision: 2, color: 'blue' });
        expect((await kv.values('other')).map((v) => v.value)).toEqual(['{"x":1}']);
    });
    it.each([['invalid', 'nope'], ['legacy', { colour: 'red' }]])('overwrites a value that is %s in place with revision null', async (_, value) => {
        const kv = seeded(value);
        const [first] = await kv.values('one');
        expect((await withLegacy(kv).save({ color: 'red' }, null)).revision).toBe(1);
        expect((await kv.values('one')).map((v) => v.id)).toEqual([first!.id]);
    });
    it.each([
        ['an existing value, created again', [OK], null],
        ['a lower revision', [OK], 3],
        ['a higher revision', [OK], 5],
        ['a value that is gone', [], 4],
        ['a value that became invalid', ['nope'], 4],
    ])('%s: RevisionConflictError, nothing written', async (_, values, revision) => {
        const kv = seeded(...values);
        await expect(plain(kv).save({ color: 'red' }, revision)).rejects.toBeInstanceOf(RevisionConflictError);
        expect(kv.writes).toHaveLength(0);
    });
    it('a legacy value has no revision to count up: RevisionConflictError, nothing written', async () => {
        const kv = seeded({ colour: 'red' });
        await expect(withLegacy(kv).save({ color: 'red' }, 4)).rejects.toBeInstanceOf(RevisionConflictError);
        expect(kv.writes).toHaveLength(0);
    });
    it.each([['duplicates', [OK, OK]], ['newer', [{ schema: 3, revision: 4 }]]])('never touches %s', async (state, values) => {
        const kv = seeded(...values);
        for (const revision of [null, 4]) await expect(plain(kv).save({ color: 'red' }, revision)).rejects.toThrow(state);
        expect(kv.writes).toHaveLength(0);
    });
    it('refuses a new value that fails its own check', async () => {
        const kv = seeded(OK);
        const error = await plain(kv).save({ color: '' }, 4).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(InvalidNewValueError);
        expect(error).toMatchObject({ issues: ['color: bad'] });
        expect(kv.writes).toHaveLength(0);
    });
    it('a caller can’t set schema or revision itself', async () => {
        const saved = await plain(seeded(OK)).save({ color: 'red', schema: 9, revision: 99 } as Omit<Value, 'schema' | 'revision'>, 4);
        expect(saved).toEqual({ schema: 2, revision: 5, color: 'red' });
    });
});
