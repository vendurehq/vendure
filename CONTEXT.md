# Vendure

Vendure models commerce configuration and operational data shared by its Admin and Shop APIs.

## Language

**Library Asset**:
An Asset discoverable through ordinary Asset queries and available for catalog relationships.

**System Asset**:
An Asset used by an internal feature and omitted from ordinary Asset queries. A System Asset is managed through the operation which owns it. This classification does not control access to the underlying storage URL.

**Shipping Option**:
One priced choice offered by a ShippingMethod, such as a carrier service. A ShippingCalculator that returns a single result offers one Shipping Option, whose code is null unless the calculator gives it one. The chosen Shipping Option is identified by its code, which is stored on the ShippingLine.

**Store**:
A brand's or tenant's order book, team and merchandising. A Store sells into one or more Markets, through one or more Sales Channels, and its Customers come from one Customer Pool. Orders, administrators, payment methods and shipping methods belong to a Store; products and collections are global or owned by a Store.
_Avoid_: using "channel" for a Store. In v4 "channel" means a v3 Channel (upgrade code only) or a Sales Channel.

**Market**:
The commercial terms a Store sells under: exactly one currency, the prices which apply, the languages, the tax settings and the countries it sells into, with default tax and shipping zones. A Store usually has one Market per region and currency, so one region in two currencies takes two Markets. A Market can narrow what the Store offers (products, stock locations, payment methods) in the same way as a Sales Channel: an empty list means everything the Store offers. A Market's assortment is always `ALL_EXCEPT`, so it narrows products only by leaving some out; a Sales Channel's can also be `ONLY` a list. A promotion can be limited to Markets with the `market` condition.
_Avoid_: "Market" for a language or a country alone, and "region" for the unit of sale (a region in two currencies is two Markets).

**Sales Channel**:
The place where a sale happens, such as a web shop, an app or a till. It belongs to one Store, carries the public token that storefront requests send, has a default Market, and is recorded on the Order. A Sales Channel can narrow what the Store offers (products through its assortment, stock locations, payment methods) in the same way as a Market: an empty list means everything the Store offers. A promotion can be limited to Sales Channels with the `sales_channel` condition. It is the place of a sale, where a Market is its commercial terms. A place of sale that needs its own catalog prices gets its own Market. A Sales Channel never owns data. Always written "Sales Channel" or `salesChannel`.
_Avoid_: "channel" alone.

**Seller**:
The person or organization that sells goods in a Store. A Seller offers a Product Variant through a Listing, which the Store approves, and can own entities and price lists. A default installation has one default Seller.

**Customer Pool**:
The set of Customer accounts which one or more Stores share. Every Store references exactly one pool. A pool can change only while its Store has no Customers or Orders.

**Owner**:
Who may edit an entity's base data: global (a global administrator), one Store, or one Seller. An entity has an owner through the owner columns, `ownerStoreId` and `ownerSellerId`, never both a Store and a Seller. In code an owner is an `EntityOwner`: `{ kind: 'global' }`, `{ kind: 'store', storeId }` or `{ kind: 'seller', sellerId }`. The Admin API returns it as an `Owner`, whose kind is the `OwnerKind` enum, the one enum for "global, a Store or a Seller".
_Avoid_: using "owner" for the Customer or User who placed an Order.

**Scope**:
The reach of a Role Assignment, of a permission check or of a request: global, one Store, or one Seller, written as an `EntityOwner` like an Owner. A global Role Assignment covers every Store and Seller; a Store or Seller assignment covers only its own. A permission check takes `(ctx, permissions, target)`, and without a target checks the scope of the request: its Seller in a Seller context, global in a global context, and otherwise its Store. A permission definition lists the scopes at which it can be granted as owner kinds (`'global'`, `'store'`, `'seller'`); the Admin API returns them as `OwnerKind` values. A Dashboard page can also work in a local scope of its own, the Store, Seller and Market that its requests send.
_Avoid_: "scope" for a Settings Store key's isolation (call that its scope key), and for `CustomFieldScope` (call that where a custom field's value lives: per entity or per Store).

**Read Scope**:
What a read in a request sees. A global context on the Admin API reads every Store, owner and pool. A Seller context reads only its Seller's rows. Any other context reads the global entities and those of its Store, and its Store's pool. The owners and the Store come from `getReadScope(ctx)`, which both the SQL filters and the in-memory checks use, so a list and a single read agree. The pool comes from `getReadPoolId()`, as it can need a query.

**Listing**:
The row which offers a Product Variant in a Store: one for each variant, Store and Seller. A Listing with no Seller is the shop's own offer. Its `ListingStatus` (`PENDING`, `LISTED`, `PAUSED`) says whether the variant is on sale in the Store; only a Seller's Listing is `PENDING`, until the Store approves it. "Listing" is the one word for "a Store sells this". A Store can list a variant, Product or Collection without a row, through its global catalog, so the `StoreListingStatus` (`LISTED`, `PAUSED`, `NOT_LISTED`) says how a Store lists one, with or without a row, and is what `set…StoreListing` mutations and `storeListingStatus` fields use.
_Avoid_: "listing" for a page of search results or a list of items; say "list". "Approved" for a status: an approved Listing is `LISTED`. "Enabled in the channel" for a Store listing.

**Assortment**:
What a scope sells of what the level above it offers, as an `AssortmentMode` and a list of items. `ALL_EXCEPT` sells everything except the items on the list, so new items appear at once; `ONLY` sells just the items on the list. A Store's global catalog is an assortment of the global Products and Collections (`globalCatalog`), a Sales Channel's is of the Store's products (`assortment`), and a Market's is always `ALL_EXCEPT` of the Store's products.
_Avoid_: "exclusions", "excluded products" or "selected" for a scope's list; say its assortment list.

**Offer**:
A Product Variant as one seller sells it in a Store: the shop's own offer, or a Seller's. Each offer is a Listing, with its own price from its seller's price lists. The offer which a storefront shows first is the default offer, which the `OfferSelectionStrategy` picks.
_Avoid_: "offer" for a promotion or a discount.

**Price List**:
A list of prices for Product Variants in one currency, owned globally, by a Store or by a Seller. Each Store has a base list for each currency it sells in. Other lists, such as a sale or a customer group's contract prices, apply on top by priority, validity, status and targets.

**Role Assignment**:
The grant of a Role to a User at a Scope: global, in one Store, or for one Seller. The Role defines the permissions; the Role Assignment supplies the Scope, so one global Role can be granted to many Users, each at their own Scope.

