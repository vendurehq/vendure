# Core Package

## Where shared code goes

- `@vendure/common`: code with no dependencies that clients or other packages share (types, constants, small utilities).
- `packages/core/src/common`: building blocks that entities and config use (errors, caches, money, tax maths). Code in `common` does not import from `service`; the one exception left is the `TranslatableRelationsKeys` type in `common/types/locale-types.ts`. For order pricing this means: the price arithmetic, the snapshot types and the other pieces that entities and the default strategy use are in `common/order-pricing`, and the pricing run (runner, steps, snapshot, working copy, cancellation) is in `service/helpers/order-pricing`.
- `service/helpers/<topic>/`: helpers of one domain, in a folder named for the topic (for example `owner-access-checker/`, `store-readiness/`). Put a helper that only one service uses next to that service's topic, not in `utils`.
- `service/helpers/utils`: only small, generic functions with no domain. A function that names a Store, Seller, Market, price list or other entity belongs in a topic folder.

## Search before you write a helper

Use the existing one: `unique`, `pick`, `omit` and `notNullOrUndefined` (`@vendure/common`), `idsAreEqual` and `assertFound` (`common/utils`), `patchEntity` (`service/helpers/utils`), `TransactionalConnection.getEntityOrThrow`, and `RequestContextCacheService` for a value that lives for one request. Do not keep a copy of one of these in a file. If a helper is generic and only exists in one file, move it to the shared file.

## Shapes

- An exported free function takes `ctx` first, then its dependencies (`connection`, a service), then its arguments: `(ctx, connection, id)`. A helper that restricts a query takes `(ctx, qb, alias, ...)`.
- A "find or throw" helper has one of two names: `Readable` (the entity is visible in the context) or `Editable` (the context may change it). Do not add another adjective such as `Accessible`, `Usable`, `Visible` or `Manageable`. Build both on `getEntityOrThrow` and `OwnerAccessChecker`.
- Core never checks the class of a configured strategy (`instanceof`, `constructor ===`). A strategy declares a capability with an optional property or method, and core reads that.
- A hand-written type does not copy a generated GraphQL enum. Import the generated one from `@vendure/common/lib/generated-types`.

## Exports

An exported symbol is public: it is documented (`@description`, `@docsCategory`, `@since`) and listed in the package's public exports. If it is not meant to be public, do not export it from the barrel. `@internal` is for a symbol that another class in core needs, such as a method of a service that a sibling service calls. It is not a way to export a helper for a plugin.

## Tests

E2E specs resolve `@vendure/core` from `dist`: build core and common before you run them (see the root `AGENTS.md`).
