import { Project, SourceFile } from 'ts-morph';
import { describe, expect, it, vi } from 'vitest';

import { report } from '../shared/report.js';

import { roleAssignmentsMigration } from './role-assignments-migration.js';

vi.mock('../shared/report.js', () => ({
    report: { info: vi.fn(), warn: vi.fn(), progress: vi.fn() },
}));

const project = new Project({ useInMemoryFileSystem: true });
const ORIGINAL = 'export const roles = [];\n';
const file = project.createSourceFile('/src/broken.ts', ORIGINAL);

vi.mock('../shared/load-project.js', () => ({
    loadProject: () => ({ project, projectDir: '/src', tsConfigPath: '/tsconfig.json', sourceFiles: [file] }),
}));
vi.mock('../shared/graphql-templates.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    findGraphqlFiles: () => Promise.resolve([]),
}));
// The first transform edits the file, and a later one throws
vi.mock('./transforms/graphql-documents.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    transformGraphqlTemplates: (sourceFile: SourceFile) => {
        sourceFile.insertText(0, '// half done\n');
        return 1;
    },
}));
vi.mock('./transforms/role-assignment-pairs.js', async importOriginal => ({
    ...(await importOriginal<object>()),
    transformRoleAssignmentPairs: () => {
        throw new Error('boom');
    },
}));

describe('roleAssignmentsMigration()', () => {
    it('restores a file whose transform throws, so a half-done transform is not saved', async () => {
        const save = vi.spyOn(project, 'save');
        await roleAssignmentsMigration('/src');
        expect(file.getFullText()).toBe(ORIGINAL);
        expect(vi.mocked(report.warn)).toHaveBeenCalledWith(
            'Error processing /src/broken.ts: boom. The file was left unchanged.',
        );
        expect(save).not.toHaveBeenCalled();
    });
});
