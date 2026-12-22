import { INestApplicationContext } from '@nestjs/common';
import {
    isSameSeedPack,
    SeedAnswers,
    SeedAnswerValue,
    SeedPackReference,
} from '@vendure/common/lib/create-record';
import {
    SEED_PARTS,
    SeededPackSentinel,
    SeedPackPart,
    SeedSentinels,
} from '@vendure/common/lib/seed-sentinel';
import { isRecord } from '@vendure/common/lib/shared-utils';
import { createRequire } from 'node:module';
import path from 'node:path';

import { RequestContext } from '../../api/common/request-context';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { SeedSentinelService } from '../../service/helpers/seed-sentinel/seed-sentinel.service';

import { countSeedRows, findNotEmptyReason } from './empty-database';
import { createSuperAdminContext } from './preset-context';
import {
    seedAfterCommitFailedError,
    seedAlreadySeededError,
    seedAnswerInvalidError,
    seedPackInvalidError,
    seedPartUnfinishedError,
    seedShopNotEmptyError,
} from './seed-errors';

/**
 * @description
 * An answer that a {@link SeedPack} accepts.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export interface SeedAnswerDefinition {
    type: 'string' | 'number' | 'boolean' | 'string-list';
    description: string;
    /** An answer that is required, or has a `default`, always has a value in {@link SeedPackInput}. */
    required?: boolean;
    default?: SeedAnswerValue;
    /** The values a `string`, or each item of a `string-list`, may have. */
    choices?: readonly string[];
}

/**
 * @description
 * What a {@link SeedPack} works with.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export interface SeedPackInput<TAnswers extends object = SeedAnswers> {
    /** The part the pack fills. */
    part: SeedPackPart;
    /** The checked answers, with the defaults of the pack filled in. */
    answers: TAnswers;
    /**
     * The sentinels of the parts seeded before this one, with their regions, names and answers. A
     * pack of sample data can use them to fit the shop it is loaded into.
     */
    earlier: Pick<SeedSentinels, 'regions' | 'structure'>;
}

/**
 * @description
 * Code that seeds one part of a new shop: its structure, or its sample data. A package exports its
 * packs as the array `seedPacks`.
 *
 * `seed` writes the data. It runs in the transaction that also writes the sentinel of the part, so
 * a failure leaves neither, and the part is seeded again on the next run.
 *
 * `afterCommit` is for work that needs the committed data or cannot be rolled back, such as
 * importing images or building the search index. It runs after the commit. When it fails, the next
 * run calls it again, and does not call `seed`. **It must be safe to repeat**: check what is there
 * before adding something. It can run in another process than `seed`, so it gets nothing that `seed`
 * returned, and finds the seeded data in the database.
 *
 * Everything `seed` does must go through the `ctx` it is given. A RequestContext it creates, with
 * `RequestContextService.create()`, takes that `ctx` as its `ctx` option, and a read uses
 * `connection.getRepository(ctx, Entity)`. A context or a repository outside the transaction reads
 * through another connection. That connection does not see the pack's own writes on PostgreSQL,
 * MySQL and MariaDB, for example a Market the pack created, although it does on SQLite, which has
 * one connection.
 *
 * The `ctx` acts as the SuperAdmin. In a database with one Store it has that Store. With several
 * Stores it is global and has no Store.
 *
 * A pack of the `structure` part must not create products, orders or customers. Those are sample
 * data, and sample data is only added to a shop without them.
 *
 * @example
 * ```ts
 * import { SeedPack, StockLocationService } from '\@vendure/core';
 *
 * const warehouses: SeedPack<{ locations: string[] }> = {
 *     name: 'warehouses',
 *     answers: {
 *         locations: { type: 'string-list', description: 'The names of the warehouses', required: true },
 *     },
 *     async seed(ctx, app, { answers }) {
 *         for (const name of answers.locations) {
 *             await app.get(StockLocationService).create(ctx, { name });
 *         }
 *     },
 * };
 *
 * export const seedPacks = [warehouses];
 * ```
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export interface SeedPack<TAnswers extends object = SeedAnswers, TResult = unknown> {
    name: string;
    /** The answers the pack accepts. An answer that is not listed is refused. */
    answers?: Record<string, SeedAnswerDefinition>;
    /**
     * Checks the answers further, after `answers` was checked. Returns the first problem, or
     * `undefined`. It must not touch the database.
     */
    validate?(answers: TAnswers): { answer: string; reason: string } | undefined;
    /** Writes the data. {@link seedPack} returns the result, for example a summary to print. */
    seed(
        ctx: RequestContext,
        app: INestApplicationContext,
        input: SeedPackInput<TAnswers>,
    ): Promise<TResult | void>;
    /** Does the work after the commit. It must be safe to repeat. */
    afterCommit?(
        ctx: RequestContext,
        app: INestApplicationContext,
        input: SeedPackInput<TAnswers>,
    ): Promise<void>;
}

/**
 * @description
 * What {@link seedPack} did.
 *
 * - `seeded`: the data was written, and the work after the commit is done.
 * - `finished`: an earlier run had written the data, and this one did the work after the commit.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export interface SeedPackResult<TResult = unknown> {
    status: 'seeded' | 'finished';
    /** What `seed` returned, with the status `seeded`. */
    result: TResult | undefined;
}

/**
 * @description
 * Checks that `value` is a {@link SeedPack}. Throws a {@link SeedError} with the code
 * `core.seed-pack-invalid` otherwise. `sourceName` names the source in the message, for example the
 * package.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export function validateSeedPack(value: unknown, sourceName: string): SeedPack {
    if (typeof value !== 'object' || value === null) {
        throw seedPackInvalidError(sourceName, 'exports a seed pack that is not an object');
    }
    const pack = value as Partial<SeedPack>;
    if (typeof pack.name !== 'string' || !pack.name) {
        throw seedPackInvalidError(sourceName, 'exports a seed pack without a name');
    }
    if (typeof pack.seed !== 'function') {
        throw seedPackInvalidError(
            sourceName,
            `exports the seed pack "${pack.name}" without a seed function`,
        );
    }
    if (pack.answers !== undefined) {
        const problem = findDefinitionProblem(pack.answers);
        if (problem) {
            throw seedPackInvalidError(sourceName, `exports the seed pack "${pack.name}" with ${problem}`);
        }
    }
    for (const optional of ['afterCommit', 'validate'] as const) {
        if (pack[optional] !== undefined && typeof pack[optional] !== 'function') {
            throw seedPackInvalidError(
                sourceName,
                `exports the seed pack "${pack.name}" with a ${optional} that is not a function`,
            );
        }
    }
    return pack as SeedPack;
}

/**
 * @description
 * Loads the seed pack that a {@link SeedPackReference} with a `package` source names, from the
 * package's `seedPacks` export. The package is resolved from `projectDir`.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export function loadSeedPack(reference: SeedPackReference, projectDir: string = process.cwd()): SeedPack {
    const { source, name } = reference;
    if (source.type !== 'package') {
        throw seedPackInvalidError(
            source.type,
            `provides the seed pack "${name}", which is not in a package`,
        );
    }
    let mod: any;
    try {
        mod = createRequire(path.join(projectDir, 'package.json'))(source.package);
    } catch (e: any) {
        throw seedPackInvalidError(
            source.package,
            `could not be loaded from ${projectDir}: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
    const packs: unknown = mod?.seedPacks ?? mod?.default?.seedPacks;
    if (!Array.isArray(packs)) {
        throw seedPackInvalidError(source.package, 'exports no seedPacks array');
    }
    const pack = packs.map(p => validateSeedPack(p, source.package)).find(p => p.name === name);
    if (!pack) {
        throw seedPackInvalidError(source.package, `has no seed pack "${name}"`);
    }
    return pack;
}

/**
 * @description
 * Checks the answers for a seed pack without touching a database, and returns them with the
 * defaults of the pack filled in. Throws a {@link SeedError} with the code
 * `core.seed-answer-invalid`.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export function validateSeedAnswers<TAnswers extends object = SeedAnswers>(
    pack: SeedPack<TAnswers>,
    answers: SeedAnswers,
): TAnswers {
    const definitions = pack.answers ?? {};
    for (const name of Object.keys(answers)) {
        if (!Object.keys(definitions).includes(name)) {
            const known = Object.keys(definitions).join(', ');
            throw seedAnswerInvalidError(
                pack.name,
                name,
                known ? `is not known; the answers are ${known}` : 'is not known; the pack takes no answers',
            );
        }
    }
    const checked: SeedAnswers = {};
    for (const [name, definition] of Object.entries(definitions)) {
        const value = answers[name] ?? definition.default;
        if (value === undefined) {
            if (definition.required) {
                throw seedAnswerInvalidError(pack.name, name, 'is required');
            }
            continue;
        }
        const problem = findAnswerProblem(value, definition);
        if (problem) {
            throw seedAnswerInvalidError(pack.name, name, problem);
        }
        checked[name] = value;
    }
    const rejected = pack.validate?.(checked as TAnswers);
    if (rejected) {
        throw seedAnswerInvalidError(pack.name, rejected.answer, rejected.reason);
    }
    return checked as TAnswers;
}

/**
 * @description
 * Seeds one part of a database with a {@link SeedPack}.
 *
 * The data and the sentinel of the part are written in one transaction. Then `afterCommit` runs,
 * and the sentinel gets the state `complete`. When the sentinel exists with the state `committed`,
 * `afterCommit` failed or was interrupted: only `afterCommit` runs, with the answers that the
 * sentinel holds.
 *
 * It refuses with a {@link SeedError}:
 *
 * - `core.seed-pack-invalid` when the pack is not the one the reference names;
 * - `core.seed-answer-invalid` when an answer is missing, unknown or invalid;
 * - `core.seed-already-seeded` when the part is complete, was seeded with another pack, or came
 *   with a restored database;
 * - `core.seed-part-unfinished` when the work after the commit of an earlier part is not done;
 * - `core.seed-shop-not-empty` when the database already holds data. Without the sentinel of an
 *   earlier part, that is any country, zone, tax category, tax rate, shipping method, product, order
 *   or customer, or more than one Store. With one, it is any product, order or customer, and for the
 *   `structure` part also more than one Store. Deleted ones count too.
 *
 * It throws `core.seed-after-commit-failed` when `afterCommit` failed.
 *
 * @docsCategory import-export
 * @docsPage Seed packs
 * @since 4.0.0
 */
export async function seedPack<TAnswers extends object = SeedAnswers, TResult = unknown>(
    app: INestApplicationContext,
    part: SeedPackPart,
    reference: SeedPackReference,
    pack: SeedPack<TAnswers, TResult>,
): Promise<SeedPackResult<TResult>> {
    if (pack.name !== reference.name) {
        throw seedPackInvalidError(
            describeSource(reference),
            `declares the seed pack "${pack.name}", but "${reference.name}" was asked for`,
        );
    }
    const sentinels = app.get(SeedSentinelService);
    const existing = await sentinels.get(await createSuperAdminContext(app), part);
    if (existing) {
        if (existing.state !== 'committed' || !isSameSeedPack(existing, reference)) {
            throw seedAlreadySeededError(part, existing.name);
        }
        await finish(app, part, existing, pack);
        return { status: 'finished', result: undefined };
    }

    const answers = validateSeedAnswers(pack, reference.answers);
    let result: TResult | undefined;
    const sentinel: SeededPackSentinel = {
        state: 'committed',
        name: reference.name,
        source: reference.source,
        answers: reference.answers,
        committedAt: '',
    };
    await app
        .get(TransactionalConnection)
        .withTransaction(await createSuperAdminContext(app), async txCtx => {
            const seeded = await sentinels.getAll(txCtx);
            await assertPartCanBeSeeded(app, txCtx, part, seeded);
            const input = { part, answers, earlier: earlierSentinels(part, seeded) };
            result = (await pack.seed(txCtx, app, input)) ?? undefined;
            sentinel.committedAt = new Date().toISOString();
            await sentinels.set(txCtx, part, sentinel);
        });
    await finish(app, part, sentinel, pack);
    return { status: 'seeded', result };
}

/** Runs `afterCommit`, and marks the part as complete. */
async function finish<TAnswers extends object, TResult>(
    app: INestApplicationContext,
    part: SeedPackPart,
    sentinel: SeededPackSentinel,
    pack: SeedPack<TAnswers, TResult>,
): Promise<void> {
    const sentinels = app.get(SeedSentinelService);
    // Created after the commit, so a repeated run gets the same kind of context as the first one,
    // also when the pack added Stores.
    const ctx = await createSuperAdminContext(app);
    if (pack.afterCommit) {
        const answers = validateSeedAnswers(pack, sentinel.answers);
        const earlier = earlierSentinels(part, await sentinels.getAll(ctx));
        try {
            await pack.afterCommit(ctx, app, { part, answers, earlier });
        } catch (e) {
            throw seedAfterCommitFailedError(part, pack.name, e);
        }
    }
    await sentinels.set(ctx, part, {
        ...sentinel,
        state: 'complete',
        completedAt: new Date().toISOString(),
    });
}

async function assertPartCanBeSeeded(
    app: INestApplicationContext,
    ctx: RequestContext,
    part: SeedPackPart,
    seeded: SeedSentinels,
): Promise<void> {
    const current = seeded[part];
    if (current) {
        // Another process seeded the part since it was read outside the transaction.
        throw seedAlreadySeededError(part, current.name);
    }
    const earlierParts = SEED_PARTS.slice(0, SEED_PARTS.indexOf(part));
    const unfinished = earlierParts.find(earlier => seeded[earlier]?.state === 'committed');
    if (unfinished) {
        throw seedPartUnfinishedError(part, unfinished);
    }
    const reason = findNotEmptyReason(
        await countSeedRows(app.get(TransactionalConnection), ctx),
        part,
        earlierParts.some(earlier => seeded[earlier]),
    );
    if (reason) {
        throw seedShopNotEmptyError(part, reason);
    }
}

function earlierSentinels(part: SeedPackPart, seeded: SeedSentinels): SeedPackInput['earlier'] {
    return part === 'structure'
        ? { regions: seeded.regions }
        : { regions: seeded.regions, structure: seeded.structure };
}

function describeSource({ source }: SeedPackReference): string {
    return source.type === 'package' ? source.package : '@vendure/cli';
}

const ANSWER_TYPES: ReadonlyArray<SeedAnswerDefinition['type']> = [
    'string',
    'number',
    'boolean',
    'string-list',
];

/** What is wrong with the `answers` of a pack, which can come from untyped code. */
function findDefinitionProblem(definitions: unknown): string | undefined {
    if (!isRecord(definitions)) {
        return 'answers that are not an object';
    }
    for (const [name, definition] of Object.entries(definitions)) {
        if (!isRecord(definition) || !ANSWER_TYPES.includes(definition.type as any)) {
            return `an answer "${name}" whose type is not one of ${ANSWER_TYPES.join(', ')}`;
        }
        if (definition.choices !== undefined && !Array.isArray(definition.choices)) {
            return `an answer "${name}" whose choices are not a list`;
        }
    }
    return undefined;
}

function findAnswerProblem(value: unknown, definition: SeedAnswerDefinition): string | undefined {
    const { type, choices } = definition;
    const hasType =
        type === 'string-list'
            ? Array.isArray(value) && value.every(item => typeof item === 'string')
            : typeof value === type;
    if (!hasType) {
        return type === 'string-list' ? 'must be a list of strings' : `must be a ${type}`;
    }
    const values: unknown[] = Array.isArray(value) ? value : [value];
    if (choices && !values.every(item => choices.includes(item as string))) {
        return `must be one of ${choices.join(', ')}`;
    }
    return undefined;
}
