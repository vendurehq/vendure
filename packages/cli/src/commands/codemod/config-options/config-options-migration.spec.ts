import { ModuleResolutionKind, Project, QuoteKind, ScriptTarget } from 'ts-morph';
import { describe, expect, it, vi } from 'vitest';

import { ConfigOptionMessages, FLAG_PREFIX, transformSourceFile } from './config-options-migration.js';

vi.mock('@clack/prompts', () => ({
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn(), step: vi.fn(), message: vi.fn() },
    spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
    intro: vi.fn(),
    outro: vi.fn(),
}));

/** The parts of `@vendure/core` the transform looks at, in the v3 shape that projects upgrade from. */
const VENDURE_CORE = `
export interface ActiveOrderStrategy { name: string; determineActiveOrder(): Promise<unknown> }
export declare class DefaultActiveOrderStrategy implements ActiveOrderStrategy {
    name: string; determineActiveOrder(): Promise<unknown>;
}
export interface OrderOptions { activeOrderStrategy?: ActiveOrderStrategy | ActiveOrderStrategy[] }
export interface VendureConfig { orderOptions?: OrderOptions }
export declare const defaultConfig: Required<VendureConfig>;
`;

const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
        strict: true,
        target: ScriptTarget.ES2020,
        moduleResolution: ModuleResolutionKind.Node10,
    },
    manipulationSettings: { quoteKind: QuoteKind.Single, useTrailingCommas: true },
});
project.createSourceFile('/node_modules/@vendure/core/index.d.ts', VENDURE_CORE);

const PREAMBLE = `import { ActiveOrderStrategy, DefaultActiveOrderStrategy, defaultConfig, VendureConfig } from '@vendure/core';
declare class TokenActiveOrderStrategy implements ActiveOrderStrategy {
    name: string; determineActiveOrder(): Promise<unknown>;
}
`;

let fileCounter = 0;
function transform(code: string) {
    fileCounter++;
    const sourceFile = project.createSourceFile(`/src/test-${fileCounter}.ts`, PREAMBLE + code);
    const first = transformSourceFile(sourceFile);
    const text = sourceFile.getFullText().slice(PREAMBLE.length);
    const second = transformSourceFile(sourceFile);
    return {
        ...first,
        text,
        secondRun: second,
        textAfterSecondRun: sourceFile.getFullText().slice(PREAMBLE.length),
    };
}

describe('config-options codemod: orderOptions.activeOrderStrategy', () => {
    it('wraps a single strategy in the config object in an array', () => {
        const { text, changes, flagged } = transform(`
export const config: VendureConfig = {
    orderOptions: {
        activeOrderStrategy: new TokenActiveOrderStrategy(),
    },
};
`);
        expect(changes).toBe(1);
        expect(flagged).toBe(0);
        expect(text).toContain('activeOrderStrategy: [new TokenActiveOrderStrategy()],');
    });

    it('wraps a single strategy assigned in a plugin configuration function', () => {
        const { text, changes } = transform(`
function configure(config: Required<VendureConfig>) {
    config.orderOptions.activeOrderStrategy = new TokenActiveOrderStrategy();
    return config;
}
`);
        expect(changes).toBe(1);
        expect(text).toContain('config.orderOptions.activeOrderStrategy = [new TokenActiveOrderStrategy()];');
    });

    it('spreads the existing list inside a new array, so the array stays flat', () => {
        const { text, changes } = transform(`
function configure(config: Required<VendureConfig>) {
    config.orderOptions.activeOrderStrategy = [config.orderOptions.activeOrderStrategy, new TokenActiveOrderStrategy()] as any;
    return config;
}
`);
        expect(changes).toBe(1);
        expect(text).toContain(
            'config.orderOptions.activeOrderStrategy = [...config.orderOptions.activeOrderStrategy, new TokenActiveOrderStrategy()] as any;',
        );
    });

    it('wraps a variable that holds one strategy', () => {
        const { text, changes } = transform(`
const tokenStrategy = new TokenActiveOrderStrategy();
export const config: VendureConfig = { orderOptions: { activeOrderStrategy: tokenStrategy } };
`);
        expect(changes).toBe(1);
        expect(text).toContain('activeOrderStrategy: [tokenStrategy]');
    });

    it('leaves arrays, array variables and the list of another config unchanged', () => {
        const { text, changes, flagged } = transform(`
const strategies = [new TokenActiveOrderStrategy(), new DefaultActiveOrderStrategy()];
export const a: VendureConfig = { orderOptions: { activeOrderStrategy: [new TokenActiveOrderStrategy()] } };
export const b: VendureConfig = { orderOptions: { activeOrderStrategy: strategies } };
export const c: VendureConfig = { orderOptions: { activeOrderStrategy: defaultConfig.orderOptions.activeOrderStrategy } };
`);
        expect(changes).toBe(0);
        expect(flagged).toBe(0);
        expect(text).toContain('activeOrderStrategy: strategies }');
    });

    it('flags a value whose shape it cannot tell', () => {
        const { text, changes, flagged } = transform(`
declare const fromElsewhere: any;
export const config: VendureConfig = {
    orderOptions: {
        activeOrderStrategy: fromElsewhere,
    },
};
`);
        expect(changes).toBe(0);
        expect(flagged).toBe(1);
        expect(text).toContain(
            `${FLAG_PREFIX} ${ConfigOptionMessages.activeOrderStrategy}\n        activeOrderStrategy: fromElsewhere,`,
        );
    });

    it('changes nothing on a second run', () => {
        const result = transform(`
declare const fromElsewhere: any;
export const a: VendureConfig = { orderOptions: { activeOrderStrategy: new TokenActiveOrderStrategy() } };
export const b: VendureConfig = { orderOptions: { activeOrderStrategy: fromElsewhere } };
function configure(config: Required<VendureConfig>) {
    config.orderOptions.activeOrderStrategy = [config.orderOptions.activeOrderStrategy, new TokenActiveOrderStrategy()] as any;
}
`);
        expect(result.changes).toBe(2);
        expect(result.flagged).toBe(1);
        expect(result.secondRun).toEqual({ changes: 0, flagged: 0 });
        expect(result.textAfterSecondRun).toBe(result.text);
    });
});
