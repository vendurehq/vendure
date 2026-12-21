// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../core/typings.d.ts" />
import { INestApplicationContext } from '@nestjs/common';
import {
    applyPreset,
    bootstrap,
    defaultConfig,
    JobQueueService,
    mergeConfig,
    ScenarioPack,
    seedScenario,
    VendureConfig,
} from '@vendure/core';
import { clearAllTables } from '@vendure/testing';
import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import path from 'path';

import { getDevConfig } from './dev-config';
import { DEV_SCENARIO_PACKS, getScenarioPack } from './scenarios';
import { DEV_SCENARIO_PRESET, takeScenarioReport } from './scenarios/helpers/seed-base';
import type { ScenarioReport } from './scenarios/types';

/* eslint-disable no-console */

function printScenarioList() {
    console.log('\nAvailable dev-server scenarios (see scenarios/README.md):\n');
    for (const scenario of DEV_SCENARIO_PACKS) {
        console.log(`  ${scenario.name}`);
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
        .option('--apply-preset <id>', 'Internal: apply the preset a scenario builds on, and exit')
        .parse(process.argv);

    const opts = program.opts<{ scenario?: string; list?: boolean; applyPreset?: string }>();
    if (opts.applyPreset) {
        const pack = getScenarioPack(opts.applyPreset);
        if (!pack) {
            throw new Error(`Unknown scenario "${opts.applyPreset}".`);
        }
        await applyScenarioPreset(pack);
        return;
    }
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
    const app = await seedDevScenario(scenario);
    try {
        const report = takeScenarioReport(scenario.name);
        if (report) {
            printScenarioReport(scenario, report);
        }
    } finally {
        await app.close();
    }
}

function buildPopulateConfig(scenarioId: string, withScenarioConfig: boolean): VendureConfig {
    return mergeConfig(
        defaultConfig,
        mergeConfig(getDevConfig(scenarioId, withScenarioConfig), {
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
 * Empties the database, applies the preset the scenario builds on, and seeds the scenario, the way
 * `vendure seed` does for a scenario package.
 */
async function seedDevScenario(scenario: ScenarioPack): Promise<INestApplicationContext> {
    await clearAllTables(buildPopulateConfig(scenario.name, false), true);
    // A plugin of the scenario may create data when it starts, which a preset refuses to build on.
    // So another process applies the preset, with the config of the dev server alone.
    const child = spawnSync(
        process.execPath,
        [...process.execArgv, __filename, '--apply-preset', scenario.name],
        { stdio: 'inherit', env: process.env },
    );
    if (child.status !== 0) {
        throw new Error(`Applying the ${scenario.preset} preset failed`);
    }
    const app = await bootstrap(buildPopulateConfig(scenario.name, true));
    await app.get(JobQueueService).start();
    await seedScenario(
        app,
        { name: scenario.name, package: '@vendure/dev-server', version: '0.0.0' },
        scenario,
    );
    return app;
}

async function applyScenarioPreset(scenario: ScenarioPack) {
    const app = await bootstrap(buildPopulateConfig(scenario.name, false));
    try {
        await applyPreset(app, scenario.preset, DEV_SCENARIO_PRESET.options);
    } finally {
        await app.close();
    }
}

main()
    .then(() => process.exit(0))
    .catch(err => {
        console.error(err);
        process.exit(1);
    });
