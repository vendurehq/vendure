import { log } from '@clack/prompts';
import { Project, SourceFile } from 'ts-morph';
import { describe, expect, it, vi } from 'vitest';

import { roleAssignmentsMigration } from './role-assignments-migration.js';

vi.mock('@clack/prompts', () => ({
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn(), step: vi.fn(), message: vi.fn() },
    spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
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
        expect(vi.mocked(log.warn)).toHaveBeenCalledWith(
            'Error processing /src/broken.ts: boom. The file was left unchanged.',
        );
        expect(save).not.toHaveBeenCalled();
    });
});
