import { ModuleResolutionKind, Project, ScriptTarget, ts } from 'ts-morph';
import { describe, expect, it, vi } from 'vitest';

import { openProject } from '../../../shared/open-project.js';

import { run } from './add-dashboard.run.js';

vi.mock('../../../shared/open-project.js', () => ({ openProject: vi.fn() }));

/**
 * The declarations the Dashboard extension uses, so that the test compiles the written file
 * without the real packages.
 */
const DECLARATIONS: Record<string, string> = {
    '/node_modules/@vendure/core/index.d.ts': `
export declare function VendurePlugin(metadata: object): ClassDecorator;
`,
    '/node_modules/@vendure/dashboard/index.d.ts': `
type Component = (props: any) => any;
export declare const Button: Component;
export declare const Page: Component;
export declare const PageBlock: Component;
export declare const PageLayout: Component;
export declare const PageTitle: Component;
// The options of the real DashboardExtension that the template uses
export interface DashboardExtension {
    routes?: unknown[];
    pageBlocks?: unknown[];
    navSections?: unknown[];
    actionBarItems?: unknown[];
    alerts?: unknown[];
    insights?: { widgets?: unknown[] };
    customFormComponents?: object;
    dataTables?: unknown[];
    detailForms?: unknown[];
    login?: object;
    historyEntries?: unknown[];
}
export declare function defineDashboardExtension(extension: DashboardExtension): void;
`,
    '/node_modules/react/index.d.ts': `
export declare function useState<S>(initial: S): [S, (update: (previous: S) => S) => void];
`,
    '/node_modules/react/jsx-runtime.d.ts': `
export namespace JSX {
    interface Element {}
    interface IntrinsicElements { [name: string]: any }
}
`,
};

const PLUGIN_FILE = '/src/plugins/reviews/reviews.plugin.ts';
const ENTRYPOINT = '/src/plugins/reviews/dashboard/index.tsx';

describe('vendure add dashboard', () => {
    // The written file must keep the imports that only JSX elements use, such as PageBlock.
    it('writes a dashboard/index.tsx which keeps every import of the template and compiles', async () => {
        const project = new Project({
            useInMemoryFileSystem: true,
            compilerOptions: {
                strict: true,
                target: ScriptTarget.ES2022,
                moduleResolution: ModuleResolutionKind.Node10,
                experimentalDecorators: true,
                jsx: ts.JsxEmit.ReactJSX,
                lib: ['lib.es2022.d.ts'],
            },
        });
        for (const [path, content] of Object.entries(DECLARATIONS)) {
            project.createSourceFile(path, content);
        }
        project.createSourceFile(
            PLUGIN_FILE,
            `import { VendurePlugin } from '@vendure/core';\n\n@VendurePlugin({})\nexport class ReviewsPlugin {}\n`,
        );
        vi.mocked(openProject).mockResolvedValue({
            project,
            tsConfigPath: undefined,
            vendureTsConfig: undefined,
        } as unknown as Awaited<ReturnType<typeof openProject>>);

        const result = await run({ plugin: 'ReviewsPlugin' });

        expect(result).toMatchObject({ entrypoint: ENTRYPOINT });
        const written = project.getFileSystem().readFileSync(ENTRYPOINT);
        expect(written).toContain(
            "import { Button, defineDashboardExtension, Page, PageBlock, PageLayout, PageTitle } from '@vendure/dashboard';",
        );
        expect(written).toContain("import { useState } from 'react';");
        const diagnostics = project
            .getSourceFileOrThrow(ENTRYPOINT)
            .getPreEmitDiagnostics()
            .map(
                d =>
                    `${d.getLineNumber() ?? ''}: ${ts.flattenDiagnosticMessageText(d.compilerObject.messageText, '\n')}`,
            );
        expect(diagnostics).toEqual([]);
    });
});
