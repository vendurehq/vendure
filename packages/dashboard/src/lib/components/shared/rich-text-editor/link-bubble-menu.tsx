import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Editor, posToDOMRect, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { PopoverPrimitive } from '@vendure-io/ui/lib/base-ui';
import { CheckIcon, ExternalLinkIcon, PencilIcon, UnlinkIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '../../ui/button.js';
import { Input } from '../../ui/input.js';
import { Label } from '../../ui/label.js';
import { Popover, PopoverContent } from '../../ui/popover.js';
import { Separator } from '../../ui/separator.js';
import { Switch } from '../../ui/switch.js';

import { ToolbarButton } from './toolbar-button.js';

export interface LinkBubbleMenuProps {
    editor: Editor;
    /**
     * Incrementing token which requests the link edit form to open for the
     * current selection (used by the toolbar and selection bubble menu).
     */
    editRequestToken: number;
}

export function LinkBubbleMenu({ editor, editRequestToken }: Readonly<LinkBubbleMenuProps>) {
    const { t } = useLingui();
    const [editing, setEditing] = useState(false);
    const [previewDismissed, setPreviewDismissed] = useState(false);
    const [href, setHref] = useState('');
    const [openInNewTab, setOpenInNewTab] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    const editorState = useEditorState({
        editor,
        selector: context => ({
            isLink: context.editor.isActive('link'),
            href: context.editor.getAttributes('link').href as string | undefined,
        }),
    });

    useEffect(() => {
        if (editRequestToken === 0) {
            return;
        }
        const { state } = editor;
        const { from, to } = state.selection;

        const attrs = editor.getAttributes('link');
        let initialHref: string = attrs.href ?? '';
        if (!initialHref) {
            const selectedText = state.doc.textBetween(from, to);
            if (/^(https?:\/\/|www\.)/.test(selectedText)) {
                initialHref = selectedText;
            }
        }
        setHref(initialHref);
        setOpenInNewTab(attrs.target === '_blank');
        setEditing(true);
    }, [editRequestToken, editor]);

    const shouldShow = useCallback(
        ({ editor: e }: { editor: Editor }) => e.isEditable && e.isActive('link'),
        [],
    );

    // The bubble menu plugin hides the preview when the editor loses the focus. A click outside
    // the form happens while the form has the focus, so the preview is hidden here until the
    // editor gets the focus back.
    useEffect(() => {
        const showPreview = () => setPreviewDismissed(false);
        editor.on('focus', showPreview);
        return () => {
            editor.off('focus', showPreview);
        };
    }, [editor]);

    // A live rect with an element inside the editor, so the form follows the selection
    // when the editor or the page scrolls
    const getSelectionAnchor = useCallback(() => {
        const { view } = editor;
        const { node } = view.domAtPos(editor.state.selection.from);
        return {
            contextElement: node instanceof Element ? node : (node.parentElement ?? view.dom),
            getBoundingClientRect: () => {
                const { from, to } = editor.state.selection;
                return posToDOMRect(view, from, to);
            },
        };
    }, [editor]);

    const startEditingExistingLink = () => {
        const attrs = editor.getAttributes('link');
        setHref(attrs.href ?? '');
        setOpenInNewTab(attrs.target === '_blank');
        setEditing(true);
    };

    const applyLink = () => {
        const trimmed = href.trim();
        if (!trimmed) {
            editor.chain().focus().extendMarkRange('link').unsetLink().run();
        } else {
            const url = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
            editor
                .chain()
                .focus()
                .extendMarkRange('link')
                .setLink({
                    href: url,
                    target: openInNewTab ? '_blank' : '_self',
                    rel: openInNewTab ? 'noopener noreferrer' : undefined,
                })
                .run();
        }
        setEditing(false);
    };

    const removeLink = () => {
        editor.chain().focus().extendMarkRange('link').unsetLink().run();
        setEditing(false);
    };

    const cancelEdit = () => {
        setEditing(false);
        editor.chain().focus().run();
    };

    return (
        <>
            <BubbleMenu
                editor={editor}
                pluginKey="linkBubbleMenu"
                shouldShow={shouldShow}
                updateDelay={0}
                options={{ placement: 'bottom', offset: 6 }}
                // The plugin sets an inline `visibility`, so hiding the preview needs `!`
                className={cn(
                    'rounded-2xl bg-popover text-popover-foreground shadow-overlay',
                    (editing || previewDismissed) && 'invisible!',
                )}
                data-testid="link-bubble-menu"
            >
                <div className="flex max-w-[min(24rem,calc(100vw-1rem))] items-center gap-1 p-1">
                    <TextLink
                        href={editorState?.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-w-0 items-center gap-1.5 px-2 text-sm"
                    >
                        <ExternalLinkIcon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{editorState?.href}</span>
                    </TextLink>
                    <Separator orientation="vertical" />
                    <ToolbarButton label={t`Edit link`} onClick={startEditingExistingLink}>
                        <PencilIcon className="h-4 w-4" />
                    </ToolbarButton>
                    <ToolbarButton label={t`Remove link`} onClick={removeLink}>
                        <UnlinkIcon className="h-4 w-4" />
                    </ToolbarButton>
                </div>
            </BubbleMenu>
            <Popover
                open={editing}
                // The form has no trigger for Tab to continue from, so Tab stays in the form.
                // Base UI traps the focus only with a `Close` inside, which is the Cancel button.
                modal="trap-focus"
                onOpenChange={(open, { reason }) => {
                    if (open) {
                        return;
                    }
                    if (reason === 'escape-key' || reason === 'close-press') {
                        cancelEdit();
                    } else {
                        setEditing(false);
                        setPreviewDismissed(!editor.isFocused);
                    }
                }}
            >
                <PopoverContent
                    anchor={getSelectionAnchor}
                    initialFocus={inputRef}
                    // Cancel, Escape and Apply focus the editor, which restores its selection.
                    // A click outside keeps the focus where the user clicked.
                    finalFocus={false}
                    aria-label={t`Link`}
                    className="w-80 max-w-(--available-width) gap-2 p-3"
                >
                    <Input
                        ref={inputRef}
                        value={href}
                        onChange={e => setHref(e.target.value)}
                        placeholder="https://example.com"
                        aria-label={t`Link URL`}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                applyLink();
                            }
                        }}
                    />
                    <div className="flex items-center justify-between gap-2">
                        <Label className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
                            <Switch checked={openInNewTab} onCheckedChange={setOpenInNewTab} />
                            <Trans>Open in new tab</Trans>
                        </Label>
                        <div className="flex items-center gap-1">
                            <PopoverPrimitive.Close
                                render={<Button type="button" variant="ghost" size="sm" />}
                            >
                                <Trans>Cancel</Trans>
                            </PopoverPrimitive.Close>
                            <Button type="button" size="sm" onClick={applyLink}>
                                <CheckIcon className="h-4 w-4" />
                                <Trans>Apply</Trans>
                            </Button>
                        </div>
                    </div>
                </PopoverContent>
            </Popover>
        </>
    );
}
