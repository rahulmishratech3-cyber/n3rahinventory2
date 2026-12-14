export type UserRole = 'admin' | 'user';
export type ContactType = 'Customer' | 'Supplier';
export type UnitType = 'KGS' | 'PCS' | 'NOS' | 'MTR' | 'BOX' | 'LTR' | 'SET';
export type PaymentStatus = 'Paid' | 'Partial' | 'Unpaid';
export type PaymentMode = 'Cash' | 'UPI' | 'NEFT/RTGS' | 'Cheque' | 'Card';
export type PaymentDirection = 'IN' | 'OUT';
export type PurchaseOrderStatus = 'Draft' | 'Ordered' | 'Received' | 'Cancelled';
export type CustomerPoStatus = 'Open' | 'Partially Dispatched' | 'Completed' | 'Cancelled';
export type StockAdjustmentType = 'IN' | 'OUT';
export type StockAdjustmentReason =
  | 'Opening Stock'
  | 'Sales Invoice'
  | 'Purchase Receipt'
  | 'Customer PO Dispatch'
  | 'Damage / Shrinkage'
  | 'Audit Correction'
  | 'Return';

export interface UserRecord {
  id: number;
  username: string;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface CompanyProfile {
  id: number;
  companyName: string;
  gstin: string;
  pan: string;
  udyamReg: string;
  address: string;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
  phone: string;
  email: string;
  bankName: string;
  accountNumber: string;
  ifscCode: string;
  branchName: string;
  upiId: string;
  qrMode: 'bank_ifsc' | 'upi_id';
  invoiceTerms: string;
  invoicePrefix: string;
  gmailAddress: string;
  gmailKeywords: string;
  logoDataUrl?: string;
  watermarkDataUrl?: string;
  watermarkOpacity?: number;
}

export interface TenantSummary {
  id: string;
  name: string;
  gstin: string;
  state: string;
  stateCode: string;
  invoicePrefix: string;
  logoDataUrl: string;
  hasWatermark: boolean;
  itemsCount: number;
  invoicesCount: number;
  contactsCount: number;
  stockValue: number;
  createdAt: string;
}

export interface FiscalYear {
  id: number;
  label: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
  isClosed: boolean;
  closedTotalRevenue: number | null;
  closedTotalPurchases: number | null;
  closedAt: string | null;
}

export interface Contact {
  id: number;
  type: ContactType;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  gstin: string;
  pan: string;
  billingAddress: string;
  placeOfSupply: string;
  stateCode: string;
  openingBalance: number;
  runningBalance: number;
  createdAt: string;
}

export interface Item {
  id: number;
  sku: string;
  barcode: string;
  name: string;
  category: string;
  hsnCode: string;
  unit: UnitType;
  costPrice: number;
  sellingPrice: number;
  currentStock: number;
  reorderLevel: number;
  gstRate: number;
  createdAt: string;
}

export interface SalesOrderItem {
  id: number;
  salesOrderId: number;
  itemId: number | null;
  sku: string;
  itemName: string;
  hsnCode: string;
  unit: string;
  quantity: number;
  rate: number;
  taxableValue: number;
  gstRate: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
}

export interface SalesOrder {
  id: number;
  invoiceNumber: string;
  fiscalYearId: number;
  contactId: number;
  customerName: string;
  customerGstin: string;
  placeOfSupply: string;
  stateCode: string;
  invoiceType: 'B2B' | 'B2C';
  taxMode: 'INTRA' | 'INTER';
  invoiceDate: string;
  dueDate: string;
  vehicleNumber: string;
  ewayBillNumber: string;
  poReference: string;
  subtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  freight: number;
  roundOff: number;
  grandTotal: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  amountInWords: string;
  notes: string;
  createdAt: string;
  items: SalesOrderItem[];
}

export interface PurchaseOrderItem {
  id: number;
  purchaseOrderId: number;
  itemId: number | null;
  sku: string;
  itemName: string;
  hsnCode: string;
  unit: string;
  quantity: number;
  rate: number;
  gstRate: number;
  taxAmount: number;
  lineTotal: number;
}

export interface PurchaseOrder {
  id: number;
  poNumber: string;
  fiscalYearId: number;
  contactId: number;
  supplierName: string;
  supplierGstin: string;
  placeOfSupply: string;
  orderDate: string;
  expectedDate: string;
  status: PurchaseOrderStatus;
  subtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  freight: number;
  grandTotal: number;
  paidAmount: number;
  paymentStatus: PaymentStatus;
  notes: string;
  createdAt: string;
  items: PurchaseOrderItem[];
}

export interface CustomerPoItem {
  id: number;
  customerPoId: number;
  itemId: number | null;
  sku: string;
  itemName: string;
  hsnCode: string;
  unit: string;
  orderedQty: number;
  dispatchedQty: number;
  rate: number;
  gstRate: number;
}

export interface CustomerPoDispatchItem {
  customerPoItemId: number;
  itemId: number | null;
  sku: string;
  itemName: string;
  qtyDispatched: number;
}

export interface CustomerPoDispatch {
  id: number;
  customerPoId: number;
  dispatchNumber: string;
  dispatchDate: string;
  vehicleNumber: string;
  salesOrderId: number | null;
  invoiceNumber: string | null;
  notes: string;
  items: CustomerPoDispatchItem[];
}

export interface CustomerPo {
  id: number;
  customerPoNumber: string;
  fiscalYearId: number;
  contactId: number | null;
  customerName: string;
  poDate: string;
  deliveryDate: string;
  status: CustomerPoStatus;
  totalValue: number;
  source: 'Manual' | 'AI Email Parser';
  notes: string;
  createdAt: string;
  items: CustomerPoItem[];
  dispatches: CustomerPoDispatch[];
}

export interface StockAdjustment {
  id: number;
  itemId: number;
  sku: string;
  itemName: string;
  unit: string;
  adjustmentType: StockAdjustmentType;
  reason: StockAdjustmentReason;
  quantityChange: number;
  stockBefore: number;
  stockAfter: number;
  referenceCode: string;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface Payment {
  id: number;
  receiptNumber: string;
  fiscalYearId: number;
  direction: PaymentDirection;
  contactId: number;
  contactName: string;
  orderType: 'Sales' | 'Purchase' | 'OnAccount';
  orderId: number | null;
  orderNumber: string;
  paymentDate: string;
  amount: number;
  mode: PaymentMode;
  referenceNo: string;
  notes: string;
  createdAt: string;
}

export interface ParsedPoLineItem {
  sku: string;
  itemName: string;
  matchedItemId: number | null;
  hsnCode: string;
  unit: string;
  quantity: number;
  rate: number;
  gstRate: number;
}

export interface ProcessedEmailPo {
  id: number;
  emailSubject: string;
  senderEmail: string;
  receivedAt: string;
  extractedPoNumber: string;
  extractedCustomerName: string;
  matchedContactId: number | null;
  extractedPoDate: string;
  extractedDeliveryDate: string;
  extractedTotal: number;
  extractedItems: ParsedPoLineItem[];
  confidence: string;
  status: 'Pending Review' | 'Imported' | 'Dismissed';
  importedCustomerPoId: number | null;
  rawSnippet: string;
}

export interface DashboardSummary {
  totalRevenue: number;
  totalPurchases: number;
  stockValue: number;
  totalReceivables: number;
  totalPayables: number;
  pendingOrdersCount: number;
  openCustomerPosCount: number;
  lowStockItemsCount: number;
  totalSkus: number;
  totalContacts: number;
  monthlySeries: { month: string; sales: number; purchases: number; collections: number }[];
  recentSales: SalesOrder[];
  lowStockItems: Item[];
  pendingCustomerPos: CustomerPo[];
}

export interface GstTaxpayerMatch {
  gstin: string;
  legalName: string;
  tradeName: string;
  pan: string;
  status: string;
  constitution: string;
  taxpayerType: string;
  registrationDate: string;
  principalAddress: string;
  stateCode: string;
  placeOfSupply: string;
  natureOfBusiness: string;
}

export interface GstLookupResponse {
  query: string;
  queryType: 'GSTIN' | 'PARTY_NAME';
  matches: GstTaxpayerMatch[];
  sources: { title: string; uri: string }[];
  officialPortalUrl: string;
}

export interface PostgresConfigPublic {
  host: string;
  port: number;
  database: string;
  user: string;
  schema: string;
  ssl: boolean;
  autoSync: boolean;
  hasPassword: boolean;
  configured: boolean;
  source: 'env' | 'runtime' | 'none';
  lastAutoSyncAt: string | null;
  lastAutoSyncError: string | null;
}

export interface LocalBackupSnapshotMeta {
  id: string;
  filename: string;
  label: string;
  createdAt: string;
  sizeBytes: number;
  itemsCount: number;
  contactsCount: number;
  salesCount: number;
}

export interface DualBackupResult {
  localBackup: LocalBackupSnapshotMeta;
  postgresSynced: boolean;
  postgresMessage: string;
  postgresCounts?: PostgresPushResult['counts'];
  lastSyncedAt: string | null;
}

export interface PostgresTableStat {
  tableName: string;
  rowCount: number;
}

export interface PostgresTestResult {
  connected: boolean;
  serverVersion: string;
  database: string;
  schema: string;
  tables: PostgresTableStat[];
  detectedInventoryTable: string | null;
}

export interface PostgresPullResult {
  restored: boolean;
  mode: 'merge' | 'replace';
  scope: 'all' | 'inventory_only';
  inventoryTableUsed: string | null;
  counts: {
    users: number;
    items: number;
    contacts: number;
    salesOrders: number;
    purchaseOrders: number;
    customerPos: number;
    payments: number;
    stockAdjustments: number;
    fiscalYears: number;
    processedEmailPos: number;
    companyProfileUpdated: boolean;
  };
  lastSyncedAt: string;
}

export interface PostgresPushResult {
  pushed: boolean;
  counts: {
    users: number;
    items: number;
    contacts: number;
    salesOrders: number;
    purchaseOrders: number;
    customerPos: number;
    payments: number;
    stockAdjustments: number;
    fiscalYears: number;
    processedEmailPos: number;
  };
  lastSyncedAt: string;
}

export interface AuthCompanyOption {
  id: string;
  name: string;
  gstin: string;
  state: string;
  logoDataUrl: string;
  needsSetup: boolean;
  envPasscodeActive: boolean;
}

export interface AuthSessionResponse {
  token: string;
  expiresAt: string;
  tenantId: string;
  user: UserRecord;
}

export type ModuleKey =
  | 'dashboard'
  | 'items'
  | 'stock'
  | 'contacts'
  | 'sales'
  | 'purchases'
  | 'customer_pos'
  | 'payments'
  | 'reports'
  | 'automations'
  | 'tenants'
  | 'settings';

