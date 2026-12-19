import { setupI18n } from '@lingui/core';
import { generateMessageId } from '@lingui/message-utils/generateMessageId';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { SettleRefundDialog } from './settle-refund-dialog.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SettleRefundDialog', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('translates the transaction ID placeholder', async () => {
        const i18n = setupI18n();
        i18n.loadAndActivate({
            locale: 'de',
            messages: { [generateMessageId('Enter transaction ID...')]: 'Transaktions-ID eingeben...' },
        });
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <SettleRefundDialog open onOpenChange={() => undefined} onSettle={() => undefined} />
                </I18nProvider>,
            );
        });

        const input = document.getElementById('transaction-id') as HTMLInputElement;
        expect(input.placeholder).toBe('Transaktions-ID eingeben...');

        await act(async () => {
            root.unmount();
        });
    });
});
