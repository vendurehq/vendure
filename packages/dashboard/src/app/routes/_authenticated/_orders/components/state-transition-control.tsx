import { Button } from '@/vdb/components/ui/button.js';
import { ButtonGroup, ButtonGroupText } from '@/vdb/components/ui/button-group.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import type { Tone } from '@/vdb/components/ui/status-badge.js';
import { cn } from '@/vdb/lib/utils.js';
import { orderStateDictionary } from '@/vdb/utils/state-type.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { toneIcons } from '@vendure-io/ui/lib/tone-icons';
import { ChevronDown } from 'lucide-react';
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';

export type StateTransitionAction = {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    tone?: Tone;
    /** The target state's own icon, from the dictionary's `iconFor`. Leave it out for the icon of `tone`. */
    icon?: ReactNode;
    /** Marks an irreversible transition (e.g. cancel) so it renders with destructive styling. */
    destructive?: boolean;
};

type StateTransitionControlProps = {
    currentState: string;
    statesTranslationFunction: (state: string) => string;
    actions: StateTransitionAction[];
    isLoading?: boolean;
    /** Extra buttons that join the group between the state label and the state menu. */
    children?: ReactNode;
};

export function StateTransitionControl({
    currentState,
    statesTranslationFunction,
    actions,
    isLoading,
    children,
}: Readonly<StateTransitionControlProps>) {
    const { t } = useLingui();
    const currentTone = orderStateDictionary.toneFor(currentState);
    const currentIcon = orderStateDictionary.iconFor(currentState);
    const label = statesTranslationFunction(currentState);

    return (
        <ButtonGroup className="max-w-full">
            <ButtonGroupText className="min-w-0">
                <ToneIcon tone={currentTone} icon={currentIcon} />
                <span
                    className="truncate"
                    // Name the full state only when the label is cut off.
                    onPointerEnter={e => {
                        const el = e.currentTarget;
                        el.title = el.scrollWidth > el.clientWidth ? label : '';
                    }}
                >
                    {label}
                </span>
            </ButtonGroupText>
            {children}
            {actions.length > 0 && (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={
                            <Button
                                variant="outline"
                                size="icon"
                                disabled={isLoading}
                                aria-label={t`Change state`}
                                data-testid="state-transition-trigger"
                            />
                        }
                    >
                        <ChevronDown className="h-4 w-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="min-w-48">
                        {actions.map((action, index) => {
                            return (
                                <DropdownMenuItem
                                    key={action.label + index}
                                    onClick={action.onClick}
                                    variant={action.destructive ? 'destructive' : 'default'}
                                    disabled={action.disabled || isLoading}
                                >
                                    <ToneIcon
                                        tone={action.destructive ? 'critical' : (action.tone ?? 'neutral')}
                                        icon={action.destructive ? undefined : action.icon}
                                    />
                                    <Trans>{action.label}</Trans>
                                </DropdownMenuItem>
                            );
                        })}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </ButtonGroup>
    );
}

// The marker colour of each tone, as StatusBadge draws its icon.
// A local copy of the design system's marker colours: `@vendure-io/ui` keeps its tint
// recipes internal on purpose (OSS-1596), so this map stays here, in token classes only.
const toneIconColor: Record<Tone, string> = {
    neutral: 'text-neutral-text',
    info: 'text-info-text',
    success: 'text-success-text',
    warning: 'text-warning-text',
    critical: 'text-destructive-text',
    progress: 'text-info-text',
};

// `progress` spins its loader, as StatusBadge does.
const spinnerClass = 'animate-spin-slow motion-reduce:animate-none';

/**
 * The marker of a state, as StatusBadge draws it: the state's own icon from the dictionary
 * (`iconFor`), a still dot for `false` (pending), or the icon of its tone.
 */
function ToneIcon({ tone, icon }: Readonly<{ tone: Tone; icon?: ReactNode }>) {
    if (isValidElement(icon)) {
        const element = icon as ReactElement<{ className?: string; 'aria-hidden'?: boolean }>;
        return cloneElement(element, {
            'aria-hidden': true,
            className: cn('size-4 shrink-0', toneIconColor[tone], element.props.className),
        });
    }
    if (icon === false) {
        return (
            <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center">
                <span className={cn('size-1.5 rounded-full bg-current', toneIconColor[tone])} />
            </span>
        );
    }
    const Icon = toneIcons[tone];
    return (
        <Icon
            aria-hidden="true"
            className={cn('size-4', toneIconColor[tone], tone === 'progress' && spinnerClass)}
        />
    );
}
