import { z } from 'zod';

import { upgradeInputFields } from '../upgrade-input.js';

export const input = z.object({ ...upgradeInputFields });
