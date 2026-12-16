// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../core/typings.d.ts" />
import { Command } from 'commander';

import { DEV_SCENARIOS, getScenarioById } from './scenarios';
import { bootstrapBaseScenario } from './scenarios/helpers/seed-base';
import type { DevScenario, ScenarioReport } from './scenarios/types';

/* eslint-disable no-console */

function printScenarioList() {
    console.log('\nAvailable dev-server scenarios:\n');
    for (const scenario of DEV_SCENARIOS) {
        console.log(`  ${scenario.id}`);
        console.log(`    ${scenario.title}`);
        console.log(`    ${scenario.description}`);
        if (scenario.configNote) {
            console.log(`    Note: ${scenario.configNote}`);
        }
        console.log('');
    }
}

function printScenarioReport(scenario: DevScenario, report: ScenarioReport) {
    const db = process.env.DB || 'mysql';
    const divider = '='.repeat(76);
    console.log(`\n${divider}`);
    console.log(`Scenario ready: ${scenario.id} — ${scenario.title}`);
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
    console.log(`  DB=${db} VENDURE_SCENARIO=${scenario.id} bun run dev`);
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

    const scenario = getScenarioById(requestedId);
    if (!scenario) {
        console.error(`Unknown scenario "${requestedId}".`);
        printScenarioList();
        process.exit(1);
    }

    // Also set VENDURE_SCENARIO in env in case plugins/helpers inspect it at runtime.
    process.env.VENDURE_SCENARIO = scenario.id;

    console.log(`\nBootstrapping and seeding scenario "${scenario.id}"...`);
    const ctx = await bootstrapBaseScenario({
        scenarioId: scenario.id,
        importSampleProducts: scenario.importSampleProducts,
        customizeConfig: scenario.customizeConfig,
    });

    try {
        const report = await scenario.seed(ctx);
        printScenarioReport(scenario, report);
    } finally {
        await ctx.app.close();
    }
}

main()
    .then(() => process.exit(0))
    .catch(err => {
        console.error(err);
        process.exit(1);
    });
