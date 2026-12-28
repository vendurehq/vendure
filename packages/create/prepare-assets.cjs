const fs = require('node:fs');
const path = require('node:path');

const prepareExtension = require('./prepare-extension.cjs');

/** The skills of the repository's `skills/` folder that every created project gets. */
const BUNDLED_SKILLS = ['vendure-cli', 'vendure-store-setup', 'vendure-troubleshooting'];

/** The design-system skills that every created project gets, from the `@vendure-io/ui` package. */
const UI_SKILLS = ['vendure-ui', 'vendure-tokens'];

/**
 * The `skills/` folder of the installed `@vendure-io/ui`, which matches the version the Dashboard
 * uses. The package does not export its `package.json`, so this looks in each `node_modules` above
 * `createRoot`, as Node does.
 */
function findUiSkills(createRoot) {
    for (let dir = createRoot; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', '@vendure-io', 'ui', 'skills');
        if (fs.existsSync(candidate)) {
            return candidate;
        }
        if (path.dirname(dir) === dir) {
            throw new Error(
                `Could not find the skills of @vendure-io/ui above ${createRoot}. Run the install first.`,
            );
        }
    }
}

/**
 * Builds `assets/`, which create reads at run time. `build.cts` and the vitest setup both call it.
 *
 * - The templates, copied as they are.
 * - `skills/`: the bundled skills, copied from the repository's `skills/` folder, and the
 *   design-system skills of the `@vendure-io/ui` package.
 * - `presets.json`: the base-data presets of the `@vendure/core` version create installs. Create
 *   cannot load `@vendure/core` before the project is installed, so it validates `--preset`
 *   against this list. The two packages share one version, and core is built before create.
 * - What `prepare-extension.cjs` adds: nothing in this build.
 */
module.exports = function prepareAssets(createRoot, { clean = true } = {}) {
    const assets = path.join(createRoot, 'assets');
    // The build starts from an empty folder, so a removed template or skill does not ship. The test
    // setup overwrites the templates and presets.json in place, so a build reading them at the same
    // time is not left with an empty folder, and rebuilds only skills/, which create copies by folder.
    if (clean) {
        fs.rmSync(assets, { recursive: true, force: true });
    } else {
        // Only the skills, which create copies by directory, so a removed skill does not linger.
        fs.rmSync(path.join(assets, 'skills'), { recursive: true, force: true });
    }
    fs.cpSync(path.join(createRoot, 'templates'), assets, { recursive: true });
    for (const skill of BUNDLED_SKILLS) {
        fs.cpSync(path.join(createRoot, '../../skills', skill), path.join(assets, 'skills', skill), {
            recursive: true,
        });
    }
    const uiSkills = findUiSkills(createRoot);
    for (const skill of UI_SKILLS) {
        fs.cpSync(path.join(uiSkills, skill), path.join(assets, 'skills', skill), { recursive: true });
    }
    const { listPresets } = require(
        path.join(createRoot, '../core/dist/data-import/presets/preset-registry.js'),
    );
    fs.writeFileSync(path.join(assets, 'presets.json'), JSON.stringify(listPresets(), null, 2) + '\n');
    prepareExtension(createRoot, assets);
};
