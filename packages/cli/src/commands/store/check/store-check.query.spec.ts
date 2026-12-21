import { GraphQLTypesLoader } from '@nestjs/graphql';
import {
    getConfig,
    getFinalVendureSchema,
    resetConfig,
    runPluginConfigurations,
    setConfig,
    VENDURE_ADMIN_API_TYPE_PATHS,
} from '@vendure/core';
import type { GraphQLSchema } from 'graphql';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { STORE_READINESS_QUERY } from './store-check.run.js';

// Core's copy of graphql builds the schema, and a second copy does not recognise its types.
const { parse, validate } = createRequire(require.resolve('@vendure/core'))(
    'graphql',
) as typeof import('graphql');

// The query is a string, so a renamed field only fails when the document meets the real schema.
describe('the store readiness query', () => {
    let schema: GraphQLSchema;

    beforeAll(async () => {
        resetConfig();
        await setConfig({});
        const config = await runPluginConfigurations(getConfig());
        schema = await getFinalVendureSchema({
            config,
            typePaths: VENDURE_ADMIN_API_TYPE_PATHS,
            typesLoader: new GraphQLTypesLoader(),
            apiType: 'admin',
        });
    }, 60_000);

    afterAll(() => {
        resetConfig();
    });

    it('is valid against the Admin API schema', () => {
        const errors = validate(schema, parse(STORE_READINESS_QUERY));
        expect(errors.map(e => e.message)).toEqual([]);
    });
});
