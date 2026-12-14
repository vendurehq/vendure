import { Project, SyntaxKind } from 'ts-morph';
import { describe, expect, it } from 'vitest';

import { coreSymbolName, isCoreSymbol, isDeclaredInCore, isDeclaredInVendure } from './core-symbols.js';

function symbolIn(filePath: string) {
    const project = new Project({ useInMemoryFileSystem: true });
    const file = project.createSourceFile(filePath, 'export declare class RequestContext {}');
    return file.getClassOrThrow('RequestContext').getSymbol();
}

describe('isDeclaredInCore()', () => {
    it.each([
        '/app/node_modules/@vendure/core/dist/api/common/request-context.d.ts',
        // The Vendure repository: the core source, and its build, which the package link resolves to
        '/repo/packages/core/src/api/common/request-context.ts',
        '/repo/packages/core/dist/api/common/request-context.d.ts',
    ])('matches %s', filePath => {
        expect(isDeclaredInCore(symbolIn(filePath))).toBe(true);
    });

    it.each(['/app/src/request-context.ts', '/repo/packages/core-extra/dist/request-context.d.ts'])(
        'does not match %s',
        filePath => {
            expect(isDeclaredInCore(symbolIn(filePath))).toBe(false);
        },
    );

    it('matches the build of @vendure/common in the repository', () => {
        expect(isDeclaredInVendure(symbolIn('/repo/packages/common/lib/generated-types.d.ts'))).toBe(true);
    });
});

describe('isCoreSymbol() for a name that no longer resolves', () => {
    function identifier(code: string) {
        const project = new Project({ useInMemoryFileSystem: true });
        project.createSourceFile('/node_modules/@vendure/core/index.d.ts', 'export declare class Other {}');
        const file = project.createSourceFile('/src/a.ts', code);
        return file.getDescendantsOfKind(SyntaxKind.Identifier).filter(i => i.getText() === 'Gone')[0];
    }

    it('treats a name imported from @vendure/core as core', () => {
        const node = identifier(`import { Gone } from '@vendure/core';\nclass A implements Gone {}`);
        expect(isCoreSymbol(node)).toBe(true);
        expect(coreSymbolName(node)).toBe('Gone');
    });

    it('does not treat the name as core when @vendure/core is not installed', () => {
        const project = new Project({ useInMemoryFileSystem: true });
        const file = project.createSourceFile(
            '/src/a.ts',
            `import { Gone } from '@vendure/core';\nclass A implements Gone {}`,
        );
        const node = file.getDescendantsOfKind(SyntaxKind.Identifier).filter(i => i.getText() === 'Gone')[0];
        expect(isCoreSymbol(node)).toBe(false);
    });

    it('does not treat a name imported from another module as core', () => {
        const node = identifier(`import { Gone } from './other';\nclass A implements Gone {}`);
        expect(isCoreSymbol(node)).toBe(false);
    });
});
