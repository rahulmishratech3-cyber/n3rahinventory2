import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AuthCompanyOption,
  CompanyProfile,
  Contact,
  CustomerPo,
  CustomerPoDispatch,
  FiscalYear,
  Item,
  LocalBackupSnapshotMeta,
  Payment,
  ProcessedEmailPo,
  PurchaseOrder,
  SalesOrder,
  StockAdjustment,
  TenantSummary,
  UserRecord,
} from '../types.ts';
import { computeGstInvoice, round2 } from './gst.ts';

export interface StoredUser extends UserRecord {
  passwordHash: string;
}

export interface DatabaseState {
  users: StoredUser[];
  companyProfile: CompanyProfile;
  fiscalYears: FiscalYear[];
  contacts: Contact[];
  items: Item[];
  salesOrders: SalesOrder[];
  purchaseOrders: PurchaseOrder[];
  customerPos: CustomerPo[];
  stockAdjustments: StockAdjustment[];
  payments: Payment[];
  processedEmailPos: ProcessedEmailPo[];
  counters: Record<string, number>;
  lastSyncedAt: string | null;
  authInitialized?: boolean;
}

export interface TenantRegistryEntry {
  id: string;
  name: string;
  gstin: string;
  state: string;
  stateCode: string;
  invoicePrefix: string;
  createdAt: string;
}

export interface CreateTenantInput {
  name: string;
  gstin?: string;
  pan?: string;
  udyamReg?: string;
  address?: string;
  city?: string;
  state?: string;
  stateCode?: string;
  pincode?: string;
  phone?: string;
  email?: string;
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  branchName?: string;
  upiId?: string;
  invoicePrefix?: string;
  logoDataUrl?: string;
  watermarkDataUrl?: string;
  watermarkOpacity?: number;
  seedSampleData?: boolean;
  adminUsername?: string;
  adminFullName?: string;
  adminPassword?: string;
}

const DATA_DIR = process.env.N3RAH_DATA_DIR
  ? path.resolve(process.env.N3RAH_DATA_DIR)
  : path.resolve(process.cwd(), '.data');
const LEGACY_DB_FILE = path.join(DATA_DIR, 'n3rah_book_db.json');
const TENANTS_DIR = path.join(DATA_DIR, 'tenants');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const TENANTS_REGISTRY_FILE = path.join(DATA_DIR, 'tenants.json');
export const DEFAULT_TENANT_ID = 'default-firm';

const TENANT_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const BACKUP_ID_REGEX = /^[a-zA-Z0-9_-]{8,80}$/;
const MAX_LOCAL_BACKUPS_PER_TENANT = 20;

type PostSaveHook = (tenantId: string, state: DatabaseState) => void;
const postSaveHooks: PostSaveHook[] = [];

export function registerPostSaveHook(hook: PostSaveHook): void {
  if (!postSaveHooks.includes(hook)) {
    postSaveHooks.push(hook);
  }
}
const SAFE_IMAGE_DATA_URL_REGEX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE_DATA_URL_LEN = 1_800_000;

export function isValidTenantId(id: string): boolean {
  return TENANT_ID_REGEX.test(id);
}

export function validateSafeImageDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > MAX_IMAGE_DATA_URL_LEN) {
    throw new Error('Uploaded image is too large. Please choose a smaller PNG, JPG, or WebP image (under 1.2 MB).');
  }
  if (!SAFE_IMAGE_DATA_URL_REGEX.test(trimmed)) {
    throw new Error('Only PNG, JPEG, or WebP images are allowed for firm logos and watermarks.');
  }
  return trimmed;
}

export function clampWatermarkOpacity(raw: unknown, fallback = 0.1): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(0.35, Math.max(0.03, n)) * 100) / 100;
}

function resolveTenantFilePath(tenantId: string, suffix = '.json'): string {
  if (!isValidTenantId(tenantId)) {
    throw new Error('Invalid firm workspace identifier.');
  }
  const baseDir = path.resolve(TENANTS_DIR);
  const resolved = path.resolve(baseDir, `${tenantId}${suffix}`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid firm workspace path.');
  }
  return resolved;
}

function slugifyTenantId(name: string, existingIds: Set<string>): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'firm';
  const safeBase = base.length < 2 ? `${base}-firm` : base;
  if (!existingIds.has(safeBase) && isValidTenantId(safeBase)) {
    return safeBase;
  }
  for (let i = 2; i < 1000; i++) {
    const candidate = `${safeBase}-${i}`.slice(0, 48);
    if (!existingIds.has(candidate) && isValidTenantId(candidate)) {
      return candidate;
    }
  }
  return `firm-${Date.now().toString(36)}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

export function sanitizeUser(u: StoredUser): UserRecord {
  const { passwordHash: _ignored, ...safe } = u;
  return safe;
}

function buildInitialSeed(): DatabaseState {
  const companyProfile: CompanyProfile = {
    id: 1,
    companyName: 'N3RAH Precision Engineering Pvt. Ltd.',
    gstin: '27AABCN3842K1Z5',
    pan: 'AABCN3842K',
    udyamReg: 'UDYAM-MH-26-0048291',
    address: 'Plot B-14, MIDC Bhosari Industrial Area, Sector 7',
    city: 'Pune',
    state: 'Maharashtra',
    stateCode: '27',
    pincode: '411026',
    phone: '+91 20 2712 8840',
    email: 'accounts@n3rahprecision.in',
    bankName: 'HDFC Bank Ltd.',
    accountNumber: '50200048291044',
    ifscCode: 'HDFC0000184',
    branchName: 'Bhosari MIDC, Pune',
    upiId: 'n3rahprecision@hdfcbank',
    qrMode: 'bank_ifsc',
    invoiceTerms:
      '1. Goods once sold will not be taken back.\n2. Interest @ 18% p.a. will be charged on bills unpaid beyond due date.\n3. Subject to Pune jurisdiction only.',
    invoicePrefix: 'NB/26-27/',
    gmailAddress: 'orders@n3rahprecision.in',
    gmailKeywords: 'Purchase Order, PO#, Work Order, Supply Order, Indent',
    logoDataUrl: '',
    watermarkDataUrl: '',
    watermarkOpacity: 0.1,
  };

  const fiscalYears: FiscalYear[] = [
    {
      id: 1,
      label: '2025-2026',
      startDate: '2025-04-01',
      endDate: '2026-03-31',
      isActive: false,
      isClosed: true,
      closedTotalRevenue: 14820450,
      closedTotalPurchases: 9640120,
      closedAt: '2026-04-02T10:30:00.000Z',
    },
    {
      id: 2,
      label: '2026-2027',
      startDate: '2026-04-01',
      endDate: '2027-03-31',
      isActive: true,
      isClosed: false,
      closedTotalRevenue: null,
      closedTotalPurchases: null,
      closedAt: null,
    },
  ];

  const users: StoredUser[] = [
    {
      id: 1,
      username: 'admin',
      email: 'rudresh@n3rahprecision.in',
      fullName: 'Rudresh Mishra',
      role: 'admin',
      passwordHash: '',
      isActive: true,
      lastLoginAt: null,
      createdAt: '2026-04-01T09:00:00.000Z',
    },
    {
      id: 2,
      username: 'billing_desk',
      email: 'billing@n3rahprecision.in',
      fullName: 'Sneha Kulkarni',
      role: 'user',
      passwordHash: '',
      isActive: true,
      lastLoginAt: null,
      createdAt: '2026-04-12T10:15:00.000Z',
    },
  ];

  const contacts: Contact[] = [
    {
      id: 1,
      type: 'Customer',
      name: 'Bharat Auto Assemblies Ltd.',
      contactPerson: 'Rajesh Deshmukh',
      phone: '+91 98220 44120',
      email: 'procurement@bharatauto.in',
      gstin: '27AAACB7192M1Z2',
      pan: 'AAACB7192M',
      billingAddress: 'Gate 4, Chakan Industrial Area Phase II, Pune, Maharashtra 410501',
      placeOfSupply: 'Maharashtra',
      stateCode: '27',
      openingBalance: 0,
      runningBalance: 162132,
      createdAt: '2026-04-03T09:30:00.000Z',
    },
    {
      id: 2,
      type: 'Customer',
      name: 'Vanguard Heavy Hydraulics Pvt. Ltd.',
      contactPerson: 'Meera Patel',
      phone: '+91 98250 77812',
      email: 'po@vanguardhydraulics.co.in',
      gstin: '24AABCV4910E1Z8',
      pan: 'AABCV4910E',
      billingAddress: 'Plot 88, GIDC Makarpura, Vadodara, Gujarat 390010',
      placeOfSupply: 'Gujarat',
      stateCode: '24',
      openingBalance: 0,
      runningBalance: 228920,
      createdAt: '2026-04-05T11:00:00.000Z',
    },
    {
      id: 3,
      type: 'Customer',
      name: 'Deccan Switchgear & Controls',
      contactPerson: 'Arvind Nair',
      phone: '+91 99001 63218',
      email: 'stores@deccanswitchgear.in',
      gstin: '29AABCD8291F1Z1',
      pan: 'AABCD8291F',
      billingAddress: 'No. 42, Peenya Industrial Area 2nd Stage, Bengaluru, Karnataka 560058',
      placeOfSupply: 'Karnataka',
      stateCode: '29',
      openingBalance: 0,
      runningBalance: 0,
      createdAt: '2026-04-10T10:00:00.000Z',
    },
    {
      id: 4,
      type: 'Customer',
      name: 'Kaveri Industrial Automation',
      contactPerson: 'Suresh Subramanian',
      phone: '+91 98401 31904',
      email: 'purchase@kaveriautomation.com',
      gstin: '33AAACK9182R1Z9',
      pan: 'AAACK9182R',
      billingAddress: 'Ambattur Industrial Estate, North Phase, Chennai, Tamil Nadu 600098',
      placeOfSupply: 'Tamil Nadu',
      stateCode: '33',
      openingBalance: 0,
      runningBalance: 112690,
      createdAt: '2026-05-02T08:45:00.000Z',
    },
    {
      id: 5,
      type: 'Supplier',
      name: 'Jindal Alloy & Bright Steel Corp.',
      contactPerson: 'Vikram Agarwal',
      phone: '+91 98201 55091',
      email: 'sales@jindalalloysteel.in',
      gstin: '27AABCJ6120H1Z4',
      pan: 'AABCJ6120H',
      billingAddress: 'Kalamboli Steel Market, Sector 12, Navi Mumbai, Maharashtra 410218',
      placeOfSupply: 'Maharashtra',
      stateCode: '27',
      openingBalance: 0,
      runningBalance: 94400,
      createdAt: '2026-04-02T12:00:00.000Z',
    },
    {
      id: 6,
      type: 'Supplier',
      name: 'Apex Fasteners & Brass Works',
      contactPerson: 'Harish Mehta',
      phone: '+91 98791 20411',
      email: 'dispatch@apexfasteners.in',
      gstin: '24AAACA3821L1Z3',
      pan: 'AAACA3821L',
      billingAddress: 'Shankar Tekri Udyognagar, Jamnagar, Gujarat 361004',
      placeOfSupply: 'Gujarat',
      stateCode: '24',
      openingBalance: 0,
      runningBalance: 0,
      createdAt: '2026-04-04T15:10:00.000Z',
    },
    {
      id: 7,
      type: 'Supplier',
      name: 'Metro Electrolytic Copper Mills',
      contactPerson: 'Deepak Verma',
      phone: '+91 98111 89204',
      email: 'orders@metrocopper.co.in',
      gstin: '07AABCM2210P1Z7',
      pan: 'AABCM2210P',
      billingAddress: 'Okhla Industrial Area Phase III, New Delhi, Delhi 110020',
      placeOfSupply: 'Delhi',
      stateCode: '07',
      openingBalance: 0,
      runningBalance: 76700,
      createdAt: '2026-04-14T11:20:00.000Z',
    },
  ];

  const items: Item[] = [
    {
      id: 1,
      sku: 'SS304-FLG-100',
      barcode: '8904120001014',
      name: 'CNC Machined SS304 Weld Neck Flange 100mm',
      category: 'Machined Flanges',
      hsnCode: '73072100',
      unit: 'PCS',
      costPrice: 1180,
      sellingPrice: 1650,
      currentStock: 148,
      reorderLevel: 40,
      gstRate: 18,
      createdAt: '2026-04-01T10:00:00.000Z',
    },
    {
      id: 2,
      sku: 'CU-BUS-40X10',
      barcode: '8904120001021',
      name: 'Electrolytic Copper Busbar 40x10mm Tinned',
      category: 'Electrical Conductors',
      hsnCode: '74071010',
      unit: 'KGS',
      costPrice: 820,
      sellingPrice: 1090,
      currentStock: 28,
      reorderLevel: 60,
      gstRate: 18,
      createdAt: '2026-04-01T10:05:00.000Z',
    },
    {
      id: 3,
      sku: 'HYD-HSE-R2AT',
      barcode: '8904120001038',
      name: 'High Pressure Hydraulic Hose Assembly R2AT 3/4"',
      category: 'Hydraulics',
      hsnCode: '40092200',
      unit: 'NOS',
      costPrice: 1420,
      sellingPrice: 1980,
      currentStock: 14,
      reorderLevel: 25,
      gstRate: 18,
      createdAt: '2026-04-01T10:10:00.000Z',
    },
    {
      id: 4,
      sku: 'HEX-M16-SS316',
      barcode: '8904120001045',
      name: 'SS316 Heavy Hex Bolt M16x65 with Nut & Washer',
      category: 'Fasteners',
      hsnCode: '73181500',
      unit: 'BOX',
      costPrice: 640,
      sellingPrice: 895,
      currentStock: 215,
      reorderLevel: 50,
      gstRate: 18,
      createdAt: '2026-04-01T10:15:00.000Z',
    },
    {
      id: 5,
      sku: 'MS-BAR-EN19',
      barcode: '8904120001052',
      name: 'EN19 Alloy Steel Bright Round Bar 50mm Dia',
      category: 'Raw Material',
      hsnCode: '72283029',
      unit: 'KGS',
      costPrice: 112,
      sellingPrice: 158,
      currentStock: 1840,
      reorderLevel: 500,
      gstRate: 18,
      createdAt: '2026-04-01T10:20:00.000Z',
    },
    {
      id: 6,
      sku: 'BRS-VLV-25MM',
      barcode: '8904120001069',
      name: 'Forged Brass Non-Return Check Valve 25mm',
      category: 'Valves & Fittings',
      hsnCode: '84813000',
      unit: 'PCS',
      costPrice: 540,
      sellingPrice: 780,
      currentStock: 19,
      reorderLevel: 35,
      gstRate: 18,
      createdAt: '2026-04-01T10:25:00.000Z',
    },
    {
      id: 7,
      sku: 'IND-BRG-6208',
      barcode: '8904120001076',
      name: 'Deep Groove Precision Ball Bearing 6208-2RS',
      category: 'Bearings',
      hsnCode: '84821011',
      unit: 'PCS',
      costPrice: 310,
      sellingPrice: 460,
      currentStock: 310,
      reorderLevel: 80,
      gstRate: 18,
      createdAt: '2026-04-01T10:30:00.000Z',
    },
    {
      id: 8,
      sku: 'PTFE-GSK-150',
      barcode: '8904120001083',
      name: 'Virgin PTFE Ring Gasket DN150 3mm Thick',
      category: 'Seals & Gaskets',
      hsnCode: '39269099',
      unit: 'SET',
      costPrice: 215,
      sellingPrice: 340,
      currentStock: 92,
      reorderLevel: 30,
      gstRate: 12,
      createdAt: '2026-04-01T10:35:00.000Z',
    },
  ];

  // Build 4 seeded GST Tax Invoices (mix of Intra-State CGST+SGST and Inter-State IGST)
  const inv1Calc = computeGstInvoice(
    '27',
    '27',
    [
      {
        itemId: 1,
        sku: 'SS304-FLG-100',
        itemName: 'CNC Machined SS304 Weld Neck Flange 100mm',
        hsnCode: '73072100',
        unit: 'PCS',
        quantity: 60,
        rate: 1650,
        gstRate: 18,
      },
      {
        itemId: 4,
        sku: 'HEX-M16-SS316',
        itemName: 'SS316 Heavy Hex Bolt M16x65 with Nut & Washer',
        hsnCode: '73181500',
        unit: 'BOX',
        quantity: 40,
        rate: 895,
        gstRate: 18,
      },
    ],
    2600,
  );

  const inv2Calc = computeGstInvoice(
    '27',
    '24',
    [
      {
        itemId: 3,
        sku: 'HYD-HSE-R2AT',
        itemName: 'High Pressure Hydraulic Hose Assembly R2AT 3/4"',
        hsnCode: '40092200',
        unit: 'NOS',
        quantity: 80,
        rate: 1980,
        gstRate: 18,
      },
      {
        itemId: 6,
        sku: 'BRS-VLV-25MM',
        itemName: 'Forged Brass Non-Return Check Valve 25mm',
        hsnCode: '84813000',
        unit: 'PCS',
        quantity: 45,
        rate: 780,
        gstRate: 18,
      },
    ],
    4500,
  );

  const inv3Calc = computeGstInvoice(
    '27',
    '29',
    [
      {
        itemId: 2,
        sku: 'CU-BUS-40X10',
        itemName: 'Electrolytic Copper Busbar 40x10mm Tinned',
        hsnCode: '74071010',
        unit: 'KGS',
        quantity: 140,
        rate: 1090,
        gstRate: 18,
      },
      {
        itemId: 8,
        sku: 'PTFE-GSK-150',
        itemName: 'Virgin PTFE Ring Gasket DN150 3mm Thick',
        hsnCode: '39269099',
        unit: 'SET',
        quantity: 50,
        rate: 340,
        gstRate: 12,
      },
    ],
    3200,
  );

  const inv4Calc = computeGstInvoice(
    '27',
    '33',
    [
      {
        itemId: 7,
        sku: 'IND-BRG-6208',
        itemName: 'Deep Groove Precision Ball Bearing 6208-2RS',
        hsnCode: '84821011',
        unit: 'PCS',
        quantity: 150,
        rate: 460,
        gstRate: 18,
      },
      {
        itemId: 5,
        sku: 'MS-BAR-EN19',
        itemName: 'EN19 Alloy Steel Bright Round Bar 50mm Dia',
        hsnCode: '72283029',
        unit: 'KGS',
        quantity: 150,
        rate: 158,
        gstRate: 18,
      },
    ],
    2800,
  );

  const salesOrders: SalesOrder[] = [
    {
      id: 1,
      invoiceNumber: 'NB/26-27/001',
      fiscalYearId: 2,
      contactId: 1,
      customerName: 'Bharat Auto Assemblies Ltd.',
      customerGstin: '27AAACB7192M1Z2',
      placeOfSupply: 'Maharashtra',
      stateCode: '27',
      invoiceType: 'B2B',
      taxMode: inv1Calc.taxMode,
      invoiceDate: '2026-10-18',
      dueDate: '2026-11-17',
      vehicleNumber: 'MH-14-HG-4821',
      ewayBillNumber: 'EWB-271094810221',
      poReference: 'BAA/PO/26-27/412',
      subtotal: inv1Calc.subtotal,
      cgstTotal: inv1Calc.cgstTotal,
      sgstTotal: inv1Calc.sgstTotal,
      igstTotal: inv1Calc.igstTotal,
      freight: inv1Calc.freight,
      roundOff: inv1Calc.roundOff,
      grandTotal: inv1Calc.grandTotal,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      amountInWords: inv1Calc.amountInWords,
      notes: 'Dispatched via Bhosari Transport — Partial Lot 1 against PO BAA/PO/26-27/412',
      createdAt: '2026-10-18T11:30:00.000Z',
      items: inv1Calc.lines.map((l, idx) => ({ ...l, id: idx + 1, salesOrderId: 1 })),
    },
    {
      id: 2,
      invoiceNumber: 'NB/26-27/002',
      fiscalYearId: 2,
      contactId: 2,
      customerName: 'Vanguard Heavy Hydraulics Pvt. Ltd.',
      customerGstin: '24AABCV4910E1Z8',
      placeOfSupply: 'Gujarat',
      stateCode: '24',
      invoiceType: 'B2B',
      taxMode: inv2Calc.taxMode,
      invoiceDate: '2026-11-09',
      dueDate: '2026-12-09',
      vehicleNumber: 'GJ-06-TT-9014',
      ewayBillNumber: 'EWB-241184029104',
      poReference: 'VHH/2026/0891',
      subtotal: inv2Calc.subtotal,
      cgstTotal: inv2Calc.cgstTotal,
      sgstTotal: inv2Calc.sgstTotal,
      igstTotal: inv2Calc.igstTotal,
      freight: inv2Calc.freight,
      roundOff: inv2Calc.roundOff,
      grandTotal: inv2Calc.grandTotal,
      paidAmount: 4000,
      paymentStatus: 'Partial',
      amountInWords: inv2Calc.amountInWords,
      notes: 'Inter-state supply under IGST 18%',
      createdAt: '2026-11-09T14:15:00.000Z',
      items: inv2Calc.lines.map((l, idx) => ({ ...l, id: idx + 10, salesOrderId: 2 })),
    },
    {
      id: 3,
      invoiceNumber: 'NB/26-27/003',
      fiscalYearId: 2,
      contactId: 3,
      customerName: 'Deccan Switchgear & Controls',
      customerGstin: '29AABCD8291F1Z1',
      placeOfSupply: 'Karnataka',
      stateCode: '29',
      invoiceType: 'B2B',
      taxMode: inv3Calc.taxMode,
      invoiceDate: '2026-11-22',
      dueDate: '2026-12-22',
      vehicleNumber: 'KA-01-AK-7720',
      ewayBillNumber: 'EWB-291192014408',
      poReference: 'DSC-PO-9921',
      subtotal: inv3Calc.subtotal,
      cgstTotal: inv3Calc.cgstTotal,
      sgstTotal: inv3Calc.sgstTotal,
      igstTotal: inv3Calc.igstTotal,
      freight: inv3Calc.freight,
      roundOff: inv3Calc.roundOff,
      grandTotal: inv3Calc.grandTotal,
      paidAmount: inv3Calc.grandTotal,
      paymentStatus: 'Paid',
      amountInWords: inv3Calc.amountInWords,
      notes: 'Paid in full via NEFT',
      createdAt: '2026-11-22T10:00:00.000Z',
      items: inv3Calc.lines.map((l, idx) => ({ ...l, id: idx + 20, salesOrderId: 3 })),
    },
    {
      id: 4,
      invoiceNumber: 'NB/26-27/004',
      fiscalYearId: 2,
      contactId: 4,
      customerName: 'Kaveri Industrial Automation',
      customerGstin: '33AAACK9182R1Z9',
      placeOfSupply: 'Tamil Nadu',
      stateCode: '33',
      invoiceType: 'B2B',
      taxMode: inv4Calc.taxMode,
      invoiceDate: '2026-12-03',
      dueDate: '2027-01-02',
      vehicleNumber: 'TN-09-CR-5510',
      ewayBillNumber: 'EWB-331203198201',
      poReference: 'KIA/26/1140',
      subtotal: inv4Calc.subtotal,
      cgstTotal: inv4Calc.cgstTotal,
      sgstTotal: inv4Calc.sgstTotal,
      igstTotal: inv4Calc.igstTotal,
      freight: inv4Calc.freight,
      roundOff: inv4Calc.roundOff,
      grandTotal: inv4Calc.grandTotal,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      amountInWords: inv4Calc.amountInWords,
      notes: 'Test certificate enclosed in parcel',
      createdAt: '2026-12-03T16:40:00.000Z',
      items: inv4Calc.lines.map((l, idx) => ({ ...l, id: idx + 30, salesOrderId: 4 })),
    },
  ];

  // Sync running balances for contacts accurately from orders
  contacts[0].runningBalance = round2(salesOrders[0].grandTotal - salesOrders[0].paidAmount);
  contacts[1].runningBalance = round2(salesOrders[1].grandTotal - salesOrders[1].paidAmount);
  contacts[2].runningBalance = 0;
  contacts[3].runningBalance = round2(salesOrders[3].grandTotal - salesOrders[3].paidAmount);

  const purchaseOrders: PurchaseOrder[] = [
    {
      id: 1,
      poNumber: 'PO/26-27/001',
      fiscalYearId: 2,
      contactId: 5,
      supplierName: 'Jindal Alloy & Bright Steel Corp.',
      supplierGstin: '27AABCJ6120H1Z4',
      placeOfSupply: 'Maharashtra',
      orderDate: '2026-10-08',
      expectedDate: '2026-10-15',
      status: 'Received',
      subtotal: 160000,
      cgstTotal: 14400,
      sgstTotal: 14400,
      igstTotal: 0,
      freight: 0,
      grandTotal: 188800,
      paidAmount: 94400,
      paymentStatus: 'Partial',
      notes: 'EN19 Alloy Steel batch with mill test report',
      createdAt: '2026-10-08T09:00:00.000Z',
      items: [
        {
          id: 1,
          purchaseOrderId: 1,
          itemId: 5,
          sku: 'MS-BAR-EN19',
          itemName: 'EN19 Alloy Steel Bright Round Bar 50mm Dia',
          hsnCode: '72283029',
          unit: 'KGS',
          quantity: 1428,
          rate: 112.04,
          gstRate: 18,
          taxAmount: 28800,
          lineTotal: 188800,
        },
      ],
    },
    {
      id: 2,
      poNumber: 'PO/26-27/002',
      fiscalYearId: 2,
      contactId: 7,
      supplierName: 'Metro Electrolytic Copper Mills',
      supplierGstin: '07AABCM2210P1Z7',
      placeOfSupply: 'Delhi',
      orderDate: '2026-12-01',
      expectedDate: '2026-12-11',
      status: 'Ordered',
      subtotal: 65000,
      cgstTotal: 0,
      sgstTotal: 0,
      igstTotal: 11700,
      freight: 0,
      grandTotal: 76700,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      notes: 'Urgent replenishment for low-stock copper busbars',
      createdAt: '2026-12-01T13:15:00.000Z',
      items: [
        {
          id: 2,
          purchaseOrderId: 2,
          itemId: 2,
          sku: 'CU-BUS-40X10',
          itemName: 'Electrolytic Copper Busbar 40x10mm Tinned',
          hsnCode: '74071010',
          unit: 'KGS',
          quantity: 80,
          rate: 812.5,
          gstRate: 18,
          taxAmount: 11700,
          lineTotal: 76700,
        },
      ],
    },
  ];

  const customerPos: CustomerPo[] = [
    {
      id: 1,
      customerPoNumber: 'BAA/PO/26-27/412',
      fiscalYearId: 2,
      contactId: 1,
      customerName: 'Bharat Auto Assemblies Ltd.',
      poDate: '2026-10-12',
      deliveryDate: '2026-12-28',
      status: 'Partially Dispatched',
      totalValue: 403100,
      source: 'Manual',
      notes: 'Staggered schedule: 2 monthly lots against Q3 assembly line plan',
      createdAt: '2026-10-12T09:15:00.000Z',
      items: [
        {
          id: 1,
          customerPoId: 1,
          itemId: 1,
          sku: 'SS304-FLG-100',
          itemName: 'CNC Machined SS304 Weld Neck Flange 100mm',
          hsnCode: '73072100',
          unit: 'PCS',
          orderedQty: 150,
          dispatchedQty: 60,
          rate: 1650,
          gstRate: 18,
        },
        {
          id: 2,
          customerPoId: 1,
          itemId: 4,
          sku: 'HEX-M16-SS316',
          itemName: 'SS316 Heavy Hex Bolt M16x65 with Nut & Washer',
          hsnCode: '73181500',
          unit: 'BOX',
          orderedQty: 100,
          dispatchedQty: 40,
          rate: 895,
          gstRate: 18,
        },
      ],
      dispatches: [
        {
          id: 1,
          customerPoId: 1,
          dispatchNumber: 'DSP/26-27/001',
          dispatchDate: '2026-10-18',
          vehicleNumber: 'MH-14-HG-4821',
          salesOrderId: 1,
          invoiceNumber: 'NB/26-27/001',
          notes: 'Lot 1 delivered to Chakan Gate 4',
          items: [
            {
              customerPoItemId: 1,
              itemId: 1,
              sku: 'SS304-FLG-100',
              itemName: 'CNC Machined SS304 Weld Neck Flange 100mm',
              qtyDispatched: 60,
            },
            {
              customerPoItemId: 2,
              itemId: 4,
              sku: 'HEX-M16-SS316',
              itemName: 'SS316 Heavy Hex Bolt M16x65 with Nut & Washer',
              qtyDispatched: 40,
            },
          ],
        },
      ],
    },
    {
      id: 2,
      customerPoNumber: 'VHH/2026/0935',
      fiscalYearId: 2,
      contactId: 2,
      customerName: 'Vanguard Heavy Hydraulics Pvt. Ltd.',
      poDate: '2026-12-04',
      deliveryDate: '2026-12-30',
      status: 'Open',
      totalValue: 263966,
      source: 'AI Email Parser',
      notes: 'Imported automatically via AI PO Email Parser',
      createdAt: '2026-12-04T15:05:00.000Z',
      items: [
        {
          id: 3,
          customerPoId: 2,
          itemId: 3,
          sku: 'HYD-HSE-R2AT',
          itemName: 'High Pressure Hydraulic Hose Assembly R2AT 3/4"',
          hsnCode: '40092200',
          unit: 'NOS',
          orderedQty: 90,
          dispatchedQty: 0,
          rate: 1980,
          gstRate: 18,
        },
        {
          id: 4,
          customerPoId: 2,
          itemId: 6,
          sku: 'BRS-VLV-25MM',
          itemName: 'Forged Brass Non-Return Check Valve 25mm',
          hsnCode: '84813000',
          unit: 'PCS',
          orderedQty: 58,
          dispatchedQty: 0,
          rate: 780,
          gstRate: 18,
        },
      ],
      dispatches: [],
    },
  ];

  const stockAdjustments: StockAdjustment[] = [
    {
      id: 1,
      itemId: 5,
      sku: 'MS-BAR-EN19',
      itemName: 'EN19 Alloy Steel Bright Round Bar 50mm Dia',
      unit: 'KGS',
      adjustmentType: 'IN',
      reason: 'Purchase Receipt',
      quantityChange: 1428,
      stockBefore: 562,
      stockAfter: 1990,
      referenceCode: 'PO/26-27/001',
      notes: 'Received from Jindal Alloy & Bright Steel Corp.',
      createdBy: 'Rudresh Mishra',
      createdAt: '2026-10-15T10:30:00.000Z',
    },
    {
      id: 2,
      itemId: 1,
      sku: 'SS304-FLG-100',
      itemName: 'CNC Machined SS304 Weld Neck Flange 100mm',
      unit: 'PCS',
      adjustmentType: 'OUT',
      reason: 'Sales Invoice',
      quantityChange: -60,
      stockBefore: 208,
      stockAfter: 148,
      referenceCode: 'NB/26-27/001',
      notes: 'Dispatched to Bharat Auto Assemblies Ltd.',
      createdBy: 'Sneha Kulkarni',
      createdAt: '2026-10-18T11:30:00.000Z',
    },
    {
      id: 3,
      itemId: 2,
      sku: 'CU-BUS-40X10',
      itemName: 'Electrolytic Copper Busbar 40x10mm Tinned',
      unit: 'KGS',
      adjustmentType: 'OUT',
      reason: 'Sales Invoice',
      quantityChange: -140,
      stockBefore: 168,
      stockAfter: 28,
      referenceCode: 'NB/26-27/003',
      notes: 'Sold to Deccan Switchgear & Controls — triggered low stock alert',
      createdBy: 'Sneha Kulkarni',
      createdAt: '2026-11-22T10:00:00.000Z',
    },
    {
      id: 4,
      itemId: 6,
      sku: 'BRS-VLV-25MM',
      itemName: 'Forged Brass Non-Return Check Valve 25mm',
      unit: 'PCS',
      adjustmentType: 'OUT',
      reason: 'Damage / Shrinkage',
      quantityChange: -4,
      stockBefore: 23,
      stockAfter: 19,
      referenceCode: 'ADJ-26-004',
      notes: 'Thread tolerance rejection during QC inspection',
      createdBy: 'Rudresh Mishra',
      createdAt: '2026-12-02T16:10:00.000Z',
    },
  ];

  const payments: Payment[] = [
    {
      id: 1,
      receiptNumber: 'PAY/26-27/001',
      fiscalYearId: 2,
      direction: 'OUT',
      contactId: 5,
      contactName: 'Jindal Alloy & Bright Steel Corp.',
      orderType: 'Purchase',
      orderId: 1,
      orderNumber: 'PO/26-27/001',
      paymentDate: '2026-10-25',
      amount: 94400,
      mode: 'NEFT/RTGS',
      referenceNo: 'UTR-HDFC2629800412',
      notes: '50% advance settlement against PO/26-27/001',
      createdAt: '2026-10-25T12:00:00.000Z',
    },
    {
      id: 2,
      receiptNumber: 'RCT/26-27/002',
      fiscalYearId: 2,
      direction: 'IN',
      contactId: 2,
      contactName: 'Vanguard Heavy Hydraulics Pvt. Ltd.',
      orderType: 'Sales',
      orderId: 2,
      orderNumber: 'NB/26-27/002',
      paymentDate: '2026-11-18',
      amount: 4000,
      mode: 'UPI',
      referenceNo: 'UPI/632281904412',
      notes: 'Freight & token advance received',
      createdAt: '2026-11-18T14:40:00.000Z',
    },
    {
      id: 3,
      receiptNumber: 'RCT/26-27/003',
      fiscalYearId: 2,
      direction: 'IN',
      contactId: 3,
      contactName: 'Deccan Switchgear & Controls',
      orderType: 'Sales',
      orderId: 3,
      orderNumber: 'NB/26-27/003',
      paymentDate: '2026-11-28',
      amount: inv3Calc.grandTotal,
      mode: 'NEFT/RTGS',
      referenceNo: 'UTR-ICIC2633290184',
      notes: 'Full invoice settlement',
      createdAt: '2026-11-28T11:05:00.000Z',
    },
  ];

  const processedEmailPos: ProcessedEmailPo[] = [
    {
      id: 1,
      emailSubject: 'Purchase Order #DSC-PO-10482 — Q4 Switchgear Busbar & Bearing Requirement',
      senderEmail: 'stores@deccanswitchgear.in',
      receivedAt: '2026-12-07T09:42:00.000Z',
      extractedPoNumber: 'DSC-PO-10482',
      extractedCustomerName: 'Deccan Switchgear & Controls',
      matchedContactId: 3,
      extractedPoDate: '2026-12-07',
      extractedDeliveryDate: '2026-12-26',
      extractedTotal: 128030,
      extractedItems: [
        {
          sku: 'CU-BUS-40X10',
          itemName: 'Electrolytic Copper Busbar 40x10mm Tinned',
          matchedItemId: 2,
          hsnCode: '74071010',
          unit: 'KGS',
          quantity: 65,
          rate: 1090,
          gstRate: 18,
        },
        {
          sku: 'IND-BRG-6208',
          itemName: 'Deep Groove Precision Ball Bearing 6208-2RS',
          matchedItemId: 7,
          hsnCode: '84821011',
          unit: 'PCS',
          quantity: 80,
          rate: 460,
          gstRate: 18,
        },
      ],
      confidence: 'High (98%)',
      status: 'Pending Review',
      importedCustomerPoId: null,
      rawSnippet:
        'Dear N3RAH Team, Please find attached PO #DSC-PO-10482 dated 07-Dec-2026 for 65 KGS Electrolytic Copper Busbar 40x10mm @ Rs. 1,090 and 80 PCS Ball Bearing 6208-2RS @ Rs. 460. Delivery required at Peenya Plant by 26-Dec-2026.',
    },
  ];

  return {
    users,
    companyProfile,
    fiscalYears,
    contacts,
    items,
    salesOrders,
    purchaseOrders,
    customerPos,
    stockAdjustments,
    payments,
    processedEmailPos,
    counters: {
      users: 3,
      fiscalYears: 3,
      contacts: 8,
      items: 9,
      salesOrders: 5,
      salesOrderItems: 50,
      purchaseOrders: 3,
      purchaseOrderItems: 10,
      customerPos: 3,
      customerPoItems: 10,
      customerPoDispatches: 2,
      stockAdjustments: 5,
      payments: 4,
      processedEmailPos: 2,
    },
    lastSyncedAt: '2026-12-08T07:45:00.000Z',
  };
}

function buildEmptyTenantState(input: CreateTenantInput): DatabaseState {
  const gstin = (input.gstin || '').trim().toUpperCase();
  const stateCode =
    (input.stateCode || '').trim() ||
    (gstin.length >= 2 && /^\d{2}$/.test(gstin.slice(0, 2)) ? gstin.slice(0, 2) : '27');
  const pan =
    (input.pan || '').trim().toUpperCase() ||
    (gstin.length >= 12 ? gstin.slice(2, 12) : '');
  const prefixRaw = (input.invoicePrefix || '').trim();
  const autoPrefix =
    prefixRaw ||
    `${input.name
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 3) || 'INV'}/26-27/`;

  const companyProfile: CompanyProfile = {
    id: 1,
    companyName: input.name.trim(),
    gstin,
    pan,
    udyamReg: (input.udyamReg || '').trim().toUpperCase(),
    address: (input.address || '').trim(),
    city: (input.city || '').trim(),
    state: (input.state || 'Maharashtra').trim(),
    stateCode,
    pincode: (input.pincode || '').trim(),
    phone: (input.phone || '').trim(),
    email: (input.email || '').trim(),
    bankName: (input.bankName || '').trim(),
    accountNumber: (input.accountNumber || '').trim(),
    ifscCode: (input.ifscCode || '').trim().toUpperCase(),
    branchName: (input.branchName || '').trim(),
    upiId: (input.upiId || '').trim(),
    qrMode: 'bank_ifsc',
    invoiceTerms:
      '1. Goods once sold will not be taken back.\n2. Interest @ 18% p.a. will be charged on bills unpaid beyond due date.',
    invoicePrefix: autoPrefix,
    gmailAddress: (input.email || '').trim(),
    gmailKeywords: 'Purchase Order, PO#, Work Order, Supply Order, Indent',
    logoDataUrl: validateSafeImageDataUrl(input.logoDataUrl || ''),
    watermarkDataUrl: validateSafeImageDataUrl(input.watermarkDataUrl || ''),
    watermarkOpacity: clampWatermarkOpacity(input.watermarkOpacity, 0.1),
  };

  const customUsername = (input.adminUsername || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  const customPassword = typeof input.adminPassword === 'string' ? input.adminPassword : '';
  if (customPassword && customPassword.length < 6) {
    throw new Error('Initial admin password must be at least 6 characters.');
  }
  const hasInitialPassword = customPassword.length >= 6;
  const adminUser: StoredUser = {
    id: 1,
    username: customUsername.length >= 2 ? customUsername : 'admin',
    email: companyProfile.email || 'admin@firm.local',
    fullName: (input.adminFullName || '').trim() || 'Firm Administrator',
    role: 'admin',
    passwordHash: hasInitialPassword ? hashPassword(customPassword) : '',
    isActive: true,
    lastLoginAt: null,
    createdAt: new Date().toISOString(),
  };

  if (input.seedSampleData) {
    const seeded = buildInitialSeed();
    seeded.companyProfile = {
      ...seeded.companyProfile,
      ...companyProfile,
      bankName: companyProfile.bankName || seeded.companyProfile.bankName,
      accountNumber: companyProfile.accountNumber || seeded.companyProfile.accountNumber,
      ifscCode: companyProfile.ifscCode || seeded.companyProfile.ifscCode,
      branchName: companyProfile.branchName || seeded.companyProfile.branchName,
      address: companyProfile.address || seeded.companyProfile.address,
      city: companyProfile.city || seeded.companyProfile.city,
    };
    seeded.users[0] = adminUser;
    seeded.authInitialized = hasInitialPassword;
    return seeded;
  }

  return {
    users: [adminUser],
    companyProfile,
    fiscalYears: [
      {
        id: 1,
        label: '2026-2027',
        startDate: '2026-04-01',
        endDate: '2027-03-31',
        isActive: true,
        isClosed: false,
        closedTotalRevenue: null,
        closedTotalPurchases: null,
        closedAt: null,
      },
    ],
    contacts: [],
    items: [],
    salesOrders: [],
    purchaseOrders: [],
    customerPos: [],
    stockAdjustments: [],
    payments: [],
    processedEmailPos: [],
    counters: {
      users: 2,
      fiscalYears: 2,
      contacts: 1,
      items: 1,
      salesOrders: 1,
      salesOrderItems: 1,
      purchaseOrders: 1,
      purchaseOrderItems: 1,
      customerPos: 1,
      customerPoItems: 1,
      customerPoDispatches: 1,
      stockAdjustments: 1,
      payments: 1,
      processedEmailPos: 1,
    },
    lastSyncedAt: null,
    authInitialized: hasInitialPassword,
  };
}

function normalizeLoadedState(parsed: DatabaseState): DatabaseState {
  if (parsed.companyProfile.upiId === undefined) {
    parsed.companyProfile.upiId = 'n3rahprecision@hdfcbank';
  }
  if (parsed.companyProfile.qrMode === undefined) {
    parsed.companyProfile.qrMode = 'bank_ifsc';
  }
  if (parsed.companyProfile.logoDataUrl === undefined) {
    parsed.companyProfile.logoDataUrl = '';
  }
  if (parsed.companyProfile.watermarkDataUrl === undefined) {
    parsed.companyProfile.watermarkDataUrl = '';
  }
  if (parsed.companyProfile.watermarkOpacity === undefined) {
    parsed.companyProfile.watermarkOpacity = 0.1;
  }
  return parsed;
}

const tenantStateCache = new Map<string, DatabaseState>();
let registryCache: TenantRegistryEntry[] | null = null;

function ensureDirs(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(TENANTS_DIR)) {
    fs.mkdirSync(TENANTS_DIR, { recursive: true });
  }
}

function saveRegistry(entries: TenantRegistryEntry[]): void {
  ensureDirs();
  registryCache = entries;
  const tmpFile = `${TENANTS_REGISTRY_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(entries, null, 2), 'utf-8');
  fs.renameSync(tmpFile, TENANTS_REGISTRY_FILE);
}

function writeTenantStateToDisk(tenantId: string, state: DatabaseState): void {
  ensureDirs();
  const filePath = resolveTenantFilePath(tenantId, '.json');
  const tmpFile = `${filePath}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpFile, filePath);
}

function loadRegistry(): TenantRegistryEntry[] {
  if (registryCache && registryCache.length > 0) return registryCache;
  ensureDirs();
  try {
    if (fs.existsSync(TENANTS_REGISTRY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TENANTS_REGISTRY_FILE, 'utf-8')) as TenantRegistryEntry[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        registryCache = parsed.filter((e) => e && typeof e.id === 'string' && isValidTenantId(e.id));
        if (registryCache.length > 0) return registryCache;
      }
    }
  } catch (err) {
    console.error('Failed to read tenant registry, initializing default firm:', err);
  }

  // Automatic one-time migration from legacy single-firm DB file if present
  let initialState: DatabaseState | null = null;
  try {
    if (fs.existsSync(LEGACY_DB_FILE)) {
      const raw = JSON.parse(fs.readFileSync(LEGACY_DB_FILE, 'utf-8')) as DatabaseState;
      if (raw && raw.companyProfile && Array.isArray(raw.items)) {
        initialState = normalizeLoadedState(raw);
      }
    }
  } catch {
    initialState = null;
  }

  if (!initialState) {
    initialState = buildInitialSeed();
  }

  writeTenantStateToDisk(DEFAULT_TENANT_ID, initialState);
  tenantStateCache.set(DEFAULT_TENANT_ID, initialState);

  const entry: TenantRegistryEntry = {
    id: DEFAULT_TENANT_ID,
    name: initialState.companyProfile.companyName || 'N3RAH Precision Engineering Pvt. Ltd.',
    gstin: initialState.companyProfile.gstin || '',
    state: initialState.companyProfile.state || 'Maharashtra',
    stateCode: initialState.companyProfile.stateCode || '27',
    invoicePrefix: initialState.companyProfile.invoicePrefix || 'NB/26-27/',
    createdAt: new Date().toISOString(),
  };
  saveRegistry([entry]);
  return [entry];
}

export function getDefaultTenantId(): string {
  const reg = loadRegistry();
  return reg[0]?.id || DEFAULT_TENANT_ID;
}

export function tenantExists(tenantId: string): boolean {
  if (!isValidTenantId(tenantId)) return false;
  const reg = loadRegistry();
  return reg.some((t) => t.id === tenantId);
}

export function loadDb(tenantId?: string): DatabaseState {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const cached = tenantStateCache.get(effectiveId);
  if (cached) return cached;

  // Ensure registry is initialized (runs migration if needed)
  loadRegistry();

  const filePath = resolveTenantFilePath(effectiveId, '.json');
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as DatabaseState;
      if (parsed && parsed.companyProfile && Array.isArray(parsed.items)) {
        const normalized = normalizeLoadedState(parsed);
        tenantStateCache.set(effectiveId, normalized);
        return normalized;
      }
    }
  } catch (err) {
    console.error(`Failed to read tenant DB (${effectiveId}), initializing seed:`, err);
  }

  const fresh = buildInitialSeed();
  saveDb(fresh, effectiveId);
  return fresh;
}

export function saveDb(
  state: DatabaseState,
  tenantId?: string,
  options?: { skipHooks?: boolean },
): void {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  tenantStateCache.set(effectiveId, state);
  try {
    writeTenantStateToDisk(effectiveId, state);
  } catch (err) {
    console.error(`Failed to persist tenant DB (${effectiveId}):`, err);
  }
  if (!options?.skipHooks) {
    for (const hook of postSaveHooks) {
      try {
        hook(effectiveId, state);
      } catch (err) {
        console.error(`Post-save hook error (${effectiveId}):`, err);
      }
    }
  }
}

export function syncTenantMetadataFromProfile(tenantId: string, profile: CompanyProfile): void {
  const reg = loadRegistry();
  const entry = reg.find((t) => t.id === tenantId);
  if (!entry) return;
  entry.name = profile.companyName || entry.name;
  entry.gstin = profile.gstin || '';
  entry.state = profile.state || '';
  entry.stateCode = profile.stateCode || '27';
  entry.invoicePrefix = profile.invoicePrefix || '';
  saveRegistry(reg);
}

export function listAuthCompanies(envPasscodeActive: boolean): AuthCompanyOption[] {
  const reg = loadRegistry();
  return reg.map((entry) => {
    const db = loadDb(entry.id);
    return {
      id: entry.id,
      name: db.companyProfile.companyName || entry.name,
      gstin: db.companyProfile.gstin || entry.gstin,
      state: db.companyProfile.state || entry.state,
      logoDataUrl: db.companyProfile.logoDataUrl || '',
      needsSetup: !envPasscodeActive && db.authInitialized !== true,
      envPasscodeActive,
    };
  });
}

export function listTenants(): TenantSummary[] {
  const reg = loadRegistry();
  return reg.map((entry) => {
    const db = loadDb(entry.id);
    const stockValue = round2(
      db.items.reduce((acc, it) => acc + Math.max(0, it.currentStock) * it.costPrice, 0),
    );
    return {
      id: entry.id,
      name: db.companyProfile.companyName || entry.name,
      gstin: db.companyProfile.gstin || entry.gstin,
      state: db.companyProfile.state || entry.state,
      stateCode: db.companyProfile.stateCode || entry.stateCode,
      invoicePrefix: db.companyProfile.invoicePrefix || entry.invoicePrefix,
      logoDataUrl: db.companyProfile.logoDataUrl || '',
      hasWatermark: Boolean(db.companyProfile.watermarkDataUrl),
      itemsCount: db.items.length,
      invoicesCount: db.salesOrders.length,
      contactsCount: db.contacts.length,
      stockValue,
      createdAt: entry.createdAt,
    };
  });
}

export function createTenant(input: CreateTenantInput): TenantSummary {
  const name = (input.name || '').trim();
  if (name.length < 2) {
    throw new Error('Firm / organization name must be at least 2 characters.');
  }
  const reg = loadRegistry();
  const existingIds = new Set(reg.map((t) => t.id));
  const id = slugifyTenantId(name, existingIds);

  const state = buildEmptyTenantState(input);
  writeTenantStateToDisk(id, state);
  tenantStateCache.set(id, state);

  const entry: TenantRegistryEntry = {
    id,
    name: state.companyProfile.companyName,
    gstin: state.companyProfile.gstin,
    state: state.companyProfile.state,
    stateCode: state.companyProfile.stateCode,
    invoicePrefix: state.companyProfile.invoicePrefix,
    createdAt: new Date().toISOString(),
  };
  saveRegistry([...reg, entry]);

  const stockValue = round2(
    state.items.reduce((acc, it) => acc + Math.max(0, it.currentStock) * it.costPrice, 0),
  );
  return {
    id: entry.id,
    name: entry.name,
    gstin: entry.gstin,
    state: entry.state,
    stateCode: entry.stateCode,
    invoicePrefix: entry.invoicePrefix,
    logoDataUrl: state.companyProfile.logoDataUrl || '',
    hasWatermark: Boolean(state.companyProfile.watermarkDataUrl),
    itemsCount: state.items.length,
    invoicesCount: state.salesOrders.length,
    contactsCount: state.contacts.length,
    stockValue,
    createdAt: entry.createdAt,
  };
}

export function deleteTenant(tenantId: string): { deleted: boolean; nextDefaultTenantId: string } {
  if (!isValidTenantId(tenantId)) {
    throw new Error('Invalid firm workspace identifier.');
  }
  const reg = loadRegistry();
  if (reg.length <= 1) {
    throw new Error('Cannot delete the last remaining firm workspace.');
  }
  const idx = reg.findIndex((t) => t.id === tenantId);
  if (idx === -1) {
    throw new Error('Firm workspace not found.');
  }
  const updated = reg.filter((t) => t.id !== tenantId);
  saveRegistry(updated);
  tenantStateCache.delete(tenantId);

  try {
    const dbFile = resolveTenantFilePath(tenantId, '.json');
    if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
    const pgFile = resolveTenantFilePath(tenantId, '.pg.json');
    if (fs.existsSync(pgFile)) fs.unlinkSync(pgFile);
  } catch {
    // Ignore file cleanup errors
  }

  return { deleted: true, nextDefaultTenantId: updated[0].id };
}

export function nextId(state: DatabaseState, table: string): number {
  const current = state.counters[table] ?? 1;
  state.counters[table] = current + 1;
  return current;
}

export function getActiveFiscalYear(state: DatabaseState): FiscalYear {
  return state.fiscalYears.find((fy) => fy.isActive) ?? state.fiscalYears[state.fiscalYears.length - 1];
}

export function recomputeContactBalances(state: DatabaseState): void {
  for (const contact of state.contacts) {
    if (contact.type === 'Customer') {
      const invoiced = state.salesOrders
        .filter((s) => s.contactId === contact.id)
        .reduce((sum, s) => sum + s.grandTotal, 0);
      const received = state.payments
        .filter((p) => p.contactId === contact.id && p.direction === 'IN')
        .reduce((sum, p) => sum + p.amount, 0);
      contact.runningBalance = round2(contact.openingBalance + invoiced - received);
    } else {
      const billed = state.purchaseOrders
        .filter((p) => p.contactId === contact.id && p.status !== 'Cancelled')
        .reduce((sum, p) => sum + p.grandTotal, 0);
      const paid = state.payments
        .filter((p) => p.contactId === contact.id && p.direction === 'OUT')
        .reduce((sum, p) => sum + p.amount, 0);
      contact.runningBalance = round2(contact.openingBalance + billed - paid);
    }
  }
}

export function restoreDbFromSnapshot(
  snapshot: Partial<DatabaseState>,
  tenantId?: string,
): DatabaseState {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !snapshot.companyProfile ||
    !Array.isArray(snapshot.items) ||
    !Array.isArray(snapshot.contacts)
  ) {
    throw new Error('Invalid backup snapshot structure.');
  }
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const current = loadDb(effectiveId);
  const safeLogo = snapshot.companyProfile.logoDataUrl
    ? validateSafeImageDataUrl(snapshot.companyProfile.logoDataUrl)
    : current.companyProfile.logoDataUrl || '';
  const safeWatermark = snapshot.companyProfile.watermarkDataUrl
    ? validateSafeImageDataUrl(snapshot.companyProfile.watermarkDataUrl)
    : current.companyProfile.watermarkDataUrl || '';
  const merged: DatabaseState = {
    ...current,
    ...snapshot,
    companyProfile: {
      ...current.companyProfile,
      ...snapshot.companyProfile,
      logoDataUrl: safeLogo,
      watermarkDataUrl: safeWatermark,
      watermarkOpacity: clampWatermarkOpacity(
        snapshot.companyProfile.watermarkOpacity,
        current.companyProfile.watermarkOpacity ?? 0.1,
      ),
    },
    users: current.users,
    authInitialized: current.authInitialized,
    counters: { ...current.counters, ...(snapshot.counters ?? {}) },
  };
  saveDb(merged, effectiveId);
  syncTenantMetadataFromProfile(effectiveId, merged.companyProfile);
  return merged;
}

export function resetDbToSeed(tenantId?: string): DatabaseState {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const current = loadDb(effectiveId);
  const fresh = buildInitialSeed();
  fresh.users = current.users;
  fresh.authInitialized = current.authInitialized;
  saveDb(fresh, effectiveId);
  syncTenantMetadataFromProfile(effectiveId, fresh.companyProfile);
  return fresh;
}

// =============================================================================
// LOCAL TIMESTAMPED BACKUP SNAPSHOTS (PER FIRM)
// =============================================================================
function resolveTenantBackupDir(tenantId: string): string {
  const effectiveId = isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const baseDir = path.resolve(BACKUPS_DIR);
  const resolved = path.resolve(baseDir, effectiveId);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid local backup directory path.');
  }
  return resolved;
}

function resolveTenantBackupFile(tenantId: string, backupId: string): string {
  if (!BACKUP_ID_REGEX.test(backupId)) {
    throw new Error('Invalid backup snapshot identifier.');
  }
  const dir = resolveTenantBackupDir(tenantId);
  const resolved = path.resolve(dir, `${backupId}.json`);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('Invalid backup snapshot path.');
  }
  return resolved;
}

interface StoredLocalBackupFile {
  backupMeta: LocalBackupSnapshotMeta;
  snapshot: Omit<DatabaseState, 'users'> & { users: UserRecord[] };
}

export function createLocalBackupSnapshot(
  tenantId?: string,
  label = 'Manual Backup',
): LocalBackupSnapshotMeta {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const db = loadDb(effectiveId);
  const dir = resolveTenantBackupDir(effectiveId);
  fs.mkdirSync(dir, { recursive: true });

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rand = crypto.randomBytes(2).toString('hex');
  const id = `bkp_${stamp}_${rand}`;
  const safeLabel = String(label || 'Manual Backup').trim().slice(0, 60) || 'Manual Backup';
  const filename = `n3rah_book_${effectiveId}_${stamp}.json`;

  const sanitizedSnapshot = {
    ...db,
    users: db.users.map(sanitizeUser),
  };

  const meta: LocalBackupSnapshotMeta = {
    id,
    filename,
    label: safeLabel,
    createdAt: now.toISOString(),
    sizeBytes: 0,
    itemsCount: db.items.length,
    contactsCount: db.contacts.length,
    salesCount: db.salesOrders.length,
  };

  const payload: StoredLocalBackupFile = {
    backupMeta: meta,
    snapshot: sanitizedSnapshot,
  };

  const serialized = JSON.stringify(payload, null, 2);
  meta.sizeBytes = Buffer.byteLength(serialized, 'utf-8');
  const finalSerialized = JSON.stringify({ ...payload, backupMeta: meta }, null, 2);
  meta.sizeBytes = Buffer.byteLength(finalSerialized, 'utf-8');

  const filePath = resolveTenantBackupFile(effectiveId, id);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, finalSerialized, 'utf-8');
  fs.renameSync(tmpPath, filePath);

  // Auto-prune older local backups beyond retention limit
  try {
    const all = listLocalBackupSnapshots(effectiveId);
    if (all.length > MAX_LOCAL_BACKUPS_PER_TENANT) {
      for (const stale of all.slice(MAX_LOCAL_BACKUPS_PER_TENANT)) {
        const stalePath = resolveTenantBackupFile(effectiveId, stale.id);
        if (fs.existsSync(stalePath)) fs.unlinkSync(stalePath);
      }
    }
  } catch {
    // Ignore pruning errors
  }

  return meta;
}

export function listLocalBackupSnapshots(tenantId?: string): LocalBackupSnapshotMeta[] {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const dir = resolveTenantBackupDir(effectiveId);
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const results: LocalBackupSnapshotMeta[] = [];

  for (const file of files) {
    try {
      const fullPath = path.join(dir, file);
      const stat = fs.statSync(fullPath);
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as Partial<StoredLocalBackupFile>;
      if (parsed?.backupMeta && parsed.backupMeta.id) {
        results.push({
          ...parsed.backupMeta,
          sizeBytes: stat.size,
        });
      }
    } catch {
      // Skip malformed files
    }
  }

  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function readLocalBackupSnapshot(
  tenantId: string | undefined,
  backupId: string,
): { meta: LocalBackupSnapshotMeta; snapshot: Partial<DatabaseState> } {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const filePath = resolveTenantBackupFile(effectiveId, backupId);
  if (!fs.existsSync(filePath)) {
    throw new Error('Local backup snapshot not found.');
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<StoredLocalBackupFile>;
  if (!parsed?.backupMeta || !parsed.snapshot) {
    throw new Error('Backup snapshot file is corrupted.');
  }
  return { meta: parsed.backupMeta, snapshot: parsed.snapshot as Partial<DatabaseState> };
}

export function restoreLocalBackupSnapshot(
  tenantId: string | undefined,
  backupId: string,
): DatabaseState {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const { snapshot } = readLocalBackupSnapshot(effectiveId, backupId);
  // Save a safety pre-restore backup before replacing current data
  try {
    createLocalBackupSnapshot(effectiveId, 'Auto Pre-Restore Safety');
  } catch {
    // Non-fatal
  }
  return restoreDbFromSnapshot(snapshot, effectiveId);
}

export function deleteLocalBackupSnapshot(tenantId: string | undefined, backupId: string): boolean {
  const effectiveId = tenantId && isValidTenantId(tenantId) ? tenantId : getDefaultTenantId();
  const filePath = resolveTenantBackupFile(effectiveId, backupId);
  if (!fs.existsSync(filePath)) return false;
  fs.unlinkSync(filePath);
  return true;
}
