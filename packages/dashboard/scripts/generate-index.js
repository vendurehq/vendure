import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TARGET_DIRS = ['components', 'framework', 'hooks', 'lib', 'graphql'];
// Modules which live under a TARGET_DIR but are internal, so must not reach the public
// entry point. Paths are relative to src/lib and use forward slashes.
const EXCLUDED_PATHS = [
    'hooks/use-default-content-language-reset.ts',
    'hooks/use-default-language-code.ts',
    'components/shared/page-language-select.tsx',
    'framework/nav-menu/resolve-nav-menu.ts',
    'components/data-input/day-picker-locales.ts',
    'components/data-input/product-multi-selector.graphql.ts',
    'components/data-input/use-product-multi-selector.ts',
    'hooks/use-admin-custom-fields.ts',
    'framework/form-engine/relation-id-value.ts',
    'framework/page/strip-unchanged-translations.ts',
    'components/data-table/row-label.ts',
    'components/data-table/date-field.ts',
    'components/data-table/filter-controls.ts',
    'components/data-table/bulk-action-menu.tsx',
    'components/data-table/bulk-action-menu-context.ts',
    'hooks/use-bulk-action-menu.ts',
    'components/layout/command-palette-items.ts',
    'components/layout/command-palette-sources.tsx',
    'framework/page/detail-page-skeleton.tsx',
    'framework/layout-engine/page-skeleton-context.ts',
    'hooks/use-is-page-skeleton.ts',
    'components/shared/refresh-icon.tsx',
    'components/shared/rich-text-editor/selection-visibility.ts',
    'components/data-input/money-input-utils.ts',
    'components/layout/header-grid.ts',
    'components/layout/nav-section-link.ts',
    'components/layout/route-pending.tsx',
    'components/layout/use-resolved-nav-menu.ts',
    'components/layout/use-shop-nav-menu.ts',
    'components/shared/address-country-select.tsx',
    'components/shared/country-id-selector.tsx',
    'components/ui/issued-secret.tsx',
    'framework/dashboard-widget/widget-skeletons.tsx',
    'framework/layout-engine/page-actions-slot-context.ts',
    'framework/nav-menu/navigation-shortcut-key.ts',
    'framework/nav-menu/remembered-nav-menu.ts',
    'framework/nav-menu/unused-nav-entries.ts',
    'hooks/use-page-actions-slot.ts',
    'graphql/copy-for-agent.ts',
    'hooks/use-store-list-headers.ts',
    'hooks/use-remembered-total.ts',
    'hooks/use-store-count.ts',
    'components/data-table/filters/filter-input-values.ts',
    'components/data-table/filters/use-text-filter-state.ts',
    'framework/page/use-rows-scope.ts',
    'graphql/content-language-headers.ts',
    'graphql/scope-request-headers.ts',
    'framework/page/use-url-search-term.ts',
    'framework/page/remembered-search-terms.ts',
    'framework/page/session-check.ts',
    'framework/page/use-remembered-search-term.ts',
    'framework/page/use-access-key.ts',
    'hooks/use-restore-row-focus.ts',
    'hooks/use-open-keyboard-shortcuts.ts',
    'components/layout/keyboard-shortcuts.tsx',
    'components/layout/use-navigation-chord.ts',
    'components/layout/use-navigation-shortcuts.ts',
];
const LIB_DIR = path.join(__dirname, '..', 'src', 'lib');
const INDEX_FILE = path.join(LIB_DIR, 'index.ts');

function getAllFiles(dir, fileList = []) {
    const files = fs.readdirSync(dir);

    files.forEach(file => {
        const filePath = path.join(dir, file);
        const stat = fs.statSync(filePath);

        if (stat.isDirectory()) {
            getAllFiles(filePath, fileList);
        } else if (
            file.match(/\.(ts|tsx|js|jsx)$/) &&
            !file.startsWith('index.') && // Exclude index files
            !file.endsWith('.d.ts') &&
            !file.endsWith('.spec.ts') &&
            !file.endsWith('.spec.tsx') &&
            !file.endsWith('.stories.tsx') &&
            !file.endsWith('.stories.ts')
        ) {
            fileList.push(filePath);
        }
    });

    return fileList;
}

function generateExports() {
    let exportStatements = [];

    TARGET_DIRS.forEach(dir => {
        const dirPath = path.join(LIB_DIR, dir);
        if (!fs.existsSync(dirPath)) {
            console.warn(`Directory ${dirPath} does not exist`);
            return;
        }

        const files = getAllFiles(dirPath);
        files.forEach(file => {
            const relativePath = path.relative(LIB_DIR, file);
            const exportPath = relativePath.replace(/\\/g, '/');
            if (EXCLUDED_PATHS.includes(exportPath)) {
                return;
            }
            // replace the tsx with js in the export path
            const exportPathJs = exportPath.replace(/\.tsx?/, '.js');

            // Generate both named and default exports
            exportStatements.push(`export * from './${exportPathJs}';`);
        });
    });

    return exportStatements.join('\n');
}

function generateIndexFile() {
    const exports = generateExports();
    const content = `// This file is auto-generated. Do not edit manually.

${exports}
`;

    fs.writeFileSync(INDEX_FILE, content);
    console.log(`Generated ${INDEX_FILE} successfully!`);
}

generateIndexFile();
