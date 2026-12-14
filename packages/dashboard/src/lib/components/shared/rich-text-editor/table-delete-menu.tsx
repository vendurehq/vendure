import { useLingui } from '@lingui/react/macro';
import { Editor } from '@tiptap/react';
import { Trash2Icon } from 'lucide-react';

import { Button } from '../../ui/button.js';

import { useTableControlsPosition } from './use-table-controls-position.js';

export interface TableDeleteMenuProps {
    editor: Editor | null;
    disabled?: boolean;
}

export function TableDeleteMenu({ editor, disabled }: Readonly<TableDeleteMenuProps>) {
    const { t } = useLingui();
    const { originRef, position } = useTableControlsPosition(editor);

    const renderControl = () => {
        if (!position || disabled || !editor) return null;

        // Position at bottom right of table
        const iconTop = position.tableRect.bottom - 30;
        const iconLeft = position.tableRect.right - 30;

        return (
            <div
                style={{
                    position: 'fixed',
                    top: iconTop,
                    left: iconLeft,
                }}
            >
                <Button
                    type="button"
                    variant="destructive-outline"
                    size="icon-xs"
                    onClick={() => editor.chain().focus().deleteTable().run()}
                    disabled={disabled || !editor.can().deleteTable()}
                    aria-label={t`Delete table`}
                >
                    <Trash2Icon />
                </Button>
            </div>
        );
    };

    return (
        <>
            <div ref={originRef} aria-hidden="true" className="fixed top-0 left-0" />
            {renderControl()}
        </>
    );
}
