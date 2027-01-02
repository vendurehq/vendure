import { ChangeDetectorRef } from '@angular/core';
import { of } from 'rxjs';

import { Asset } from '../../../../common/generated-types';
import { ModalService } from '../../../../providers/modal/modal.service';

import { ExternalImageDialogComponent } from './external-image-dialog.component';

describe('ExternalImageDialogComponent', () => {
    const asset = {
        id: '1',
        name: 'chair.jpg',
        source: 'http://localhost:3000/assets/source/chair.jpg',
    } as Asset;

    function createComponent(selectedAssets: Asset[] = [asset]) {
        const modalService = {
            fromComponent: jasmine.createSpy('fromComponent').and.returnValue(of(selectedAssets)),
        } as unknown as ModalService;
        const changeDetector = { markForCheck: () => undefined } as unknown as ChangeDetectorRef;

        const component = new ExternalImageDialogComponent(modalService, changeDetector);
        component.ngOnInit();
        component.resolveWith = jasmine.createSpy('resolveWith');
        return component;
    }

    it('keeps the asset source as src when an asset is selected and inserted', () => {
        const component = createComponent();

        component.selectAssets();
        component.select();

        const result = (component.resolveWith as jasmine.Spy).calls.mostRecent().args[0];
        expect(result.src).toBe(asset.source);
    });

    it('appends the chosen size preset to src when an asset and a size are selected', () => {
        const component = createComponent();

        component.selectAssets();
        component.onSizeSelect('medium');
        component.select();

        const result = (component.resolveWith as jasmine.Spy).calls.mostRecent().args[0];
        expect(result.src).toBe(`${asset.source}?preset=medium`);
    });

    it('still inserts an image when a URL is typed in manually', () => {
        const component = createComponent();
        const url = 'https://example.com/images/sofa.png';

        component.form.get('src')?.setValue(url);
        component.select();

        const result = (component.resolveWith as jasmine.Spy).calls.mostRecent().args[0];
        expect(result.src).toBe(url);
    });
});
