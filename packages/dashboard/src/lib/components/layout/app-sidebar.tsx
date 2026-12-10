import { NavMain } from '@/vdb/components/layout/nav-main.js';
import { NavUser } from '@/vdb/components/layout/nav-user.js';
import {
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarHeader,
    SidebarRail,
} from '@/vdb/components/ui/sidebar.js';
import { useDashboardExtensions } from '@/vdb/framework/extension-api/use-dashboard-extensions.js';
import { getNavMenuConfig } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { isShellWithoutStoreSwitcher } from '@/vdb/utils/shell-without-store-switcher.js';
import * as React from 'react';
import { ContentLanguageMenu } from './content-language-menu.js';
import { MarketPicker } from './market-picker.js';
import { ScopeSwitcher } from './scope-switcher.js';

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
    const { extensionsLoaded } = useDashboardExtensions();
    const { sections } = getNavMenuConfig();

    return (
        extensionsLoaded && (
            <Sidebar collapsible="icon" variant="sidebar" {...props} side="start">
                {isShellWithoutStoreSwitcher() ? null : (
                    <SidebarHeader>
                        <ScopeSwitcher />
                        <MarketPicker />
                        <ContentLanguageMenu />
                    </SidebarHeader>
                )}
                <SidebarContent>
                    <NavMain items={sections} />
                </SidebarContent>
                <SidebarFooter>
                    <NavUser />
                </SidebarFooter>
                <SidebarRail />
            </Sidebar>
        )
    );
}
