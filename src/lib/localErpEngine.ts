/**
 * On-Device Multi-Tenant ERP Engine for N3RAH BOOK Android APK (Standalone Offline Mode).
 * Runs completely inside the Android WebView with IndexedDB persistence (localStorage fallback),
 * WebCrypto PBKDF2-SHA256 password hashing, per-firm isolation, full Indian GST billing math,
 * inventory ledger, CRM, Customer POs, Supplier POs, payments, and SQL/JSON exports.
 */
import { computeGstInvoice, round2 } from '../server/gst';
import { generatePostgresSchemaDDL, generatePostgresSyncSql } from '../server/pgExport';
import type { DatabaseState, StoredUser } from '../server/store';
import type {
  AuthCompanyOption,
  AuthSessionResponse,
  CompanyProfile,
  Contact,
  CustomerPo,
  CustomerPoDispatch,
  DashboardSummary,
  FiscalYear,
  Item,
  Payment,
  ProcessedEmailPo,
  PurchaseOrder,
  SalesOrder,
  StockAdjustment,
  StockAdjustmentReason,
  TenantSummary,
  UnitType,
  UserRecord,
} from '../types';

interface TenantRegistryEntry {
  id: string;
  name: string;
  gstin: string;
  state: string;
  stateCode: string;
  invoicePrefix: string;
  createdAt: string;
}

interface LocalSession {
  userId: number;
  tenantId: string;
  role: 'admin' | 'user';
  expiresAtMs: number;
}

const IDB_NAME = 'n3rah_book_android_db';
const IDB_STORE = 'kv';
const IDB_VERSION = 1;
const REGISTRY_KEY = 'tenants_registry';
const DEFAULT_TENANT_ID = 'default-firm';
const SAFE_IMAGE_DATA_URL_REGEX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const TENANT_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,47}$/;

const activeSessions = new Map<string, LocalSession>();
const dbCache = new Map<string, DatabaseState>();
let registryCache: TenantRegistryEntry[] | null = null;

// ---------------------------------------------------------------------------
// IndexedDB Storage Layer (with localStorage fallback)
// ---------------------------------------------------------------------------
function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function kvGet<T>(key: string): Promise<T | null> {
  const idb = await openIdb();
  if (idb) {
    const val = await new Promise<T | null>((resolve) => {
      try {
        const tx = idb.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(key);
        req.onsuccess = () => resolve((req.result as T) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (val !== null) return val;
  }
  try {
    const raw = localStorage.getItem(`n3rah_local_${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

async function kvSet<T>(key: string, value: T): Promise<void> {
  const idb = await openIdb();
  if (idb) {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const tx = idb.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (ok) return;
  }
  try {
    localStorage.setItem(`n3rah_local_${key}`, JSON.stringify(value));
  } catch {
    // Storage quota exceeded in fallback
  }
}

async function kvDelete(key: string): Promise<void> {
  const idb = await openIdb();
  if (idb) {
    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  try {
    localStorage.removeItem(`n3rah_local_${key}`);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// WebCrypto Password Hashing (PBKDF2-SHA256) & Session Token Helpers
// ---------------------------------------------------------------------------
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i += 1) {
    arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return arr;
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

async function hashPasswordLocal(password: string): Promise<string> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = toHex(saltBytes);
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    baseKey,
    256,
  );
  return `pbkdf2:${saltHex}:${toHex(new Uint8Array(bits))}`;
}

async function verifyPasswordLocal(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash || !storedHash.startsWith('pbkdf2:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, saltHex, expectedHex] = parts;
  if (!saltHex || !expectedHex) return false;
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const saltBytes = fromHex(saltHex);
  const saltCopy = new Uint8Array(saltBytes.byteLength);
  saltCopy.set(saltBytes);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltCopy, iterations: 100000, hash: 'SHA-256' },
    baseKey,
    256,
  );
  return constantTimeEquals(toHex(new Uint8Array(bits)), expectedHex);
}

function sanitizeUser(u: StoredUser): UserRecord {
  const { passwordHash: _ignored, ...safe } = u;
  return safe;
}

function validateSafeImage(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 1_800_000) {
    throw new Error('Uploaded image is too large (must be under 1.2 MB).');
  }
  if (!SAFE_IMAGE_DATA_URL_REGEX.test(trimmed)) {
    throw new Error('Only PNG, JPEG, or WebP images are allowed.');
  }
  return trimmed;
}

function clampOpacity(val: unknown, fallback = 0.1): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(0.35, Math.max(0.03, Math.round(n * 100) / 100));
}

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function slugifyTenantId(name: string, existingIds: Set<string>): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const safeBase = base.length >= 2 ? base : 'firm';
  if (!existingIds.has(safeBase) && TENANT_ID_REGEX.test(safeBase)) return safeBase;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${safeBase}-${i}`.slice(0, 48);
    if (!existingIds.has(candidate) && TENANT_ID_REGEX.test(candidate)) return candidate;
  }
  return `firm-${Date.now().toString(36)}`;
}

// ---------------------------------------------------------------------------
// Seed / Blank Firm Database Builders
// ---------------------------------------------------------------------------
function buildSeedDb(): DatabaseState {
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
      '1. Goods once sold will not be taken back.\n2. Interest @ 18% p.a. will be charged on bills unpaid beyond due date.\n3. Subject to local jurisdiction only.',
    invoicePrefix: 'NB/26-27/',
    gmailAddress: 'orders@n3rahprecision.in',
    gmailKeywords: 'Purchase Order, PO#, Work Order, Supply Order',
    logoDataUrl: '',
    watermarkDataUrl: '',
    watermarkOpacity: 0.1,
  };

  const fiscalYears: FiscalYear[] = [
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
  ];

  const users: StoredUser[] = [
    {
      id: 1,
      username: 'admin',
      email: 'accounts@n3rahprecision.in',
      fullName: 'Firm Administrator',
      role: 'admin',
      passwordHash: '',
      isActive: true,
      lastLoginAt: null,
      createdAt: new Date().toISOString(),
    },
  ];

  const contacts: Contact[] = [
    {
      id: 1,
      type: 'Customer',
      name: 'Bharat Auto Assemblies Ltd.',
      contactPerson: 'Rajesh Deshmukh',
      gstin: '27AAACB4419D1Z8',
      pan: 'AAACB4419D',
      phone: '+91 98220 44120',
      email: 'procurement@bharatauto.in',
      billingAddress: 'Gat 312, Chakan Industrial Area, Phase II, Pune 410501',
      placeOfSupply: 'Maharashtra',
      stateCode: '27',
      openingBalance: 45000,
      runningBalance: 45000,
      createdAt: new Date().toISOString(),
    },
    {
      id: 2,
      type: 'Supplier',
      name: 'Kalyani Special Steels Corp.',
      contactPerson: 'Vikram Joshi',
      gstin: '27AAACK9182R1Z3',
      pan: 'AAACK9182R',
      phone: '+91 20 2687 3300',
      email: 'sales@kalyanisteels.in',
      billingAddress: 'Mundhwa Industrial Estate, Pune 411036',
      placeOfSupply: 'Maharashtra',
      stateCode: '27',
      openingBalance: 0,
      runningBalance: 0,
      createdAt: new Date().toISOString(),
    },
  ];

  const items: Item[] = [
    {
      id: 1,
      sku: 'NR-CNC-101',
      barcode: '8901234560101',
      name: 'Precision CNC Flanged Shaft (EN24)',
      category: 'Machined Components',
      hsnCode: '84831099',
      unit: 'NOS',
      costPrice: 680,
      sellingPrice: 1050,
      gstRate: 18,
      currentStock: 120,
      reorderLevel: 30,
      createdAt: new Date().toISOString(),
    },
    {
      id: 2,
      sku: 'NR-HYD-204',
      barcode: '8901234560204',
      name: 'Hydraulic Manifold Block 4-Port',
      category: 'Hydraulics',
      hsnCode: '84812000',
      unit: 'PCS',
      costPrice: 1420,
      sellingPrice: 2150,
      gstRate: 18,
      currentStock: 42,
      reorderLevel: 15,
      createdAt: new Date().toISOString(),
    },
  ];

  return {
    users,
    companyProfile,
    fiscalYears,
    contacts,
    items,
    salesOrders: [],
    purchaseOrders: [],
    customerPos: [],
    stockAdjustments: [],
    payments: [],
    processedEmailPos: [],
    counters: {
      users: 2,
      fiscalYears: 2,
      contacts: 3,
      items: 3,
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
    authInitialized: false,
  };
}

function nextId(db: DatabaseState, key: string): number {
  const cur = db.counters[key] || 1;
  db.counters[key] = cur + 1;
  return cur;
}

function getActiveFy(db: DatabaseState): FiscalYear {
  return db.fiscalYears.find((f) => f.isActive) || db.fiscalYears[0];
}

function recomputeBalances(db: DatabaseState): void {
  for (const c of db.contacts) {
    let bal = c.openingBalance || 0;
    if (c.type === 'Customer') {
      const billed = db.salesOrders
        .filter((s) => s.contactId === c.id)
        .reduce((a, s) => a + s.grandTotal, 0);
      const paid = db.payments
        .filter((p) => p.contactId === c.id && p.direction === 'IN')
        .reduce((a, p) => a + p.amount, 0);
      bal = round2(bal + billed - paid);
    } else {
      const purchased = db.purchaseOrders
        .filter((p) => p.contactId === c.id && p.status !== 'Cancelled')
        .reduce((a, p) => a + p.grandTotal, 0);
      const paidOut = db.payments
        .filter((p) => p.contactId === c.id && p.direction === 'OUT')
        .reduce((a, p) => a + p.amount, 0);
      bal = round2(bal + purchased - paidOut);
    }
    c.runningBalance = bal;
  }
}

async function loadRegistry(): Promise<TenantRegistryEntry[]> {
  if (registryCache && registryCache.length > 0) return registryCache;
  const saved = await kvGet<TenantRegistryEntry[]>(REGISTRY_KEY);
  if (Array.isArray(saved) && saved.length > 0) {
    registryCache = saved;
    return saved;
  }
  const seed = buildSeedDb();
  const entry: TenantRegistryEntry = {
    id: DEFAULT_TENANT_ID,
    name: seed.companyProfile.companyName,
    gstin: seed.companyProfile.gstin,
    state: seed.companyProfile.state,
    stateCode: seed.companyProfile.stateCode,
    invoicePrefix: seed.companyProfile.invoicePrefix,
    createdAt: new Date().toISOString(),
  };
  await kvSet(`tenant_${DEFAULT_TENANT_ID}`, seed);
  dbCache.set(DEFAULT_TENANT_ID, seed);
  await kvSet(REGISTRY_KEY, [entry]);
  registryCache = [entry];
  return [entry];
}

async function saveRegistry(entries: TenantRegistryEntry[]): Promise<void> {
  registryCache = entries;
  await kvSet(REGISTRY_KEY, entries);
}

async function loadTenantDb(tenantId: string): Promise<DatabaseState> {
  const cached = dbCache.get(tenantId);
  if (cached) return cached;
  await loadRegistry();
  const saved = await kvGet<DatabaseState>(`tenant_${tenantId}`);
  if (saved && saved.companyProfile && Array.isArray(saved.items)) {
    dbCache.set(tenantId, saved);
    return saved;
  }
  const fresh = buildSeedDb();
  await saveTenantDb(tenantId, fresh);
  return fresh;
}

async function saveTenantDb(tenantId: string, state: DatabaseState): Promise<void> {
  dbCache.set(tenantId, state);
  await kvSet(`tenant_${tenantId}`, state);
}

async function requireSession(token: string): Promise<{
  session: LocalSession;
  db: DatabaseState;
  user: StoredUser;
}> {
  if (!token) throw new Error('Sign in required. Please log into your company workspace.');
  const session = activeSessions.get(token);
  if (!session || session.expiresAtMs <= Date.now()) {
    activeSessions.delete(token);
    throw new Error('Session expired or signed out. Please sign in again.');
  }
  const db = await loadTenantDb(session.tenantId);
  const user = db.users.find((u) => u.id === session.userId && u.isActive);
  if (!user) {
    activeSessions.delete(token);
    throw new Error('User account is inactive or no longer exists.');
  }
  return { session, db, user };
}

function requireAdminUser(user: StoredUser): void {
  if (user.role !== 'admin') {
    throw new Error('Administrator privileges are required for this action.');
  }
}

async function buildTenantSummaries(): Promise<TenantSummary[]> {
  const reg = await loadRegistry();
  const list: TenantSummary[] = [];
  for (const entry of reg) {
    const db = await loadTenantDb(entry.id);
    const stockValue = round2(
      db.items.reduce((acc, it) => acc + Math.max(0, it.currentStock) * it.costPrice, 0),
    );
    list.push({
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
    });
  }
  return list;
}

// ---------------------------------------------------------------------------
// Public Local Request Dispatcher (mirrors /api/* contract 1:1)
// ---------------------------------------------------------------------------
export async function handleLocalApiRequest<T>(
  rawUrl: string,
  options: RequestInit | undefined,
  token: string,
): Promise<T> {
  const method = (options?.method || 'GET').toUpperCase();
  const parsedUrl = new URL(rawUrl, 'http://local.n3rah');
  const pathname = parsedUrl.pathname;
  const body: Record<string, unknown> =
    typeof options?.body === 'string' && options.body ? JSON.parse(options.body) : {};

  // ---- Public Auth Routes ----
  if (method === 'GET' && pathname === '/api/health') {
    return { ok: true } as T;
  }

  if (method === 'GET' && pathname === '/api/auth/companies') {
    const reg = await loadRegistry();
    const companies: AuthCompanyOption[] = [];
    for (const entry of reg) {
      const db = await loadTenantDb(entry.id);
      companies.push({
        id: entry.id,
        name: db.companyProfile.companyName || entry.name,
        gstin: db.companyProfile.gstin || entry.gstin,
        state: db.companyProfile.state || entry.state,
        logoDataUrl: db.companyProfile.logoDataUrl || '',
        needsSetup: db.authInitialized !== true,
        envPasscodeActive: false,
      });
    }
    return { companies, defaultTenantId: reg[0]?.id || DEFAULT_TENANT_ID } as T;
  }

  if (method === 'POST' && pathname === '/api/auth/setup') {
    const reg = await loadRegistry();
    const tenantId = toStr(body.tenantId) || reg[0]?.id || DEFAULT_TENANT_ID;
    if (!reg.some((t) => t.id === tenantId)) {
      throw new Error('Selected firm workspace does not exist.');
    }
    const db = await loadTenantDb(tenantId);
    if (db.authInitialized === true) {
      throw new Error('Administrator credentials have already been set for this firm.');
    }
    const username = toStr(body.username, 'admin')
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    const password = String(body.password || '');
    if (username.length < 2) throw new Error('Username must be at least 2 characters.');
    if (password.length < 6) throw new Error('Password must be at least 6 characters.');

    const hash = await hashPasswordLocal(password);
    const existingAdmin = db.users.find((u) => u.role === 'admin') || db.users[0];
    let claimed: StoredUser;
    if (existingAdmin) {
      existingAdmin.username = username;
      existingAdmin.fullName = toStr(body.fullName) || existingAdmin.fullName || 'Firm Administrator';
      existingAdmin.email = toStr(body.email).toLowerCase() || existingAdmin.email;
      existingAdmin.passwordHash = hash;
      existingAdmin.isActive = true;
      existingAdmin.lastLoginAt = new Date().toISOString();
      claimed = existingAdmin;
    } else {
      claimed = {
        id: nextId(db, 'users'),
        username,
        email: toStr(body.email).toLowerCase() || db.companyProfile.email || 'admin@firm.local',
        fullName: toStr(body.fullName) || 'Firm Administrator',
        role: 'admin',
        passwordHash: hash,
        isActive: true,
        lastLoginAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      db.users.push(claimed);
    }
    db.authInitialized = true;
    await saveTenantDb(tenantId, db);

    const newToken = randomHex(24);
    const expiresAtMs = Date.now() + 12 * 3600 * 1000;
    activeSessions.set(newToken, {
      userId: claimed.id,
      tenantId,
      role: claimed.role,
      expiresAtMs,
    });
    const resp: AuthSessionResponse = {
      token: newToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      tenantId,
      user: sanitizeUser(claimed),
    };
    return resp as T;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const reg = await loadRegistry();
    const tenantId = toStr(body.tenantId) || reg[0]?.id || DEFAULT_TENANT_ID;
    if (!reg.some((t) => t.id === tenantId)) {
      throw new Error('Selected firm workspace does not exist.');
    }
    const db = await loadTenantDb(tenantId);
    if (db.authInitialized !== true) {
      throw new Error('Administrator password has not been set for this firm yet.');
    }
    const username = toStr(body.username).toLowerCase();
    const password = String(body.password || '');
    const user = db.users.find(
      (u) => u.username.toLowerCase() === username || u.email.toLowerCase() === username,
    );
    if (!user || !(await verifyPasswordLocal(password, user.passwordHash))) {
      throw new Error('Invalid company, username, or password.');
    }
    if (!user.isActive) {
      throw new Error('This user account has been disabled by the firm administrator.');
    }
    user.lastLoginAt = new Date().toISOString();
    await saveTenantDb(tenantId, db);

    const newToken = randomHex(24);
    const expiresAtMs = Date.now() + 12 * 3600 * 1000;
    activeSessions.set(newToken, {
      userId: user.id,
      tenantId,
      role: user.role,
      expiresAtMs,
    });
    return {
      token: newToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      tenantId,
      user: sanitizeUser(user),
    } as T;
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    if (token) activeSessions.delete(token);
    return { loggedOut: true } as T;
  }

  // ---- Authenticated Routes ----
  const { session, db, user: authUser } = await requireSession(token);
  const tenantId = session.tenantId;

  if (method === 'GET' && pathname === '/api/auth/me') {
    return { tenantId, user: sanitizeUser(authUser) } as T;
  }

  // Tenants
  if (method === 'GET' && pathname === '/api/tenants') {
    const reg = await loadRegistry();
    return { tenants: await buildTenantSummaries(), defaultTenantId: reg[0]?.id || DEFAULT_TENANT_ID } as T;
  }

  if (method === 'POST' && pathname === '/api/tenants') {
    requireAdminUser(authUser);
    const name = toStr(body.name);
    if (name.length < 2) throw new Error('Firm / organization name must be at least 2 characters.');
    const reg = await loadRegistry();
    const id = slugifyTenantId(name, new Set(reg.map((r) => r.id)));
    const gstin = toStr(body.gstin).toUpperCase();
    const stateCode = toStr(body.stateCode) || (/^\d{2}/.test(gstin) ? gstin.slice(0, 2) : '27');
    const prefixBase =
      name
        .replace(/[^A-Za-z]/g, '')
        .slice(0, 3)
        .toUpperCase() || 'FRM';
    const invoicePrefix = toStr(body.invoicePrefix) || `${prefixBase}/26-27/`;
    const customPassword = typeof body.adminPassword === 'string' ? body.adminPassword : '';
    if (customPassword && customPassword.length < 6) {
      throw new Error('Initial admin password must be at least 6 characters.');
    }
    const hasPw = customPassword.length >= 6;
    const pwHash = hasPw ? await hashPasswordLocal(customPassword) : '';

    const blank: DatabaseState = body.seedSampleData
      ? buildSeedDb()
      : {
          ...buildSeedDb(),
          contacts: [],
          items: [],
          counters: { ...buildSeedDb().counters, contacts: 1, items: 1 },
        };

    blank.companyProfile = {
      ...blank.companyProfile,
      companyName: name,
      gstin,
      pan: toStr(body.pan).toUpperCase() || (gstin.length >= 12 ? gstin.slice(2, 12) : ''),
      address: toStr(body.address),
      city: toStr(body.city),
      state: toStr(body.state, 'Maharashtra'),
      stateCode,
      pincode: toStr(body.pincode),
      phone: toStr(body.phone),
      email: toStr(body.email),
      bankName: toStr(body.bankName),
      accountNumber: toStr(body.accountNumber),
      ifscCode: toStr(body.ifscCode).toUpperCase(),
      branchName: toStr(body.branchName),
      upiId: toStr(body.upiId),
      invoicePrefix,
      logoDataUrl: validateSafeImage(body.logoDataUrl || ''),
      watermarkDataUrl: validateSafeImage(body.watermarkDataUrl || ''),
      watermarkOpacity: clampOpacity(body.watermarkOpacity, 0.1),
    };
    blank.users = [
      {
        id: 1,
        username:
          toStr(body.adminUsername, 'admin')
            .toLowerCase()
            .replace(/[^a-z0-9._-]/g, '') || 'admin',
        email: blank.companyProfile.email || 'admin@firm.local',
        fullName: toStr(body.adminFullName) || 'Firm Administrator',
        role: 'admin',
        passwordHash: pwHash,
        isActive: true,
        lastLoginAt: null,
        createdAt: new Date().toISOString(),
      },
    ];
    blank.authInitialized = hasPw;

    await saveTenantDb(id, blank);
    const entry: TenantRegistryEntry = {
      id,
      name,
      gstin,
      state: blank.companyProfile.state,
      stateCode,
      invoicePrefix,
      createdAt: new Date().toISOString(),
    };
    await saveRegistry([...reg, entry]);
    const summaries = await buildTenantSummaries();
    return summaries.find((s) => s.id === id) as T;
  }

  if (method === 'DELETE' && pathname.startsWith('/api/tenants/')) {
    requireAdminUser(authUser);
    const targetId = decodeURIComponent(pathname.replace('/api/tenants/', ''));
    if (targetId === tenantId) {
      throw new Error('You cannot delete the company you are currently signed into.');
    }
    const reg = await loadRegistry();
    if (reg.length <= 1) throw new Error('Cannot delete the last remaining firm.');
    const nextReg = reg.filter((r) => r.id !== targetId);
    await saveRegistry(nextReg);
    dbCache.delete(targetId);
    await kvDelete(`tenant_${targetId}`);
    return { deleted: true, nextDefaultTenantId: nextReg[0].id } as T;
  }

  // Bootstrap & Dashboard
  if (method === 'GET' && pathname === '/api/bootstrap') {
    recomputeBalances(db);
    return {
      activeTenantId: tenantId,
      currentUser: sanitizeUser(authUser),
      tenants: await buildTenantSummaries(),
      companyProfile: db.companyProfile,
      fiscalYears: db.fiscalYears,
      activeFiscalYear: getActiveFy(db),
      users: db.users.map(sanitizeUser),
      lastSyncedAt: db.lastSyncedAt,
    } as T;
  }

  if (method === 'GET' && pathname === '/api/dashboard') {
    recomputeBalances(db);
    const activeFy = getActiveFy(db);
    const fyId = parsedUrl.searchParams.get('fiscalYearId')
      ? toNum(parsedUrl.searchParams.get('fiscalYearId'), activeFy.id)
      : activeFy.id;
    const fySales = db.salesOrders.filter((s) => s.fiscalYearId === fyId);
    const fyPurchases = db.purchaseOrders.filter(
      (p) => p.fiscalYearId === fyId && p.status !== 'Cancelled',
    );
    const fyPayments = db.payments.filter((p) => p.fiscalYearId === fyId);
    const fyCustomerPos = db.customerPos.filter((c) => c.fiscalYearId === fyId);

    const months = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthIdx: Record<string, number> = { Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
    const monthlySeries = months.map((m) => ({
      month: m,
      sales: round2(
        fySales
          .filter((s) => new Date(s.invoiceDate).getMonth() === monthIdx[m])
          .reduce((a, s) => a + s.grandTotal, 0),
      ),
      purchases: round2(
        fyPurchases
          .filter((p) => new Date(p.orderDate).getMonth() === monthIdx[m])
          .reduce((a, p) => a + p.grandTotal, 0),
      ),
      collections: round2(
        fyPayments
          .filter((p) => p.direction === 'IN' && new Date(p.paymentDate).getMonth() === monthIdx[m])
          .reduce((a, p) => a + p.amount, 0),
      ),
    }));

    const lowStockItems = db.items.filter((i) => i.currentStock <= i.reorderLevel);
    const pendingCustomerPos = fyCustomerPos.filter(
      (c) => c.status === 'Open' || c.status === 'Partially Dispatched',
    );
    const summary: DashboardSummary = {
      totalRevenue: round2(fySales.reduce((a, s) => a + s.grandTotal, 0)),
      totalPurchases: round2(fyPurchases.reduce((a, p) => a + p.grandTotal, 0)),
      stockValue: round2(
        db.items.reduce((a, it) => a + Math.max(0, it.currentStock) * it.costPrice, 0),
      ),
      totalReceivables: round2(
        db.contacts
          .filter((c) => c.type === 'Customer' && c.runningBalance > 0)
          .reduce((a, c) => a + c.runningBalance, 0),
      ),
      totalPayables: round2(
        db.contacts
          .filter((c) => c.type === 'Supplier' && c.runningBalance > 0)
          .reduce((a, c) => a + c.runningBalance, 0),
      ),
      pendingOrdersCount:
        fySales.filter((s) => s.paymentStatus !== 'Paid').length +
        fyPurchases.filter((p) => p.status === 'Ordered' || p.status === 'Draft').length,
      openCustomerPosCount: pendingCustomerPos.length,
      lowStockItemsCount: lowStockItems.length,
      totalSkus: db.items.length,
      totalContacts: db.contacts.length,
      monthlySeries,
      recentSales: [...fySales].sort((a, b) => b.id - a.id).slice(0, 6),
      lowStockItems,
      pendingCustomerPos,
    };
    return summary as T;
  }

  // Company Profile
  if (method === 'PUT' && pathname === '/api/company-profile') {
    const p = db.companyProfile;
    const nextLogo =
      body.logoDataUrl !== undefined ? validateSafeImage(body.logoDataUrl) : p.logoDataUrl || '';
    const nextWatermark =
      body.watermarkDataUrl !== undefined
        ? validateSafeImage(body.watermarkDataUrl)
        : p.watermarkDataUrl || '';
    db.companyProfile = {
      ...p,
      companyName: toStr(body.companyName, p.companyName),
      gstin: toStr(body.gstin, p.gstin).toUpperCase(),
      pan: toStr(body.pan, p.pan).toUpperCase(),
      udyamReg: toStr(body.udyamReg, p.udyamReg),
      address: toStr(body.address, p.address),
      city: toStr(body.city, p.city),
      state: toStr(body.state, p.state),
      stateCode: toStr(body.stateCode, p.stateCode),
      pincode: toStr(body.pincode, p.pincode),
      phone: toStr(body.phone, p.phone),
      email: toStr(body.email, p.email),
      bankName: toStr(body.bankName, p.bankName),
      accountNumber: toStr(body.accountNumber, p.accountNumber),
      ifscCode: toStr(body.ifscCode, p.ifscCode).toUpperCase(),
      branchName: toStr(body.branchName, p.branchName),
      upiId: body.upiId !== undefined ? toStr(body.upiId) : p.upiId,
      qrMode:
        body.qrMode === 'upi_id' || body.qrMode === 'bank_ifsc' ? body.qrMode : p.qrMode || 'bank_ifsc',
      invoiceTerms: typeof body.invoiceTerms === 'string' ? body.invoiceTerms : p.invoiceTerms,
      invoicePrefix: toStr(body.invoicePrefix, p.invoicePrefix),
      logoDataUrl: nextLogo,
      watermarkDataUrl: nextWatermark,
      watermarkOpacity:
        body.watermarkOpacity !== undefined
          ? clampOpacity(body.watermarkOpacity, p.watermarkOpacity ?? 0.1)
          : p.watermarkOpacity ?? 0.1,
    };
    await saveTenantDb(tenantId, db);
    const reg = await loadRegistry();
    const entry = reg.find((r) => r.id === tenantId);
    if (entry) {
      entry.name = db.companyProfile.companyName;
      entry.gstin = db.companyProfile.gstin;
      entry.state = db.companyProfile.state;
      entry.stateCode = db.companyProfile.stateCode;
      entry.invoicePrefix = db.companyProfile.invoicePrefix;
      await saveRegistry(reg);
    }
    return db.companyProfile as T;
  }

  // Fiscal Years
  if (method === 'POST' && pathname === '/api/fiscal-years') {
    const label = toStr(body.label);
    const startDate = toStr(body.startDate);
    const endDate = toStr(body.endDate);
    if (!label || !startDate || !endDate) throw new Error('Label, start date, and end date are required.');
    const fy: FiscalYear = {
      id: nextId(db, 'fiscalYears'),
      label,
      startDate,
      endDate,
      isActive: false,
      isClosed: false,
      closedTotalRevenue: null,
      closedTotalPurchases: null,
      closedAt: null,
    };
    db.fiscalYears.push(fy);
    await saveTenantDb(tenantId, db);
    return fy as T;
  }
  const fyActMatch = /^\/api\/fiscal-years\/(\d+)\/activate$/.exec(pathname);
  if (method === 'POST' && fyActMatch) {
    const id = Number(fyActMatch[1]);
    db.fiscalYears.forEach((f) => {
      f.isActive = f.id === id;
    });
    await saveTenantDb(tenantId, db);
    return db.fiscalYears as T;
  }
  const fyCloseMatch = /^\/api\/fiscal-years\/(\d+)\/close$/.exec(pathname);
  if (method === 'POST' && fyCloseMatch) {
    const id = Number(fyCloseMatch[1]);
    const target = db.fiscalYears.find((f) => f.id === id);
    if (!target) throw new Error('Fiscal year not found.');
    target.isClosed = true;
    target.closedTotalRevenue = round2(
      db.salesOrders.filter((s) => s.fiscalYearId === id).reduce((a, s) => a + s.grandTotal, 0),
    );
    target.closedTotalPurchases = round2(
      db.purchaseOrders
        .filter((p) => p.fiscalYearId === id && p.status !== 'Cancelled')
        .reduce((a, p) => a + p.grandTotal, 0),
    );
    target.closedAt = new Date().toISOString();
    await saveTenantDb(tenantId, db);
    return target as T;
  }

  // Users
  if (method === 'POST' && pathname === '/api/users') {
    requireAdminUser(authUser);
    const username = toStr(body.username).toLowerCase();
    const email = toStr(body.email).toLowerCase();
    const fullName = toStr(body.fullName);
    const password = String(body.password || '');
    if (!username || !email || !fullName || password.length < 6) {
      throw new Error('Username, email, full name, and a password (min 6 chars) are required.');
    }
    if (db.users.some((u) => u.username.toLowerCase() === username || u.email.toLowerCase() === email)) {
      throw new Error('A user with that username or email already exists.');
    }
    const newUser: StoredUser = {
      id: nextId(db, 'users'),
      username,
      email,
      fullName,
      role: body.role === 'admin' ? 'admin' : 'user',
      passwordHash: await hashPasswordLocal(password),
      isActive: true,
      lastLoginAt: null,
      createdAt: new Date().toISOString(),
    };
    db.users.push(newUser);
    await saveTenantDb(tenantId, db);
    return sanitizeUser(newUser) as T;
  }

  const userPwMatch = /^\/api\/users\/(\d+)\/password$/.exec(pathname);
  if (method === 'POST' && userPwMatch) {
    const targetId = Number(userPwMatch[1]);
    if (authUser.id !== targetId && authUser.role !== 'admin') {
      throw new Error('Only an administrator can reset another user password.');
    }
    const password = String(body.password || '');
    if (password.length < 6) throw new Error('New password must be at least 6 characters.');
    const target = db.users.find((u) => u.id === targetId);
    if (!target) throw new Error('User not found.');
    target.passwordHash = await hashPasswordLocal(password);
    await saveTenantDb(tenantId, db);
    return { updated: true, user: sanitizeUser(target) } as T;
  }

  const userStatusMatch = /^\/api\/users\/(\d+)\/status$/.exec(pathname);
  if (method === 'PATCH' && userStatusMatch) {
    requireAdminUser(authUser);
    const targetId = Number(userStatusMatch[1]);
    if (authUser.id === targetId) throw new Error('Cannot disable your own active account.');
    const target = db.users.find((u) => u.id === targetId);
    if (!target) throw new Error('User not found.');
    target.isActive = Boolean(body.isActive);
    await saveTenantDb(tenantId, db);
    return sanitizeUser(target) as T;
  }

  // Items
  if (method === 'GET' && pathname === '/api/items') {
    return [...db.items].sort((a, b) => a.name.localeCompare(b.name)) as T;
  }
  if (method === 'POST' && pathname === '/api/items') {
    const sku = toStr(body.sku).toUpperCase();
    const name = toStr(body.name);
    if (!sku || !name) throw new Error('SKU and item name are required.');
    if (db.items.some((i) => i.sku.toUpperCase() === sku)) {
      throw new Error(`SKU "${sku}" already exists.`);
    }
    const item: Item = {
      id: nextId(db, 'items'),
      sku,
      barcode: toStr(body.barcode),
      name,
      category: toStr(body.category, 'General'),
      hsnCode: toStr(body.hsnCode, '8483'),
      unit: (toStr(body.unit, 'NOS') as UnitType) || 'NOS',
      costPrice: toNum(body.costPrice),
      sellingPrice: toNum(body.sellingPrice),
      gstRate: toNum(body.gstRate, 18),
      currentStock: toNum(body.currentStock),
      reorderLevel: toNum(body.reorderLevel, 10),
      createdAt: new Date().toISOString(),
    };
    db.items.push(item);
    await saveTenantDb(tenantId, db);
    return item as T;
  }
  const itemMatch = /^\/api\/items\/(\d+)$/.exec(pathname);
  if (method === 'PUT' && itemMatch) {
    const id = Number(itemMatch[1]);
    const item = db.items.find((i) => i.id === id);
    if (!item) throw new Error('Item not found.');
    Object.assign(item, {
      sku: body.sku !== undefined ? toStr(body.sku).toUpperCase() : item.sku,
      barcode: body.barcode !== undefined ? toStr(body.barcode) : item.barcode,
      name: body.name !== undefined ? toStr(body.name) : item.name,
      category: body.category !== undefined ? toStr(body.category) : item.category,
      hsnCode: body.hsnCode !== undefined ? toStr(body.hsnCode) : item.hsnCode,
      unit: body.unit !== undefined ? (toStr(body.unit) as UnitType) : item.unit,
      costPrice: body.costPrice !== undefined ? toNum(body.costPrice) : item.costPrice,
      sellingPrice: body.sellingPrice !== undefined ? toNum(body.sellingPrice) : item.sellingPrice,
      gstRate: body.gstRate !== undefined ? toNum(body.gstRate) : item.gstRate,
      currentStock: body.currentStock !== undefined ? toNum(body.currentStock) : item.currentStock,
      reorderLevel: body.reorderLevel !== undefined ? toNum(body.reorderLevel) : item.reorderLevel,
    });
    await saveTenantDb(tenantId, db);
    return item as T;
  }
  if (method === 'DELETE' && itemMatch) {
    const id = Number(itemMatch[1]);
    db.items = db.items.filter((i) => i.id !== id);
    await saveTenantDb(tenantId, db);
    return { deleted: true } as T;
  }
  if (method === 'POST' && pathname === '/api/items/bulk-import') {
    const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const sku = toStr(r.sku || r.SKU).toUpperCase();
      const name = toStr(r.name || r.Name || r.itemName);
      if (!sku || !name) continue;
      const existing = db.items.find((i) => i.sku.toUpperCase() === sku);
      if (existing) {
        existing.name = name;
        existing.costPrice = toNum(r.costPrice ?? r.cost_price, existing.costPrice);
        existing.sellingPrice = toNum(r.sellingPrice ?? r.selling_price, existing.sellingPrice);
        existing.currentStock = toNum(r.currentStock ?? r.stock, existing.currentStock);
        updated += 1;
      } else {
        db.items.push({
          id: nextId(db, 'items'),
          sku,
          barcode: toStr(r.barcode),
          name,
          category: toStr(r.category, 'General'),
          hsnCode: toStr(r.hsnCode || r.hsn, '8483'),
          unit: (toStr(r.unit, 'NOS') as UnitType) || 'NOS',
          costPrice: toNum(r.costPrice ?? r.cost_price),
          sellingPrice: toNum(r.sellingPrice ?? r.selling_price),
          gstRate: toNum(r.gstRate ?? r.gst, 18),
          currentStock: toNum(r.currentStock ?? r.stock),
          reorderLevel: toNum(r.reorderLevel, 10),
          createdAt: new Date().toISOString(),
        });
        created += 1;
      }
    }
    await saveTenantDb(tenantId, db);
    return { created, updated, total: created + updated } as T;
  }

  // Stock Adjustments
  if (method === 'GET' && pathname === '/api/stock-adjustments') {
    return [...db.stockAdjustments].sort((a, b) => b.id - a.id) as T;
  }
  if (method === 'POST' && pathname === '/api/stock-adjustments') {
    const item = db.items.find((i) => i.id === toNum(body.itemId));
    if (!item) throw new Error('Item not found.');
    const qty = Math.abs(toNum(body.quantity));
    if (qty <= 0) throw new Error('Quantity must be greater than zero.');
    const adjType = body.adjustmentType === 'OUT' ? 'OUT' : 'IN';
    const stockBefore = item.currentStock;
    const delta = adjType === 'IN' ? qty : -qty;
    item.currentStock = round2(stockBefore + delta);
    const adjustment: StockAdjustment = {
      id: nextId(db, 'stockAdjustments'),
      itemId: item.id,
      itemName: item.name,
      sku: item.sku,
      unit: item.unit,
      adjustmentType: adjType,
      reason: (toStr(body.reason, 'Audit Correction') as StockAdjustmentReason) || 'Audit Correction',
      quantityChange: delta,
      stockBefore,
      stockAfter: item.currentStock,
      referenceCode: toStr(body.referenceCode, `ADJ-${Date.now().toString().slice(-5)}`),
      notes: toStr(body.notes),
      createdBy: authUser.fullName,
      createdAt: new Date().toISOString(),
    };
    db.stockAdjustments.unshift(adjustment);
    await saveTenantDb(tenantId, db);
    return { adjustment, item } as T;
  }

  // Contacts
  if (method === 'GET' && pathname === '/api/contacts') {
    recomputeBalances(db);
    return [...db.contacts].sort((a, b) => a.name.localeCompare(b.name)) as T;
  }
  if (method === 'POST' && pathname === '/api/contacts') {
    const name = toStr(body.name);
    if (!name) throw new Error('Party name is required.');
    const gstin = toStr(body.gstin).toUpperCase();
    const contact: Contact = {
      id: nextId(db, 'contacts'),
      type: body.type === 'Supplier' ? 'Supplier' : 'Customer',
      name,
      contactPerson: toStr(body.contactPerson),
      gstin,
      pan: toStr(body.pan).toUpperCase() || (gstin.length >= 12 ? gstin.slice(2, 12) : ''),
      phone: toStr(body.phone),
      email: toStr(body.email),
      billingAddress: toStr(body.billingAddress),
      placeOfSupply: toStr(body.placeOfSupply, db.companyProfile.state || 'Maharashtra'),
      stateCode: toStr(body.stateCode, db.companyProfile.stateCode || '27'),
      openingBalance: toNum(body.openingBalance),
      runningBalance: toNum(body.openingBalance),
      createdAt: new Date().toISOString(),
    };
    db.contacts.push(contact);
    recomputeBalances(db);
    await saveTenantDb(tenantId, db);
    return contact as T;
  }
  const contactMatch = /^\/api\/contacts\/(\d+)$/.exec(pathname);
  if (method === 'PUT' && contactMatch) {
    const contact = db.contacts.find((c) => c.id === Number(contactMatch[1]));
    if (!contact) throw new Error('Contact not found.');
    Object.assign(contact, {
      type: body.type === 'Supplier' ? 'Supplier' : body.type === 'Customer' ? 'Customer' : contact.type,
      name: body.name !== undefined ? toStr(body.name) : contact.name,
      contactPerson:
        body.contactPerson !== undefined ? toStr(body.contactPerson) : contact.contactPerson,
      gstin: body.gstin !== undefined ? toStr(body.gstin).toUpperCase() : contact.gstin,
      pan: body.pan !== undefined ? toStr(body.pan).toUpperCase() : contact.pan,
      phone: body.phone !== undefined ? toStr(body.phone) : contact.phone,
      email: body.email !== undefined ? toStr(body.email) : contact.email,
      billingAddress:
        body.billingAddress !== undefined ? toStr(body.billingAddress) : contact.billingAddress,
      placeOfSupply:
        body.placeOfSupply !== undefined ? toStr(body.placeOfSupply) : contact.placeOfSupply,
      stateCode: body.stateCode !== undefined ? toStr(body.stateCode) : contact.stateCode,
      openingBalance:
        body.openingBalance !== undefined ? toNum(body.openingBalance) : contact.openingBalance,
    });
    recomputeBalances(db);
    await saveTenantDb(tenantId, db);
    return contact as T;
  }
  if (method === 'DELETE' && contactMatch) {
    const id = Number(contactMatch[1]);
    db.contacts = db.contacts.filter((c) => c.id !== id);
    await saveTenantDb(tenantId, db);
    return { deleted: true } as T;
  }
  if (method === 'POST' && pathname === '/api/contacts/bulk-import') {
    const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
    let created = 0;
    for (const r of rows) {
      const name = toStr(r.name || r.Name);
      if (!name) continue;
      db.contacts.push({
        id: nextId(db, 'contacts'),
        type: toStr(r.type) === 'Supplier' ? 'Supplier' : 'Customer',
        name,
        contactPerson: toStr(r.contactPerson),
        gstin: toStr(r.gstin || r.GSTIN).toUpperCase(),
        pan: toStr(r.pan || r.PAN).toUpperCase(),
        phone: toStr(r.phone),
        email: toStr(r.email),
        billingAddress: toStr(r.billingAddress || r.address),
        placeOfSupply: toStr(r.placeOfSupply || r.state, 'Maharashtra'),
        stateCode: toStr(r.stateCode, '27'),
        openingBalance: toNum(r.openingBalance),
        runningBalance: toNum(r.openingBalance),
        createdAt: new Date().toISOString(),
      });
      created += 1;
    }
    recomputeBalances(db);
    await saveTenantDb(tenantId, db);
    return { created } as T;
  }

  // Sales Orders (GST Tax Invoices)
  if (method === 'GET' && pathname === '/api/sales') {
    return [...db.salesOrders].sort((a, b) => b.id - a.id) as T;
  }
  if (method === 'POST' && pathname === '/api/sales') {
    const contact = db.contacts.find((c) => c.id === toNum(body.contactId));
    if (!contact) throw new Error('Select a valid customer.');
    const rawItems = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
    if (rawItems.length === 0) throw new Error('Add at least one invoice line item.');
    const stateCode = toStr(body.stateCode || body.placeOfSupplyCode, contact.stateCode || '27');
    const computed = computeGstInvoice(
      db.companyProfile.stateCode || '27',
      stateCode,
      rawItems.map((l) => ({
        itemId: l.itemId ? toNum(l.itemId) : null,
        sku: toStr(l.sku),
        itemName: toStr(l.itemName),
        hsnCode: toStr(l.hsnCode, '8483'),
        unit: toStr(l.unit, 'NOS'),
        quantity: toNum(l.quantity, 1),
        rate: toNum(l.rate),
        gstRate: toNum(l.gstRate, 18),
      })),
      toNum(body.freight),
    );
    const activeFy = getActiveFy(db);
    const saleId = nextId(db, 'salesOrders');
    const invoiceNumber =
      toStr(body.invoiceNumber) ||
      `${db.companyProfile.invoicePrefix || 'NB/26-27/'}${String(saleId).padStart(4, '0')}`;
    const paidAmount = Math.min(computed.grandTotal, Math.max(0, toNum(body.paidAmount)));
    const sale: SalesOrder = {
      id: saleId,
      invoiceNumber,
      fiscalYearId: activeFy.id,
      contactId: contact.id,
      customerName: contact.name,
      customerGstin: contact.gstin,
      invoiceType: contact.gstin ? 'B2B' : 'B2C',
      invoiceDate: toStr(body.invoiceDate) || new Date().toISOString().slice(0, 10),
      dueDate: toStr(body.dueDate) || new Date().toISOString().slice(0, 10),
      placeOfSupply: toStr(body.placeOfSupply, contact.placeOfSupply),
      stateCode,
      taxMode: computed.taxMode,
      poReference: toStr(body.poReference),
      vehicleNumber: toStr(body.vehicleNumber),
      ewayBillNumber: toStr(body.ewayBillNumber || body.ewayBillNo),
      subtotal: computed.subtotal,
      cgstTotal: computed.cgstTotal,
      sgstTotal: computed.sgstTotal,
      igstTotal: computed.igstTotal,
      freight: computed.freight,
      roundOff: computed.roundOff,
      grandTotal: computed.grandTotal,
      amountInWords: computed.amountInWords,
      paidAmount,
      paymentStatus:
        paidAmount >= computed.grandTotal - 0.01 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Unpaid',
      notes: toStr(body.notes),
      createdAt: new Date().toISOString(),
      items: computed.lines.map((l) => ({
        id: nextId(db, 'salesOrderItems'),
        salesOrderId: saleId,
        ...l,
      })),
    };
    // Deduct stock
    for (const l of sale.items) {
      if (l.itemId) {
        const it = db.items.find((x) => x.id === l.itemId);
        if (it) {
          const before = it.currentStock;
          it.currentStock = round2(before - l.quantity);
          db.stockAdjustments.unshift({
            id: nextId(db, 'stockAdjustments'),
            itemId: it.id,
            itemName: it.name,
            sku: it.sku,
            unit: it.unit,
            adjustmentType: 'OUT',
            reason: 'Sales Invoice',
            quantityChange: -l.quantity,
            stockBefore: before,
            stockAfter: it.currentStock,
            referenceCode: invoiceNumber,
            notes: `Billed to ${contact.name}`,
            createdBy: authUser.fullName,
            createdAt: new Date().toISOString(),
          });
        }
      }
    }
    db.salesOrders.push(sale);
    recomputeBalances(db);
    await saveTenantDb(tenantId, db);
    return sale as T;
  }

  // Purchases
  if (method === 'GET' && pathname === '/api/purchases') {
    return [...db.purchaseOrders].sort((a, b) => b.id - a.id) as T;
  }
  if (method === 'POST' && pathname === '/api/purchases') {
    const supplier = db.contacts.find((c) => c.id === toNum(body.contactId));
    if (!supplier) throw new Error('Select a valid supplier.');
    const rawItems = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
    if (rawItems.length === 0) throw new Error('Add at least one purchase item.');
    const computed = computeGstInvoice(
      db.companyProfile.stateCode || '27',
      supplier.stateCode || '27',
      rawItems.map((l) => ({
        itemId: l.itemId ? toNum(l.itemId) : null,
        sku: toStr(l.sku),
        itemName: toStr(l.itemName),
        hsnCode: toStr(l.hsnCode, '8483'),
        unit: toStr(l.unit, 'NOS'),
        quantity: toNum(l.quantity, 1),
        rate: toNum(l.rate),
        gstRate: toNum(l.gstRate, 18),
      })),
      toNum(body.freight),
    );
    const activeFy = getActiveFy(db);
    const poId = nextId(db, 'purchaseOrders');
    const poNumber = toStr(body.poNumber) || `PO/26-27/${String(poId).padStart(4, '0')}`;
    const status = body.receiveImmediately ? 'Received' : 'Ordered';
    const po: PurchaseOrder = {
      id: poId,
      poNumber,
      fiscalYearId: activeFy.id,
      contactId: supplier.id,
      supplierName: supplier.name,
      supplierGstin: supplier.gstin,
      placeOfSupply: supplier.placeOfSupply,
      orderDate: toStr(body.orderDate) || new Date().toISOString().slice(0, 10),
      expectedDate: toStr(body.expectedDate) || new Date().toISOString().slice(0, 10),
      status,
      subtotal: computed.subtotal,
      cgstTotal: computed.cgstTotal,
      sgstTotal: computed.sgstTotal,
      igstTotal: computed.igstTotal,
      freight: computed.freight,
      grandTotal: computed.grandTotal,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      notes: toStr(body.notes),
      createdAt: new Date().toISOString(),
      items: computed.lines.map((l) => ({
        id: nextId(db, 'purchaseOrderItems'),
        purchaseOrderId: poId,
        itemId: l.itemId,
        sku: l.sku,
        itemName: l.itemName,
        hsnCode: l.hsnCode,
        unit: l.unit,
        quantity: l.quantity,
        rate: l.rate,
        gstRate: l.gstRate,
        taxAmount: round2(l.cgstAmount + l.sgstAmount + l.igstAmount),
        lineTotal: l.lineTotal,
      })),
    };
    if (status === 'Received') {
      for (const l of po.items) {
        if (l.itemId) {
          const it = db.items.find((x) => x.id === l.itemId);
          if (it) {
            const before = it.currentStock;
            it.currentStock = round2(before + l.quantity);
            db.stockAdjustments.unshift({
              id: nextId(db, 'stockAdjustments'),
              itemId: it.id,
              itemName: it.name,
              sku: it.sku,
              unit: it.unit,
              adjustmentType: 'IN',
              reason: 'Purchase Receipt',
              quantityChange: l.quantity,
              stockBefore: before,
              stockAfter: it.currentStock,
              referenceCode: poNumber,
              notes: `Received from ${supplier.name}`,
              createdBy: authUser.fullName,
              createdAt: new Date().toISOString(),
            });
          }
        }
      }
    }
    db.purchaseOrders.push(po);
    recomputeBalances(db);
    await saveTenantDb(tenantId, db);
    return po as T;
  }
  const recvMatch = /^\/api\/purchases\/(\d+)\/receive$/.exec(pathname);
  if (method === 'POST' && recvMatch) {
    const po = db.purchaseOrders.find((p) => p.id === Number(recvMatch[1]));
    if (!po) throw new Error('Purchase order not found.');
    if (po.status !== 'Received') {
      po.status = 'Received';
      for (const l of po.items) {
        if (l.itemId) {
          const it = db.items.find((x) => x.id === l.itemId);
          if (it) {
            const before = it.currentStock;
            it.currentStock = round2(before + l.quantity);
            db.stockAdjustments.unshift({
              id: nextId(db, 'stockAdjustments'),
              itemId: it.id,
              itemName: it.name,
              sku: it.sku,
              unit: it.unit,
              adjustmentType: 'IN',
              reason: 'Purchase Receipt',
              quantityChange: l.quantity,
              stockBefore: before,
              stockAfter: it.currentStock,
              referenceCode: po.poNumber,
              notes: `GRN received from ${po.supplierName}`,
              createdBy: authUser.fullName,
              createdAt: new Date().toISOString(),
            });
          }
        }
      }
      recomputeBalances(db);
      await saveTenantDb(tenantId, db);
    }
    return po as T;
  }

  // Customer POs
  if (method === 'GET' && pathname === '/api/customer-pos') {
    return [...db.customerPos].sort((a, b) => b.id - a.id) as T;
  }
  if (method === 'POST' && pathname === '/api/customer-pos') {
    const customer = db.contacts.find((c) => c.id === toNum(body.contactId));
    if (!customer) throw new Error('Select a valid customer.');
    const rawItems = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
    const activeFy = getActiveFy(db);
    const cpoId = nextId(db, 'customerPos');
    const items = rawItems.map((l) => {
      const qty = toNum(l.orderedQty ?? l.qtyOrdered, 1);
      const rate = toNum(l.rate);
      const gstRate = toNum(l.gstRate, 18);
      return {
        id: nextId(db, 'customerPoItems'),
        customerPoId: cpoId,
        itemId: l.itemId ? toNum(l.itemId) : null,
        sku: toStr(l.sku),
        itemName: toStr(l.itemName),
        hsnCode: toStr(l.hsnCode, '8483'),
        unit: toStr(l.unit, 'NOS'),
        orderedQty: qty,
        dispatchedQty: 0,
        rate,
        gstRate,
      };
    });
    const totalValue = round2(
      items.reduce((a, i) => a + i.orderedQty * i.rate * (1 + i.gstRate / 100), 0),
    );
    const cpo: CustomerPo = {
      id: cpoId,
      customerPoNumber:
        toStr(body.customerPoNumber || body.poNumber) || `CPO-${String(cpoId).padStart(4, '0')}`,
      fiscalYearId: activeFy.id,
      contactId: customer.id,
      customerName: customer.name,
      poDate: toStr(body.poDate) || new Date().toISOString().slice(0, 10),
      deliveryDate: toStr(body.deliveryDate) || new Date().toISOString().slice(0, 10),
      status: 'Open',
      totalValue,
      source: 'Manual',
      notes: toStr(body.notes),
      createdAt: new Date().toISOString(),
      items,
      dispatches: [],
    };
    db.customerPos.push(cpo);
    await saveTenantDb(tenantId, db);
    return cpo as T;
  }
  const dispatchMatch = /^\/api\/customer-pos\/(\d+)\/dispatch$/.exec(pathname);
  if (method === 'POST' && dispatchMatch) {
    const cpo = db.customerPos.find((c) => c.id === Number(dispatchMatch[1]));
    if (!cpo) throw new Error('Customer PO not found.');
    const lines = Array.isArray(body.items)
      ? (body.items as { customerPoItemId: number; qtyDispatched: number }[])
      : [];
    const dispatchLines: {
      customerPoItemId: number;
      itemId: number | null;
      itemName: string;
      sku: string;
      qtyDispatched: number;
    }[] = [];
    for (const d of lines) {
      const line = cpo.items.find((i) => i.id === d.customerPoItemId);
      if (!line || d.qtyDispatched <= 0) continue;
      line.dispatchedQty = round2(line.dispatchedQty + d.qtyDispatched);
      dispatchLines.push({
        customerPoItemId: line.id,
        itemId: line.itemId,
        itemName: line.itemName,
        sku: line.sku,
        qtyDispatched: d.qtyDispatched,
      });
    }
    const allDone = cpo.items.every((i) => i.dispatchedQty >= i.orderedQty - 0.001);
    cpo.status = allDone ? 'Completed' : 'Partially Dispatched';
    const dispatch: CustomerPoDispatch = {
      id: nextId(db, 'customerPoDispatches'),
      customerPoId: cpo.id,
      dispatchNumber: `DC-${String(cpo.dispatches.length + 1).padStart(3, '0')}`,
      dispatchDate: toStr(body.dispatchDate) || new Date().toISOString().slice(0, 10),
      vehicleNumber: toStr(body.vehicleNumber),
      salesOrderId: null,
      invoiceNumber: null,
      notes: toStr(body.notes),
      items: dispatchLines,
    };
    cpo.dispatches.push(dispatch);
    await saveTenantDb(tenantId, db);
    return { customerPo: cpo, dispatch, generatedSalesOrder: null } as T;
  }

  // Payments
  if (method === 'GET' && pathname === '/api/payments') {
    return [...db.payments].sort((a, b) => b.id - a.id) as T;
  }
  if (method === 'POST' && pathname === '/api/payments') {
    const contact = db.contacts.find((c) => c.id === toNum(body.contactId));
    if (!contact) throw new Error('Select a valid party.');
    const amount = round2(toNum(body.amount));
    if (amount <= 0) throw new Error('Payment amount must be greater than zero.');
    const direction = body.direction === 'OUT' ? 'OUT' : 'IN';
    const orderType = (toStr(body.orderType, 'OnAccount') as Payment['orderType']) || 'OnAccount';
    const orderId = body.orderId ? toNum(body.orderId) : null;
    let orderNumber = '';
    if (orderType === 'Sales' && orderId) {
      const so = db.salesOrders.find((s) => s.id === orderId);
      if (so) {
        so.paidAmount = round2(Math.min(so.grandTotal, so.paidAmount + amount));
        so.paymentStatus =
          so.paidAmount >= so.grandTotal - 0.01 ? 'Paid' : so.paidAmount > 0 ? 'Partial' : 'Unpaid';
        orderNumber = so.invoiceNumber;
      }
    } else if (orderType === 'Purchase' && orderId) {
      const po = db.purchaseOrders.find((p) => p.id === orderId);
      if (po) {
        po.paidAmount = round2(Math.min(po.grandTotal, po.paidAmount + amount));
        po.paymentStatus =
          po.paidAmount >= po.grandTotal - 0.01 ? 'Paid' : po.paidAmount > 0 ? 'Partial' : 'Unpaid';
        orderNumber = po.poNumber;
      }
    }
    const payId = nextId(db, 'payments');
    const payment: Payment = {
      id: payId,
      receiptNumber: `${direction === 'IN' ? 'RCT' : 'PAY'}/26-27/${String(payId).padStart(3, '0')}`,
      fiscalYearId: getActiveFy(db).id,
      direction,
      contactId: contact.id,
      contactName: contact.name,
      orderType,
      orderId,
      orderNumber,
      paymentDate: toStr(body.paymentDate) || new Date().toISOString().slice(0, 10),
      amount,
      mode: (toStr(body.mode, 'NEFT/RTGS') as Payment['mode']) || 'NEFT/RTGS',
      referenceNo: toStr(body.referenceNo),
      notes: toStr(body.notes),
      createdAt: new Date().toISOString(),
    };
    db.payments.push(payment);
    recomputeBalances(db);
    await saveTenantDb(tenantId, db);
    return payment as T;
  }

  // Email POs & Cloud-Only Features (Graceful offline notice)
  if (method === 'GET' && pathname === '/api/email-pos') {
    return [...db.processedEmailPos] as T;
  }
  if (pathname === '/api/gst/search-taxpayer' || pathname === '/api/ai/parse-po') {
    throw new Error(
      'AI GST Lookup & AI PO Parser require connecting to your N3RAH BOOK Cloud/Office Server on the Login screen.',
    );
  }
  if (pathname === '/api/postgres/config' && method === 'GET') {
    return {
      host: '',
      port: 5432,
      database: '',
      user: '',
      schema: 'public',
      ssl: false,
      autoSync: false,
      hasPassword: false,
      configured: false,
      source: 'none',
      lastAutoSyncAt: null,
      lastAutoSyncError: null,
    } as T;
  }
  if (pathname.startsWith('/api/postgres/') && method !== 'GET') {
    throw new Error(
      'Live network PostgreSQL sync requires connecting to your N3RAH BOOK Desktop/Cloud Server (via Change Mode on the Login screen). Offline, use Backup Now / Download Both to save both Local JSON and PostgreSQL .sql backups to Downloads/N3RAH BOOK/.',
    );
  }

  // On-device Local Backup Snapshot History (IndexedDB)
  type LocalStoredBackup = {
    meta: import('../types').LocalBackupSnapshotMeta;
    snapshot: Omit<DatabaseState, 'users'> & { users: UserRecord[] };
  };
  const backupsKey = `backups_${tenantId}`;

  async function loadLocalBackups(): Promise<LocalStoredBackup[]> {
    const raw = await kvGet<LocalStoredBackup[]>(backupsKey);
    return Array.isArray(raw) ? raw : [];
  }

  async function createOnDeviceBackup(label: string): Promise<import('../types').LocalBackupSnapshotMeta> {
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const id = `bkp_${stamp}_${Math.random().toString(16).slice(2, 6)}`;
    const filename = `n3rah_book_${tenantId}_${stamp}.json`;
    const sanitized = { ...db, users: db.users.map(sanitizeUser) };
    const sizeBytes = new Blob([JSON.stringify(sanitized)]).size;
    const meta: import('../types').LocalBackupSnapshotMeta = {
      id,
      filename,
      label: String(label || 'Local Backup').slice(0, 60),
      createdAt: now.toISOString(),
      sizeBytes,
      itemsCount: db.items.length,
      contactsCount: db.contacts.length,
      salesCount: db.salesOrders.length,
    };
    const existing = await loadLocalBackups();
    const updated = [{ meta, snapshot: sanitized }, ...existing].slice(0, 15);
    await kvSet(backupsKey, updated);
    return meta;
  }

  if (method === 'GET' && pathname === '/api/backup/local-list') {
    const list = await loadLocalBackups();
    return list.map((b) => b.meta) as T;
  }

  if (method === 'POST' && pathname === '/api/backup/dual') {
    requireAdminUser(authUser);
    const label = toStr(body.label, 'On-Device Dual Backup');
    const localBackup = await createOnDeviceBackup(label);
    return {
      localBackup,
      postgresSynced: false,
      postgresMessage:
        'Saved local snapshot on device. Downloading both Local JSON and PostgreSQL (.sql) backup files to Downloads/N3RAH BOOK/.',
      lastSyncedAt: db.lastSyncedAt,
    } as T;
  }

  const localRestoreMatch = /^\/api\/backup\/local\/([^/]+)\/restore$/.exec(pathname);
  if (method === 'POST' && localRestoreMatch) {
    requireAdminUser(authUser);
    const targetId = decodeURIComponent(localRestoreMatch[1]);
    const list = await loadLocalBackups();
    const hit = list.find((b) => b.meta.id === targetId);
    if (!hit) throw new Error('Local backup snapshot not found.');
    await createOnDeviceBackup('Auto Pre-Restore Safety');
    const merged: DatabaseState = {
      ...db,
      ...hit.snapshot,
      users: db.users,
      authInitialized: db.authInitialized,
      counters: { ...db.counters, ...(hit.snapshot.counters || {}) },
    };
    await saveTenantDb(tenantId, merged);
    return {
      restored: true,
      itemsCount: merged.items.length,
      contactsCount: merged.contacts.length,
      salesCount: merged.salesOrders.length,
    } as T;
  }

  const localDeleteMatch = /^\/api\/backup\/local\/([^/]+)$/.exec(pathname);
  if (method === 'DELETE' && localDeleteMatch) {
    requireAdminUser(authUser);
    const targetId = decodeURIComponent(localDeleteMatch[1]);
    const list = await loadLocalBackups();
    const next = list.filter((b) => b.meta.id !== targetId);
    await kvSet(backupsKey, next);
    return { deleted: next.length !== list.length } as T;
  }

  // Backup Restore & Reset
  if (method === 'POST' && pathname === '/api/backup/restore') {
    requireAdminUser(authUser);
    const snap = body as Partial<DatabaseState>;
    if (!snap || !snap.companyProfile || !Array.isArray(snap.items) || !Array.isArray(snap.contacts)) {
      throw new Error('Invalid backup JSON snapshot.');
    }
    const merged: DatabaseState = {
      ...db,
      ...snap,
      users: db.users,
      authInitialized: db.authInitialized,
      counters: { ...db.counters, ...(snap.counters || {}) },
    };
    await saveTenantDb(tenantId, merged);
    return {
      restored: true,
      itemsCount: merged.items.length,
      contactsCount: merged.contacts.length,
      salesCount: merged.salesOrders.length,
    } as T;
  }
  if (method === 'POST' && pathname === '/api/backup/reset') {
    requireAdminUser(authUser);
    const fresh = buildSeedDb();
    fresh.users = db.users;
    fresh.authInitialized = db.authInitialized;
    await saveTenantDb(tenantId, fresh);
    return { reset: true, itemsCount: fresh.items.length } as T;
  }

  throw new Error(`Unsupported offline action: ${method} ${pathname}`);
}

export async function generateLocalDownloadPayload(
  type: 'pg_sync_sql' | 'pg_schema_sql' | 'backup_json' | `local_snapshot:${string}`,
  token: string,
): Promise<{ filename: string; mimeType: string; content: string }> {
  const { session, db } = await requireSession(token);
  const tenantId = session.tenantId;
  if (type.startsWith('local_snapshot:')) {
    const targetId = type.slice('local_snapshot:'.length);
    const list =
      (await kvGet<
        { meta: import('../types').LocalBackupSnapshotMeta; snapshot: Record<string, unknown> }[]
      >(`backups_${tenantId}`)) || [];
    const hit = list.find((b) => b.meta.id === targetId);
    if (!hit) throw new Error('Local backup snapshot not found.');
    return {
      filename: hit.meta.filename,
      mimeType: 'application/json',
      content: JSON.stringify(hit.snapshot, null, 2),
    };
  }
  if (type === 'pg_schema_sql') {
    return {
      filename: 'n3rah_book_schema.sql',
      mimeType: 'text/sql',
      content: generatePostgresSchemaDDL(),
    };
  }
  if (type === 'pg_sync_sql') {
    db.lastSyncedAt = new Date().toISOString();
    await saveTenantDb(tenantId, db);
    return {
      filename: `n3rah_book_${tenantId}_pg_sync_${new Date().toISOString().slice(0, 10)}.sql`,
      mimeType: 'text/sql',
      content: generatePostgresSyncSql(db),
    };
  }
  const safeExport = { ...db, users: db.users.map(sanitizeUser) };
  return {
    filename: `n3rah_book_${tenantId}_backup_${new Date().toISOString().slice(0, 10)}.json`,
    mimeType: 'application/json',
    content: JSON.stringify(safeExport, null, 2),
  };
}
