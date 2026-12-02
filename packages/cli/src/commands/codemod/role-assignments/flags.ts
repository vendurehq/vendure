import { SourceFile } from 'ts-morph';

import { FlagCollector as SharedFlagCollector } from '../shared/flag-collector.js';

export const FLAG_PREFIX = '// TODO(vendure-v4):';

export class FlagCollector extends SharedFlagCollector {
    constructor(sourceFile: SourceFile) {
        super(sourceFile, FLAG_PREFIX);
    }
}
