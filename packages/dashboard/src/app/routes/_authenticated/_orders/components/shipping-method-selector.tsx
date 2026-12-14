import { Money } from '@/vdb/components/data-display/money.js';
import { Field, FieldLabel } from '@/vdb/components/ui/field.js';
import { RadioGroup, RadioGroupItem } from '@/vdb/components/ui/radio-group.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import {
    ChoiceCardContent,
    ChoiceCardDescription,
    ChoiceCardTitle,
} from '@vendure-io/ui/components/molecules/choice-card';
import { interactiveCardVariants } from '@vendure-io/ui/components/molecules/interactive-card';
import { SkeletonLine } from '@vendure-io/ui/components/molecules/state-views/skeleton-parts';
import { Truck } from 'lucide-react';

import { draftOrderEligibleShippingMethodsDocument } from '../orders.graphql.js';
import type { ShippingMethodSelection } from '../utils/order-utils.js';

type ShippingMethodQuote = ResultOf<
    typeof draftOrderEligibleShippingMethodsDocument
>['eligibleShippingMethodsForDraftOrder'][number];

// The layout of a method card, shared with its skeleton so the skeleton keeps the card's shape
const methodCardLayout = 'flex items-start gap-2.5 p-3 text-start';
const methodGridLayout = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4';

interface ShippingMethodSelectorProps {
    eligibleShippingMethods: ShippingMethodQuote[];
    /** The request for the eligible methods is running and has no answer yet */
    isLoading?: boolean;
    /** The request for the eligible methods failed */
    error?: Error | null;
    onRetry?: () => void;
    selectedShippingMethodId?: string;
    selectedShippingOptionCode?: string | null;
    currencyCode: string;
    onSelect: (selection: ShippingMethodSelection) => void;
}

export function ShippingMethodSelector({
    eligibleShippingMethods,
    selectedShippingMethodId,
    selectedShippingOptionCode,
    currencyCode,
    onSelect,
    isLoading = false,
    error,
    onRetry,
}: Readonly<ShippingMethodSelectorProps>) {
    const { t } = useLingui();
    // Methods already on screen stay while they refetch, so a change to the order does not blank them
    if (!eligibleShippingMethods?.length) {
        if (error) {
            return (
                <ErrorState
                    size="sm"
                    title={t`Something went wrong`}
                    onRetry={onRetry}
                    retryLabel={t`Try again`}
                />
            );
        }
        if (isLoading) {
            return <ShippingMethodSkeleton />;
        }
        return <EmptyState size="sm" icon={<Truck />} title={<Trans>No shipping methods available</Trans>} />;
    }
    return (
        <RadioGroup
            aria-label={t`Shipping method`}
            value={selectedShippingMethodId ?? null}
            // A new method starts on its cheapest option
            onValueChange={id => onSelect({ shippingMethodId: id as string })}
            className={methodGridLayout}
        >
            {eligibleShippingMethods.map(method => {
                const isSelected = selectedShippingMethodId === method.id;
                // A method whose calculator returns a single result has a single option
                const hasOptions = method.options.length > 1;
                const radioId = `shipping-method-${method.id}`;
                return (
                    // A method card holds its own option radios, so it cannot be a ChoiceCard (a radio
                    // inside a radio). It takes the ChoiceCard look instead: the shared interactive
                    // card surface, the small ChoiceCard padding and its text parts.
                    <div
                        key={method.id}
                        data-slot="shipping-method-card"
                        className={cn(
                            interactiveCardVariants(),
                            methodCardLayout,
                            // The card shows the focus of its method radio, as a choice card does
                            'has-[>[role=radio]:focus-visible]:outline-solid has-[>[role=radio]:focus-visible]:outline-2 has-[>[role=radio]:focus-visible]:outline-offset-2 has-[>[role=radio]:focus-visible]:outline-ring',
                            // The 2px primary edge of a selected choice card: the border and one inset pixel
                            isSelected && 'border-primary hover:border-primary inset-ring inset-ring-primary',
                        )}
                        onKeyDown={event => {
                            // Enter on the method radio selects the method, as on an address card.
                            // The method radio is the card's only key source: the option radios
                            // stop their key events.
                            if (event.key !== 'Enter') return;
                            event.preventDefault();
                            if (!isSelected) {
                                onSelect({ shippingMethodId: method.id });
                            }
                        }}
                        onClick={event => {
                            // The radio and its label select the method themselves
                            if ((event.target as HTMLElement).closest('[role="radio"], label')) return;
                            // Clicking the card of the selected method must not reset the chosen
                            // option to the cheapest one
                            if (!(isSelected && hasOptions)) {
                                onSelect({ shippingMethodId: method.id });
                            }
                        }}
                    >
                        {/* The background of a choice card radio indicator */}
                        <RadioGroupItem
                            value={method.id}
                            id={radioId}
                            className="mt-0.5 bg-background focus-visible:outline-none dark:bg-background"
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-2">
                            <ChoiceCardContent>
                                <ChoiceCardTitle>
                                    <label htmlFor={radioId} className="cursor-pointer">
                                        {method.name}
                                    </label>
                                </ChoiceCardTitle>
                                {method.description && (
                                    <ChoiceCardDescription>{method.description}</ChoiceCardDescription>
                                )}
                            </ChoiceCardContent>
                            {hasOptions ? (
                                <ShippingOptionRadioGroup
                                    method={method}
                                    value={isSelected ? (selectedShippingOptionCode ?? '') : ''}
                                    currencyCode={currencyCode}
                                    onSelect={onSelect}
                                />
                            ) : (
                                <div className="flex items-center justify-between">
                                    <span className="text-sm font-medium">
                                        <Trans>Price</Trans>
                                    </span>
                                    <Money value={method.priceWithTax} currency={currencyCode} />
                                </div>
                            )}
                        </div>
                    </div>
                );
            })}
        </RadioGroup>
    );
}

// Two method cards with a single price, the most common shape, so the area keeps its height
// when the methods arrive
function ShippingMethodSkeleton() {
    return (
        <LoadingState>
            <div className={methodGridLayout}>
                {Array.from({ length: 2 }).map((_, i) => (
                    // The `link` target draws the card surface without the hover and press of a control
                    <div
                        key={i}
                        data-skeleton="shipping-method-card"
                        aria-hidden="true"
                        className={cn(interactiveCardVariants({ target: 'link' }), methodCardLayout)}
                    >
                        <Skeleton className="mt-0.5 size-4 shrink-0 rounded-full" />
                        <div className="flex min-w-0 flex-1 flex-col gap-2 text-sm">
                            <SkeletonLine className="w-28" />
                            <div className="flex items-center justify-between">
                                <SkeletonLine className="w-10" />
                                <SkeletonLine className="w-12" />
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        </LoadingState>
    );
}

function ShippingOptionRadioGroup({
    method,
    value,
    currencyCode,
    onSelect,
}: Readonly<{
    method: ShippingMethodQuote;
    value: string;
    currencyCode: string;
    onSelect: (selection: ShippingMethodSelection) => void;
}>) {
    return (
        <RadioGroup
            value={value}
            aria-label={method.name}
            // Choosing an option must not also trigger the card's click, which selects the cheapest option
            onClick={event => event.stopPropagation()}
            // The arrow keys move between the options, not between the methods around them
            onKeyDown={event => event.stopPropagation()}
            onValueChange={code =>
                onSelect({ shippingMethodId: method.id, shippingOptionCode: code as string })
            }
            className="gap-2"
        >
            {method.options.map(option => {
                const id = `shipping-option-${method.id}-${option.code}`;
                return (
                    <Field key={option.code} orientation="horizontal" className="gap-2">
                        <RadioGroupItem value={option.code ?? ''} id={id} />
                        <FieldLabel htmlFor={id} className="flex-1 justify-between font-normal">
                            <span>{option.name ?? option.code}</span>
                            <Money value={option.priceWithTax} currency={currencyCode} />
                        </FieldLabel>
                    </Field>
                );
            })}
        </RadioGroup>
    );
}
