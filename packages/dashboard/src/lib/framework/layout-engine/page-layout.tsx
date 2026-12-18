import { CustomFieldsForm } from '@/vdb/components/shared/custom-fields-form.js';
import { FormErrorSummary } from '@/vdb/components/shared/form-error-summary.js';
import { NavigationConfirmation } from '@/vdb/components/shared/navigation-confirmation.js';
import {
    PageLanguageSelect,
    useHasPageLanguageChoice,
} from '@/vdb/components/shared/page-language-select.js';
import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Card,
    CardAction,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from '@/vdb/components/ui/card.js';
import {
    DescriptionDetail,
    DescriptionItem,
    DescriptionList,
    DescriptionTerm,
} from '@/vdb/components/ui/description-list.js';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/vdb/components/ui/dropdown-menu.js';
import { Form } from '@/vdb/components/ui/form.js';
import { IdChip } from '@/vdb/components/ui/id-chip.js';
import {
    PageHeader,
    PageHeaderActions,
    PageHeaderContent,
    PageHeaderTitle,
} from '@/vdb/components/ui/page-header.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { PageBlockContext } from '@/vdb/framework/layout-engine/page-block-provider.js';
import { PageContext, PageContextValue } from '@/vdb/framework/layout-engine/page-provider.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useIsPageSkeleton } from '@/vdb/hooks/use-is-page-skeleton.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { usePageActionsSlot } from '@/vdb/hooks/use-page-actions-slot.js';
import { usePage } from '@/vdb/hooks/use-page.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useIsServerConfigLoaded } from '@/vdb/hooks/use-server-config.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { MoreHorizontalIcon } from 'lucide-react';
import React, { ComponentProps, useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Control, UseFormReturn } from 'react-hook-form';

import { ActionBarItemPosition, DashboardActionBarItem } from '../extension-api/types/layout.js';

import { ActionBarItem, ActionBarItemProps, ActionBarItemWrapper } from './action-bar-item-wrapper.js';
import { getDashboardActionBarItems, getDashboardPageBlocks } from './layout-extensions.js';
import { LocationWrapper } from './location-wrapper.js';

/**
 * @description
 * The props used to configure the {@link Page} component.
 *
 * @docsCategory page-layout
 * @docsPage Page
 * @since 3.3.0
 */
export interface PageProps extends ComponentProps<'div'> {
    /**
     * @description
     * A string identifier for the page, e.g. "product-list", "review-detail", etc.
     */
    pageId?: string;

    entity?: any;
    form?: UseFormReturn<any>;
    submitHandler?: any;
}

/**
 * @description
 * This component should be used to wrap _all_ pages in the dashboard. It provides
 * a consistent layout as well as a context for the slot-based PageBlock system.
 *
 * The typical hierarchy of a page is as follows:
 * - `Page`
 *  - {@link PageTitle}
 *  - {@link PageActionBar}
 *  - {@link PageLayout}
 *
 * @example
 * ```tsx
 * import { Page, PageTitle, PageActionBar, PageLayout, PageBlock, Button } from '\@vendure/dashboard';
 *
 * const pageId = 'my-page';
 *
 * export function MyPage() {
 *  return (
 *    <Page pageId={pageId} form={form} submitHandler={submitHandler} entity={entity}>
 *      <PageTitle>My Page</PageTitle>
 *      <PageActionBar>
 *        <ActionBarItem itemId="save-button">
 *          <Button>Save</Button>
 *        </ActionBarItem>
 *      </PageActionBar>
 *      <PageLayout>
 *        <PageBlock column="main" blockId="my-block">
 *          <div>My Block</div>
 *        </PageBlock>
 *      </PageLayout>
 *    </Page>
 *  )
 * }
 * ```
 *
 * @docsCategory page-layout
 * @docsPage Page
 * @docsWeight 0
 * @since 3.3.0
 */
export function Page({ children, pageId, entity, form, submitHandler, ...props }: Readonly<PageProps>) {
    const childArray = React.Children.toArray(children);
    const formId = useId();

    const pageTitle = childArray.find(child => isOfType(child, PageTitle));
    const pageActionBar = childArray.find(child => isOfType(child, PageActionBar));

    const pageContent = childArray.filter(
        child => !isOfType(child, PageTitle) && !isOfType(child, PageActionBar),
    );

    // The last breadcrumb names the page, so the title is only for screen readers.
    // The page actions go to the header bar.
    const pageHeader = (
        <>
            {pageTitle}
            {pageActionBar && <PageActions formId={form ? formId : undefined}>{pageActionBar}</PageActions>}
        </>
    );

    return (
        <PageContext.Provider value={{ pageId, form, entity }}>
            <PageContent
                pageHeader={pageHeader}
                pageContent={pageContent}
                form={form}
                formId={formId}
                submitHandler={submitHandler}
                {...props}
            />
        </PageContext.Provider>
    );
}

/**
 * Renders the page actions at the right end of the header bar, through a portal so
 * that they keep the page and form context. Outside `AppLayout` there is no header
 * bar slot, and the actions stay in a row above the content.
 *
 * In the header bar the actions are outside the page `<form>` in the DOM. Every
 * submit button among them gets the form's id in its `form` attribute, so it still
 * submits the form, and Enter in a field still finds it as the form's submit button.
 */
function PageActions({ formId, children }: Readonly<{ formId?: string; children: React.ReactNode }>) {
    const slot = usePageActionsSlot();
    const containerRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!slot || !formId || !container) {
            return;
        }
        const linked = new Set<HTMLButtonElement>();
        const linkSubmitButtons = () => {
            for (const button of Array.from(container.querySelectorAll('button'))) {
                if (button.type === 'submit' && !button.hasAttribute('form')) {
                    button.setAttribute('form', formId);
                    linked.add(button);
                }
            }
        };
        linkSubmitButtons();
        const observer = new MutationObserver(linkSubmitButtons);
        observer.observe(container, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['type', 'form'],
        });
        return () => {
            observer.disconnect();
            // Unlinked, a button left in the header cannot submit this page's form.
            for (const button of linked) {
                if (button.getAttribute('form') === formId) {
                    button.removeAttribute('form');
                }
            }
        };
    }, [slot, formId]);

    // While the next route loads, React keeps this page mounted but hidden, and
    // runs the cleanup of its layout effects. The portal is outside the hidden
    // page, so hide it here: the header then shows only the new page's skeleton.
    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!slot || !container) {
            return;
        }
        container.style.removeProperty('display');
        container.inert = false;
        return () => {
            container.style.setProperty('display', 'none');
            container.inert = true;
        };
    }, [slot]);

    if (!slot) {
        return (
            <PageHeader className="items-center">
                <PageHeaderContent />
                <PageHeaderActions>{children}</PageHeaderActions>
            </PageHeader>
        );
    }
    return createPortal(
        <div
            ref={containerRef}
            className="flex shrink-0 items-center ps-0.5 max-md:max-w-full max-sm:w-full max-sm:justify-end sm:max-md:ms-auto sm:max-md:min-h-11 sm:max-md:py-1"
            data-slot="page-actions"
        >
            {children}
        </div>,
        slot,
    );
}

function PageContent({
    pageHeader,
    pageContent,
    form,
    formId,
    submitHandler,
    ...props
}: {
    pageHeader: React.ReactNode;
    pageContent: React.ReactNode;
    form?: UseFormReturn<any>;
    formId?: string;
    submitHandler?: any;
    className?: string;
}) {
    return (
        <div {...props}>
            <LocationWrapper>
                <PageContentWithOptionalForm
                    pageHeader={pageHeader}
                    pageContent={pageContent}
                    form={form}
                    formId={formId}
                    submitHandler={submitHandler}
                />
            </LocationWrapper>
        </div>
    );
}

export function PageContentWithOptionalForm({
    form,
    formId,
    pageHeader,
    pageContent,
    submitHandler,
}: {
    form?: UseFormReturn<any>;
    /**
     * The id of the page `<form>`. The submit buttons of the page actions point to it.
     */
    formId?: string;
    pageHeader: React.ReactNode;
    pageContent: React.ReactNode;
    submitHandler?: any;
}) {
    return form ? (
        <Form {...form}>
            <NavigationConfirmation form={form} />
            <form id={formId} onSubmit={submitHandler} className="space-y-4">
                {pageHeader}
                <FormErrorSummary form={form} />
                {pageContent}
            </form>
        </Form>
    ) : (
        <div className="space-y-4">
            {pageHeader}
            {pageContent}
        </div>
    );
}

/**
 * @description
 * **Status: Developer Preview**
 *
 * @docsCategory page-layout
 * @docsPage PageLayout
 * @since 3.3.0
 */
export type PageLayoutProps = {
    children: React.ReactNode;
    className?: string;
};

function isPageBlock(child: unknown): child is React.ReactElement<PageBlockProps> {
    if (!child) {
        return false;
    }
    if (!React.isValidElement(child)) {
        return false;
    }
    // A `FullWidthPageBlock` has no `column` prop, and its `blockId` is optional.
    if (isFullWidthPageBlock(child)) {
        return true;
    }
    const props = (child as React.ReactElement<PageBlockProps>).props;
    const hasColumn = 'column' in props;
    const hasBlockId = 'blockId' in props;
    return hasColumn || hasBlockId;
}

/**
 * Whether the element is a `FullWidthPageBlock`, also one from another copy of this module.
 * It checks the marker on the component, not its name: a build can rename the component,
 * and an unrelated component can have the same name.
 */
function isFullWidthPageBlock(child: React.ReactElement): boolean {
    return typeof child.type === 'function' && fullWidthPageBlockMarker in child.type;
}

// Single source of truth for which column a block belongs to. `FullWidthPageBlock` is
// identified by type since it doesn't declare a `column` prop; everything else is keyed
// off the `column` prop. Keep all bucketing in `PageLayout` going through this.
function getBlockColumn(child: React.ReactElement<PageBlockProps>): 'main' | 'side' | 'full' {
    // A full-width block from an older bundle can have a blockId prop but no marker.
    // Recognize it by name.
    if (isFullWidthPageBlock(child) || isOfType(child, FullWidthPageBlock)) {
        return 'full';
    }
    return child.props.column;
}

/**
 * React matches siblings without a key by position, so it would give the state of a block to the
 * block that replaces it. Such a block gets the key of its position and its ID. A block with its own
 * key keeps it, so it keeps its state when another block is inserted before it.
 */
function keyByBlockId(blocks: React.ReactElement<PageBlockProps>[]) {
    // Children.map adds the position to the key, so blocks with the same ID do not clash. The other
    // keys that it makes start with a dot, so the prefix keeps them apart from these.
    return React.Children.map(blocks, block =>
        block.key === null && block.props.blockId ? (
            <React.Fragment key={`id:${block.props.blockId}`}>{block}</React.Fragment>
        ) : (
            block
        ),
    );
}

/**
 * @description *
 * This component governs the layout of the contents of a {@link Page} component.
 * It should contain all the {@link PageBlock} components that are to be displayed on the page.
 *
 * @docsCategory page-layout
 * @docsPage PageLayout
 * @docsWeight 0
 * @since 3.3.0
 */
export function PageLayout({ children, className }: Readonly<PageLayoutProps>) {
    const page = usePage();
    const isMobile = useIsMobile();
    // Separate blocks into categories
    const childArray: React.ReactElement<PageBlockProps>[] = [];
    const extensionBlocks = getDashboardPageBlocks(page.pageId ?? '');
    const { hasPermissions } = usePermissions();
    // In the skeleton of a loading page there is no entity yet: an extension block
    // shows as a skeleton card, and one that decides from the entity whether to
    // render does not show.
    const isSkeleton = useIsPageSkeleton();
    React.Children.forEach(children, child => {
        if (isPageBlock(child)) {
            childArray.push(child);
        }
        // check for a React Fragment
        if (React.isValidElement(child) && child.type === React.Fragment) {
            React.Children.forEach((child as React.ReactElement<PageBlockProps>).props.children, child => {
                if (isPageBlock(child)) {
                    childArray.push(child);
                }
            });
        }
    });

    const finalChildArray: React.ReactElement<PageBlockProps>[] = [];
    for (const childBlock of childArray) {
        if (childBlock) {
            // The name check finds a CustomFieldsPageBlock from another copy of this module. A build
            // can give a full-width block the same name, so a marked full-width block is excluded.
            const blockId =
                childBlock.props.blockId ??
                (!isFullWidthPageBlock(childBlock) && isOfType(childBlock, CustomFieldsPageBlock)
                    ? 'custom-fields'
                    : undefined);

            // Get all extension blocks with the same position blockId. A block without an ID
            // matches none: an extension whose position has no blockId must not target it.
            const matchingExtensionBlocks =
                blockId === undefined
                    ? []
                    : extensionBlocks.filter(block => block.location.position.blockId === blockId);

            // sort the blocks to make sure we have the correct order
            const arrangedExtensionBlocks = matchingExtensionBlocks.sort((a, b) => {
                const orderPriority = { before: 1, replace: 2, after: 3 };
                return orderPriority[a.location.position.order] - orderPriority[b.location.position.order];
            });

            type ExtensionBlockEntry = (typeof arrangedExtensionBlocks)[number];

            // using `hasPermissions` over `PermissionGuard` as this would defeat the `isPageBlock` typeguard
            const willBlockRender = (
                block: ExtensionBlockEntry,
            ): block is ExtensionBlockEntry & {
                component: NonNullable<ExtensionBlockEntry['component']>;
            } => {
                if (!block.component) return false;
                if (typeof block.shouldRender === 'function' && (isSkeleton || !block.shouldRender(page))) {
                    return false;
                }
                const required = block.requiresPermission ?? [];
                return hasPermissions(Array.isArray(required) ? required : [required]);
            };

            // A `replace`-ordered block only counts as a replacement when it would actually render —
            // otherwise the original child must be kept as a fallback.
            const replacementBlockExists = arrangedExtensionBlocks.some(
                block => block.location.position.order === 'replace' && willBlockRender(block),
            );

            let childBlockInserted = false;
            if (matchingExtensionBlocks.length > 0) {
                for (const extensionBlock of arrangedExtensionBlocks) {
                    // Insert child block before the first non-"before" block
                    if (
                        !childBlockInserted &&
                        !replacementBlockExists &&
                        extensionBlock.location.position.order !== 'before'
                    ) {
                        finalChildArray.push(childBlock);
                        childBlockInserted = true;
                    }

                    if (!willBlockRender(extensionBlock)) continue;

                    const isFullWidth = extensionBlock.location.column === 'full';
                    const BlockComponent = isFullWidth ? FullWidthPageBlock : PageBlock;

                    finalChildArray.push(
                        <BlockComponent
                            key={extensionBlock.id}
                            column={extensionBlock.location.column}
                            blockId={extensionBlock.id}
                            title={
                                isSkeleton && extensionBlock.title ? (
                                    <Skeleton className="h-[1lh] w-28" />
                                ) : (
                                    extensionBlock.title
                                )
                            }
                            description={
                                isSkeleton && extensionBlock.description ? (
                                    <Skeleton className="h-[1lh] w-48" />
                                ) : (
                                    extensionBlock.description
                                )
                            }
                        >
                            {isSkeleton ? (
                                <ExtensionBlockSkeleton />
                            ) : (
                                <extensionBlock.component context={page} />
                            )}
                        </BlockComponent>,
                    );
                }

                // If all blocks were "before", insert child block at the end
                if (!childBlockInserted && !replacementBlockExists) {
                    finalChildArray.push(childBlock);
                }
            } else {
                finalChildArray.push(childBlock);
            }
        }
    }

    const fullWidthBlocks = finalChildArray.filter(
        child => isPageBlock(child) && getBlockColumn(child) === 'full',
    );
    const mainBlocks = finalChildArray.filter(
        child => isPageBlock(child) && getBlockColumn(child) === 'main',
    );
    const sideBlocks = finalChildArray.filter(
        child => isPageBlock(child) && getBlockColumn(child) === 'side',
    );

    // A page whose blocks are all in the main column, or all full-width, keeps the element around
    // them across the mobile breakpoint, so React keeps the DOM, focus and state of the blocks.
    // The two desktop columns have their own keys, and the mobile element has the key of the column
    // that all its blocks are in. These keys change only where no block can stay in its element.
    const onlyColumn = (['main', 'full'] as const).find(column =>
        finalChildArray.every(child => getBlockColumn(child) === column),
    );
    const [layout, setLayout] = useState({ isMobile, onlyColumn, keys: { main: 0, full: 1 } });
    const { keys } = layout;
    const wrapperColumn = layout.onlyColumn;
    if (layout.isMobile !== isMobile) {
        // Blocks without a key are matched by position. New keys stop a block of a mixed page from
        // taking over the state of another block.
        const newKeys = { main: keys.main + 2, full: keys.full + 2 };
        // A mobile element of main blocks would stay as the empty main column after new
        // full-width blocks, and the Tab key would start from the end of the page.
        const leavesEmptyMain = !isMobile && layout.onlyColumn === 'main' && onlyColumn === 'full';
        setLayout({ isMobile, onlyColumn, keys: onlyColumn && !leavesEmptyMain ? keys : newKeys });
    } else if (isMobile && onlyColumn && layout.onlyColumn && layout.onlyColumn !== onlyColumn) {
        // The blocks changed column on mobile: their element keeps its key, so the columns swap.
        setLayout({ isMobile, onlyColumn, keys: { main: keys.full, full: keys.main } });
    } else if (isMobile && !layout.onlyColumn && finalChildArray.length === 0) {
        setLayout({ ...layout, onlyColumn });
    }

    return (
        <div className={cn('w-full space-y-4', className, '@container/layout')}>
            {isMobile && wrapperColumn ? (
                // React keeps an element only when its type, its position and its key stay the same.
                // So this div stands in for the desktop grid, and the div in it has the key of the
                // desktop column.
                <div>
                    <div key={keys[wrapperColumn]} className="space-y-4">
                        {keyByBlockId(finalChildArray)}
                    </div>
                </div>
            ) : isMobile ? (
                <div className="space-y-4">{keyByBlockId(finalChildArray)}</div>
            ) : sideBlocks.length === 0 ? (
                // No side column: the main blocks form one centred column as wide as the
                // main column of the 5:2 grid below. Full-width blocks keep the full width.
                <div className="grid grid-cols-1 gap-4">
                    {fullWidthBlocks.length > 0 && (
                        <div key={keys.full} className="space-y-4">
                            {keyByBlockId(fullWidthBlocks)}
                        </div>
                    )}
                    <div
                        key={keys.main}
                        className="mx-auto w-full min-w-0 space-y-4 @3xl/layout:max-w-[calc((100%-var(--spacing)*4)*5/7)]"
                        data-column="main"
                    >
                        {keyByBlockId(mainBlocks)}
                    </div>
                </div>
            ) : (
                // Main and side column at 5:2. At 1440px the side column is about 330px
                // and the main column about 830px.
                <div className="grid grid-cols-1 gap-4 @3xl/layout:grid-cols-[minmax(0,5fr)_minmax(0,2fr)]">
                    {fullWidthBlocks.length > 0 && (
                        <div key={keys.full} className="col-span-full space-y-4">
                            {keyByBlockId(fullWidthBlocks)}
                        </div>
                    )}
                    <div key={keys.main} className="min-w-0 space-y-4" data-column="main">
                        {keyByBlockId(mainBlocks)}
                    </div>
                    <div className="min-w-0 space-y-4" data-column="side">
                        {keyByBlockId(sideBlocks)}
                    </div>
                </div>
            )}
        </div>
    );
}

/**
 * An extension block in the skeleton of a loading page.
 */
function ExtensionBlockSkeleton() {
    return (
        <div className="space-y-3" aria-hidden="true">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-full" />
        </div>
    );
}

export function DetailFormGrid({ children }: Readonly<{ children: React.ReactNode }>) {
    return <div className="grid @md:grid-cols-2 gap-6 items-start mb-6">{children}</div>;
}

/**
 * @description
 * The title of a page. This should be used inside the {@link Page} component.
 *
 * The title is the page's `h1` for screen readers and is not shown: the last
 * breadcrumb in the header bar names the page.
 *
 * @docsCategory page-layout
 * @docsPage PageTitle
 * @since 3.3.0
 */
export function PageTitle({ children }: Readonly<{ children: React.ReactNode }>) {
    return (
        <PageHeaderTitle className="sr-only" data-testid="page-heading">
            {children}
        </PageHeaderTitle>
    );
}

export type InlineDropdownItem = Omit<DashboardActionBarItem, 'type' | 'pageId'>;

/**
 * @description
 * A component for displaying the main actions for a page. This should be used inside the {@link Page} component.
 *
 * The actions render at the right end of the header bar. A submit button among them
 * still submits the page form: it gets the form's id in its `form` attribute.
 *
 * You can add action bar items by including {@link ActionBarItem} components as direct children.
 *
 * **Mobile behavior:** On mobile viewports, the bar shows the {@link ActionBarItem}s with
 * `showOnMobile`, and the last one without it (the primary action). The other inline items and
 * plain children are hidden to prevent overflow. Extension items, the dropdown menu and entity
 * info remain visible on all viewports. Items with `showOnMobile` come first, with the extension
 * items placed at them, and get their own row when they don't fit beside the actions.
 *
 * @example
 * ```tsx
 * <PageActionBar>
 *     <ActionBarItem itemId="save-button" requiresPermission={['UpdateProduct']}>
 *         <Button type="submit">Update</Button>
 *     </ActionBarItem>
 * </PageActionBar>
 * ```
 *
 * @docsCategory page-layout
 * @docsPage PageActionBar
 * @docsWeight 0
 * @since 3.3.0
 */
export function PageActionBar({
    children,
    dropdownMenuItems,
}: Readonly<{
    children: React.ReactNode;
    /**
     * @description
     * Optional dropdown menu items to display in the action bar's context menu.
     */
    dropdownMenuItems?: InlineDropdownItem[];
}>) {
    const page = usePage();
    const actionBarItems = page.pageId ? getDashboardActionBarItems(page.pageId) : [];
    const childArray = React.Children.toArray(children);

    // Collect ActionBarItem children, and plain children (buttons etc.) which are not ActionBarItems
    const actionBarItemChildren: React.ReactElement<ActionBarItemProps>[] = [];
    const plainChildren: React.ReactNode[] = [];
    childArray.forEach(child => {
        if (isActionBarItem(child)) {
            actionBarItemChildren.push(child);
        } else {
            plainChildren.push(child);
        }
    });

    // Separate button items from dropdown items
    const extensionButtonItems = actionBarItems.filter(item => item.type !== 'dropdown');
    const actionBarDropdownItems = [
        ...(dropdownMenuItems ?? []).map(item => ({
            ...item,
            pageId: page.pageId ?? '',
            type: 'dropdown' as const,
        })),
        ...actionBarItems.filter(item => item.type === 'dropdown'),
    ];

    // Merge and sort inline items with extension items
    const mergedItems = mergeAndSortActionBarItems(actionBarItemChildren, extensionButtonItems);

    const isMobile = useIsMobile();

    // Determine if we should render the right section
    const hasRightContent =
        mergedItems.length > 0 ||
        plainChildren.length > 0 ||
        actionBarDropdownItems.length > 0 ||
        page.entity;

    // On mobile, show only the primary inline action (e.g. Update/Save/Create) and the extension
    // items beside the menu, to prevent overflow. The inline items which a page keeps on mobile,
    // such as its Store picker, are no action: they come before these, in their own group.
    const pageActions = mergedItems.filter(item => item.type === 'inline' && !item.showOnMobile);
    const primaryItem = pageActions.at(-1);
    const mobileItems = isMobile ? mergedItems.filter(item => item.showOnMobile) : [];
    const visibleMergedItems = isMobile
        ? mergedItems.filter(
              item => !item.showOnMobile && (item.type === 'extension' || item === primaryItem),
          )
        : mergedItems;

    // When the page provides its own actions, the primary slot is taken (e.g. Update/Save),
    // so extension buttons are demoted and may not render as primary. Checks mergedItems
    // rather than the raw children so that an extension which *replaces* the page action
    // is allowed to take over its primary styling. A Store picker or label is no action.
    const hasPageProvidedActions = pageActions.length > 0 || plainChildren.length > 0;

    const renderMergedItem = (mergedItem: MergedActionBarItem, index: number) => {
        if (mergedItem.type === 'inline') {
            return React.cloneElement(mergedItem.element, {
                key: `inline-${mergedItem.element.props.itemId}`,
            });
        } else {
            const extItem = mergedItem.item;
            const itemId = extItem.id ?? `extension-${extItem.component.name || index}`;
            return (
                <ActionBarItemWrapper
                    key={`ext-${extItem.id ?? extItem.pageId}-${index}`}
                    itemId={itemId}
                    demotePrimary={hasPageProvidedActions}
                >
                    <PageActionBarItem item={extItem} page={page} />
                </ActionBarItemWrapper>
            );
        }
    };

    return (
        <div className={cn('flex justify-end gap-2', isMobile && 'min-w-0 flex-wrap max-sm:flex-1')}>
            {mobileItems.length > 0 && (
                <div className="me-auto flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
                    {mobileItems.map((mergedItem, index) => renderMergedItem(mergedItem, index))}
                </div>
            )}
            {hasRightContent && (
                <div className={cn('flex justify-end gap-2 empty:hidden', isMobile && 'flex-wrap')}>
                    {/* Plain children only on desktop */}
                    {!isMobile &&
                        plainChildren.map((child, index) => (
                            <React.Fragment key={`plain-${index}`}>{child}</React.Fragment>
                        ))}
                    {/* Merged ActionBarItem children (filtered on mobile) */}
                    {visibleMergedItems.map((mergedItem, index) => renderMergedItem(mergedItem, index))}
                    <PageActionBarMenu items={actionBarDropdownItems} page={page} />
                </div>
            )}
        </div>
    );
}

/**
 * Checks if a React child is an ActionBarItem component.
 */
function isActionBarItem(child: unknown): child is React.ReactElement<ActionBarItemProps> {
    return React.isValidElement(child) && isOfType(child, ActionBarItem);
}

/**
 * Represents a merged action bar item that can be either inline (ActionBarItem child) or from an extension.
 * Used internally for sorting and rendering.
 *
 * `showOnMobile` puts it in the first group of the bar on mobile. An extension item takes it from the
 * item it is placed at, so that it stays beside that item.
 */
type MergedActionBarItem = { showOnMobile?: boolean } & (
    | { type: 'inline'; element: React.ReactElement<ActionBarItemProps> }
    | { type: 'extension'; item: DashboardActionBarItem }
);

type PositionedExtensionActionBarItem = {
    showOnMobile?: boolean;
    type: 'extension';
    item: DashboardActionBarItem & { position: ActionBarItemPosition };
};

function isPositionedExtensionActionBarItem(
    item: MergedActionBarItem,
): item is PositionedExtensionActionBarItem {
    return item.type === 'extension' && !!item.item.position;
}

/**
 * Merges inline ActionBarItem children with extension items, applying position-based ordering.
 * Uses the same priority sorting as page blocks: before=1, replace=2, after=3.
 */
function mergeAndSortActionBarItems(
    inlineElements: React.ReactElement<ActionBarItemProps>[],
    extensionItems: DashboardActionBarItem[],
): MergedActionBarItem[] {
    const result: MergedActionBarItem[] = [];

    // Treat inline ActionBarItem children and extension items as the same kind of sortable node.
    // This lets position.itemId target either an inline ActionBarItem.itemId or another extension item's id.
    const inlineItems: MergedActionBarItem[] = inlineElements.map(element => ({
        type: 'inline',
        element,
        showOnMobile: element.props.showOnMobile,
    }));
    const extensionActionItems: MergedActionBarItem[] = extensionItems.map(item => ({
        type: 'extension',
        item,
    }));
    const getItemId = (item: MergedActionBarItem): string | undefined =>
        item.type === 'inline' ? item.element.props.itemId : item.item.id;

    // Sort by order priority: before=1, replace=2, after=3
    const orderPriority: Record<ActionBarItemPosition['order'], number> = {
        before: 1,
        replace: 2,
        after: 3,
    };

    // First, use extension items WITHOUT a position as root items (they still go first,
    // preserving the previous behavior). Inline items are also root items.
    const rootItems = [
        ...extensionActionItems.filter(item => !isPositionedExtensionActionBarItem(item)),
        ...inlineItems,
    ];

    // Group positioned extension items by their target id. The target id may refer to either
    // an inline ActionBarItem.itemId or a DashboardActionBarItem.id.
    const extensionsByTargetId = new Map<string, PositionedExtensionActionBarItem[]>();

    for (const item of extensionActionItems.filter(isPositionedExtensionActionBarItem)) {
        const targetItems = extensionsByTargetId.get(item.item.position.itemId) ?? [];
        extensionsByTargetId.set(item.item.position.itemId, [...targetItems, item]);
    }

    const renderedExtensionItems = new Set<DashboardActionBarItem>();

    function renderItem(item: MergedActionBarItem) {
        // Prevent duplicate rendering if multiple paths reference the same extension item.
        if (item.type === 'extension') {
            if (renderedExtensionItems.has(item.item)) {
                return;
            }
            renderedExtensionItems.add(item.item);
        }

        const itemId = getItemId(item);
        const extensions = itemId
            ? [...(extensionsByTargetId.get(itemId) ?? [])].sort((a, b) => {
                  return orderPriority[a.item.position.order] - orderPriority[b.item.position.order];
              })
            : [];
        const renderExtensions = (order: ActionBarItemPosition['order']) => {
            for (const extension of extensions.filter(ext => ext.item.position.order === order)) {
                renderItem({ ...extension, showOnMobile: item.showOnMobile });
            }
        };

        // Render positioned items in before / replace / after order around their target.
        renderExtensions('before');
        if (extensions.some(ext => ext.item.position.order === 'replace')) {
            renderExtensions('replace');
        } else {
            result.push(item);
        }
        renderExtensions('after');
    }

    for (const item of rootItems) {
        renderItem(item);
    }

    // A positioned extension can be unreachable from the root walk if its target id is
    // missing, or if positioned extensions only reference each other in a cycle. Render
    // any remaining extension items so they do not silently disappear.
    for (const item of extensionActionItems) {
        if (item.type === 'extension' && !renderedExtensionItems.has(item.item)) {
            renderItem(item);
        }
    }

    return result;
}

function PageActionBarItem({
    item,
    page,
}: Readonly<{ item: DashboardActionBarItem; page: PageContextValue }>) {
    return (
        <PermissionGuard requires={item.requiresPermission ?? []}>
            <item.component context={page} />
        </PermissionGuard>
    );
}

/**
 * The ⋯ menu at the end of the action bar. It holds the page's rare actions (inline
 * `dropdownMenuItems` and extension dropdown items) and, below them, the ID and dates
 * of the page entity.
 */
function PageActionBarMenu({
    items,
    page,
}: Readonly<{ items: DashboardActionBarItem[]; page: PageContextValue }>) {
    const { hasPermissions, permissionsLoaded } = usePermissions();
    const { formatDate } = useLocalFormat();
    const { t } = useLingui();
    // Filter by permission up front so an under-permissioned user never sees an
    // empty menu. Items without a `requiresPermission` are always visible.
    const visibleItems = items.filter(item => {
        const required = item.requiresPermission ?? [];
        return hasPermissions(Array.isArray(required) ? required : [required]);
    });
    const entity = page.entity;
    const hasEntityInfo = !!entity?.id;

    if (visibleItems.length === 0 && !hasEntityInfo) {
        if (permissionsLoaded || items.length === 0) {
            return null;
        }
        // Until the permissions load, the button holds its place, as an ActionBarItem does.
        return (
            <span className="contents invisible" aria-hidden inert>
                <Button variant="ghost" size="icon" aria-label={t`More actions`}>
                    <MoreHorizontalIcon />
                </Button>
            </span>
        );
    }

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t`More actions`}
                        data-testid="action-bar-dropdown-trigger"
                    />
                }
            >
                <MoreHorizontalIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-56">
                {visibleItems.map((item, index) => (
                    <item.component key={item.pageId + index} context={page} />
                ))}
                {visibleItems.length > 0 && hasEntityInfo && <DropdownMenuSeparator />}
                {hasEntityInfo && (
                    <DropdownMenuGroup data-testid="entity-info">
                        <DropdownMenuLabel>
                            <Trans>Entity information</Trans>
                        </DropdownMenuLabel>
                        <DescriptionList
                            orientation="horizontal"
                            className="items-center gap-x-4 gap-y-1.5 px-2 pb-1.5"
                        >
                            <DescriptionItem>
                                <DescriptionTerm>ID</DescriptionTerm>
                                <DescriptionDetail className="justify-self-end">
                                    <IdChip
                                        value={String(entity.id)}
                                        copyLabel={t`Copy ID`}
                                        copiedLabel={t`Copied`}
                                    />
                                </DescriptionDetail>
                            </DescriptionItem>
                            {entity.createdAt && (
                                <DescriptionItem>
                                    <DescriptionTerm>
                                        <Trans>Created</Trans>
                                    </DescriptionTerm>
                                    <DescriptionDetail className="justify-self-end tabular-nums">
                                        {formatDate(entity.createdAt)}
                                    </DescriptionDetail>
                                </DescriptionItem>
                            )}
                            {entity.updatedAt && (
                                <DescriptionItem>
                                    <DescriptionTerm>
                                        <Trans>Updated</Trans>
                                    </DescriptionTerm>
                                    <DescriptionDetail className="justify-self-end tabular-nums">
                                        {formatDate(entity.updatedAt)}
                                    </DescriptionDetail>
                                </DescriptionItem>
                            )}
                        </DescriptionList>
                    </DropdownMenuGroup>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/**
 * @description
 * Props used to configure the {@link PageBlock} component.
 *
 * @docsCategory page-layout
 * @docsPage PageBlock
 * @since 3.3.0
 */
export type PageBlockProps = {
    /**
     * @description
     * The content of the block.
     */
    children?: React.ReactNode;
    /**
     * @description
     * Which column this block should appear in
     */
    column: 'main' | 'side' | 'full';
    /**
     * @description
     * The ID of the block, e.g. "gift-cards" or "related-products".
     *
     * When a condition shows different blocks at the same position, give each block a distinct stable
     * ID. If you set React keys, make those distinct too. Otherwise the new block can inherit unsaved
     * input.
     */
    blockId?: string;
    /**
     * @description
     * The title of the block, e.g. "Gift Cards" or "Related Products".
     */
    title?: React.ReactNode | string;
    /**
     * @description
     * An optional description of the block.
     */
    description?: React.ReactNode | string;
    /**
     * @description
     * An optional set of CSS classes to apply to the block.
     */
    className?: string;
    /**
     * @description
     * The visual treatment of the block. The default `'card'` wraps the content
     * in a Card. Use `'bare'` for content that provides its own surface — such as
     * a `DataTable` — to avoid a box-in-box appearance. In the bare layout the
     * title and description are rendered as a heading above the content.
     *
     * @default 'card'
     * @since 3.8.0
     */
    layout?: 'card' | 'bare';
};

/**
 * @description *
 * A component for displaying a block of content on a page. This should be used inside the {@link PageLayout} component.
 * It should be provided with a `column` prop to determine which column it should appear in, and a `blockId` prop
 * to identify the block.
 *
 * @example
 * ```tsx
 * <PageBlock column="main" blockId="my-block">
 *  <div>My Block</div>
 * </PageBlock>
 * ```
 *
 * @docsCategory page-layout
 * @docsPage PageBlock
 * @docsWeight 0
 * @since 3.3.0
 */
export function PageBlock({
    children,
    title,
    description,
    className,
    blockId,
    column,
    layout = 'card',
}: Readonly<PageBlockProps>) {
    // The translated fields in the block. While there are any, the block shows the language
    // they edit in its header
    const [translatedFields, setTranslatedFields] = useState(0);
    const registerTranslatedField = useCallback(() => {
        setTranslatedFields(count => count + 1);
        return () => setTranslatedFields(count => count - 1);
    }, []);
    const contextValue = useMemo(
        () => ({
            blockId,
            title,
            description,
            column,
            registerTranslatedField,
        }),
        [blockId, title, description, column, registerTranslatedField],
    );
    const header = (
        <PageBlockHeader
            title={title}
            description={description}
            layout={layout}
            hasTranslatedFields={translatedFields > 0}
        />
    );
    return (
        <PageBlockContext.Provider value={contextValue}>
            <LocationWrapper>
                {layout === 'bare' ? (
                    <div className={cn('@container w-full', className)}>
                        {header}
                        {children}
                    </div>
                ) : (
                    <Card className={cn('@container  w-full', className)}>
                        {header}
                        <CardContent>{children}</CardContent>
                    </Card>
                )}
            </LocationWrapper>
        </PageBlockContext.Provider>
    );
}

type PageBlockHeaderProps = Pick<PageBlockProps, 'title' | 'description' | 'layout'>;

/**
 * The title and description of a PageBlock, and the language select when the block holds
 * translated fields. Nothing when there is none of them.
 */
function PageBlockHeader({
    hasTranslatedFields,
    ...props
}: Readonly<PageBlockHeaderProps & { hasTranslatedFields: boolean }>) {
    if (hasTranslatedFields) {
        return <TranslatedPageBlockHeader {...props} />;
    }
    return props.title || props.description ? <PageBlockHeaderContent {...props} /> : null;
}

function TranslatedPageBlockHeader(props: Readonly<PageBlockHeaderProps>) {
    const showsLanguageSelect = useHasPageLanguageChoice();
    if (!showsLanguageSelect && !props.title && !props.description) {
        return null;
    }
    return <PageBlockHeaderContent {...props} action={showsLanguageSelect ? <PageLanguageSelect /> : null} />;
}

function PageBlockHeaderContent({
    title,
    description,
    layout = 'card',
    action,
}: Readonly<PageBlockHeaderProps & { action?: React.ReactNode }>) {
    if (layout === 'bare') {
        return (
            <div className="mb-4 flex items-start justify-between gap-4">
                <div className="grid gap-1">
                    {title && <div className="text-style-card-title">{title}</div>}
                    {description && <div className="text-muted-foreground text-sm">{description}</div>}
                </div>
                {action}
            </div>
        );
    }
    return (
        <CardHeader>
            {title && <CardTitle>{title}</CardTitle>}
            {description && <CardDescription>{description}</CardDescription>}
            {action && <CardAction>{action}</CardAction>}
        </CardHeader>
    );
}

// The `control` of any react-hook-form form. Since react-hook-form 7.72.0 a form's `Control<T>`
// is not assignable to `Control<any, any>`. Typing every member as `any` keeps the check that
// the value is a control, and the type is still assignable to `Control<any>` where it is read.
type AnyFormControl = { [K in keyof Control<any, any, any>]: any };

/**
 * @description
 * **Status: Developer Preview**
 *
 * A component for displaying a block of content on a page that takes up the full width of the page.
 * This should be used inside the {@link PageLayout} component.
 *
 * @docsCategory components
 * @docsPage PageBlock
 * @since 3.3.0
 */
export function FullWidthPageBlock({
    children,
    className,
    blockId,
}: Readonly<Pick<PageBlockProps, 'children' | 'className' | 'blockId'>>) {
    const contextValue = useMemo(() => ({ blockId, column: 'full' as const }), [blockId]);
    return (
        <PageBlockContext.Provider value={contextValue}>
            <LocationWrapper>
                <div className={cn('w-full', className)}>{children}</div>
            </LocationWrapper>
        </PageBlockContext.Provider>
    );
}

// `PageLayout` finds a `FullWidthPageBlock` by this marker. `Symbol.for` gives every copy of this
// module the same symbol, so a block that an extension imports from another copy is found too.
const fullWidthPageBlockMarker = Symbol.for('@vendure/dashboard/FullWidthPageBlock');
Object.defineProperty(FullWidthPageBlock, fullWidthPageBlockMarker, { value: true });

/**
 * @description *
 * A component for displaying an auto-generated form for custom fields on a page.
 * This is a special form of {@link PageBlock} that automatically generates
 * a form corresponding to the custom fields for the given entity type.
 *
 * @example
 * ```tsx
 * <CustomFieldsPageBlock column="main" entityType="Product" control={form.control} />
 * ```
 *
 * @docsCategory page-layout
 * @docsPage PageBlock
 * @since 3.3.0
 */
export function CustomFieldsPageBlock({
    column,
    entityType,
    control,
    disabled,
    baseDataReadOnly,
}: Readonly<{
    column: 'main' | 'side';
    entityType: string;
    control: AnyFormControl;
    /**
     * When true, all custom fields are disabled.
     * Since 4.0.0
     */
    disabled?: boolean;
    /**
     * When true, only the Store-scoped custom fields can be edited: see useEditableBaseData.
     * Since 4.0.0
     */
    baseDataReadOnly?: boolean;
}>) {
    const { entity } = usePage();
    const customFieldConfig = useCustomFieldConfig(entityType);
    const isServerConfigLoaded = useIsServerConfigLoaded();

    // Until the server config has resolved we don't know whether this entity
    // has custom fields or not. Render a skeleton placeholder block so the
    // page layout doesn't visibly jump once the config arrives. Once loaded
    // and we're confident there are no custom fields, render nothing.
    if (!isServerConfigLoaded) {
        return (
            <PageBlock column={column} blockId="custom-fields">
                <div className="space-y-4" aria-hidden="true">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-9 w-full" />
                </div>
            </PageBlock>
        );
    }
    if (!customFieldConfig || customFieldConfig.length === 0) {
        return null;
    }
    return (
        <PageBlock column={column} blockId="custom-fields">
            <CustomFieldsForm
                entityType={entityType}
                control={control}
                disabled={disabled}
                baseDataReadOnly={baseDataReadOnly}
                canPickStore={!!entity}
            />
        </PageBlock>
    );
}

/**
 * @description
 * This compares the type of a React component to a given type.
 * It is safer than a simple `el === Component` check, as it also works in the context of
 * the Vite build where the component is not the same reference.
 */
export function isOfType(el: unknown, type: React.FunctionComponent<any>): boolean {
    if (React.isValidElement(el)) {
        const elTypeName = typeof el.type === 'string' ? el.type : (el.type as React.FunctionComponent).name;
        return elTypeName === type.name;
    }
    return false;
}
