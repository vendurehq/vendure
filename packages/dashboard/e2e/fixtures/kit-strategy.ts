import {
    ID,
    idsAreEqual,
    Injector,
    ProductVariant,
    RequestContext,
    TransactionalConnection,
    VariantComponent,
    VariantComponentStrategy,
} from '@vendure/core';

/**
 * The kit of the order tests: one "Slr Camera" contains one "Camera Lens" and two "USB Cable".
 */
export const E2E_KIT = {
    name: 'Slr Camera',
    sku: 'B07D75V44S',
    components: [
        { name: 'Camera Lens', sku: 'B0012UUP02', quantity: 1 },
        { name: 'USB Cable', sku: 'USBCIN01.5MI', quantity: 2 },
    ],
};

/**
 * Makes `E2E_KIT` a kit. The ids of the variants come from their SKUs, so that the strategy does
 * not depend on the order of the products in the fixture CSV.
 */
export class E2eKitStrategy implements VariantComponentStrategy {
    private connection: TransactionalConnection;
    private idsBySku: Promise<Map<string, ID>> | undefined;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    async getComponents(ctx: RequestContext, productVariant: ProductVariant): Promise<VariantComponent[]> {
        const ids = await this.getIdsBySku();
        if (idsAreEqual(productVariant.id, ids.get(E2E_KIT.sku))) {
            return E2E_KIT.components.map(c => ({
                productVariantId: ids.get(c.sku) as ID,
                quantity: c.quantity,
            }));
        }
        return [{ productVariantId: productVariant.id, quantity: 1 }];
    }

    private getIdsBySku() {
        if (!this.idsBySku) {
            const skus = [E2E_KIT.sku, ...E2E_KIT.components.map(c => c.sku)];
            const promise = this.connection.rawConnection
                .getRepository(ProductVariant)
                .createQueryBuilder('variant')
                .select(['variant.id', 'variant.sku'])
                .where('variant.sku IN (:...skus)', { skus })
                .getMany()
                .then(variants => {
                    const map = new Map(variants.map(v => [v.sku, v.id]));
                    // Do not cache an incomplete lookup (e.g. if DefaultSearchPlugin triggers
                    // getComponents while the fixture CSV is still importing earlier products).
                    if (map.size < skus.length && this.idsBySku === promise) {
                        this.idsBySku = undefined;
                    }
                    return map;
                })
                .catch(err => {
                    if (this.idsBySku === promise) {
                        this.idsBySku = undefined;
                    }
                    throw err;
                });
            this.idsBySku = promise;
        }
        return this.idsBySku;
    }
}
