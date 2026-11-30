import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/vdb/components/ui/dialog.js';
import { StatusBadge, statusBadgeVariants } from '@/vdb/components/ui/status-badge.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useServerConfig } from '@/vdb/hooks/use-server-config.js';
import { cn } from '@/vdb/lib/utils.js';
import { isDestructiveTransition, orderStateDictionary } from '@/vdb/utils/state-type.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { ArrowRight, Workflow } from 'lucide-react';
import { useMemo } from 'react';

interface OrderProcessDialogProps {
    currentState: string;
}

export function OrderProcessDialog({ currentState }: Readonly<OrderProcessDialogProps>) {
    const { t } = useLingui();
    const { getTranslatedOrderState } = useDynamicTranslations();
    const serverConfig = useServerConfig();
    const orderProcess = serverConfig?.orderProcess ?? [];

    const nextStates = useMemo(() => {
        const nextSet = new Set<string>();
        for (const state of orderProcess) {
            if (state.name === currentState) {
                for (const to of state.to) {
                    nextSet.add(to);
                }
            }
        }
        return nextSet;
    }, [orderProcess, currentState]);

    if (orderProcess.length === 0) return null;

    return (
        <Dialog>
            <DialogTrigger
                render={
                    <Button
                        variant="outline"
                        size="icon"
                        aria-label={t`View order process`}
                    />
                }
            >
                <Workflow className="h-4 w-4" />
            </DialogTrigger>
            <DialogContent size="xl" className="max-h-[85vh] overflow-hidden flex flex-col">
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Order process</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            All possible order states and their transitions. The current state is
                            highlighted.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <div className="overflow-auto flex-1 -mx-6 px-6 pb-2">
                    <div className="space-y-2">
                        {orderProcess.map(state => {
                            const tone = orderStateDictionary.toneFor(state.name);
                            const isCurrent = state.name === currentState;
                            const isNext = nextStates.has(state.name);

                            return (
                                <div key={state.name} className="flex items-start gap-3">
                                    <div
                                        className={cn(
                                            // The box is a large StatusBadge chip of the state's tone, so it
                                            // and the pills of the same state share one fill, edge and label
                                            statusBadgeVariants({ tone, size: 'lg' }),
                                            'flex h-auto w-52 flex-shrink-0 justify-start whitespace-normal py-2 text-sm',
                                            isCurrent &&
                                                'ring-2 ring-primary ring-offset-2 ring-offset-background',
                                            // Dashed edge for reachable next states, excluding
                                            // hard-failure states and destructive (irreversible)
                                            // transitions like cancel to avoid visually suggesting them.
                                            // The chip's edge is an inset ring, which cannot be dashed,
                                            // so a dashed outline in the same tone mix replaces it.
                                            isNext &&
                                                !isCurrent &&
                                                tone !== 'critical' &&
                                                !isDestructiveTransition(state.name) &&
                                                'inset-ring-0 outline-dashed outline-(color:--status-tone)/34',
                                        )}
                                    >
                                        {getTranslatedOrderState(state.name)}
                                    </div>
                                    {state.to.length > 0 && (
                                        <div className="flex gap-2 min-h-9">
                                            <ArrowRight className="h-4 w-4 flex-shrink-0 text-muted-foreground mt-1.5" />
                                            <div className="flex flex-wrap gap-1 items-start">
                                                {state.to.map(target => {
                                                    const targetTone = orderStateDictionary.toneFor(target);
                                                    const isTargetCurrent = target === currentState;
                                                    return (
                                                        <StatusBadge
                                                            key={target}
                                                            tone={targetTone}
                                                            icon={false}
                                                            // A chip label is already medium, so the current
                                                            // state steps up to bold to stand out
                                                            className={cn(isTargetCurrent && 'font-bold')}
                                                        >
                                                            {getTranslatedOrderState(target)}
                                                        </StatusBadge>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
