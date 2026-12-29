import { DescriptionList, DescriptionListItem } from '@/vdb/components/ui/description-list.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/vdb/components/ui/field.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import { Switch } from '@/vdb/components/ui/switch.js';
import { useDashboardExtensions } from '@/vdb/framework/extension-api/use-dashboard-extensions.js';
import {
    getNavMenuConfig,
    NavMenuItem,
    NavMenuSection,
} from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { formatShortcut } from '@/vdb/keyboard-shortcut.js';
import { KeyboardShortcutsContext } from '@/vdb/providers/keyboard-shortcuts-context.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { HotkeysProvider, useHotkey } from '@tanstack/react-hotkeys';
import { hasPageKeyboard } from '@vendure-io/ui/lib/shortcut-layers';
import * as React from 'react';

import { useNavigationShortcuts, useSingleKeyShortcuts } from './use-navigation-shortcuts.js';

const NO_SECTIONS: Array<NavMenuSection | NavMenuItem> = [];

/**
 * Applies the "Single-key shortcuts" setting to the shortcuts of the app, and holds the shortcut
 * help, which `?`, the user menu and the command palette open.
 */
export function KeyboardShortcutsProvider({ children }: Readonly<{ children: React.ReactNode }>) {
    const singleKeys = useSingleKeyShortcuts();
    const [open, setOpen] = React.useState(false);
    const openHelp = React.useCallback(() => setOpen(true), []);

    useHotkey('?', openHelp, { enabled: hasPageKeyboard, ignoreDefaultPrevented: true });

    return (
        <HotkeysProvider suspendCharacterKeys={!singleKeys}>
            <KeyboardShortcutsContext.Provider value={openHelp}>
                {children}
                <Dialog open={open} onOpenChange={setOpen}>
                    <KeyboardShortcutsHelp />
                </Dialog>
            </KeyboardShortcutsContext.Provider>
        </HotkeysProvider>
    );
}

function KeyboardShortcutsHelp() {
    const popupRef = React.useRef<HTMLDivElement>(null);
    return (
        // The popup takes the focus, not the switch: an Enter or Space that is still down from
        // opening the help must not change the setting.
        <DialogContent ref={popupRef} initialFocus={popupRef}>
            <DialogHeader>
                <DialogTitle>
                    <Trans>Keyboard shortcuts</Trans>
                </DialogTitle>
                <DialogDescription className="sr-only">
                    <Trans>The shortcuts that work on this page.</Trans>
                </DialogDescription>
            </DialogHeader>
            <KeyboardShortcutsList />
        </DialogContent>
    );
}

function KeyboardShortcutsList() {
    const { t, i18n } = useLingui();
    const { setSingleKeyShortcuts } = useUserSettings();
    const singleKeys = useSingleKeyShortcuts();
    const { extensionsLoaded } = useDashboardExtensions();
    const shortcuts = useNavigationShortcuts(extensionsLoaded ? getNavMenuConfig().sections : NO_SECTIONS);
    const switchId = React.useId();

    return (
        <div className="flex flex-col gap-4 text-sm">
            <DescriptionList orientation="horizontal">
                <DescriptionListItem label={t`Search the Dashboard`}>
                    <Kbd>{formatShortcut('mod+K')}</Kbd>
                </DescriptionListItem>
                <DescriptionListItem label={t`Toggle sidebar`}>
                    <Kbd>{formatShortcut('mod+B')}</Kbd>
                </DescriptionListItem>
                {singleKeys ? (
                    <DescriptionListItem label={t`Keyboard shortcuts`}>
                        <Kbd>?</Kbd>
                    </DescriptionListItem>
                ) : null}
                {[...shortcuts].map(([letter, item]) => {
                    const key = letter.toUpperCase();
                    return (
                        <DescriptionListItem key={item.id} label={i18n.t(item.title)}>
                            <Trans>
                                Hold <Kbd>G</Kbd>, then press <Kbd>{key}</Kbd>
                            </Trans>
                        </DescriptionListItem>
                    );
                })}
            </DescriptionList>
            <Field orientation="horizontal">
                <FieldContent>
                    <FieldLabel htmlFor={switchId}>
                        <Trans>Single-key shortcuts</Trans>
                    </FieldLabel>
                    <FieldDescription>
                        {singleKeys ? (
                            <Trans>
                                Shortcuts that use only letters, digits or symbols. Turn them off if they
                                start by accident.
                            </Trans>
                        ) : (
                            <Trans>Shortcuts that use only letters, digits or symbols are off.</Trans>
                        )}
                    </FieldDescription>
                </FieldContent>
                <Switch id={switchId} checked={singleKeys} onCheckedChange={setSingleKeyShortcuts} />
            </Field>
        </div>
    );
}
