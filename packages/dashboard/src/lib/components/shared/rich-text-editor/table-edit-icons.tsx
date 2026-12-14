import { Trans, useLingui } from '@lingui/react/macro';
import { Editor } from '@tiptap/react';
import { MoreHorizontalIcon, MoreVerticalIcon } from 'lucide-react';

import { Button } from '../../ui/button.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '../../ui/dropdown-menu.js';

import { useTableControlsPosition } from './use-table-controls-position.js';

export interface TableEditIconsProps {
    editor: Editor | null;
    disabled?: boolean;
}

export function TableEditIcons({ editor, disabled }: Readonly<TableEditIconsProps>) {
    const { t } = useLingui();
    const { originRef, position } = useTableControlsPosition(editor);

    const renderControls = () => {
        if (!position || !editor || disabled) return null;

        const { cellRect, tableRect } = position;

        // Calculate positions for edit icons
        const columnIconTop = tableRect.top - 30;
        const columnIconLeft = cellRect.left + cellRect.width / 2 - 12;

        const rowIconTop = cellRect.top + cellRect.height / 2 - 12;
        const rowIconLeft = tableRect.left - 30;

        return (
            <>
                {/* Column edit icon */}
                <div
                    style={{
                        position: 'fixed',
                        top: columnIconTop,
                        left: columnIconLeft,
                    }}
                >
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t`Column options`}
                                />
                            }
                        >
                            <MoreHorizontalIcon />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="center">
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().addColumnBefore().run()}
                                disabled={!editor.can().addColumnBefore()}
                            >
                                <Trans>Add column before</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().addColumnAfter().run()}
                                disabled={!editor.can().addColumnAfter()}
                            >
                                <Trans>Add column after</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().toggleHeaderColumn().run()}
                                disabled={!editor.can().toggleHeaderColumn()}
                            >
                                <Trans>Toggle header column</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().deleteColumn().run()}
                                disabled={!editor.can().deleteColumn()}
                                className="text-destructive focus:text-destructive"
                            >
                                <Trans>Delete column</Trans>
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>

                {/* Row edit icon */}
                <div
                    style={{
                        position: 'fixed',
                        top: rowIconTop,
                        left: rowIconLeft,
                    }}
                >
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={t`Row options`}
                                />
                            }
                        >
                            <MoreVerticalIcon />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="center">
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().addRowBefore().run()}
                                disabled={!editor.can().addRowBefore()}
                            >
                                <Trans>Add row before</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().addRowAfter().run()}
                                disabled={!editor.can().addRowAfter()}
                            >
                                <Trans>Add row after</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().toggleHeaderRow().run()}
                                disabled={!editor.can().toggleHeaderRow()}
                            >
                                <Trans>Toggle header row</Trans>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => editor.chain().focus().deleteRow().run()}
                                disabled={!editor.can().deleteRow()}
                                className="text-destructive focus:text-destructive"
                            >
                                <Trans>Delete row</Trans>
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </>
        );
    };

    return (
        <>
            <div ref={originRef} aria-hidden="true" className="fixed top-0 left-0" />
            {renderControls()}
        </>
    );
}
