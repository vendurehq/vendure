import { setupI18n } from '@lingui/core';
import { generateMessageId } from '@lingui/message-utils/generateMessageId';
import { I18nProvider } from '@lingui/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HistoryNoteEntry } from './history-note-entry.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/vdb/framework/history-entry/history-entry.js', () => ({
    HistoryEntry: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('HistoryNoteEntry', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('translates the delete menu item', async () => {
        const i18n = setupI18n();
        i18n.loadAndActivate({
            locale: 'de',
            messages: { [generateMessageId('Delete')]: 'Löschen' },
        });
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const entry = { id: '1', isPublic: true, data: { note: 'A note' } } as any;

        await act(async () => {
            root.render(
                <I18nProvider i18n={i18n}>
                    <HistoryNoteEntry
                        entry={entry}
                        title="Note"
                        onEditNote={() => undefined}
                        onDeleteNote={() => undefined}
                    />
                </I18nProvider>,
            );
        });
        await act(async () => {
            container.querySelector<HTMLButtonElement>('button')?.click();
        });

        expect(document.body.textContent).toContain('Löschen');

        await act(async () => {
            root.unmount();
        });
    });
});
