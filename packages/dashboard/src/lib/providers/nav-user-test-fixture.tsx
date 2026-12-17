import { Button } from '@/vdb/components/ui/button.js';
import React from 'react';

// Test-only stand-ins for the parts of the account menu in NavUser. The menu content is in a closed
// popup, so tests render each part inline, and the entries are on the page without opening it.

type PassthroughProps = { children?: React.ReactNode; render?: React.ReactElement };

/** Renders its children, or its `render` element with the children inside. */
export function Passthrough({ children, render }: PassthroughProps) {
    return render ? React.cloneElement(render, undefined, children) : <>{children}</>;
}

/** A menu item without a `render` element is a button, so a test can select it. */
function MenuItem({ children, render, onClick }: PassthroughProps & { onClick?: () => void }) {
    return render ? (
        <Passthrough render={render}>{children}</Passthrough>
    ) : (
        <Button onClick={onClick}>{children}</Button>
    );
}

export const dropdownMenu = {
    DropdownMenu: Passthrough,
    DropdownMenuContent: Passthrough,
    DropdownMenuGroup: Passthrough,
    DropdownMenuItem: MenuItem,
    DropdownMenuLabel: Passthrough,
    DropdownMenuRadioGroup: Passthrough,
    DropdownMenuRadioItem: Passthrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuSub: Passthrough,
    DropdownMenuSubContent: Passthrough,
    DropdownMenuSubTrigger: Passthrough,
    DropdownMenuTrigger: Passthrough,
};

export const sidebar = {
    SidebarMenu: Passthrough,
    SidebarMenuItem: Passthrough,
    useSidebar: () => ({ isMobile: false, state: 'expanded' }),
};

export const dialog = { Dialog: Passthrough, DialogTrigger: Passthrough };
