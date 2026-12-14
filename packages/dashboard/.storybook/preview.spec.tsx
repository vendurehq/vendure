import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommonProviders } from './providers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// OSS-1927: each of these failures leaves the sidebar intact and replaces every story with an error
describe('Storybook preview', () => {
    // Storybook logs a preset that fails to load and carries on without it, so the build succeeds
    it('loads the React renderer', async () => {
        const { core } = await import('@storybook/react-vite/preset');
        const renderer = await import(/* @vite-ignore */ core.renderer);
        const annotations: string[] = await renderer.previewAnnotations([], {
            presets: { apply: async () => ({}) },
        });

        expect(annotations).toContainEqual(expect.stringMatching(/entry-preview\.js$/));
    });

    describe('CommonProviders', () => {
        let container: HTMLDivElement;
        let root: Root;

        beforeEach(() => {
            vi.stubGlobal(
                'fetch',
                vi.fn(() => Promise.reject(new Error('No API in this test'))),
            );
            container = document.createElement('div');
            document.body.appendChild(container);
            root = createRoot(container);
        });

        afterEach(async () => {
            await act(async () => root.unmount());
            container.remove();
            vi.unstubAllGlobals();
        });

        it('renders a story', async () => {
            await act(async () =>
                root.render(
                    <CommonProviders>
                        <button>Story</button>
                    </CommonProviders>,
                ),
            );

            expect(container.querySelector('button')?.textContent).toBe('Story');
        });
    });
});
