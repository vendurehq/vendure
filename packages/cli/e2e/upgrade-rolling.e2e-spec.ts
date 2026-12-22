/**
 * E2E tests of a rolling deployment with `vendure migrate upgrade run --rolling` and `finish`, on a
 * database that a real Vendure 3.8 release wrote (tools/e2e/v3-fixtures), of the database type of
 * `DB`. The built CLI runs in a process of its own, as a user runs it. TypeScript follows the
 * imports of the project's config, which the projects of the other upgrade specs turn off.
 */
import { startV3Server, V3_FIXTURE_BUILD_TIMEOUT_MS } from '@tools/e2e/v3-fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    createUpgradeProject,
    DB,
    MINOR,
    partsOf,
    RUN_TIMEOUT_MS,
    UPGRADE_PARTS,
    UpgradeProject,
} from './upgrade-project.js';

describe(`vendure migrate upgrade run during a rolling deployment (${DB})`, () => {
    describe('a rolling deployment', () => {
        let project: UpgradeProject;

        beforeAll(async () => {
            project = await createUpgradeProject('rolling', { resolveImports: true });
        }, V3_FIXTURE_BUILD_TIMEOUT_MS);

        afterAll(async () => {
            await project?.close();
        }, RUN_TIMEOUT_MS);

        it(
            'run --rolling keeps the v3 tables, and points at finish',
            () => {
                const ran = project.cliWithConsents(['migrate', 'upgrade', 'run', '--rolling']);

                expect(ran.exitCode, ran.envelope.error?.message).toBe(0);
                expect(ran.envelope.output.phase).toBe('finish-pending');
                expect(partsOf(ran.envelope.output.migrationsRan)).toEqual(
                    UPGRADE_PARTS.filter(part => part !== '4-deferred-schema'),
                );
                expect(ran.envelope.output.next.map((fix: { path: string[] }) => fix.path)).toEqual([
                    ['migrate', 'upgrade', 'verify'],
                    ['migrate', 'upgrade', 'finish'],
                ]);
            },
            RUN_TIMEOUT_MS,
        );

        // What a rolling deployment promises: until finish, a v3 server serves anonymous catalog
        // reads and search. Writes by v3 servers are not supported, so they are not tested
        it(
            'a v3 server on the database serves anonymous catalog reads and search',
            async () => {
                const server = await startV3Server(MINOR, project.fixture.dbConnectionOptions);
                try {
                    const shop = async (query: string) => {
                        const response = await fetch(`${server.url}/shop-api`, {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ query }),
                        });
                        const body = (await response.json()) as { data?: any; errors?: unknown[] };
                        expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
                        return body.data;
                    };
                    const { products } = await shop(
                        '{ products(options: { take: 100 }) { totalItems items { slug variants { sku priceWithTax } } } }',
                    );
                    expect(products.items.length).toBeGreaterThan(0);
                    const { slug } = products.items[0];
                    const { product } = await shop(`{ product(slug: "${slug}") { slug name } }`);
                    expect(product.slug).toBe(slug);
                    const { search } = await shop(
                        '{ search(input: { term: "mug", groupByProduct: true }) { totalItems items { slug } } }',
                    );
                    expect(search.totalItems).toBeGreaterThan(0);
                } finally {
                    await server.stop();
                }
            },
            V3_FIXTURE_BUILD_TIMEOUT_MS,
        );

        it(
            'verify finds nothing missing while the v3 tables are kept',
            () => {
                project.expectVerified('finish-pending');
            },
            RUN_TIMEOUT_MS,
        );

        it(
            'finish removes the v3 tables',
            () => {
                const finished = project.cliWithConsents(['migrate', 'upgrade', 'finish']);

                expect(finished.exitCode, finished.envelope.error?.message).toBe(0);
                expect(finished.envelope.output).toMatchObject({ phase: 'migrated', legacyTables: [] });
                project.expectVerified('migrated');
            },
            RUN_TIMEOUT_MS,
        );
    });
});
