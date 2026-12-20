#!/usr/bin/env bash
# Runs the upgrade e2e specs of a project (`UPGRADE_SPECS` in plan-tests.js) on the database of
# `DB`. Used by upgrade_e2e.yml.
#
# Usage: bash upgrade-e2e.sh <project>
set -euo pipefail

project="$1"
cd "$(dirname "$0")/../../.."
read -ra specs <<< "$(node -e '
    const { UPGRADE_SPECS } = require("./.github/workflows/scripts/plan-tests.js");
    const specs = UPGRADE_SPECS[process.argv[1]];
    if (!specs) {
        throw new Error(`No upgrade specs for ${process.argv[1]}`);
    }
    console.log(specs.join(" "));
' "$project")"
bun run nx run "$project:e2e" --output-style=stream -- "${specs[@]}"
