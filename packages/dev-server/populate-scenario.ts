// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../core/typings.d.ts" />
import { INestApplicationContext } from '@nestjs/common';
import {
    applyPreset,
    bootstrap,
    defaultConfig,
    JobQueueService,
    mergeConfig,
    RequestContextService,
    seedPack,
    TransactionalConnection,
    User,
    VendureConfig,
} from '@vendure/core';
import { clearAllTables } from '@vendure/testing';
import { Command } from 'commander';
import path from 'path';

import { getDevConfig } from './dev-config';
import { DEV_SCENARIO_PACKS, getScenarioPack, SCENARIO_DESCRIPTIONS } from './scenarios';
import { DEV_SCENARIO_PRESET } from './scenarios/helpers/seed-base';
import type { ScenarioPack, ScenarioReport } from './scenarios/types';

/* eslint-disable no-console */

function printScenarioList() {
    console.log('\nAvailable dev-server scenarios (see scenarios/README.md):\n');
    for (const scenario of DEV_SCENARIO_PACKS) {
        console.log(`  ${scenario.name}`);
        console.log(`    ${SCENARIO_DESCRIPTIONS[scenario.name]}`);
    }
    console.log('');
}

function printScenarioReport(scenario: ScenarioPack, report: ScenarioReport) {
    const db = process.env.DB || 'mysql';
    const divider = '='.repeat(76);
    console.log(`\n${divider}`);
    console.log(`Scenario ready: ${scenario.name}`);
    console.log(divider);

    console.log('\nStores / Markets / SalesChannels:');
    for (const store of report.stores) {
        console.log(
            `  - ${store.code} (id=${store.id}, pool=${store.poolCode}, globalCatalog=${store.globalCatalog})`,
        );
        for (const m of store.markets) {
            console.log(
                `      Market: ${m.code} | ${m.currencyCode} | pricesIncludeTax=${String(m.pricesIncludeTax)}`,
            );
        }
        for (const sc of store.salesChannels) {
            const marketsLabel = sc.allowedMarkets.length ? sc.allowedMarkets.join(', ') : 'all';
            console.log(`      SalesChannel: ${sc.code} | token=${sc.token} | markets=[${marketsLabel}]`);
        }
    }

    if (report.credentials.length) {
        console.log('\nCredentials:');
        for (const cred of report.credentials) {
            console.log(`  - [${cred.role}] ${cred.email} / ${cred.password} (${cred.scope})`);
        }
    }

    if (report.shopHeadersExample) {
        console.log('\nExample Shop API Headers:');
        console.log(`  ${JSON.stringify(report.shopHeadersExample)}`);
    }

    if (report.highlights.length) {
        console.log('\nWhat to test:');
        for (const h of report.highlights) {
            console.log(`  * ${h}`);
        }
    }

    console.log('\nRun dev server for this scenario:');
    console.log(`  DB=${db} VENDURE_SCENARIO=${scenario.name} bun run dev`);
    console.log(`${divider}\n`);
}

async function main() {
    const program = new Command();
    program
        .name('populate-scenario')
        .description(
            'Populate the Vendure dev-server with a named v4 Store/Market/Seller/SalesChannel scenario',
        )
        .argument('[scenarioId]', 'Scenario ID to populate')
        .option('-s, --scenario <id>', 'Scenario ID to populate')
        .option('-l, --list', 'List all available scenarios')
        .parse(process.argv);

    const opts = program.opts<{ scenario?: string; list?: boolean }>();
    const requestedId = opts.scenario ?? program.args[0];

    if (opts.list || !requestedId) {
        printScenarioList();
        if (!opts.list) {
            console.error(
                'Error: Please specify a scenario ID (e.g. `DB=sqlite bun run populate:scenario marketplace`).',
            );
            process.exit(1);
        }
        process.exit(0);
    }

    const scenario = getScenarioPack(requestedId);
    if (!scenario) {
        console.error(`Unknown scenario "${requestedId}".`);
        printScenarioList();
        process.exit(1);
    }

    console.log(`\nBootstrapping and seeding scenario "${scenario.name}"...`);
    const { app, report } = await seedDevScenario(scenario);
    try {
        if (!report) {
            throw new Error(`Scenario "${scenario.name}" was seeded, but its seed returned no report.`);
        }
        printScenarioReport(scenario, report);
    } finally {
        await app.close();
    }
}

function buildPopulateConfig(scenarioId: string): VendureConfig {
    return mergeConfig(
        defaultConfig,
        mergeConfig(getDevConfig(scenarioId), {
            apiOptions: {
                port: 0,
            },
            authOptions: {
                tokenMethod: ['bearer', 'cookie', 'api-key'] as const,
                requireVerification: false,
            },
            importExportOptions: {
                importAssetsDir: path.join(__dirname, '../core/mock-data/assets'),
            },
        }),
    );
}

/**
 * Empties the database, applies the preset, and seeds the scenario as sample data, the way
 * `vendure seed --first-run` does for a seed pack.
 */
async function seedDevScenario(
    scenario: ScenarioPack,
): Promise<{ app: INestApplicationContext; report: ScenarioReport | undefined }> {
    // The config has the scenario's plugins and custom fields, so the schema that is created
    // matches what the dev server runs with.
    const config = buildPopulateConfig(scenario.name);
    await clearAllTables(config, true);
    const app = await bootstrap(config);
    await app.get(JobQueueService).start();
    await applyPreset(app, DEV_SCENARIO_PRESET.name, DEV_SCENARIO_PRESET.options);
    const { result } = await seedPack(
        app,
        'sampleData',
        {
            name: scenario.name,
            source: { type: 'package', package: '@vendure/dev-server', version: '0.0.0' },
            answers: {},
        },
        scenario,
    );
    if (result?.afterCommitHighlights) {
        const ctx = await app.get(RequestContextService).create({
            apiType: 'admin',
            user: await app.get(TransactionalConnection).rawConnection.getRepository(User).findOneByOrFail({
                identifier: config.authOptions.superadminCredentials?.identifier,
            }),
        });
        result.highlights.push(...(await result.afterCommitHighlights(app, ctx)));
    }
    return { app, report: result };
}

main()
    .then(() => process.exit(0))
    .catch(err => {
        console.error(err);
        process.exit(1);
    });
