import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/vdb/components/ui/sidebar.js';
import { useContentLanguages } from '@/vdb/hooks/use-content-languages.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans } from '@lingui/react/macro';
import { Languages } from 'lucide-react';
import { useState } from 'react';

import { ManageLanguagesDialog } from './manage-languages-dialog.js';

/**
 * @description
 * Picks the user's default content language, which lists and pages without their own language
 * use, and opens the "Manage languages" dialog. The languages come from
 * {@link useContentLanguages}. A detail page picks its own language on its translated fields.
 *
 * @docsCategory components
 * @docsPage ContentLanguageMenu
 * @since 4.0.0
 */
export function ContentLanguageMenu() {
    const { formatLanguageName } = useLocalFormat();
    const {
        languages,
        defaultContentLanguage: contentLanguage,
        setDefaultContentLanguage: setContentLanguage,
    } = useContentLanguages();
    const [showManageLanguages, setShowManageLanguages] = useState(false);

    return (
        <>
            <SidebarMenu>
                <SidebarMenuItem>
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={<SidebarMenuButton size="sm" data-testid="content-language-menu" />}
                        >
                            <Languages className="size-4 shrink-0" />
                            <span className="truncate text-xs">
                                <Trans>Content:</Trans> {formatLanguageName(contentLanguage)}
                            </span>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="min-w-56">
                            {languages.map(({ code, label }) => (
                                <DropdownMenuItem
                                    key={code}
                                    onClick={() => setContentLanguage(code)}
                                    className={`gap-2 p-2 ${contentLanguage === code ? 'bg-accent' : ''}`}
                                >
                                    <span className="text-xs font-medium w-9">{code.toUpperCase()}</span>
                                    <span className="truncate flex-1">{label}</span>
                                </DropdownMenuItem>
                            ))}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => setShowManageLanguages(true)}
                                className="gap-2 p-2"
                            >
                                <Languages className="size-4" />
                                <Trans>Manage Languages</Trans>
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </SidebarMenuItem>
            </SidebarMenu>
            <ManageLanguagesDialog open={showManageLanguages} onClose={() => setShowManageLanguages(false)} />
        </>
    );
}
