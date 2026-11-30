import { describe, expect, it } from 'vitest';

import type { NavMenuItem, NavMenuSection } from '../../framework/nav-menu/nav-menu-extensions.js';
import { getNavMenuConfig, setNavMenuConfig } from '../../framework/nav-menu/nav-menu-extensions.js';
import { platformPromotionFixture } from '../../framework/platform-promotion/platform-promotion.fixture.js';
import { registerLockedNavigation } from '../../framework/platform-promotion/register-locked-navigation.js';
import { getNavSectionLink } from './nav-section-link.js';

function item(id: string, title: string): NavMenuItem {
    return { id, title, url: `/${id}` };
}

function section(title: string, items: NavMenuItem[]): NavMenuSection {
    return { id: title.toLowerCase(), title, items };
}

/** A locked Platform item, as registered from the promotion fixture. */
function lockedItem(): NavMenuItem {
    setNavMenuConfig({ sections: [] });
    registerLockedNavigation(platformPromotionFixture);
    const locked = getNavMenuConfig()
        .sections.flatMap(s => ('items' in s ? (s.items ?? []) : []))
        .at(0);
    if (!locked) {
        throw new Error('The fixture registers no locked item');
    }
    return locked;
}

// OSS-1668
describe('getNavSectionLink', () => {
    it('links a group to its first item and keeps all items as children', () => {
        const products = item('products', 'Products');
        const facets = item('facets', 'Facets');
        expect(getNavSectionLink(section('Catalog', [products, facets]))).toEqual({
            kind: 'group',
            link: products,
            children: [products, facets],
        });
    });

    it('leaves out a first item that carries the section title', () => {
        const customers = item('customers', 'Customers');
        const groups = item('customer-groups', 'Customer Groups');
        expect(getNavSectionLink(section('Customers', [customers, groups]))).toEqual({
            kind: 'group',
            link: customers,
            children: [groups],
        });
    });

    // A user who may read customer groups but not customers.
    it('keeps the plain group when the same-name item is not permitted', () => {
        const groups = item('customer-groups', 'Customer Groups');
        const other = item('addresses', 'Addresses');
        expect(getNavSectionLink(section('Customers', [groups, other]))).toEqual({
            kind: 'group',
            link: groups,
            children: [groups, other],
        });
    });

    it('draws a one-item section as that item', () => {
        const orders = item('orders', 'Orders');
        expect(getNavSectionLink(section('Sales', [orders]))).toEqual({
            kind: 'link',
            item: orders,
            title: 'Orders',
        });
    });

    it('makes a one-item section a group again when an extension adds an item', () => {
        const orders = item('orders', 'Orders');
        const drafts = item('drafts', 'Draft Orders');
        expect(getNavSectionLink(section('Sales', [orders, drafts]))).toMatchObject({
            kind: 'group',
            link: orders,
            children: [orders, drafts],
        });
    });

    it('keeps the section title for a single locked item', () => {
        const locked = lockedItem();
        expect(getNavSectionLink(section('Approvals', [locked]))).toEqual({
            kind: 'link',
            item: locked,
            title: 'Approvals',
        });
    });

    it('never links a group title to a locked item', () => {
        const locked = lockedItem();
        const open = item('open', 'Open');
        expect(getNavSectionLink(section('Mixed', [locked, open]))).toEqual({
            kind: 'group',
            link: open,
            children: [locked, open],
        });
        expect(getNavSectionLink(section('Locked', [locked, locked]))).toMatchObject({
            kind: 'group',
            link: undefined,
        });
    });
});
