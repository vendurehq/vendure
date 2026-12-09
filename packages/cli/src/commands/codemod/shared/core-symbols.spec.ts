import { Project } from 'ts-morph';
import { describe, expect, it } from 'vitest';

import { isDeclaredInCore, isDeclaredInVendure } from './core-symbols.js';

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
