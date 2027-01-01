import type { GraphQLServerContext } from '@apollo/server';
import { buildSchema, parse } from 'graphql';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const instrumentationEnvVar = 'VENDURE_ENABLE_INSTRUMENTATION';

describe('AssetInterceptorPlugin', () => {
    const instrumentedMethods: string[] = [];
    let AssetInterceptorPlugin: typeof import('./asset-interceptor-plugin').AssetInterceptorPlugin;
    let resetConfig: (() => void) | undefined;

    class RecordingInstrumentationStrategy {
        wrapMethod({
            methodName,
            applyOriginalFunction,
        }: import('../../config/system/instrumentation-strategy').WrappedMethodArgs) {
            instrumentedMethods.push(methodName);
            return applyOriginalFunction();
        }
    }

    beforeEach(() => {
        instrumentedMethods.length = 0;
    });

    beforeAll(async () => {
        vi.stubEnv(instrumentationEnvVar, 'true');
        vi.resetModules();

        const configHelpers = await import('../../config/config-helpers');
        resetConfig = configHelpers.resetConfig;
        await configHelpers.setConfig({
            systemOptions: {
                instrumentationStrategy: new RecordingInstrumentationStrategy(),
            },
        });

        ({ AssetInterceptorPlugin } = await import('./asset-interceptor-plugin'));
    });

    afterAll(() => {
        resetConfig?.();
        vi.unstubAllEnvs();
    });

    it('does not instrument the per-value asset type check', async () => {
        const schema = buildSchema(`
            type Asset {
                preview: String
                source: String
            }
            type Query {
                assets: [Asset!]!
            }
        `);
        const plugin = new AssetInterceptorPlugin({
            assetOptions: {
                assetStorageStrategy: {
                    toAbsoluteUrl: (_request, value) => `https://cdn.example/${value}`,
                },
            },
        } as ConstructorParameters<typeof AssetInterceptorPlugin>[0]);
        await plugin.serverWillStart({ schema } as GraphQLServerContext);
        const listener = await plugin.requestDidStart();
        const data = {
            assets: Array.from({ length: 100 }, () => ({
                preview: 'preview.jpg',
                source: 'source.jpg',
            })),
        };
        await listener.willSendResponse({
            document: parse('{ assets { preview source } }'),
            response: {
                body: {
                    kind: 'single',
                    singleResult: {
                        data,
                    },
                },
            },
            contextValue: { req: {} },
        } as Parameters<NonNullable<typeof listener.willSendResponse>>[0]);

        expect(instrumentedMethods).toContain('prefixAssetUrls');
        expect(instrumentedMethods).not.toContain('isAssetType');
        expect(instrumentedMethods.filter(methodName => methodName === 'prefixAssetUrls')).toHaveLength(1);
        expect(data.assets[0].preview).toBe('https://cdn.example/preview.jpg');
        expect(data.assets[0].source).toBe('https://cdn.example/source.jpg');
    });
});
