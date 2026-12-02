import { DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import { ChannelChip } from './channel-chip.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

// OSS-1803 — the chip and its remove button use the name a channel is shown by
describe('ChannelChip', () => {
    it.each([
        { code: DEFAULT_CHANNEL_CODE, name: 'Default channel' },
        { code: 'uk-store', name: 'uk-store' },
    ])('shows $name for the code $code', ({ code, name }) => {
        const container = document.createElement('div');
        const root = createRoot(container);
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <ChannelChip
                        channel={{ id: '1', code, token: 'a-token' } as any}
                        onRemove={() => undefined}
                    />
                </I18nProvider>,
            ),
        );

        expect(container.textContent).toBe(name);
        // OSS-1842 — the accessible name of the remove button had the channel token in it
        expect(container.querySelector('button')?.getAttribute('aria-label')).toBe(`Remove from ${name}`);
        act(() => root.unmount());
    });
});
