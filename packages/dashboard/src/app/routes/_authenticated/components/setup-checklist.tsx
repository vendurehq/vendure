import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/vdb/components/ui/card.js';
import { useSidebar } from '@/vdb/components/ui/sidebar.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { graphql, ResultOf } from '@/vdb/graphql/graphql.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import type { MessageDescriptor } from '@lingui/core';
import { msg, plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ActionNeeded, type ActionNeededItem } from '@vendure-io/ui/components/molecules/action-needed';
import { CircleCheck } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react';

import { missingPricesLink } from '../_markets/utils/missing-prices.js';

import { getFindingLink } from './home-store.js';

export const storeReadinessDocument = graphql(`
    query StoreReadinessForSetupChecklist($storeIds: [ID!]) {
        storeReadiness(storeIds: $storeIds) {
            ready
            findings {
                code
                severity
                message
                entityType
                entityId
                missingPrices {
                    marketId
                }
            }
        }
    }
`);

type Report = ResultOf<typeof storeReadinessDocument>['storeReadiness'];
type Finding = Report['findings'][number];

/**
 * How long a report without errors stays fresh. The check is not cheap: it prices a sample order
 * per zone. A report with errors is checked again on every visit, so a fix shows at once.
 */
const READY_REPORT_STALE_MS = 10 * 60_000;

/**
 * The longest time the first check may hold back widgets that are ready to show. After it, the
 * widgets show even if the check has not answered.
 */
const MAX_WAIT_MS = 1000;

/** How long the message about late findings stays on screen. */
const LATE_FINDINGS_TOAST_MS = 10_000;

export interface SetupChecklistState {
    /** Whether the home page shows the card. */
    visible: boolean;
    /**
     * The first check still runs, so it is not known whether the card shows above the widgets. The
     * home page keeps its content hidden meanwhile, for {@link MAX_WAIT_MS} at most.
     */
    isWaiting: boolean;
    /**
     * The check found something after the widgets were on screen. The card shows after them, so it
     * does not push them down.
     */
    isLate: boolean;
    report: Report | undefined;
    isPending: boolean;
    /** The query failed, for example on a server without the `storeReadiness` query. */
    isError: boolean;
    /** The active Store. Its id names the fold memory of the card. */
    storeId: string | undefined;
    storeCode: string | undefined;
}

/**
 * @description
 * The state of the store setup checklist for the Store of the page (Home's Store), from the Admin API
 * `storeReadiness` query.
 *
 * The card shows on its own while the report has findings. Folding its list is the only way to
 * put it away: the fold is remembered per Store, and a new finding opens the list again. With
 * `open`, as from the "Setup" item of the user menu, the card also shows without findings.
 *
 * The place of the card is decided once per Store, when the rest of the page is ready to show
 * (`contentReady`). Findings known by then put the card above the widgets. Findings that arrive
 * later put it after the widgets, so the widgets on screen stay where they are, and
 * {@link useLateFindingsToast} points to it. A card opened on purpose is always above the widgets.
 *
 * A person without `ReadSettings`, which the query needs, gets no card. Neither does a server
 * without the `storeReadiness` query, unless the card is opened on purpose.
 */
export function useSetupChecklist(open: boolean, contentReady: boolean): SetupChecklistState {
    const { scope, store } = useScope();
    const { hasPermissions } = usePermissions();
    // A Seller scope has no Store of its own to check.
    const storeId = scope?.kind === 'SELLER' ? undefined : store?.id;
    const canRead = hasPermissions(['ReadSettings']);
    // In Home's Store, whose permissions the server checks
    const scopedApi = useScopedApi();

    const { data, isError, isPending, fetchStatus, failureCount } = useQuery({
        queryKey: ['storeReadiness', storeId],
        queryFn: () => scopedApi.query(storeReadinessDocument, { storeIds: [storeId!] }),
        enabled: canRead && !!storeId,
        staleTime: query => (query.state.data?.storeReadiness.ready === false ? 0 : READY_REPORT_STALE_MS),
        // Never show the report of the Store that was active before.
        placeholderData: undefined,
    });

    const report = data?.storeReadiness;
    const hasFindings = !!report && report.findings.length > 0;

    const [timedOut, setTimedOut] = useState(false);
    const [placement, setPlacement] = useState<{ storeId: string | undefined; isAbove: boolean }>();
    // A disabled query is pending too, and so is one that is paused offline or waits for its retry.
    const isChecking = isPending && fetchStatus === 'fetching' && failureCount === 0;
    // A card opened on purpose waits too. It is above the widgets in any case, but while it checks
    // it is only a header, and the report that follows is taller: it would push the widgets down.
    const isWaiting = !placement && isChecking && !timedOut;
    useEffect(() => {
        if (!isWaiting || !contentReady) {
            return;
        }
        const timer = setTimeout(() => setTimedOut(true), MAX_WAIT_MS);
        return () => clearTimeout(timer);
    }, [isWaiting, contentReady]);

    const isPlaced = !!placement && placement.storeId === storeId;
    const isAbove = hasFindings && (open || !isPlaced || placement.isAbove);
    if (contentReady && !isWaiting && (!isPlaced || (isAbove && !placement.isAbove))) {
        setPlacement({ storeId, isAbove });
    }
    const canShow = canRead && !!storeId;
    const visible = canShow && (open || hasFindings);
    const isLate = visible && !open && !isAbove;

    return { visible, isWaiting, isLate, report, isPending, isError, storeId, storeCode: store?.code };
}

interface FindingCopy {
    /** A short label for the finding. The server's sentence goes under it. */
    title: MessageDescriptor;
    /** What the button to the finding's page does. */
    action: MessageDescriptor;
}

const FINDING_COPY: Record<string, FindingCopy> = {
    'store.auth.default-superadmin-password': {
        title: msg`Default superadmin password`,
        action: msg`Change password`,
    },
    'store.search.index-incomplete': { title: msg`Search index out of date`, action: msg`Rebuild index` },
    'store.no-shipping-method': { title: msg`No shipping method`, action: msg`Set up shipping` },
    'store.shipping.no-eligible-method': { title: msg`No shipping for a zone`, action: msg`Set up shipping` },
    'store.no-payment-method': { title: msg`No payment method`, action: msg`Set up payments` },
    'store.no-sellable-variant': { title: msg`Nothing to sell`, action: msg`Add products` },
    'store.market.missing-prices': { title: msg`Missing prices`, action: msg`Add prices` },
    'store.no-stock-location': { title: msg`No stock location`, action: msg`Add stock location` },
    'store.market.no-default-tax-zone': { title: msg`No default tax zone`, action: msg`Set tax zone` },
    'store.market.no-default-shipping-zone': {
        title: msg`No default shipping zone`,
        action: msg`Set shipping zone`,
    },
    'store.market.tax-country-unknown': { title: msg`Unknown tax country`, action: msg`Edit Market` },
    'store.market.tax-country-outside-default-zone': {
        title: msg`Tax country outside the default zone`,
        action: msg`Edit Market`,
    },
    'store.tax.no-rate': { title: msg`Missing tax rate`, action: msg`Add tax rate` },
    'store.tax.inclusive-rate-unknown': { title: msg`Unknown tax-inclusive rate`, action: msg`Add tax rate` },
    'store.tax.ambiguous-zone-rates': { title: msg`Overlapping tax rates`, action: msg`Review tax rates` },
    'store.zone.no-enabled-country': { title: msg`Zone without countries`, action: msg`Edit zone` },
    'store.check.failed': { title: msg`A check could not run`, action: msg`View details` },
};

/** A finding from a check that this Dashboard does not know, such as one a plugin adds. */
const FALLBACK_COPY: FindingCopy = { title: msg`Store setup issue`, action: msg`Fix it` };

/**
 * @description
 * The page where a person fixes a finding, by its code. The server names no pages: a finding
 * without an entry, such as one a plugin adds, falls back to its entity's page (see
 * {@link getFindingRoute}).
 */
export const FINDING_ROUTES: Readonly<Record<string, string>> = {
    'store.auth.default-superadmin-password': '/administrators',
    'store.market.missing-prices': '/products',
    'store.market.no-default-shipping-zone': '/markets',
    'store.market.no-default-tax-zone': '/markets',
    'store.market.tax-country-outside-default-zone': '/markets',
    'store.market.tax-country-unknown': '/markets',
    'store.no-market': '/markets',
    'store.no-payment-method': '/payment-methods',
    'store.no-sellable-variant': '/products',
    'store.no-shipping-method': '/shipping-methods',
    'store.no-stock-location': '/stock-locations',
    'store.price-rises-with-quantity': '/products',
    'store.search.index-incomplete': '/products',
    'store.search.index-missing': '/products',
    'store.search.index-stale': '/products',
    'store.seller-coupon-code-clash': '/promotions',
    'store.shipping.no-eligible-method': '/shipping-methods',
    'store.tax.ambiguous-zone-rates': '/tax-rates',
    'store.tax.inclusive-rate-unknown': '/tax-rates',
    'store.tax.no-rate': '/tax-rates',
    'store.zone.no-enabled-country': '/zones',
};

/**
 * @description
 * The list page of each entity type that has a detail page at `<list>/<id>`. A finding with a code
 * this Dashboard does not know, such as one a plugin adds, opens the page of the entity it is about.
 */
const ENTITY_ROUTES: Readonly<Record<string, string>> = {
    Administrator: '/administrators',
    ApiKey: '/api-keys',
    Asset: '/assets',
    Collection: '/collections',
    Country: '/countries',
    Customer: '/customers',
    CustomerGroup: '/customer-groups',
    CustomerPool: '/customer-pools',
    Facet: '/facets',
    Market: '/markets',
    Order: '/orders',
    PaymentMethod: '/payment-methods',
    PriceList: '/price-lists',
    Product: '/products',
    ProductOptionGroup: '/option-groups',
    ProductVariant: '/product-variants',
    Promotion: '/promotions',
    Role: '/roles',
    SalesChannel: '/sales-channels',
    Seller: '/sellers',
    ShippingMethod: '/shipping-methods',
    StockLocation: '/stock-locations',
    Store: '/stores',
    TaxCategory: '/tax-categories',
    TaxRate: '/tax-rates',
    Zone: '/zones',
};

/**
 * @description
 * The page where a person fixes a finding: the page for its code, or else the detail page of the
 * entity it is about. A finding with neither has no button.
 */
export function getFindingRoute(
    finding: Readonly<{ code: string; entityType?: string | null; entityId?: string | null }>,
): string | undefined {
    const route = FINDING_ROUTES[finding.code];
    if (route) {
        return route;
    }
    const list = finding.entityType ? ENTITY_ROUTES[finding.entityType] : undefined;
    return list && finding.entityId ? `${list}/${encodeURIComponent(finding.entityId)}` : undefined;
}

/**
 * @description
 * The server names a Store by its code. The code of the Store which a v3 database's default Channel
 * became is an internal name, so the card calls that Store "the default store".
 */
export function readableFindingMessage(message: string, storeCode: string | undefined): string {
    if (storeCode !== V3_DEFAULT_CHANNEL_CODE) {
        return message;
    }
    const quoted = `"${V3_DEFAULT_CHANNEL_CODE}"`;
    return message
        .replaceAll(`Store ${quoted}`, 'The default store')
        .replaceAll(`store ${quoted}`, 'the default store')
        .replaceAll(quoted, 'the default store');
}

/**
 * The keys that name each finding for the fold memory. Counts in the message ("77 of 88") are left
 * out, so a count that changes does not open a folded list again; another zone or tax category
 * does. Two findings that read the same without their counts get a number.
 */
function findingKeys(findings: readonly Finding[]): string[] {
    const seen = new Map<string, number>();
    return findings.map(finding => {
        const base = `${finding.code}:${finding.message.replace(/\d+/g, '#')}`;
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        return count === 0 ? base : `${base}#${count}`;
    });
}

/** The button of a finding, or none without a link: see {@link getFindingLink}. */
function FindingButton({
    link,
    children,
}: Readonly<{ link: ReturnType<typeof getFindingLink>; children: ReactNode }>) {
    return link ? (
        <Button variant="outline" size="sm" render={<Link to={link.to} search={link.search} />}>
            {children}
        </Button>
    ) : undefined;
}

/**
 * @description
 * Lists what needs the administrator on the active Store, with a button to the page that fixes
 * each finding, from {@link getFindingRoute}. The fixes of a finding are written for an agent, so
 * the card leaves them out. The home page renders it when {@link useSetupChecklist} says that it is visible.
 */
export function SetupChecklist({
    state,
    dashboardScope,
    ref,
}: Readonly<{
    state: SetupChecklistState;
    /** The Dashboard's scope, which the pages of the findings' buttons work in. */
    dashboardScope: DashboardScope | undefined;
    ref?: Ref<HTMLDivElement>;
}>) {
    const { report, isPending, isError, storeId, storeCode } = state;
    const { i18n } = useLingui();
    const { hasPermissions } = usePermissions();
    // The variants page needs catalog access too, as the Store view's link does
    const canOpenVariants = hasPermissions(['ReadCatalog', 'ReadProduct']);
    const findings = report?.findings ?? [];
    const hasErrors = report?.ready === false;
    const keys = findingKeys(findings);

    const items = findings
        .map((finding, index): ActionNeededItem => {
            const copy = FINDING_COPY[finding.code] ?? FALLBACK_COPY;
            const route = getFindingRoute(finding);
            return {
                key: keys[index],
                tone: finding.severity === 'ERROR' ? 'critical' : 'warning',
                title: i18n._(copy.title),
                description: readableFindingMessage(finding.message, storeCode),
                // A price gap opens the exact variants that miss the Market's price
                action: finding.missingPrices ? (
                    canOpenVariants ? (
                        <Button
                            variant="outline"
                            size="sm"
                            render={<Link {...missingPricesLink(finding.missingPrices.marketId, 'setup')} />}
                        >
                            {i18n._(copy.action)}
                        </Button>
                    ) : undefined
                ) : route ? (
                    <FindingButton
                        link={getFindingLink({
                            route,
                            homeStoreId: storeId,
                            dashboardScope,
                        })}
                    >
                        {i18n._(copy.action)}
                    </FindingButton>
                ) : undefined,
            };
        })
        // The list shows the findings in the order given: errors first.
        .sort((a, b) => Number(b.tone === 'critical') - Number(a.tone === 'critical'));

    const hasItems = items.length > 0;
    // The list mounts with `revealed` false, so the rows of the first report take their place
    // without motion. `ActionNeeded` lets a row enter only when it arrives after `revealed` is true.
    const [revealed, setRevealed] = useState(false);
    useEffect(() => setRevealed(hasItems), [hasItems]);

    const title = <Trans>Store setup</Trans>;
    const description = isError ? (
        <Trans>This server cannot check the store setup.</Trans>
    ) : isPending || !report ? (
        <Trans>Checking the store setup…</Trans>
    ) : hasErrors ? (
        <Trans>Fix these before this channel can take orders.</Trans>
    ) : findings.length > 0 ? (
        <Trans>This channel can take orders. These items are worth a look.</Trans>
    ) : (
        <Trans>This channel is ready to take orders.</Trans>
    );

    // With findings, the card header is the fold row of the list.
    if (hasItems) {
        return (
            <Card ref={ref} data-testid="setup-checklist">
                <ActionNeeded
                    revealed={revealed}
                    title={title}
                    description={description}
                    items={items}
                    memoryKey={storeId ? `dashboard:setup-checklist:${storeId}` : undefined}
                    countLabel={(count, tone) =>
                        tone === 'critical'
                            ? plural(count, { one: '# error', other: '# errors' })
                            : tone === 'warning'
                              ? plural(count, { one: '# warning', other: '# warnings' })
                              : plural(count, { one: '# info', other: '# info' })
                    }
                />
            </Card>
        );
    }

    return (
        <Card data-testid="setup-checklist">
            <CardHeader>
                {/* The title of this card is its strongest text, as in the header of the list. */}
                <CardTitle className="text-foreground">{title}</CardTitle>
                <CardDescription>{description}</CardDescription>
            </CardHeader>
            {report ? (
                <CardContent>
                    <div className="text-success flex items-center gap-2 text-sm">
                        <CircleCheck className="h-4 w-4" />
                        <Trans>No setup gaps found.</Trans>
                    </div>
                </CardContent>
            ) : null}
        </Card>
    );
}

/**
 * Scrolls to the card and moves the focus to its first control, the header that folds the list.
 * Without the card on the page, the focus stays where it is.
 */
function goToChecklist(card: HTMLElement | null, messageAction: HTMLElement) {
    const header = card?.querySelector('button');
    if (!card?.isConnected || !header) {
        return;
    }
    // When the focus leaves its message, Sonner gives it back to where it was. Let it do that first.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && messageAction.closest('[data-sonner-toast]')?.contains(focused)) {
        focused.blur();
    }
    header.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'start' });
}

/**
 * Marks the late message, to find it on the page.
 *
 * The lift and the focus handling of the late message read markup of the Sonner toaster that is
 * not part of its typed API: the `data-sonner-toast`, `data-mounted` and `data-removed` attributes
 * of a message, its `--offset`, `--gap` and `--lift` variables, and the list of messages as its
 * `offsetParent`. The browser tests in `e2e/tests/dashboard/setup-checklist-widgets.spec.ts` check
 * the lift, the give-way on focus and the exit with the real toaster.
 */
const LATE_NOTICE_CLASS = 'setup-checklist-late-notice';

/**
 * Lifts the late message with a translate of its own, while no older message is on screen. The
 * toaster's transform, its entry, exit and swipe, stays as it is on top of it. Newer messages
 * already move it up by their stack offset (`--offset`), so it rises only by what that leaves
 * missing. The toaster keeps the offset when the message starts to leave, so it leaves in place.
 * Once the message has entered, a change of the lift moves with the toaster's first transition, in
 * step with the stack; with reduced motion it does not move.
 */
const LATE_NOTICE_LIFT =
    'last:[translate:0_calc(var(--lift)*max(0px,var(--late-notice-lift,0px)_-_max(0px,var(--offset,0px))))] motion-safe:data-[mounted=true]:data-[removed=false]:[transition-property:transform,opacity,height,translate]!';

/** Whether the element and the late message on screen overlap. */
function isUnderLateNotice(element: Element) {
    const notice = document.querySelector(`.${LATE_NOTICE_CLASS}[data-removed="false"]`);
    // The message itself, and Sonner's list around it, take the focus to reach it from the keyboard
    if (!notice || notice.contains(element) || element.contains(notice)) {
        return false;
    }
    const a = element.getBoundingClientRect();
    const b = notice.getBoundingClientRect();
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * Measures, once as the late message enters, how far it must rise to clear the control that has
 * the focus, and keeps that on the message. Its place is measured without the transform of its
 * entry. {@link LATE_NOTICE_LIFT} applies it while no older message is on screen, less the space
 * that newer messages already take below it.
 */
function liftOverFocus(content: HTMLElement | null) {
    const notice = content?.closest<HTMLElement>(`.${LATE_NOTICE_CLASS}`);
    const list = notice?.offsetParent;
    const focused = document.activeElement;
    if (
        !notice ||
        !list ||
        !(focused instanceof HTMLElement) ||
        focused === document.body ||
        notice.contains(focused)
    ) {
        return;
    }
    const listBox = list.getBoundingClientRect();
    const top = listBox.top + notice.offsetTop;
    const left = listBox.left + notice.offsetLeft;
    const control = focused.getBoundingClientRect();
    const isOver =
        control.left < left + notice.offsetWidth &&
        left < control.right &&
        control.top < top + notice.offsetHeight &&
        top < control.bottom;
    // The space between messages, from the toaster
    const gap = Number.parseFloat(getComputedStyle(notice).getPropertyValue('--gap')) || 0;
    const lift = top + notice.offsetHeight - control.top + gap;
    // Not above the top of the screen: there it would be out of sight
    if (isOver && top - lift >= 0) {
        notice.style.setProperty('--late-notice-lift', `${lift}px`);
        // Reading the computed style applies the lift before the toaster turns on the transitions of
        // the message (`data-mounted`): it starts in its lifted place instead of moving there
        getComputedStyle(notice).getPropertyValue('translate');
    }
}

/** The kind of message that late findings get, or none when the card is not late. */
function lateSeverity({ isLate, report }: SetupChecklistState) {
    if (!isLate) {
        return undefined;
    }
    return report?.ready === false ? 'error' : 'warning';
}

/**
 * @description
 * Tells the person about findings that arrived after the widgets were on screen. Their card is
 * after the widgets, where it can be out of view, so the message has a button that goes to it.
 * Returns the ref for that card.
 *
 * Each Store gets one message, and another one when its findings start or stop to block orders.
 * The message goes away after a while, or with its reason. The card stays. When an extension
 * replaces the card, there is nothing to go to and the message has no button.
 *
 * The message lies over the page. When it would come over the control that has the focus, it comes
 * above that control instead, while no older message is on screen.
 *
 * The message goes away when the focus moves to something under it. It also goes away when the
 * sidebar opens over the page on a small screen, because the menu at the bottom of the sidebar
 * would be under it. Findings that arrive while that sidebar is open are told when it closes. A
 * message is not told again after it was on screen.
 */
export function useLateFindingsToast(state: SetupChecklistState) {
    const { storeId } = state;
    const { t } = useLingui();
    const { isMobile, openMobile } = useSidebar();
    // `openMobile` can stay true after the screen grew: only the small-screen sidebar counts
    const isSidebarOverPage = isMobile && openMobile;
    const cardRef = useRef<HTMLDivElement>(null);
    // The message last put on screen, and whether it was only taken away by the effect cleanup:
    // then it is shown again, unless the sidebar opened over it in the meantime (React runs
    // effects twice in StrictMode)
    const toldRef = useRef<{ key: string; isCleanedUp: boolean }>(undefined);
    const severity = lateSeverity(state);

    useEffect(() => {
        if (!severity) {
            toldRef.current = undefined;
            return;
        }
        const key = `${storeId}:${severity}`;
        const earlier = toldRef.current?.key === key ? toldRef.current : undefined;
        if (isSidebarOverPage) {
            // An earlier message stays away; a new one waits for the sidebar to close
            if (earlier) {
                earlier.isCleanedUp = false;
            }
            return;
        }
        if (earlier && !earlier.isCleanedUp) {
            return;
        }
        // A message that goes away can still be clicked for a moment: then its button does nothing.
        // Sonner calls `onDismiss` or `onAutoClose` when the message goes, except after its button.
        let isCurrent = true;
        function close() {
            isCurrent = false;
            document.removeEventListener('focusin', onFocusIn);
        }
        function onFocusIn(event: FocusEvent) {
            if (event.target instanceof Element && isUnderLateNotice(event.target)) {
                close();
                toast.dismiss(id);
            }
        }
        const id = toast[severity](t`Store setup`, {
            description: (
                <span ref={liftOverFocus}>
                    {severity === 'error'
                        ? t`Fix these before this channel can take orders.`
                        : t`This channel can take orders. These items are worth a look.`}
                </span>
            ),
            duration: LATE_FINDINGS_TOAST_MS,
            // A message on its way out stays on screen for a moment: clicks go through it
            className: `${LATE_NOTICE_CLASS} data-[removed=true]:pointer-events-none ${LATE_NOTICE_LIFT}`,
            onDismiss: close,
            onAutoClose: close,
            action: cardRef.current && {
                label: t`View details`,
                onClick: event => {
                    if (isCurrent) {
                        close();
                        goToChecklist(cardRef.current, event.currentTarget);
                    }
                },
            },
        });
        const told = { key, isCleanedUp: false };
        toldRef.current = told;
        document.addEventListener('focusin', onFocusIn);
        return () => {
            told.isCleanedUp = true;
            close();
            toast.dismiss(id);
        };
        // A report that says the same, or a new language, does not repeat the message.
    }, [severity, storeId, isSidebarOverPage]);

    return cardRef;
}
