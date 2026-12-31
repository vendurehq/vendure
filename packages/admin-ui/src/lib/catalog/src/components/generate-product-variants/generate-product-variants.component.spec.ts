import { FormBuilder } from '@angular/forms';
import { DataService } from '@vendure/admin-ui/core';

import {
    CreateProductVariantsConfig,
    GenerateProductVariantsComponent,
} from './generate-product-variants.component';

describe('GenerateProductVariantsComponent', () => {
    function createComponent() {
        const component = new GenerateProductVariantsComponent({} as DataService, new FormBuilder());
        let config: CreateProductVariantsConfig | undefined;
        component.variantsChange.subscribe(value => (config = value));
        component.generateVariants();
        const formGroup = component.variantFormValues[component.variants[0].id];
        return { formGroup, getConfig: () => config };
    }

    it('reports no invalid variants by default', () => {
        const { getConfig } = createComponent();
        expect(getConfig()?.hasInvalidVariants).toBe(false);
    });

    it('reports an invalid variant', () => {
        const { formGroup, getConfig } = createComponent();
        formGroup.controls.price.setValidators(() => ({ tooManyDecimals: true }));
        formGroup.controls.price.setValue(0);
        expect(getConfig()?.hasInvalidVariants).toBe(true);
    });

    it('ignores an invalid variant which is not enabled', () => {
        const { formGroup, getConfig } = createComponent();
        formGroup.controls.price.setValidators(() => ({ tooManyDecimals: true }));
        formGroup.controls.price.setValue(0);
        formGroup.controls.enabled.setValue(false);
        expect(getConfig()?.hasInvalidVariants).toBe(false);
    });
});
