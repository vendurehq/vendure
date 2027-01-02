# Dev Server Scenarios

Pre-built v4 `Store`, `Market`, `SalesChannel`, `Seller`, `CustomerPool`, `PriceList`, and `RoleAssignment` setups for local testing.

## Quick Start

```bash
cd packages/dev-server

# List scenarios
bun run populate:scenario -- --list

# Populate a scenario (with DB=sqlite, writes to vendure-<id>.sqlite)
DB=sqlite bun run populate:scenario marketplace

# Start the server with the matching scenario config and database
DB=sqlite VENDURE_SCENARIO=marketplace bun run dev
```

### Database & Config Behavior

- **`VENDURE_SCENARIO=<id>`**: Loads scenario-specific plugins, strategies, or custom fields from the config customizer of the scenario in [`index.ts`](./index.ts) (applied in [`dev-config.ts`](../dev-config.ts)). A `SeedPack` carries no configuration, so the config sits beside it. `dev-config.ts` also configures `authOptions.customerImpersonation`.
- **SQLite isolation**: With `DB=sqlite`, each scenario uses `vendure-<id>.sqlite` so scenarios do not overwrite each other. Override the file path with `VENDURE_SQLITE_DB=<path>`.
- **Postgres / MySQL**: Pass `DB=postgres` or `DB=mysql` as usual; `populate:scenario` resets all tables in the target database before seeding.

---

## Scenarios

All scenarios include global `superadmin` / `superadmin`. Non-superadmin users and customers use password `test`.

### `omnichannel-markets`
Requires `VENDURE_SCENARIO=omnichannel-markets` (`AddressBasedTaxZoneStrategy`). 1 Store (`default-store`, `globalCatalog: ALL_EXCEPT`), 3 Markets, 3 SalesChannels, 4 StockLocations, country TaxRates (`DE` 19%, `FR` 20%, `NL` 21%, `GB` 20%, `US` 8%), partial `de`/`fr` translations, variant Market exclusions & channel assortments, and mixed order fulfillment states.

- **StockLocations**: `EU Central Warehouse (Frankfurt)`, `London UK Warehouse`, `New Jersey US Warehouse`, `Berlin Retail Store` (low stock = 2 on `variants[0]` in UK)
- **Markets**: `eu-eur` (`EUR`, tax-incl., EU + Berlin stock, `sepa-eu-instant` payment with `automaticSettle: false`), `uk-gbp` (`GBP`, tax-incl., UK stock only, variant exclusion, `uk-royal-mail`), `us-usd` (`USD`, tax-excl., US stock only, product exclusion, 15% launch PriceList, `us-ground` + `us-ach-wire`)
- **SalesChannels**:
  - `web-storefront` (`ALL_EXCEPT` excluding `POS-GIFT-WRAP`, warehouse stock)
  - `mobile-app` (`token: mobile-app-token`, `ONLY` first 4 products + 1 specific variant, `mobile-app-5` SalesChannel PriceList)
  - `berlin-pos` (`token: berlin-pos-token`, `allowedMarkets: [eu-eur]`, `Berlin Retail Store` stock only, €0 `berlin-pos-pickup`)
- **Customers & Orders**: `clara.eu@example.com` (`Delivered` EU Web & Berlin POS pickup, `PaymentAuthorized` FR Mobile, and open UK cart), `sam.us@example.com` (`PartiallyShipped` US Mobile)

### `multi-brand-pools`
Requires `VENDURE_SCENARIO=multi-brand-pools` (enables Store-scoped `Product.storeBadge`, `Collection.storeBannerText`, and `Customer.storeLoyaltyTier`). 3 Stores across 2 CustomerPools (`default` and `b2b-pool`), `ALL_EXCEPT` vs. `ONLY` catalogs, Store-owned Tax/Zones/Facets/Collections/Promotions, shared StockLocation, `CustomerStore` links, Store-owned RBAC Role, and scoped `ApiKey`s.

- **Stores**:
  - `brand-alpha` (`default` pool, `ALL_EXCEPT` catalog with Product #6 paused, `USD`, `ALPHA-JKT-01`, `ALPHA10` promo, `Shared Retail Distribution Hub` shared with `brand-beta`)
  - `brand-beta` (`default` pool, `ONLY` catalog & curated Collections, `EUR`, 1 paused variant on `globalProducts[0]`, Store-owned `beta-edition` Facet & `beta-store-exclusives` Collection, `BETA-LAMP-01`, `BETA15` promo)
  - `trade-portal` (`b2b-pool`, `ONLY` catalog, `USD`, Store-owned `Trade Tax-Exempt Zone` & 0% `TaxRate`, `trade-bulk-packs` Collection, `TRADE-PALLET-50`)
- **Admins & ApiKeys**: `alpha-manager@vendure.local` (Store-owned `alpha-store-owner-role` + delegated RBAC/API key/impersonation perms), `beta-merchandiser@vendure.local`, `retail-support@vendure.local` (`brand-alpha` + `brand-beta`, `ReadPoolCustomers`), `trade-admin@vendure.local`; 2 scoped `ApiKey`s (`Brand Alpha ERP Sync`, `Retail Support Integration`)
- **Customers**: `shared.shopper@example.com` (orders in `brand-alpha` & `brand-beta`), `jordan.dual@example.com` (separate accounts in `default` and `b2b-pool`), `alpha.only@example.com`, `trade.buyer@example.com` (`b2b-pool` order), plus guest Customer `guest.customer@example.com` (no User / no order — impersonation refusal case)

### `marketplace`
Requires `VENDURE_SCENARIO=marketplace` (`MultivendorPlugin` + `MarketplaceOriginTaxZoneStrategy`). Exercises Shop own offers vs. 2 Sellers, `DE`/`FR`/`NL` origin tax rates, competing `Listing` states, Seller promo PriceLists & Promotions, `availableToSellers` Store shipping, and split Aggregate/Seller orders.

- **Stores**: `megamart` (`ALL_EXCEPT`, `EUR`, Markets `megamart-de` & `megamart-fr`, `MEGA10` Store promo, `megamart-platform-fulfill` `availableToSellers: true`), `outlet` (`ONLY`, `EUR`, token `outlet-token`, `outlet-pickup`)
- **Sellers**: `Acme Goods` (`DE` default, `FR` override in `megamart-fr`, `acme-fr-promo` PriceList, `ACME15` Seller promo, exclusive `ACME-KETTLE-01`, sells in `megamart` + `outlet`, 0-stock €10 cheapest fallback on variant[2]), `Bolt Hardware` (`NL`, `LISTED`/`PENDING`/`PAUSED` listings)
- **Admins & Customers**: `megamart-mod@vendure.local` (`ApproveListing`), `acme@vendure.local`, `bolt@vendure.local`; `mia.buyer@example.com` (`PartiallyShipped` split `megamart-de` order w/ `MEGA10` + `outlet` order), `claire.fr@example.com` (`megamart-fr` split order w/ Bolt partial cancellation + Pending refund, plus open `ACME-KETTLE-01` cart)

### `b2b-pricing-visibility`
Requires `VENDURE_SCENARIO=b2b-pricing-visibility` (`B2bScenarioPlugin`). Exercises hierarchical `PriceList`s (priority, targets, validity windows, volume breaks), `BuyerVisibilityStrategy`, `VariantComponentStrategy` kits (`OrderLineGroup`), Draft quotes, Net 30 terms, `StockReservation` holds, and Sales Rep RBAC + impersonation.

- **Store**: `wholesale` (`ALL_EXCEPT`, Markets `default-store` USD & `wholesale-eu` EUR, `net-30-invoice` payment method)
- **Pricing**: `tier-gold-contract` (priority 10, `minQuantity` 1/10/50 breaks + 15% fallback), `oem-vip-contract` (priority 20, Customer target 30% off), `preferred-tiers-baseline` (multi-target `tier-gold` + `tier-oem`), `eu-q4-promo` (active Market list), `scheduled-q1-rebate` (+7d future), `draft-wholesale-disabled`, `expired-flash-sale`
- **Visibility, Kits & Orders**: `OEM-PRIVATE-01`/`02` visible only to `tier-oem`; `KIT-WORKSTATION-01` partially shipped order + Draft quote (`vip@oem-corp.test`), USD qty-10 Net 30 `PaymentAuthorized` & EUR qty-10 settled orders (`buyer@gold-retail.test`), `StockReservation` (`quote:Q-2026-001`)
- **Admin**: `sales-rep@vendure.local` (read-only PriceLists + Draft Orders + `ImpersonateCustomer`)

### `readiness-and-scale`
Combines misconfigured Stores (`broken-store` with ERRORs + WARNINGs; `warning-only-store` with `ready: true` and WARNINGs only) with 18 healthy regional Stores (`21` Stores total across 3 CustomerPools, 12 Sellers) and staff who work in several Stores.

- **`broken-store`** (tokens `broken-store-token`, `broken-kiosk-token`): Store-owned unrated `Switzerland (Unrated)` CH Zone (`store.tax.no-rate`, `store.tax.inclusive-rate-unknown`), `Empty Shipping Zone` (`store.zone.no-enabled-country`), `Clashing Seller Ltd` LISTED unpriced listing + `SUMMER20` clash, disjoint stock locations, missing payment/shipping/CHF prices
- **`warning-only-store`** (`ready: true`): `taxCountryCode: 'US'` outside EU default zone, inverted `warning-rising-qty` tier (`store.price-rises-with-quantity`), `SUMMER20` clash with priced Seller listing
- **Scale & RBAC**: `healthy-flagship`, `region-store-01`..`18` (`default`, `emea-pool`, `apac-pool`, healthy payment/shipping/stock/prices + sample orders), `emea-ops@vendure.local` (assigned to 12 regional Stores)

---

## API Headers

Pass the SalesChannel token and (optionally) Market code when querying the Shop API (tokens for Store 1's default channel are printed at the end of `populate:scenario`):

```json
{
  "vendure-sales-channel-token": "berlin-pos-token",
  "vendure-market": "eu-eur"
}
```

## Adding a Scenario

1. Create `packages/dev-server/scenarios/<nn>-<name>.ts` that exports `defineScenarioPack('<name>', async scenario => { ... })` ([`helpers/seed-base.ts`](./helpers/seed-base.ts)). It returns a core `SeedPack`, which is seeded after the `single-country` preset. Before the scenario's own seed runs, the pack adds the countries, a zone and standard tax rate for each continent, a small catalog and three collections.
2. Register the pack in [`index.ts`](./index.ts).
3. If the scenario needs custom plugins, strategies, or custom fields, export a `ScenarioConfigCustomizer` from the scenario file and list it in `SCENARIO_CONFIG` in [`index.ts`](./index.ts).

A pack seeds in one transaction, together with its sentinel. Create every `RequestContext` with `scenario.createAdminCtx`, or pass `ctx: scenario.globalCtx` to `RequestContextService.create`, and read through `connection.getRepository(ctx, Entity)`. A context or a read outside the transaction does not see the pack's own writes on PostgreSQL. Work for the job queue, such as the search index, runs after the commit.
