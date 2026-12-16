import { type Messages, setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, getByLabelText, getByRole, getByText } from '@testing-library/dom';
import { userEvent } from '@testing-library/user-event';
import { act, cloneElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { Order } from '../utils/order-types.js';
import { type UseModifyOrderReturn, useModifyOrder } from '../utils/use-modify-order.js';

import { OrderModificationPreviewDialog } from './order-modification-preview-dialog.js';

// Every modifyOrder request, answered only when a test releases it
const server = vi.hoisted(() => ({
    requests: [] as Array<{ input: any; answer: (result: unknown) => void; fail: (error: Error) => void }>,
}));
// What each click handler returned, so a test can await the confirmation
const clicks = vi.hoisted(() => [] as unknown[]);
// Each commit which shows a preview: the request it answers, and whether Confirm is enabled
const shown = vi.hoisted(() => [] as Array<{ request: number; confirm: boolean }>);
// Each commit which shows an error alert: its test id
const alerts = vi.hoisted(() => [] as Array<string | null>);
// The onOpenChange of the dialog on screen, which Escape, the backdrop and the close buttons call
const dialog = vi.hoisted(() => ({ onOpenChange: (_open: boolean) => {} }));
// The onChange of the promotion choice on screen
const promotionChoice = vi.hoisted(() => ({ onChange: (_value: 'keep' | 'reapply') => {} }));

vi.mock('@/vdb/graphql/api.js', () => ({
    api: {
        mutate: () => (variables: { input: unknown }) =>
            new Promise((answer, fail) => server.requests.push({ input: variables.input, answer, fail })),
    },
}));
vi.mock('@/vdb/framework/document-introspection/add-custom-fields.js', () => ({
    addCustomFields: (document: unknown) => document,
}));
vi.mock('@/vdb/hooks/use-custom-field-config.js', () => ({ useCustomFieldConfig: () => [] }));
vi.mock('@/vdb/hooks/use-local-format.js', () => ({
    useLocalFormat: () => ({ formatCurrency: (value: number) => String(value) }),
}));
vi.mock('@/vdb/components/ui/dialog.js', () => {
    const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
    return {
        Dialog: ({
            open,
            onOpenChange,
            children,
        }: {
            open: boolean;
            onOpenChange: (open: boolean) => void;
            children?: ReactNode;
        }) => {
            dialog.onOpenChange = onOpenChange;
            return open ? (
                <div role="dialog" onKeyDown={event => event.key === 'Escape' && onOpenChange(false)}>
                    {children}
                </div>
            ) : null;
        },
        // As Base UI: the click handler of the button, then the dialog closes
        DialogClose: ({
            render,
            children,
        }: {
            render: ReactElement<{ onClick?: (event: unknown) => unknown }>;
            children?: ReactNode;
        }) =>
            cloneElement(
                render,
                {
                    onClick: (event: unknown) => {
                        const result = render.props.onClick?.(event);
                        dialog.onOpenChange(false);
                        return result;
                    },
                },
                children,
            ),
        DialogContent: Part,
        DialogDescription: Part,
        DialogFooter: Part,
        DialogHeader: Part,
        DialogTitle: (props: ComponentProps<'h2'>) => <h2 {...props} />,
    };
});
// As the Base UI button: disabled with focusableWhenDisabled, it keeps the focus and ignores clicks
vi.mock('@/vdb/components/ui/button.js', () => ({
    Button: ({
        onClick,
        variant: _variant,
        disabled,
        focusableWhenDisabled,
        ...props
    }: ComponentProps<'button'> & { variant?: string; focusableWhenDisabled?: boolean }) => {
        const inert = !!disabled && !!focusableWhenDisabled;
        return (
            <button
                {...props}
                disabled={!!disabled && !focusableWhenDisabled}
                aria-disabled={inert || undefined}
                onClick={event => {
                    if (!inert) clicks.push(onClick?.(event));
                }}
            />
        );
    },
}));
vi.mock('@/vdb/components/ui/card.js', () => {
    const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
    return { Card: Part, CardContent: Part, CardHeader: Part, CardTitle: Part };
});
vi.mock('@/vdb/components/ui/form.js', () => ({
    Form: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@/vdb/components/ui/textarea.js', () => ({ Textarea: () => null }));
vi.mock('@/vdb/components/shared/form-field-wrapper.js', () => ({ FormFieldWrapper: () => null }));
vi.mock('@/vdb/components/data-input/money-input.js', () => ({
    MoneyInput: (props: { value: number; onChange: (value: number) => void; disabled?: boolean }) => (
        <input
            aria-label="Refund amount"
            disabled={props.disabled}
            value={props.value}
            onChange={event => props.onChange(Number(event.target.value))}
        />
    ),
}));
// The preview order: its total and the request it answers
vi.mock('./order-table.js', async () => {
    const { useLayoutEffect } = await import('react');
    return {
        OrderTable: ({ order }: { order: { totalWithTax: number; request: number } }) => {
            // After the DOM of the commit is updated, so the Confirm button is the one on screen
            useLayoutEffect(() => {
                const confirm = Array.from(document.querySelectorAll('button')).find(
                    b => b.textContent === 'Confirm',
                );
                shown.push({
                    request: order.request,
                    confirm: confirm?.disabled === false && !confirm.hasAttribute('aria-disabled'),
                });
            });
            return <div data-testid="preview">{`${order.totalWithTax} from request ${order.request}`}</div>;
        },
    };
});
// The problems, by their messages. Each error alert renders it, so it records the commits of each alert.
vi.mock('./order-pricing-status.js', async () => {
    const { useLayoutEffect, useRef } = await import('react');
    return {
        PricingProblemList: ({ problems }: { problems: Array<{ message: string }> }) => {
            const probe = useRef<HTMLSpanElement>(null);
            useLayoutEffect(() => {
                alerts.push(probe.current?.closest('[data-testid]')?.getAttribute('data-testid') ?? null);
            });
            return (
                <>
                    <span ref={probe} hidden />
                    {problems.map(problem => (
                        <p key={problem.message}>{problem.message}</p>
                    ))}
                </>
            );
        },
    };
});
vi.mock('./promotion-freeze-choice.js', () => ({
    PromotionFreezeChoice: ({
        onChange,
        disabled,
    }: {
        onChange: (value: 'keep' | 'reapply') => void;
        disabled?: boolean;
    }) => {
        promotionChoice.onChange = onChange;
        return (
            <>
                <button type="button" disabled={disabled} onClick={() => onChange('keep')}>
                    Keep the discounts
                </button>
                <button type="button" disabled={disabled} onClick={() => onChange('reapply')}>
                    Re-apply the promotions
                </button>
            </>
        );
    },
}));

const catalogs = import.meta.glob<{ messages: Messages }>('/src/i18n/locales/en.po', { eager: true });

type Quantities = { shirt: number; mug: number };
const prices: Quantities = { shirt: 1000, mug: 500 };
const totalOf = (q: Quantities) => q.shirt * prices.shirt + q.mug * prices.mug;

/** The order in the Modifying state, with these saved quantities */
function savedOrder(q: Quantities, { payments = [] as object[], couponCodes = [] as string[] } = {}): Order {
    const line = (id: keyof Quantities) => ({ id, quantity: q[id], group: null });
    return {
        id: 'order-1',
        state: 'Modifying',
        currencyCode: 'USD',
        couponCodes,
        payments,
        lines: [line('shirt'), line('mug')],
        lineGroups: [],
        totalWithTax: totalOf(q),
    } as unknown as Order;
}

/** The line changes of a request, as "shirt=12 mug=7" */
const linesOf = (input: any) =>
    (input.adjustOrderLines ?? []).map((l: any) => `${l.orderLineId}=${l.quantity}`).join(' ');

function renderPreview(saved: Order, { divergent = false, discardOnSave = false } = {}) {
    server.requests = [];
    const i18n = setupI18n({ locale: 'en', messages: { en: catalogs['/src/i18n/locales/en.po'].messages } });
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const onResolve = vi.fn();
    const onOpenChange = vi.fn();
    const onConfirmingChange = vi.fn();
    let modify: UseModifyOrderReturn | undefined;
    shown.length = 0;
    alerts.length = 0;
    clicks.length = 0;
    const confirmButton = () =>
        Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Confirm');
    const preview = () => container.querySelector('[data-testid=preview]')?.textContent ?? null;
    onTestFinished(() => {
        act(() => root.unmount());
        container.remove();
        queryClient.clear();
        vi.unstubAllGlobals();
    });

    function Harness({ order, open }: Readonly<{ order: Order; open: boolean }>) {
        modify = useModifyOrder(order);
        const { discardSavedChanges } = modify;
        return (
            <OrderModificationPreviewDialog
                open={open}
                onOpenChange={onOpenChange}
                onConfirmingChange={onConfirmingChange}
                orderSnapshot={order}
                modifyOrderInput={modify.modifyOrderInput}
                onResolve={saved => {
                    onResolve(saved);
                    // As the page does
                    if (discardOnSave && saved) {
                        discardSavedChanges(saved.input, saved.order);
                    }
                }}
            />
        );
    }

    let current = { order: saved, open: false };
    const render = (next: Partial<typeof current>) => {
        current = { ...current, ...next };
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <QueryClientProvider client={queryClient}>
                        <Harness order={current.order} open={current.open} />
                    </QueryClientProvider>
                </I18nProvider>,
            ),
        );
    };
    render({});

    const answered = new Set<number>();
    /** Answers the requests, priced from the order saved now. Kept discounts cost 100 less. */
    async function release(...numbers: number[]) {
        await act(async () => {
            // Until the requests to answer are sent: React Query sends them after a tick
            await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(Math.max(...numbers)));
            for (const n of numbers) {
                answered.add(n);
                const { input, answer } = server.requests[n];
                const q = { ...savedQuantities(current.order) };
                for (const l of input.adjustOrderLines ?? []) {
                    q[l.orderLineId as keyof Quantities] = l.quantity;
                }
                const kept = divergent && input.options?.freezePromotions;
                const discount = {
                    adjustmentSource: 'PROMOTION:1',
                    description: 'Promotion',
                    amountWithTax: kept ? -100 : 0,
                };
                answer({
                    modifyOrder: {
                        ...savedOrder(q),
                        __typename: 'Order',
                        totalWithTax: totalOf(q) - (kept ? 100 : 0),
                        discounts: divergent ? [discount] : [],
                        request: n,
                    },
                });
            }
            await settled();
        });
    }
    /** Settles one request: fails it, as the network does, or answers it with this result */
    async function settle(n: number, outcome: { error: Error } | { result: unknown }) {
        await act(async () => {
            await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(n));
            answered.add(n);
            if ('error' in outcome) {
                server.requests[n].fail(outcome.error);
            } else {
                server.requests[n].answer(outcome.result);
            }
            await settled();
        });
    }
    /** Until the answered requests are settled, and React Query has told its observers */
    async function settled() {
        const pending = () => queryClient.getMutationCache().findAll({ status: 'pending' }).length;
        await vi.waitFor(() => expect(pending()).toBe(server.requests.length - answered.size));
        await new Promise(resolve => setTimeout(resolve, 0));
    }

    return {
        render,
        release,
        settle,
        preview,
        /** The requests answered by the previews shown since the last call */
        shownSince: (start: number) => shown.slice(start).map(s => s.request),
        shownCount: () => shown.length,
        onResolve,
        onOpenChange,
        onConfirmingChange,
        confirmEnabled: () =>
            confirmButton()?.disabled === false && !confirmButton()?.hasAttribute('aria-disabled'),
        confirmButton,
        /** The error result of the confirmation shown in the dialog */
        rejection: () =>
            container.querySelector('[data-testid=order-modification-confirm-error]')?.textContent ?? null,
        /** The error alerts shown by the commits since the last call */
        alertsSince: (start: number) => alerts.slice(start),
        alertCount: () => alerts.length,
        /** The error of the preview shown in the dialog */
        previewError: () =>
            container.querySelector('[data-testid=order-modification-error]')?.textContent ?? null,
        /** The input of each request sent */
        inputs: () => server.requests.map(r => r.input),
        /** Clicks Confirm, and returns what its click handler returned, when it was called */
        confirm: () => {
            const before = clicks.length;
            act(() => confirmButton()?.click());
            return clicks.length > before ? clicks.at(-1) : undefined;
        },
        edit: (lineId: keyof Quantities, quantity: number) =>
            act(() => modify?.adjustLine({ lineId, quantity, customFields: undefined })),
        applyCouponCode: (couponCode: string) => act(() => modify?.applyCouponCode({ couponCode })),
        removeCouponCode: (couponCode: string) => act(() => modify?.removeCouponCode({ couponCode })),
        hasModifications: () => modify?.hasModifications,
        /** The pending modification */
        modification: () => modify?.modifyOrderInput,
        /** The coupon codes of each request sent */
        couponCodesSent: () => server.requests.map(r => r.input.couponCodes),
        /** The requests sent, once every mutation started so far has sent its request */
        requests: async () => {
            const started = () => queryClient.getMutationCache().getAll().length;
            await act(() => vi.waitFor(() => expect(server.requests.length).toBe(started())));
            return server.requests.map(r => `${r.input.dryRun ? 'preview' : 'confirm'} ${linesOf(r.input)}`);
        },
        container,
    };
}

function savedQuantities(order: Order): Quantities {
    const quantity = (id: string) => order.lines.find(l => l.id === id)?.quantity ?? 0;
    return { shirt: quantity('shirt'), mug: quantity('mug') };
}

// The message the server sends with it, although it saved nothing
const insufficientStock = {
    modifyOrder: {
        __typename: 'InsufficientStockError',
        errorCode: 'INSUFFICIENT_STOCK_ERROR',
        message: 'Only 2 items were added to the order due to insufficient stock',
    },
};
const notEnoughStock = 'There is not enough stock for the requested quantity.';
const orderLimit = {
    modifyOrder: {
        __typename: 'OrderLimitError',
        errorCode: 'ORDER_LIMIT_ERROR',
        message: 'Cannot add items. An order may consist of a maximum of 10 items',
    },
};
const pricingEstimate = {
    modifyOrder: {
        __typename: 'OrderPricingEstimateError',
        errorCode: 'ORDER_PRICING_ESTIMATE_ERROR',
        message: 'The order could not be priced',
        problems: [
            { code: 'NO_PRICE', message: 'No price for the mug', orderLineId: 'mug', shippingLineId: null },
        ],
    },
};
const payment = { id: 'p1', method: 'card', transactionId: 't1', amount: 100000 };

/** Changes the shirt to 12 and the mug to 7, and shows the preview of both changes */
async function previewOfBoth() {
    const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
    view.edit('shirt', 12);
    view.edit('mug', 7);
    view.render({ open: true });
    await view.release(0, 1);
    expect(view.preview()).toBe('15500 from request 0');
    expect(view.confirmEnabled()).toBe(true);
    return view;
}

describe('OrderModificationPreviewDialog after a refetch of the order', () => {
    // OSS-2023 — a refetch which saved one change kept the preview of both changes confirmable
    it('hides the preview of the changes before the refetch, and confirms the remaining change', async () => {
        const view = await previewOfBoth();
        const before = view.shownCount();

        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });

        // No commit after the refetch shows the old preview, so it cannot be confirmed
        expect(view.shownSince(before)).toEqual([]);
        expect(view.preview()).toBe(null);
        expect(view.confirmEnabled()).toBe(false);
        expect(await view.requests()).toEqual([
            'preview shirt=12 mug=7',
            'preview shirt=12 mug=7',
            'preview mug=7',
            'preview mug=7',
        ]);

        await view.release(2, 3);
        expect(view.preview()).toBe('15500 from request 2');
        view.confirm();
        expect((await view.requests()).at(-1)).toBe('confirm mug=7');
    });

    it('ignores the old previews when they return after the new ones', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
        view.edit('shirt', 12);
        view.edit('mug', 7);
        view.render({ open: true });

        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
        await view.release(2, 3);
        await view.release(0, 1);

        expect(view.preview()).toBe('15500 from request 2');
        view.confirm();
        expect((await view.requests()).at(-1)).toBe('confirm mug=7');
    });

    it('never offers to confirm the old preview when the refetch saved its last change', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
        view.edit('shirt', 12);
        view.render({ open: true });
        await view.release(0, 1);
        const before = view.shownCount();

        // The page closes the preview in the same render. Here the dialog stays open to show its own guard.
        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });

        expect(view.shownSince(before)).toEqual([]);
        expect(view.preview()).toBe(null);
        view.confirm();
        expect((await view.requests()).filter(r => r.startsWith('confirm'))).toEqual([]);
    });

    it('shows no old preview when it opens again after a refetch', async () => {
        const view = await previewOfBoth();
        view.render({ open: false });
        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
        const before = view.shownCount();

        view.render({ open: true });

        expect(view.shownSince(before)).toEqual([]);
        expect(view.preview()).toBe(null);
        expect(view.confirmEnabled()).toBe(false);
        await view.release(2, 3);
        expect(view.preview()).toBe('15500 from request 2');
    });

    it('keeps the preview for a refetch which returns the same order', async () => {
        const view = await previewOfBoth();

        view.render({ order: savedOrder({ shirt: 1, mug: 2 }) });

        expect(await view.requests()).toHaveLength(2);
        expect(view.preview()).toBe('15500 from request 0');
        expect(view.confirmEnabled()).toBe(true);
    });

    it('previews the kept discounts too when the refetch saved the new coupon code', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
        view.edit('shirt', 12);
        view.applyCouponCode('NEW');
        view.render({ open: true });
        // A coupon code change is not previewed with the kept discounts
        expect(await view.requests()).toEqual(['preview shirt=12']);
        await view.release(0);
        expect(view.confirmEnabled()).toBe(true);

        view.render({ order: savedOrder({ shirt: 1, mug: 2 }, { couponCodes: ['NEW'] }) });

        expect(view.confirmEnabled()).toBe(false);
        expect(await view.requests()).toEqual(['preview shirt=12', 'preview shirt=12', 'preview shirt=12']);
        await view.release(1, 2);
        expect(view.preview()).toBe('13000 from request 1');
        expect(view.confirmEnabled()).toBe(true);
    });

    it('asks for the discount choice again for the new preview', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }), { divergent: true });
        view.edit('shirt', 12);
        view.edit('mug', 7);
        view.render({ open: true });
        await view.release(0, 1);
        expect(view.confirmEnabled()).toBe(false);
        act(() => fireEvent.click(getByText(view.container, 'Keep the discounts')));
        expect(view.preview()).toBe('15400 from request 1');
        expect(view.confirmEnabled()).toBe(true);

        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
        await view.release(2, 3);

        expect(view.preview()).toBe(null);
        expect(view.confirmEnabled()).toBe(false);
        act(() => fireEvent.click(getByText(view.container, 'Keep the discounts')));
        expect(view.preview()).toBe('15400 from request 3');
    });

    it('waits for the discount choice, and confirms the re-applied promotions when chosen', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }), { divergent: true });
        view.edit('shirt', 12);
        view.edit('mug', 7);
        view.render({ open: true });
        await view.release(0, 1);
        // No preview until the administrator chooses
        expect(view.preview()).toBe(null);
        expect(view.confirmEnabled()).toBe(false);

        act(() => fireEvent.click(getByText(view.container, 'Re-apply the promotions')));
        expect(view.preview()).toBe('15500 from request 0');
        view.confirm();

        expect(await view.requests()).toHaveLength(3);
        expect(view.inputs()[2].options.freezePromotions).toBe(false);
    });

    it('asks for the refunds again for the new preview', async () => {
        const payment = { id: 'p1', method: 'card', transactionId: 't1', amount: 100000 };
        const view = renderPreview(savedOrder({ shirt: 5, mug: 2 }, { payments: [payment] }));
        view.edit('shirt', 1);
        view.edit('mug', 1);
        view.render({ open: true });
        await view.release(0, 1);
        // 5 x 1000 + 2 x 500 down to 1 x 1000 + 1 x 500
        expect(view.confirmEnabled()).toBe(false);
        const refund = getByLabelText<HTMLInputElement>(view.container, 'Refund amount');
        act(() => fireEvent.change(refund, { target: { value: '4500' } }));
        expect(view.confirmEnabled()).toBe(true);

        view.render({ order: savedOrder({ shirt: 1, mug: 2 }, { payments: [payment] }) });
        await view.release(2, 3);

        expect(view.preview()).toBe('1500 from request 2');
        expect(getByLabelText<HTMLInputElement>(view.container, 'Refund amount').value).toBe('0');
        expect(view.confirmEnabled()).toBe(false);
    });

    it('confirms the previewed changes without a refetch', async () => {
        const view = await previewOfBoth();
        expect(getByRole(view.container, 'dialog')).toBeDefined();

        const previewed = view.modification();
        view.confirm();
        await view.release(2);

        expect(await view.requests()).toEqual([
            'preview shirt=12 mug=7',
            'preview shirt=12 mug=7',
            'confirm shirt=12 mug=7',
        ]);
        expect(view.onResolve).toHaveBeenCalledWith({
            priceDifference: 15500 - 2000,
            input: previewed,
            order: expect.objectContaining({ __typename: 'Order', request: 2 }),
        });
    });

    it('keeps Confirm disabled until both previews return', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
        view.edit('shirt', 12);
        view.render({ open: true });

        await view.release(0);
        expect(view.confirmEnabled()).toBe(false);
        await view.release(1);
        expect(view.confirmEnabled()).toBe(true);
    });

    it('sends no preview for the refetch after the confirmation', async () => {
        const view = await previewOfBoth();
        view.confirm();
        await view.release(2);

        // The page refetches the order before it closes the preview
        view.render({ order: savedOrder({ shirt: 12, mug: 7 }) });

        expect(await view.requests()).toHaveLength(3);
    });

    it('previews the remaining change when the confirmation fails after a refetch', async () => {
        const view = await previewOfBoth();
        const confirmed = view.confirm();
        // The rejection is the network error below, and nothing else
        const failed = expect(confirmed).rejects.toThrow('Network error');

        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
        // Not while the confirmation is sent
        expect(await view.requests()).toHaveLength(3);
        await view.settle(2, { error: new Error('Network error') });
        await failed;

        expect((await view.requests()).slice(3)).toEqual(['preview mug=7', 'preview mug=7']);
        await view.release(3, 4);
        expect(view.preview()).toBe('15500 from request 3');
        expect(view.confirmEnabled()).toBe(true);
        expect(view.onResolve).not.toHaveBeenCalled();
    });

    it('previews the remaining change when the confirmation returns an error result after a refetch', async () => {
        const view = await previewOfBoth();
        view.confirm();
        view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
        expect(await view.requests()).toHaveLength(3);

        await view.settle(2, { result: insufficientStock });

        // The rejection belongs to the previous preview
        expect(view.onResolve).not.toHaveBeenCalled();
        expect((await view.requests()).slice(3)).toEqual(['preview mug=7', 'preview mug=7']);
        await view.release(3, 4);
        expect(view.preview()).toBe('15500 from request 3');
        expect(view.rejection()).toBeNull();
        expect(view.confirmEnabled()).toBe(true);
    });

    it('keeps the preview when the confirmation fails without a refetch', async () => {
        const view = await previewOfBoth();
        const failed = expect(view.confirm()).rejects.toThrow('Network error');

        await view.settle(2, { error: new Error('Network error') });
        await failed;

        expect(await view.requests()).toHaveLength(3);
        expect(view.preview()).toBe('15500 from request 0');
        expect(view.confirmEnabled()).toBe(true);
    });

    // OSS-2028 — the later change was sent with the saved changes
    it('previews only a later change when the preview opens again after a confirmation', async () => {
        const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }), { discardOnSave: true });
        view.edit('shirt', 12);
        view.edit('mug', 7);
        view.render({ open: true });
        await view.release(0, 1);
        view.confirm();
        await view.release(2);
        expect(view.onResolve).toHaveBeenCalledTimes(1);

        // The page could not move the order on, and closed the preview. The order is not refetched yet.
        view.render({ open: false });
        view.edit('mug', 9);
        view.render({ open: true });

        expect((await view.requests()).slice(3)).toEqual(['preview mug=9', 'preview mug=9']);
        await view.release(3, 4);
        expect(view.preview()).toMatch(/from request 3$/);
        expect(view.confirmEnabled()).toBe(true);
        view.confirm();
        expect((await view.requests()).slice(5)).toEqual(['confirm mug=9']);
    });

    // OSS-2028 — a saved modification could be confirmed again from the same preview
    describe('a confirmation which saved the modification', () => {
        it('confirms nothing more while the page moves the order on', async () => {
            const view = await previewOfBoth();
            view.confirm();
            await view.release(2);
            expect(view.onResolve).toHaveBeenCalledTimes(1);

            // The page keeps the preview open until the order moved on and was refetched
            expect(view.preview()).toBe('15500 from request 0');
            expect(view.confirmEnabled()).toBe(false);
            expect(view.confirm()).toBeUndefined();
            expect(await view.requests()).toHaveLength(3);
            expect(view.onResolve).toHaveBeenCalledTimes(1);
        });

        it('sends one confirmation for two activations before the next render', async () => {
            const view = await previewOfBoth();
            const confirm = view.confirmButton()!;

            act(() => {
                confirm.click();
                confirm.click();
            });

            expect((await view.requests()).filter(r => r.startsWith('confirm'))).toEqual([
                'confirm shirt=12 mug=7',
            ]);
            await view.release(2);
            expect(view.onResolve).toHaveBeenCalledTimes(1);
        });

        it('keeps the focus on Confirm, which sends nothing from the keyboard', async () => {
            const view = await previewOfBoth();
            const confirm = view.confirmButton()!;
            act(() => confirm.focus());
            view.confirm();
            await view.release(2);

            expect(document.activeElement).toBe(confirm);
            expect(confirm.getAttribute('aria-disabled')).toBe('true');
            await userEvent.setup().keyboard('{Enter}');
            expect(await view.requests()).toHaveLength(3);
        });

        it('gives the page the modification it previewed when the order is refetched while it is sent', async () => {
            const view = await previewOfBoth();
            const previewed = view.modification();
            view.confirm();
            // A refetch which returns before the result, without the modification
            view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
            expect(view.modification()).not.toBe(previewed);

            await view.settle(2, {
                result: { modifyOrder: { ...savedOrder({ shirt: 12, mug: 7 }), __typename: 'Order' } },
            });

            expect(view.onResolve).toHaveBeenCalledTimes(1);
            expect(view.onResolve.mock.calls[0][0].input).toBe(previewed);
            expect(view.confirm()).toBeUndefined();
            expect(await view.requests()).toHaveLength(3);
        });

        it('sends the modification again after a failed request', async () => {
            const view = await previewOfBoth();
            const failed = expect(view.confirm()).rejects.toThrow('Network error');
            await view.settle(2, { error: new Error('Network error') });
            await failed;

            view.confirm();

            expect((await view.requests()).slice(2)).toEqual([
                'confirm shirt=12 mug=7',
                'confirm shirt=12 mug=7',
            ]);
        });

        it('previews the same changes afresh, and asks for the discount choice again', async () => {
            const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }), {
                divergent: true,
                discardOnSave: true,
            });
            view.edit('shirt', 12);
            view.edit('mug', 7);
            view.render({ open: true });
            await view.release(0, 1);
            act(() => fireEvent.click(getByText(view.container, 'Keep the discounts')));
            view.confirm();
            await view.release(2);
            view.render({ open: false });

            // The same values again, before the order is refetched
            view.edit('shirt', 12);
            view.edit('mug', 7);
            const before = view.shownCount();
            view.render({ open: true });

            expect(view.shownSince(before)).toEqual([]);
            expect(view.confirmEnabled()).toBe(false);
            expect((await view.requests()).slice(3)).toEqual([
                'preview shirt=12 mug=7',
                'preview shirt=12 mug=7',
            ]);
            await view.release(3, 4);
            expect(view.preview()).toBe(null);
            expect(view.confirmEnabled()).toBe(false);
            act(() => fireEvent.click(getByText(view.container, 'Keep the discounts')));
            expect(view.preview()).toBe('15400 from request 4');
            view.confirm();
            expect((await view.requests()).slice(5)).toEqual(['confirm shirt=12 mug=7']);
        });

        it('asks for the refunds again when the same changes are made again', async () => {
            const view = renderPreview(savedOrder({ shirt: 5, mug: 2 }, { payments: [payment] }), {
                discardOnSave: true,
            });
            view.edit('shirt', 1);
            view.edit('mug', 1);
            view.render({ open: true });
            await view.release(0, 1);
            act(() =>
                fireEvent.change(getByLabelText(view.container, 'Refund amount'), {
                    target: { value: '4500' },
                }),
            );
            view.confirm();
            await view.release(2);
            view.render({ open: false });

            view.edit('shirt', 1);
            view.edit('mug', 1);
            view.render({ open: true });
            await view.release(3, 4);

            expect(view.preview()).toBe('1500 from request 3');
            expect(getByLabelText<HTMLInputElement>(view.container, 'Refund amount').value).toBe('0');
            expect(view.confirmEnabled()).toBe(false);
        });
    });

    // OSS-2028 — Cancel, Escape or the backdrop left the page editable while the modification was sent
    describe('dismissal from Confirm until the result', () => {
        const cancelOf = (view: ReturnType<typeof renderPreview>) =>
            getByText(view.container, 'Cancel').closest('button')!;
        const escape = () => userEvent.setup().keyboard('{Escape}');

        it('cancels and closes as before when no modification is sent', async () => {
            const view = await previewOfBoth();
            const cancel = cancelOf(view);
            act(() => cancel.focus());

            await escape();
            expect(view.onOpenChange).toHaveBeenCalledWith(false);
            act(() => cancel.click());
            expect(view.onResolve).toHaveBeenCalledWith(undefined);
            expect(view.onConfirmingChange).not.toHaveBeenCalled();
        });

        it('ignores Cancel, Escape and the backdrop from the activation, before the next render too', async () => {
            const view = await previewOfBoth();
            const cancel = cancelOf(view);

            act(() => {
                view.confirmButton()!.click();
                cancel.click();
                dialog.onOpenChange(false);
            });

            expect(view.onConfirmingChange.mock.calls).toEqual([[true]]);
            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.onOpenChange).not.toHaveBeenCalled();
            // From the render after the activation: visibly and accessibly unavailable, and still
            // focusable
            expect(cancel.getAttribute('aria-disabled')).toBe('true');
            expect(await view.requests()).toHaveLength(3);
            expect(cancel.disabled).toBe(false);
            expect(cancel.getAttribute('aria-disabled')).toBe('true');
            act(() => cancel.focus());
            await userEvent.setup().keyboard('{Enter}');
            await escape();
            act(() => dialog.onOpenChange(false));
            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.onOpenChange).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(cancel);

            // Saved: the page moves the order on, and the dialog stays until the page closes it
            await view.release(2);
            expect(view.onResolve).toHaveBeenCalledTimes(1);
            expect(view.onResolve.mock.calls[0][0].priceDifference).toBe(13500);
            await escape();
            act(() => cancel.click());
            expect(view.onResolve).toHaveBeenCalledTimes(1);
            expect(view.onOpenChange).not.toHaveBeenCalled();
            expect(view.onConfirmingChange.mock.calls).toEqual([[true]]);
            expect(await view.requests()).toHaveLength(3);
        });

        it('brings the focus back from the page when the backdrop is pressed', async () => {
            const view = await previewOfBoth();
            const cancel = cancelOf(view);
            view.confirm();
            act(() => cancel.focus());
            // Escape keeps the focus where it is
            await escape();
            await act(() => new Promise(resolve => setTimeout(resolve)));
            expect(document.activeElement).toBe(cancel);

            // The backdrop press moves the focus to the page first
            act(() => {
                cancel.blur();
                dialog.onOpenChange(false);
            });
            expect(document.activeElement).toBe(document.body);
            await act(() => new Promise(resolve => setTimeout(resolve)));
            expect(document.activeElement).toBe(getByText(view.container, 'Preview order modifications'));

            // Also after the modification is saved
            await view.release(2);
            act(() => {
                (document.activeElement as HTMLElement).blur();
                dialog.onOpenChange(false);
            });
            await act(() => new Promise(resolve => setTimeout(resolve)));
            expect(document.activeElement).toBe(getByText(view.container, 'Preview order modifications'));
            expect(view.onOpenChange).not.toHaveBeenCalled();
        });

        it('keeps the focus on Cancel when it is moved there while the modification is sent', async () => {
            const view = await previewOfBoth();
            const cancel = cancelOf(view);
            view.confirm();
            act(() => cancel.focus());

            await view.settle(2, { result: insufficientStock });

            expect(document.activeElement).toBe(cancel);
            expect(cancel.hasAttribute('aria-disabled')).toBe(false);
        });

        it.each([
            { outcome: 'an error result', settle: { result: insufficientStock } },
            { outcome: 'a failed request', settle: { error: new Error('Network error') } },
        ])('can be dismissed again after $outcome', async ({ settle }) => {
            const view = await previewOfBoth();
            const cancel = cancelOf(view);
            const confirmed = view.confirm() as Promise<unknown>;
            confirmed?.catch(() => {});
            await view.settle(2, settle);

            expect(view.onConfirmingChange.mock.calls).toEqual([[true], [false]]);
            act(() => cancel.focus());
            await escape();
            expect(view.onOpenChange).toHaveBeenCalledWith(false);
            act(() => cancel.click());
            expect(view.onResolve).toHaveBeenCalledWith(undefined);
        });

        it('can be dismissed again when it opens after a saved modification', async () => {
            const view = await previewOfBoth();
            view.confirm();
            await view.release(2);
            view.render({ open: false });
            view.edit('shirt', 3);
            view.render({ open: true });

            const cancel = cancelOf(view);
            expect(cancel.hasAttribute('aria-disabled')).toBe(false);
            act(() => cancel.click());
            expect(view.onResolve).toHaveBeenLastCalledWith(undefined);
        });
    });

    // OSS-2028 — the discount choice and the refunds stayed editable while the modification was sent
    describe('the approved choices from Confirm until the result', () => {
        const refundInput = (view: ReturnType<typeof renderPreview>) =>
            getByLabelText<HTMLInputElement>(view.container, 'Refund amount');
        /** Reduces the shirt and the mug, enters a refund of 4500, and confirms it, held */
        async function heldRefund() {
            const view = renderPreview(savedOrder({ shirt: 5, mug: 2 }, { payments: [payment] }));
            view.edit('shirt', 1);
            view.edit('mug', 1);
            view.render({ open: true });
            await view.release(0, 1);
            act(() => fireEvent.change(refundInput(view), { target: { value: '4500' } }));
            view.confirm();
            return view;
        }
        /** Tries to change the refund from the keyboard and with the button which fills it */
        async function tryRefundEdits(view: ReturnType<typeof renderPreview>) {
            const user = userEvent.setup();
            await user.type(refundInput(view), '9');
            await user.click(getByText(view.container, 'Refund from this method'));
        }

        it('keeps the refunds while the modification is sent, and lets them change after a rejection', async () => {
            const view = await heldRefund();
            // Disabled from the render after Confirm, before the request shows as pending
            expect(refundInput(view).matches(':disabled')).toBe(true);
            expect(await view.requests()).toHaveLength(3);
            expect(
                getByText(view.container, 'Refund from this method').closest('button')!.matches(':disabled'),
            ).toBe(true);
            await tryRefundEdits(view);
            expect(refundInput(view).value).toBe('4500');
            // Readable: the preview stays on screen
            expect(view.preview()).toBe('1500 from request 0');

            await view.settle(2, { result: insufficientStock });
            expect(refundInput(view).matches(':disabled')).toBe(false);
            expect(refundInput(view).value).toBe('4500');
            view.confirm();
            expect(await view.requests()).toHaveLength(4);
            expect(view.inputs()[3]).toEqual(view.inputs()[2]);
        });

        it('keeps the refunds after the modification is saved, until the dialog closes', async () => {
            const view = await heldRefund();
            await view.release(2);
            expect(view.onResolve).toHaveBeenCalledTimes(1);

            await tryRefundEdits(view);
            expect(refundInput(view).matches(':disabled')).toBe(true);
            expect(refundInput(view).value).toBe('4500');
            expect(await view.requests()).toHaveLength(3);

            // The next preview has fresh refunds to enter
            view.render({ open: false });
            view.edit('mug', 0);
            view.render({ open: true });
            await view.release(3, 4);
            expect(refundInput(view).matches(':disabled')).toBe(false);
            expect(refundInput(view).value).toBe('0');
        });

        it('keeps the discount choice while the modification is sent, and after it is saved', async () => {
            const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }), { divergent: true });
            view.edit('shirt', 12);
            view.edit('mug', 7);
            view.render({ open: true });
            await view.release(0, 1);
            act(() => fireEvent.click(getByText(view.container, 'Keep the discounts')));
            view.confirm();
            const reapply = getByText(view.container, 'Re-apply the promotions');

            expect(reapply.matches(':disabled')).toBe(true);
            await userEvent.setup().click(reapply);
            // A choice which the promotion choice reports is ignored too
            act(() => promotionChoice.onChange('reapply'));
            await view.settle(2, { result: insufficientStock });
            view.confirm();
            expect(await view.requests()).toHaveLength(4);
            expect(view.inputs()[3].options.freezePromotions).toBe(true);

            await view.release(3);
            const shown = view.preview();
            expect(reapply.matches(':disabled')).toBe(true);
            act(() => promotionChoice.onChange('reapply'));
            expect(view.preview()).toBe(shown);
            expect(view.onResolve.mock.calls[0][0].order.totalWithTax).toBe(15400);
            expect(await view.requests()).toHaveLength(4);
        });
    });

    describe('a confirmation which returns an error result', () => {
        /** Reduces the shirt and the mug, enters a refund of 4500, and confirms it to a stock error */
        async function rejectedRefund() {
            const view = renderPreview(savedOrder({ shirt: 5, mug: 2 }, { payments: [payment] }));
            view.edit('shirt', 1);
            view.edit('mug', 1);
            view.render({ open: true });
            await view.release(0, 1);
            const refund = getByLabelText<HTMLInputElement>(view.container, 'Refund amount');
            act(() => fireEvent.change(refund, { target: { value: '4500' } }));
            view.confirm();
            await view.settle(2, { result: insufficientStock });
            return view;
        }

        it('does not move the order on, shows the error and keeps the preview to confirm again', async () => {
            const view = await previewOfBoth();
            const confirmed = view.confirm();

            await view.settle(2, { result: insufficientStock });
            await confirmed;

            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.rejection()).toContain('Failed to modify order');
            expect(view.rejection()).toContain(notEnoughStock);
            // The server message says that items were added, but the server saved nothing
            expect(view.rejection()).not.toContain('added');
            expect(view.preview()).toBe('15500 from request 0');
            expect(view.confirmEnabled()).toBe(true);
            // No new preview: nothing was saved
            expect(await view.requests()).toHaveLength(3);
        });

        it('shows the server message of another error result', async () => {
            const view = await previewOfBoth();
            view.confirm();

            await view.settle(2, { result: orderLimit });

            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.rejection()).toContain('Failed to modify order');
            expect(view.rejection()).toContain(orderLimit.modifyOrder.message);
            expect(view.confirmEnabled()).toBe(true);
        });

        it('shows the problems of a pricing estimate error', async () => {
            const view = await previewOfBoth();
            view.confirm();

            await view.settle(2, { result: pricingEstimate });

            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.rejection()).toContain(pricingEstimate.modifyOrder.message);
            expect(view.rejection()).toContain('No price for the mug');
        });

        it('sends the same modification again, and moves the order on once when it is saved', async () => {
            const view = await previewOfBoth();
            const rejected = view.confirm();
            await view.settle(2, { result: insufficientStock });
            await rejected;
            expect(view.rejection()).toContain(notEnoughStock);

            const saved = view.confirm();
            expect(await view.requests()).toHaveLength(4);
            // Not while the same modification is sent again
            expect(view.rejection()).toBeNull();
            expect(view.inputs()[3]).toEqual(view.inputs()[2]);
            await view.release(3);
            await saved;

            expect(view.onResolve).toHaveBeenCalledTimes(1);
            expect(view.onResolve).toHaveBeenCalledWith(
                expect.objectContaining({
                    priceDifference: 15500 - 2000,
                    order: expect.objectContaining({ request: 3 }),
                }),
            );
            expect(view.rejection()).toBeNull();
        });

        it('keeps the discount choice and sends it again', async () => {
            const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }), { divergent: true });
            view.edit('shirt', 12);
            view.edit('mug', 7);
            view.render({ open: true });
            await view.release(0, 1);
            act(() => fireEvent.click(getByText(view.container, 'Keep the discounts')));
            view.confirm();

            await view.settle(2, { result: insufficientStock });

            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.rejection()).toContain(notEnoughStock);
            expect(view.preview()).toBe('15400 from request 1');
            expect(view.confirmEnabled()).toBe(true);
            view.confirm();
            expect(await view.requests()).toHaveLength(4);
            expect(view.inputs()[3].options.freezePromotions).toBe(true);
            expect(view.inputs()[3]).toEqual(view.inputs()[2]);
        });

        it('keeps the refunds and sends them again', async () => {
            const view = await rejectedRefund();

            expect(view.onResolve).not.toHaveBeenCalled();
            expect(view.rejection()).toContain(notEnoughStock);
            expect(getByLabelText<HTMLInputElement>(view.container, 'Refund amount').value).toBe('4500');
            expect(view.confirmEnabled()).toBe(true);
            view.confirm();
            expect(await view.requests()).toHaveLength(4);
            expect(view.inputs()[3].refunds).toEqual([{ paymentId: 'p1', amount: 4500, reason: '' }]);
            expect(view.inputs()[3]).toEqual(view.inputs()[2]);
        });

        it('shows no error or refunds of the changes before a refetch', async () => {
            const view = await rejectedRefund();
            expect(view.rejection()).toContain(notEnoughStock);

            // The refetch saved the shirt change: the error answers both changes
            const before = view.alertCount();
            view.render({ order: savedOrder({ shirt: 1, mug: 2 }, { payments: [payment] }) });
            // Not even in the commit before the previews are sent again
            expect(view.alertsSince(before)).not.toContain('order-modification-confirm-error');
            expect(view.rejection()).toBeNull();
            expect(view.confirmEnabled()).toBe(false);
            expect((await view.requests()).slice(3)).toEqual(['preview mug=1', 'preview mug=1']);
            await view.release(3, 4);

            expect(view.preview()).toBe('1500 from request 3');
            expect(view.rejection()).toBeNull();
            expect(getByLabelText<HTMLInputElement>(view.container, 'Refund amount').value).toBe('0');
            expect(view.confirmEnabled()).toBe(false);
        });

        it('scrolls the dialog to each error result', async () => {
            const view = await previewOfBoth();
            // The scroll region of the dialog, which holds the preview
            const region = view.container.querySelector('[data-testid=preview]')?.closest('.overflow-y-auto');
            expect(region).toBeInstanceOf(HTMLElement);
            // The region starts 100px down the viewport and is scrolled 500px down, to Confirm. The error
            // is at the start of its content, so above the visible area.
            let scrollTop = 500;
            Object.defineProperty(region, 'scrollTop', {
                configurable: true,
                get: () => scrollTop,
                set: (value: number) => (scrollTop = value),
            });
            const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
                this: Element,
            ) {
                const top =
                    this === region
                        ? 100
                        : this.querySelector('[data-testid=order-modification-confirm-error]')
                          ? 100 - scrollTop
                          : 0;
                return { top } as DOMRect;
            });
            onTestFinished(() => rects.mockRestore());

            view.confirm();
            await view.settle(2, { result: insufficientStock });
            expect(scrollTop).toBe(0);

            scrollTop = 500;
            view.confirm();
            await view.settle(3, { result: orderLimit });
            expect(view.rejection()).toContain(orderLimit.modifyOrder.message);
            expect(scrollTop).toBe(0);
        });

        it('keeps the focus on Confirm while the modification is sent, and confirms again from it', async () => {
            const view = await previewOfBoth();
            const confirm = view.confirmButton()!;
            act(() => confirm.focus());

            view.confirm();
            expect(await view.requests()).toHaveLength(3);
            // Focusable but inert: a second Enter or click sends nothing
            expect(confirm.disabled).toBe(false);
            expect(confirm.getAttribute('aria-disabled')).toBe('true');
            expect(document.activeElement).toBe(confirm);
            expect(view.confirm()).toBeUndefined();
            expect(await view.requests()).toHaveLength(3);

            await view.settle(2, { result: insufficientStock });
            expect(view.rejection()).toContain(notEnoughStock);
            expect(document.activeElement).toBe(confirm);
            expect(view.confirmEnabled()).toBe(true);
            view.confirm();
            expect(await view.requests()).toHaveLength(4);
        });

        it('takes Confirm out of the tab order when it is disabled for another reason', async () => {
            const view = renderPreview(savedOrder({ shirt: 5, mug: 2 }, { payments: [payment] }));
            view.edit('shirt', 1);
            view.render({ open: true });
            // While the previews load
            expect(view.confirmButton()?.disabled).toBe(true);
            expect(view.confirmButton()?.hasAttribute('aria-disabled')).toBe(false);
            await view.release(0, 1);
            // Until the refund is entered
            expect(view.confirmButton()?.disabled).toBe(true);
            expect(view.confirmButton()?.hasAttribute('aria-disabled')).toBe(false);
        });

        describe('when a refetch replaces the preview while the modification is sent', () => {
            const title = (view: { container: HTMLElement }) =>
                getByRole(view.container, 'heading', { name: 'Preview order modifications' });

            async function confirmFromKeyboard() {
                const view = await previewOfBoth();
                act(() => view.confirmButton()!.focus());
                view.confirm();
                expect(await view.requests()).toHaveLength(3);
                return view;
            }

            it('moves the focus once to the title, and never to the new Confirm', async () => {
                const view = await confirmFromKeyboard();
                const heading = title(view);
                const focusins: Element[] = [];
                const record = (event: FocusEvent) => focusins.push(event.target as Element);
                document.addEventListener('focusin', record);
                onTestFinished(() => document.removeEventListener('focusin', record));

                view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
                expect(document.activeElement).toBe(heading);
                // Out of the tab order, and Enter on it sends nothing
                expect(heading.tabIndex).toBe(-1);
                await userEvent.setup().keyboard('{Enter}');
                expect(document.activeElement).toBe(heading);
                expect(await view.requests()).toHaveLength(3);

                await view.settle(2, { result: insufficientStock });
                expect(document.activeElement).toBe(heading);
                expect(view.rejection()).toBeNull();
                expect((await view.requests()).slice(3)).toEqual(['preview mug=7', 'preview mug=7']);
                expect(document.activeElement).toBe(heading);

                await view.release(3, 4);
                expect(view.preview()).toBe('15500 from request 3');
                expect(view.confirmEnabled()).toBe(true);
                expect(document.activeElement).toBe(heading);
                expect(focusins).toEqual([heading]);
                expect(view.onResolve).not.toHaveBeenCalled();
            });

            it('keeps the focus on the title when the new preview needs the refunds again', async () => {
                const view = renderPreview(savedOrder({ shirt: 5, mug: 2 }, { payments: [payment] }));
                view.edit('shirt', 1);
                view.edit('mug', 1);
                view.render({ open: true });
                await view.release(0, 1);
                const refund = getByLabelText<HTMLInputElement>(view.container, 'Refund amount');
                act(() => fireEvent.change(refund, { target: { value: '4500' } }));
                act(() => view.confirmButton()!.focus());
                view.confirm();
                expect(await view.requests()).toHaveLength(3);

                view.render({ order: savedOrder({ shirt: 1, mug: 2 }, { payments: [payment] }) });
                expect(document.activeElement).toBe(title(view));
                await view.settle(2, { result: insufficientStock });
                await view.release(3, 4);

                expect(view.preview()).toBe('1500 from request 3');
                expect(getByLabelText<HTMLInputElement>(view.container, 'Refund amount').value).toBe('0');
                expect(view.confirmButton()?.disabled).toBe(true);
                expect(document.activeElement).toBe(title(view));
            });

            it('keeps the focus on the title when the modification is saved', async () => {
                const view = await confirmFromKeyboard();
                view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
                expect(document.activeElement).toBe(title(view));

                await view.settle(2, {
                    result: { modifyOrder: { ...savedOrder({ shirt: 12, mug: 7 }), __typename: 'Order' } },
                });

                expect(view.onResolve).toHaveBeenCalledTimes(1);
                expect(document.activeElement).toBe(title(view));
                // No preview for the refetch after the confirmation
                expect(await view.requests()).toHaveLength(3);
            });

            it('leaves the focus where the administrator moved it', async () => {
                const view = await confirmFromKeyboard();
                const cancel = getByText(view.container, 'Cancel');
                act(() => cancel.focus());

                view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
                await view.settle(2, { result: insufficientStock });
                await view.release(3, 4);

                expect(document.activeElement).toBe(cancel);
            });

            it('moves no focus when the dialog closed before the refetch', async () => {
                const view = await confirmFromKeyboard();
                view.render({ open: false });
                view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
                expect(document.activeElement).toBe(document.body);

                await view.settle(2, { result: insufficientStock });
                view.render({ open: true });
                await view.release(3, 4);
                expect(document.activeElement).toBe(document.body);
                expect(view.rejection()).toBeNull();
            });

            it('moves no focus for a refetch when no modification is sent', async () => {
                const view = await previewOfBoth();
                const confirm = view.confirmButton()!;
                act(() => confirm.focus());

                view.render({ order: savedOrder({ shirt: 12, mug: 2 }) });
                await view.release(2, 3);

                expect(view.preview()).toBe('15500 from request 2');
                expect(document.activeElement).not.toBe(title(view));
            });

            it('keeps the focus on Confirm for a refetch which returns the same order', async () => {
                const view = await confirmFromKeyboard();
                const confirm = view.confirmButton()!;
                view.render({ order: savedOrder({ shirt: 1, mug: 2 }) });
                expect(document.activeElement).toBe(confirm);

                await view.settle(2, { result: insufficientStock });
                expect(view.rejection()).toContain(notEnoughStock);
                expect(document.activeElement).toBe(confirm);
            });
        });

        it('shows no error when the preview opens again', async () => {
            const view = await previewOfBoth();
            view.confirm();
            await view.settle(2, { result: insufficientStock });
            expect(view.rejection()).toContain(notEnoughStock);

            view.render({ open: false });
            view.render({ open: true });

            expect(view.rejection()).toBeNull();
            expect(view.preview()).toBe('15500 from request 0');
            expect(view.confirmEnabled()).toBe(true);
        });

        it('shows no error with the preview of a later change', async () => {
            const view = await previewOfBoth();
            view.confirm();
            await view.settle(2, { result: insufficientStock });
            expect(view.rejection()).toContain(notEnoughStock);

            view.render({ open: false });
            view.edit('mug', 9);
            view.render({ open: true });
            expect(view.rejection()).toBeNull();
            await view.release(3, 4);

            expect(view.preview()).toMatch(/from request 3$/);
            expect(view.rejection()).toBeNull();
            expect(view.confirmEnabled()).toBe(true);
        });
    });

    describe('a preview which fails', () => {
        it('shows the stock error of a preview, and cannot be confirmed', async () => {
            const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
            view.edit('shirt', 12);
            view.render({ open: true });

            await view.settle(0, { result: insufficientStock });
            await view.release(1);

            expect(view.previewError()).toContain(notEnoughStock);
            expect(view.previewError()).not.toContain('added');
            expect(view.rejection()).toBeNull();
            expect(view.preview()).toBeNull();
            expect(view.confirmEnabled()).toBe(false);
        });

        it('shows the problems of a pricing estimate error of a preview', async () => {
            const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
            view.edit('shirt', 12);
            view.render({ open: true });

            await view.settle(0, { result: pricingEstimate });
            await view.release(1);

            expect(view.previewError()).toContain(pricingEstimate.modifyOrder.message);
            expect(view.previewError()).toContain('No price for the mug');
            expect(view.confirmEnabled()).toBe(false);
        });

        it('shows the message of a preview request which fails', async () => {
            const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }));
            view.edit('shirt', 12);
            view.render({ open: true });

            await view.settle(0, { error: new Error('Network error') });
            await view.release(1);

            expect(view.previewError()).toContain('Network error');
            expect(view.confirmEnabled()).toBe(false);
        });
    });

    // OSS-2023 — removing the last coupon code here also removed a code which a refetch had added
    describe.each([{ openFirst: false }, { openFirst: true }])(
        'a coupon code change with a refetch of other codes, preview opened first: $openFirst',
        ({ openFirst }) => {
            type View = ReturnType<typeof renderPreview>;
            const shirtTo12 = (view: View) => view.edit('shirt', 12);
            const noLineChange = () => undefined;
            const removeSave = (view: View) => view.removeCouponCode('SAVE');
            const addLocal = (view: View) => view.applyCouponCode('LOCAL');
            it.each([
                {
                    label: 'removes SAVE, with the shirt at 12',
                    editLine: shirtTo12,
                    editCoupons: removeSave,
                    lines: 'shirt=12',
                    refreshed: ['SAVE', 'NEW'],
                    before: [],
                    expected: ['NEW'],
                },
                {
                    label: 'adds LOCAL, with the shirt at 12',
                    editLine: shirtTo12,
                    editCoupons: addLocal,
                    lines: 'shirt=12',
                    refreshed: [],
                    before: ['SAVE', 'LOCAL'],
                    expected: ['LOCAL'],
                },
                // The only change here
                {
                    label: 'removes SAVE',
                    editLine: noLineChange,
                    editCoupons: removeSave,
                    lines: '',
                    refreshed: ['SAVE', 'NEW'],
                    before: [],
                    expected: ['NEW'],
                },
            ])(
                '$label: confirms $expected',
                async ({ editLine, editCoupons, lines, refreshed, before, expected }) => {
                    const view = renderPreview(savedOrder({ shirt: 1, mug: 2 }, { couponCodes: ['SAVE'] }));
                    editLine(view);
                    editCoupons(view);
                    let start = view.shownCount();
                    if (openFirst) {
                        view.render({ open: true });
                        await view.release(0);
                        expect(view.confirmEnabled()).toBe(true);
                        start = view.shownCount();
                    }

                    view.render({ order: savedOrder({ shirt: 1, mug: 2 }, { couponCodes: refreshed }) });
                    expect(view.hasModifications()).toBe(true);
                    view.render({ open: true });

                    // The new preview is open and waiting. No commit shows the preview before the refetch.
                    expect(getByRole(view.container, 'dialog')).toBeDefined();
                    expect(view.shownSince(start)).toEqual([]);
                    expect(view.preview()).toBe(null);
                    expect(view.confirmEnabled()).toBe(false);
                    const previews = openFirst
                        ? [`preview ${lines}`, `preview ${lines}`]
                        : [`preview ${lines}`];
                    expect(await view.requests()).toEqual(previews);
                    expect(view.couponCodesSent()).toEqual(openFirst ? [before, expected] : [expected]);

                    await view.release(previews.length - 1);
                    expect(view.shownSince(start).length).toBeGreaterThan(0);
                    expect(view.shownSince(start).every(request => request === previews.length - 1)).toBe(
                        true,
                    );
                    expect(view.confirmEnabled()).toBe(true);
                    view.confirm();
                    expect(await view.requests()).toEqual([...previews, `confirm ${lines}`]);
                    expect(view.couponCodesSent().at(-1)).toEqual(expected);
                },
            );
        },
    );
});

// OSS-2028 — the dialog disables the discount choice from Confirm until the result
describe('PromotionFreezeChoice', () => {
    async function renderChoice(disabled: boolean) {
        const { PromotionFreezeChoice } = await vi.importActual<
            typeof import('./promotion-freeze-choice.js')
        >('./promotion-freeze-choice.js');
        const i18n = setupI18n({
            locale: 'en',
            messages: { en: catalogs['/src/i18n/locales/en.po'].messages },
        });
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        // jsdom has no PointerEvent, which the Base UI radio dispatches on a click
        vi.stubGlobal('PointerEvent', globalThis.PointerEvent ?? class extends MouseEvent {});
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        onTestFinished(() => {
            act(() => root.unmount());
            container.remove();
            vi.unstubAllGlobals();
        });
        const onChange = vi.fn();
        act(() =>
            root.render(
                <I18nProvider i18n={i18n}>
                    <PromotionFreezeChoice
                        rows={[
                            {
                                adjustmentSource: 'PROMOTION:1',
                                description: 'Summer sale',
                                keptAmountWithTax: -500,
                                reappliedAmountWithTax: null,
                            },
                        ]}
                        keptTotalWithTax={1500}
                        reappliedTotalWithTax={2000}
                        currencyCode="USD"
                        value="keep"
                        onChange={onChange}
                        disabled={disabled}
                    />
                </I18nProvider>,
            ),
        );
        const radios = Array.from(container.querySelectorAll<HTMLElement>('[role=radio]'));
        return { radios, onChange };
    }

    it('reports the choice', async () => {
        const { radios, onChange } = await renderChoice(false);
        expect(radios).toHaveLength(2);
        expect(radios.map(r => r.closest('[data-slot="field"]')?.hasAttribute('data-disabled'))).toEqual([
            false,
            false,
        ]);
        await userEvent.setup().click(radios[1]);
        expect(onChange).toHaveBeenCalledWith('reapply');
    });

    it('cannot change while disabled, by pointer or keyboard', async () => {
        const { radios, onChange } = await renderChoice(true);
        const user = userEvent.setup();
        expect(radios.map(r => r.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
        // The cards take the disabled look of the design system
        expect(radios.map(r => r.closest('[data-slot="field"]')?.getAttribute('data-disabled'))).toEqual([
            'true',
            'true',
        ]);

        await user.click(radios[1]);
        act(() => radios[0].focus());
        await user.keyboard('{ArrowRight}');
        await user.keyboard('[Space]');
        expect(onChange).not.toHaveBeenCalled();
        expect(radios[0].getAttribute('aria-checked')).toBe('true');
    });
});

// The dialog relies on this: the design-system button, disabled with focusableWhenDisabled, keeps the
// focus and ignores clicks and keys.
describe('Button disabled with focusableWhenDisabled', () => {
    async function renderButton(props: { disabled?: boolean; focusableWhenDisabled?: boolean }) {
        const { Button } = await vi.importActual<typeof import('@/vdb/components/ui/button.js')>(
            '@/vdb/components/ui/button.js',
        );
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        onTestFinished(() => {
            act(() => root.unmount());
            container.remove();
            vi.unstubAllGlobals();
        });
        const onClick = vi.fn();
        act(() =>
            root.render(
                <Button type="button" onClick={onClick} {...props}>
                    Confirm
                </Button>,
            ),
        );
        const button = getByRole(container, 'button');
        act(() => button.focus());
        return { button, onClick };
    }

    it('keeps the focus and does nothing on Enter, Space or a click', async () => {
        const { button, onClick } = await renderButton({ disabled: true, focusableWhenDisabled: true });
        const user = userEvent.setup();

        await user.keyboard('{Enter}');
        expect(onClick).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(button);

        await user.keyboard('[Space]');
        expect(onClick).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(button);

        await user.click(button);
        expect(onClick).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(button);
        expect(button.getAttribute('aria-disabled')).toBe('true');
        expect(button.tabIndex).toBe(0);
    });

    // The same keys click the button when it is enabled, so the test above can tell the two apart
    it('clicks once on each Enter and Space when enabled', async () => {
        const { button, onClick } = await renderButton({});
        const user = userEvent.setup();
        expect(document.activeElement).toBe(button);

        await user.keyboard('{Enter}');
        expect(onClick).toHaveBeenCalledTimes(1);

        await user.keyboard('[Space]');
        expect(onClick).toHaveBeenCalledTimes(2);
        expect(document.activeElement).toBe(button);
    });
});
