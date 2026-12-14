import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/vdb/components/ui/card.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { V3_DEFAULT_CHANNEL_CODE } from '@/vdb/constants.js';
import { api } from '@/vdb/graphql/api.js';
import { graphql, ResultOf } from '@/vdb/graphql/graphql.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import type { MessageDescriptor } from '@lingui/core';
import { msg, plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ActionNeeded, type ActionNeededItem } from '@vendure-io/ui/components/molecules/action-needed';
import { CircleCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export const storeReadinessDocument = graphql(`
    query StoreReadinessForSetupChecklist($storeIds: [ID!]) {
        storeReadiness(storeIds: $storeIds) {
            ready
            findings {
                code
                severity
                message
                dashboardUrl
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
 * The longest time the first check may hold back widgets that are ready to show. A check that takes
 * longer, or never answers, no longer decides when the home page shows.
 */
const MAX_WAIT_MS = 1000;

/** Warnings go away on their own. Errors stop the Store from taking orders, so they stay until closed. */
const LATE_WARNINGS_TOAST_MS = 10_000;

export interface SetupChecklistState {
    /** Whether the home page shows the card. */
    visible: boolean;
    /**
     * The first check still runs, so it is not known whether the card shows above the widgets. The
     * home page keeps its content hidden meanwhile, for {@link MAX_WAIT_MS} at most.
     */
    isWaiting: boolean;
    /**
     * The check found something after the widgets were on screen. The card does not push them down:
     * it shows when the person opens it, or on the next visit.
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
 * The state of the store setup checklist for the active Store, from the Admin API
 * `storeReadiness` query.
 *
 * The card shows on its own when the first check finds something in time. Folding its list is then
 * the only way to put it away: the fold is remembered per Store, and a new finding opens the list
 * again. With `open`, as from the "Setup" item of the user menu, the card also shows without
 * findings.
 *
 * The place of the card is decided once per Store, when the rest of the page is ready to show
 * (`contentReady`). Findings that arrive later do not move what is already on screen: they are
 * late, and {@link useLateFindingsToast} tells the person about them.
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

    const { data, isError, isPending, fetchStatus, failureCount } = useQuery({
        queryKey: ['storeReadiness', storeId],
        queryFn: () => api.query(storeReadinessDocument, { storeIds: [storeId!] }),
        enabled: canRead && !!storeId,
        staleTime: query => (query.state.data?.storeReadiness.ready === false ? 0 : READY_REPORT_STALE_MS),
        // Never show the report of the Store that was active before.
        placeholderData: undefined,
    });

    const report = data?.storeReadiness;
    const hasFindings = !!report && report.findings.length > 0;

    const [timedOut, setTimedOut] = useState(false);
    const [placement, setPlacement] = useState<{ storeId: string | undefined; hasCard: boolean }>();
    // A disabled query is pending too, and so is one that is paused offline or waits for its retry.
    const isChecking = isPending && fetchStatus === 'fetching' && failureCount === 0;
    const isWaiting = !placement && isChecking && !timedOut;
    useEffect(() => {
        if (!isWaiting || !contentReady) {
            return;
        }
        const timer = setTimeout(() => setTimedOut(true), MAX_WAIT_MS);
        return () => clearTimeout(timer);
    }, [isWaiting, contentReady]);

    const isPlaced = !!placement && placement.storeId === storeId;
    const hasCard = hasFindings && (open || !isPlaced || placement.hasCard);
    if (contentReady && !isWaiting && (!isPlaced || (hasCard && !placement.hasCard))) {
        setPlacement({ storeId, hasCard });
    }
    const canShow = canRead && !!storeId;
    const visible = canShow && (open || hasCard);
    const isLate = canShow && hasFindings && !visible;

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

/**
 * @description
 * Lists what needs the administrator on the active Store, with a button to the page that fixes
 * each finding. The fixes of a finding are MCP admin tool calls, written for an agent, so the card
 * leaves them out. The home page renders it when {@link useSetupChecklist} says that it is visible.
 */
export function SetupChecklist({ state }: Readonly<{ state: SetupChecklistState }>) {
    const { report, isPending, isError, storeId, storeCode } = state;
    const { i18n } = useLingui();
    const findings = report?.findings ?? [];
    const hasErrors = report?.ready === false;
    const keys = findingKeys(findings);

    const items = findings
        .map((finding, index): ActionNeededItem => {
            const copy = FINDING_COPY[finding.code] ?? FALLBACK_COPY;
            return {
                key: keys[index],
                tone: finding.severity === 'ERROR' ? 'critical' : 'warning',
                title: i18n._(copy.title),
                description: readableFindingMessage(finding.message, storeCode),
                action: finding.dashboardUrl ? (
                    <Button variant="outline" size="sm" render={<Link to={finding.dashboardUrl} />}>
                        {i18n._(copy.action)}
                    </Button>
                ) : undefined,
            };
        })
        // The list shows the findings in the order given: errors first.
        .sort((a, b) => Number(b.tone === 'critical') - Number(a.tone === 'critical'));

    const hasItems = items.length > 0;
    // The rows of the first report take their place at once. A finding that arrives later enters.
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
            <Card data-testid="setup-checklist">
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
 * @description
 * Tells the person about findings that arrived after the widgets were on screen, with a button that
 * opens the checklist. Each Store gets one message, and another one when its findings start or stop
 * to block orders. The message goes away with its reason: when the findings are fixed, the card
 * opens, the Store changes or the person leaves the page.
 */
export function useLateFindingsToast({ isLate, report, storeId }: SetupChecklistState) {
    const { t } = useLingui();
    const navigate = useNavigate();
    const severity = !isLate ? undefined : report?.ready === false ? 'error' : 'warning';

    useEffect(() => {
        if (!severity) {
            return;
        }
        const action = {
            label: t`View details`,
            onClick: () => void navigate({ to: '/', search: { setup: true } }),
        };
        const id =
            severity === 'error'
                ? toast.error(t`Store setup`, {
                      description: t`Fix these before this channel can take orders.`,
                      duration: Infinity,
                      // An icon: a word takes the room that longer translations of the text need.
                      cancel: {
                          label: (
                              <>
                                  <X aria-hidden className="size-4" />
                                  <span className="sr-only">{t`Close`}</span>
                              </>
                          ),
                          onClick: () => undefined,
                      },
                      action,
                  })
                : toast.warning(t`Store setup`, {
                      description: t`This channel can take orders. These items are worth a look.`,
                      duration: LATE_WARNINGS_TOAST_MS,
                      action,
                  });
        return () => void toast.dismiss(id);
        // A report that says the same, or a new language, does not repeat the message.
    }, [severity, storeId]);
}
