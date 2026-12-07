import { VendurePlugin } from '@vendure/core';

@VendurePlugin({ dashboard: './order-columns-test-dashboard/index.tsx' })
export class OrderColumnsTestPlugin {}
