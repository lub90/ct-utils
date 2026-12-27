import type { KvBackend } from './kv.js';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: string[] };

/** What a one-value category holds. */
export type ValueRead<T, L = never> =
    | { state: 'missing' }
    /** A valid value from before there was a `schema` field (only with `parseLegacy`). */
    | { state: 'legacy'; value: L; valueId: number }
    | { state: 'invalid'; issues: string[]; valueId: number }
    /** Written by a newer version: it must not be overwritten. */
    | { state: 'newer'; schema: number }
    | { state: 'duplicates'; valueIds: number[] }
    | { state: 'ok'; value: T; valueId: number };

export interface RevisionedValueOptions<T, L> {
    schemaVersion: number;
    /** Checks a stored or new value (with any validation library). */
    parse: (raw: unknown) => ParseResult<T>;
    /** Checks a value without a `schema` field; without this it is `parse`d like any other. */
    parseLegacy?: (raw: unknown) => ParseResult<L>;
}

/** The stored revision is not the expected one (or the category changed under the caller). Nothing was written. */
export class RevisionConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RevisionConflictError';
    }
}

/** The value to save doesn't pass its own check. Nothing was written. */
export class InvalidNewValueError extends Error {
    readonly issues: string[];
    constructor(category: string, issues: string[]) {
        super(`${category}: ${issues.join('; ')}`);
        this.name = 'InvalidNewValueError';
        this.issues = issues;
    }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * One JSON object as the only value of a category, with a `schema` and a `revision` that every save raises by one.
 * The check before a save finds changes made since the value was read. It is no lock: ChurchTools has no conditional
 * write, so two saves at the very same moment can still overwrite each other.
 */
export class RevisionedValue<T extends { schema: number; revision: number }, L = never> {
    private readonly kv: KvBackend;
    private readonly category: string;
    private readonly options: RevisionedValueOptions<T, L>;

    constructor(kv: KvBackend, category: string, options: RevisionedValueOptions<T, L>) {
        this.kv = kv;
        this.category = category;
        this.options = options;
    }

    async read(): Promise<ValueRead<T, L>> {
        const values = await this.kv.values(this.category);
        const [first] = values;
        if (!first) return { state: 'missing' };
        if (values.length > 1) return { state: 'duplicates', valueIds: values.map((v) => v.id) };
        const valueId = first.id;
        const invalid = (issues: string[]): ValueRead<T, L> => ({ state: 'invalid', issues, valueId });
        let raw: unknown;
        try {
            raw = JSON.parse(first.value);
        } catch {
            return invalid(['(value): not valid JSON']);
        }
        if (!isObject(raw)) return invalid(['(value): not an object']);
        const { schemaVersion, parse, parseLegacy } = this.options;
        if (typeof raw.schema === 'number' && raw.schema > schemaVersion) return { state: 'newer', schema: raw.schema };
        if (raw.schema === undefined && parseLegacy) {
            const old = parseLegacy(raw);
            return old.ok ? { state: 'legacy', value: old.value, valueId } : invalid(old.issues);
        }
        const parsed = parse(raw);
        return parsed.ok ? { state: 'ok', value: parsed.value, valueId } : invalid(parsed.issues);
    }

    /**
     * `expectedRevision === null`: create if missing, or overwrite a `legacy` or `invalid` value in place (same value
     * ID, revision 1). Otherwise the stored value must be `ok` at that revision; the new one is one higher. Anything
     * else is a `RevisionConflictError`. `duplicates` and `newer` always throw. Nothing is written when it throws.
     */
    async save(value: Omit<T, 'schema' | 'revision'>, expectedRevision: number | null): Promise<T> {
        const current = await this.read();
        if (current.state === 'duplicates' || current.state === 'newer') {
            throw new Error(`${this.category} cannot be saved: stored state is ${current.state}`);
        }
        let revision = 1;
        let valueId: number | null = null;
        if (expectedRevision === null) {
            if (current.state === 'ok') throw new RevisionConflictError(`${this.category} exists already`);
            if (current.state !== 'missing') valueId = current.valueId;
        } else {
            if (current.state !== 'ok' || current.value.revision !== expectedRevision) {
                throw new RevisionConflictError(`${this.category} is not at revision ${expectedRevision}`);
            }
            valueId = current.valueId;
            revision = expectedRevision + 1;
        }
        const next = this.options.parse({ ...value, schema: this.options.schemaVersion, revision });
        if (!next.ok) throw new InvalidNewValueError(this.category, next.issues);
        const json = JSON.stringify(next.value);
        if (valueId === null) await this.kv.create(this.category, json);
        else await this.kv.update(this.category, valueId, json);
        return next.value;
    }
}
