import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StoreColorSwatch } from './store-identity.js';

describe('StoreColorSwatch', () => {
    it.each([
        ['viz-1', 'bg-chart-1'],
        ['viz-2', 'bg-chart-2'],
        ['viz-3', 'bg-chart-3'],
        ['viz-4', 'bg-chart-4'],
        ['viz-5', 'bg-chart-5'],
    ] as const)('maps %s to the corresponding dashboard theme color', (color, expectedClass) => {
        const markup = renderToStaticMarkup(<StoreColorSwatch color={color} />);

        expect(markup).toContain(expectedClass);
    });
});
