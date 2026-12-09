# v4 Channel redesign: TODO flag index

In v4, a Channel is split into a Store, a Market, a SalesChannel and a CustomerPool. During the
transition, each Channel is mirrored into one Store, one Market and one SalesChannel with the same
id, so code that still reads `ctx.channel` or `ctx.channelId` keeps working.

Code that still needs to move is marked with `// TODO(v4-channels <id>): <reason>`. The id names the
follow-up change that updates the site. Search for `TODO(v4-channels P3-1)`, for example, to find every
site that one change touches.

This file and every flag are removed in P11-2, together with Channel and the mirror.

## Ids

- **P0-1:** Store, Market, SalesChannel and CustomerPool are mirrored from each Channel.
- **P1-1:** Products, option groups, facets, facet values, assets and collections get owners.
- **P1-2:** product and collection channel assignments become Store assignments, with a global catalog option.
- **P1-3:** variant channel assignments become Listing rows.
- **P1-4:** the custom field scope `channel` becomes `store`.
- **P1-5:** slugs become unique per Store, and SKUs unique per owner.
- **P1-6:** plugin entities can be StoreAware.
- **P1-7:** collection filters for a global collection run once, in a global context, and their jobs carry Store and Market ids, not a channel token.
- **P1-8:** shared imports write global data only.
- **P2-4:** variant prices become base price-list entries.
- **P3-1:** currency, languages and tax settings move to Market, and the Market is resolved per request.
- **P3-2:** orders record their Market and SalesChannel and are priced from the order's Market.
- **P3-3:** Zones and TaxRates get owners, TaxCategory becomes global, and `TaxZoneStrategy` takes the Market instead of the Channel.
- **P3-6:** stock locations are resolved from owner, Store and Market, and the stock settings move to Store.
- **P3-7:** payment methods are Store-owned, with an optional Market restriction.
- **P3-S:** a SalesChannel narrows the stock locations further, and the store check checks that too.
- **P4-1:** role owners and role assignment scopes become global, Store or Seller.
- **P4-2:** permissions are resolved per scope in the resolver, the session cache and the RequestContext.
- **P4-3:** a Seller context acts for its Seller: Seller admins create their own rows and update their own Listings.
- **P4-5:** a Seller context reads its own rows: products, stock locations, Listings and orders.
- **P4-6:** API keys are scoped by their role assignments.
- **P5-1:** customers, users and customer groups are scoped by CustomerPool.
- **P5-2:** customers are linked to Stores, with a permission for the whole pool.
- **P5-6:** language and currency defaults are decided for Store and global contexts.
- **P6-3:** order lines carry their seller, and orders are split by seller.
- **P6-6:** each Store keeps one active order per customer, and its lines are re-checked on change.
- **P7-2:** the search indexer is reworked for global data and Market prices.
- **P7-3:** search filters by the SalesChannel assortment and `purchasable`, and prices by the buy box, with price filters, stats and offer ranges.
- **P7-7:** the store check checks the search index per Market, and reports a stale index.
- **P8-1:** buyer visibility applies to every Shop API read of products and variants.
- **P9-6:** `mergeStores()` and `vendure store merge` get a price lists mode, which merges B2B segment Stores into price lists for customer groups.
- **P10-2:** the Dashboard has Store, Market, SalesChannel and CustomerPool settings pages, and lists the Stores of a CustomerPool.
- **P10-5:** the Dashboard's role assignment pickers list Stores through the Store Admin API and use the active Store or Seller.
- **P10-6:** the Dashboard shows seller orders by Seller and the Listings of a Seller, and a Seller's price list offers the Markets of the Stores it sells in.
- **P11-2:** Channel, ChannelAware and the mirror are removed, and what still reads them moves to Store, Market or SalesChannel.
