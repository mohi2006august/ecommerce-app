// Permission catalog and default roles from docs/STAFF_AND_PERMISSIONS.md §3–4.

export const PERMISSIONS = [
  'sales.create', 'sales.view', 'sales.discount', 'sales.price_override', 'sales.void', 'sales.credit', 'sales.reprint',
  'returns.create', 'returns.refund_cash',
  'shift.open_close', 'shift.view_variance', 'cash.in_out', 'drawer.open_no_sale',
  'products.view', 'products.create', 'products.edit', 'products.edit_price', 'products.archive', 'products.import', 'barcodes.print',
  'stock.view', 'stock.view_cost', 'stock.adjust', 'stock.count', 'stock.count_post',
  'purchases.create', 'purchases.post',
  'parties.view', 'parties.edit', 'parties.credit_limit', 'payments.receive', 'payments.make',
  'orders.view', 'orders.fulfil', 'orders.cancel', 'orders.refund',
  'accounting.view', 'accounting.manage', 'accounting.manual_journal', 'accounting.period_lock', 'expenses.create',
  'reports.sales', 'reports.profit', 'reports.gst',
  'staff.manage', 'roles.manage', 'devices.manage', 'settings.manage', 'audit.view', 'data.export',
];

/** Limits: `sales.discount` in percent, money limits in paise. */
export const DEFAULT_ROLES: { name: string; permissions: string[]; limits: Record<string, number> }[] = [
  { name: 'Owner', permissions: PERMISSIONS, limits: {} },
  {
    name: 'Manager',
    permissions: [
      'sales.create', 'sales.view', 'sales.discount', 'sales.price_override', 'sales.void', 'sales.credit', 'sales.reprint',
      'returns.create', 'returns.refund_cash', 'shift.open_close', 'shift.view_variance', 'cash.in_out', 'drawer.open_no_sale',
      'products.view', 'products.create', 'products.edit', 'products.edit_price', 'barcodes.print',
      'stock.view', 'stock.view_cost', 'stock.adjust', 'stock.count', 'stock.count_post', 'purchases.create', 'purchases.post',
      'parties.view', 'parties.edit', 'payments.receive', 'orders.view', 'orders.fulfil', 'orders.cancel',
      'expenses.create', 'reports.sales', 'devices.manage', 'audit.view',
    ],
    limits: { 'sales.discount': 20, 'returns.refund_cash': 10_000_00, 'stock.adjust': 5_000_00 },
  },
  {
    name: 'Cashier',
    permissions: [
      'sales.create', 'sales.view', 'sales.discount', 'returns.create', 'returns.refund_cash', 'shift.open_close',
      'products.view', 'stock.view', 'parties.view', 'parties.edit', 'payments.receive',
    ],
    limits: { 'sales.discount': 5, 'returns.refund_cash': 500_00 },
  },
  {
    name: 'Stock',
    permissions: [
      'products.view', 'products.create', 'products.edit', 'barcodes.print', 'stock.view', 'stock.adjust', 'stock.count',
      'purchases.create', 'parties.view', 'orders.view', 'orders.fulfil',
    ],
    limits: { 'stock.adjust': 1_000_00 },
  },
  {
    name: 'Accountant',
    permissions: [
      'sales.view', 'products.view', 'stock.view', 'stock.view_cost', 'purchases.post', 'parties.view', 'parties.edit',
      'parties.credit_limit', 'payments.receive', 'payments.make', 'orders.view', 'accounting.view', 'accounting.manage',
      'accounting.manual_journal', 'accounting.period_lock', 'expenses.create', 'reports.sales', 'reports.profit',
      'reports.gst', 'data.export',
    ],
    limits: {},
  },
];
