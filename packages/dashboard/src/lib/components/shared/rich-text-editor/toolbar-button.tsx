import { type ComponentProps } from 'react';
import { formatShortcut } from '../../../keyboard-shortcut.js';
import { Kbd } from '../../ui/kbd.js';
import { Toggle } from '../../ui/toggle.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip.js';
export { formatShortcut } from '../../../keyboard-shortcut.js';

/**
 * A toolbar control that runs an action instead of holding a state. It is a Toggle that is never
 * pressed, so it looks like the toggles beside it: the icon-only Button sizes keep the icon at
 * full strength, and Toggle dims it. `aria-pressed` is removed, so it is a plain button to a
 * screen reader. The fill while its popup is open is the one the ghost Button has.
 */
export function ToolbarAction(props: Readonly<ComponentProps<typeof Toggle>>) {
    return <Toggle {...props} pressed={false} aria-pressed={undefined} className="aria-expanded:bg-muted" />;
}

export interface ToolbarButtonProps {
    label: string;
    shortcut?: string;
    /** When provided, the button renders as a toggle with aria-pressed semantics */
    isActive?: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: React.ReactNode;
}

export function ToolbarButton({
    label,
    shortcut,
    isActive,
    disabled,
    onClick,
    children,
}: Readonly<ToolbarButtonProps>) {
    const control =
        isActive !== undefined ? (
            <Toggle
                pressed={isActive}
                onPressedChange={() => onClick()}
                aria-label={label}
                disabled={disabled}
            />
        ) : (
            <ToolbarAction onClick={() => onClick()} aria-label={label} disabled={disabled} />
        );

    return (
        <Tooltip>
            <TooltipTrigger render={control}>{children}</TooltipTrigger>
            <TooltipContent>
                <span className="flex items-center gap-1.5">
                    {label}
                    {shortcut ? <Kbd>{formatShortcut(shortcut)}</Kbd> : null}
                </span>
            </TooltipContent>
        </Tooltip>
    );
}
