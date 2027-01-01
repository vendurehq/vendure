import type { NodeSDKConfiguration } from '@opentelemetry/sdk-node';
import { describe, expect, it, vi } from 'vitest';
import { getSdkConfiguration } from './instrumentation';

const { httpInstrumentationConstructor } = vi.hoisted(() => ({
    httpInstrumentationConstructor: vi.fn(),
}));

vi.mock('@opentelemetry/instrumentation-http', () => ({
    HttpInstrumentation: httpInstrumentationConstructor,
}));


describe('getSdkConfiguration()', () => {
    it('does not create default instrumentations when custom ones are provided', () => {
        const customInstrumentations = [{}] as NonNullable<NodeSDKConfiguration['instrumentations']>;

        const result = getSdkConfiguration({
            config: {
                instrumentations: customInstrumentations,
            },
        });

        expect(result.instrumentations).toBe(customInstrumentations);
        expect(httpInstrumentationConstructor).not.toHaveBeenCalled();
    });
});
