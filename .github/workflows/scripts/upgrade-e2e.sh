#!/usr/bin/env bash
# Runs the upgrade e2e specs of a project (`UPGRADE_SPECS` in plan-tests.js) on the database of
# `DB`. With `UPGRADE_E2E_VARIANTS_ONLY=true` it runs only the tests of the fixture variants
# (`UPGRADE_VARIANT_TESTS`), which only the CLI has. Used by upgrade_e2e.yml.
#
# Usage: bash upgrade-e2e.sh <project>
set -euo pipefail

project="$1"
cd "$(dirname "$0")/../../.."
# An assignment of its own, so that `set -e` stops the script when node fails.
line="$(node -e '
    const { UPGRADE_SPECS, UPGRADE_VARIANT_TESTS } = require("./.github/workflows/scripts/plan-tests.js");
    const project = process.argv[1];
    const specs = UPGRADE_SPECS[project];
    if (!specs) {
        throw new Error(`No upgrade specs for ${project}`);
    }
    if (process.env.UPGRADE_E2E_VARIANTS_ONLY !== "true") {
        console.log(specs.join(" "));
    } else if (project === "@vendure/cli" && process.env.UPGRADE_E2E_VARIANTS === "true") {
        const { spec, testNamePattern } = UPGRADE_VARIANT_TESTS;
        console.log(`${spec} --testNamePattern=${testNamePattern}`);
    } else {
        throw new Error(`Only @vendure/cli with UPGRADE_E2E_VARIANTS=true has variant tests, not ${project}`);
    }
' "$project")"
read -ra args <<< "$line"
bun run nx run "$project:e2e" --output-style=stream -- "${args[@]}"
