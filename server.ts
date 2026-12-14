import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import type {
  CompanyProfile,
  Contact,
  CustomerPo,
  CustomerPoDispatch,
  DashboardSummary,
  Item,
  Payment,
  ProcessedEmailPo,
  PurchaseOrder,
  SalesOrder,
  StockAdjustment,
  UserRecord,
} from './src/types.ts';
import { parsePurchaseOrderWithGemini } from './src/server/aiParser.ts';
import {
  checkLoginThrottle,
  clearFailedLogin,
  extractBearerToken,
  isEnvAdminPasscodeConfigured,
  issueSessionToken,
  recordFailedLogin,
  revokeSessionToken,
  verifyEnvAdminPasscode,
  verifySessionToken,
} from './src/server/auth.ts';
import { computeGstInvoice, round2 } from './src/server/gst.ts';
import { searchGstTaxpayer } from './src/server/gstLookup.ts';
import { generatePostgresSchemaDDL, generatePostgresSyncSql } from './src/server/pgExport.ts';
import {
  clearPostgresConfig,
  getPostgresPublicConfig,
  pullFromPostgres,
  pushToPostgres,
  scheduleAutoPostgresSync,
  testPostgresConnection,
  updatePostgresConfig,
} from './src/server/pgLiveSync.ts';
import {
  clampWatermarkOpacity,
  createLocalBackupSnapshot,
  createTenant,
  deleteLocalBackupSnapshot,
  deleteTenant,
  getActiveFiscalYear,
  getDefaultTenantId,
  hashPassword,
  listAuthCompanies,
  listLocalBackupSnapshots,
  listTenants,
  loadDb,
  nextId,
  readLocalBackupSnapshot,
  recomputeContactBalances,
  registerPostSaveHook,
  resetDbToSeed,
  restoreDbFromSnapshot,
  restoreLocalBackupSnapshot,
  sanitizeUser,
  saveDb,
  syncTenantMetadataFromProfile,
  tenantExists,
  validateSafeImageDataUrl,
  verifyPassword,
} from './src/server/store.ts';

// Automatically mirror local firm saves to PostgreSQL whenever Auto-Sync is enabled for that firm
registerPostSaveHook((tenantId, state) => {
  scheduleAutoPostgresSync(tenantId, state);
});

if (process.env.N3RAH_ENV_FILE && fs.existsSync(process.env.N3RAH_ENV_FILE)) {
  dotenv.config({ path: process.env.N3RAH_ENV_FILE });
}
dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

app.use(express.json({ limit: '12mb' }));

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

interface TenantRequest extends Request {
  tenantId?: string;
  authUser?: UserRecord;
}

function getTenantId(req: Request): string {
  return (req as TenantRequest).tenantId || getDefaultTenantId();
}

function getAuthUser(req: Request): UserRecord | undefined {
  return (req as TenantRequest).authUser;
}

function requireAdmin(req: Request, res: Response): boolean {
  const user = getAuthUser(req);
  if (!user || user.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges are required for this action.' });
    return false;
  }
  return true;
}

// =============================================================================
// PUBLIC HEALTH & AUTHENTICATION ENDPOINTS (LOGIN / FIRST-RUN SETUP / LOGOUT)
// =============================================================================
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.get('/api/auth/companies', (_req: Request, res: Response) => {
  res.json({
    companies: listAuthCompanies(isEnvAdminPasscodeConfigured()),
    defaultTenantId: getDefaultTenantId(),
  });
});

app.post('/api/auth/setup', (req: Request, res: Response) => {
  if (isEnvAdminPasscodeConfigured()) {
    return res.status(403).json({
      error: 'Server admin passcode is configured via environment settings. Please sign in directly.',
    });
  }
  const requestedTenantId = toStr(req.body?.tenantId) || getDefaultTenantId();
  if (!tenantExists(requestedTenantId)) {
    return res.status(404).json({ error: 'Selected firm workspace does not exist.' });
  }
  const db = loadDb(requestedTenantId);
  if (db.authInitialized === true) {
    return res.status(403).json({
      error: 'Administrator credentials have already been set for this firm. Please sign in.',
    });
  }

  const rawUsername = toStr(req.body?.username, 'admin').toLowerCase();
  const username = rawUsername.replace(/[^a-z0-9._-]/g, '');
  const fullName = toStr(req.body?.fullName) || db.users[0]?.fullName || 'Firm Administrator';
  const email = toStr(req.body?.email).toLowerCase() || db.users[0]?.email || db.companyProfile.email || 'admin@firm.local';
  const password = String(req.body?.password || '');

  if (username.length < 2 || username.length > 32) {
    return res.status(400).json({ error: 'Username must be 2 to 32 characters (letters, numbers, ., _, -).' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }

  const existingAdmin = db.users.find((u) => u.role === 'admin') || db.users[0];
  let claimedUser;
  if (existingAdmin) {
    existingAdmin.username = username;
    existingAdmin.fullName = fullName;
    existingAdmin.email = email;
    existingAdmin.role = 'admin';
    existingAdmin.passwordHash = hashPassword(password);
    existingAdmin.isActive = true;
    existingAdmin.lastLoginAt = new Date().toISOString();
    claimedUser = existingAdmin;
  } else {
    claimedUser = {
      id: nextId(db, 'users'),
      username,
      email,
      fullName,
      role: 'admin' as const,
      passwordHash: hashPassword(password),
      isActive: true,
      lastLoginAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    db.users.push(claimedUser);
  }

  db.authInitialized = true;
  saveDb(db, requestedTenantId);

  const safeUser = sanitizeUser(claimedUser);
  const { token, expiresAt } = issueSessionToken(safeUser, requestedTenantId);
  res.status(201).json({
    token,
    expiresAt,
    tenantId: requestedTenantId,
    user: safeUser,
  });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const clientKey = `${req.ip || 'local'}:${toStr(req.body?.tenantId) || 'default'}`;
  const throttle = checkLoginThrottle(clientKey);
  if (!throttle.allowed) {
    return res.status(429).json({
      error: `Too many failed sign-in attempts. Please wait ${throttle.retryAfterSec} seconds and try again.`,
    });
  }

  const requestedTenantId = toStr(req.body?.tenantId) || getDefaultTenantId();
  if (!tenantExists(requestedTenantId)) {
    return res.status(404).json({ error: 'Selected firm workspace does not exist.' });
  }

  const username = toStr(req.body?.username).toLowerCase();
  const password = String(req.body?.password || '');
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const db = loadDb(requestedTenantId);
  const envPasscodeActive = isEnvAdminPasscodeConfigured();

  // If server-level N3RAH_ADMIN_PASSCODE is configured, allow verified admin sign-in with it
  if (envPasscodeActive && verifyEnvAdminPasscode(password)) {
    const adminUser =
      db.users.find(
        (u) =>
          u.isActive &&
          u.role === 'admin' &&
          (u.username.toLowerCase() === username || u.email.toLowerCase() === username),
      ) ||
      (username === 'admin' ? db.users.find((u) => u.isActive && u.role === 'admin') : undefined);

    if (adminUser) {
      clearFailedLogin(clientKey);
      adminUser.lastLoginAt = new Date().toISOString();
      saveDb(db, requestedTenantId);
      const safeUser = sanitizeUser(adminUser);
      const { token, expiresAt } = issueSessionToken(safeUser, requestedTenantId);
      return res.json({ token, expiresAt, tenantId: requestedTenantId, user: safeUser });
    }
  }

  if (!envPasscodeActive && db.authInitialized !== true) {
    return res.status(409).json({
      error: 'Administrator password has not been set for this firm yet. Complete first-run setup.',
      needsSetup: true,
    });
  }

  const matchedUser = db.users.find(
    (u) => u.username.toLowerCase() === username || u.email.toLowerCase() === username,
  );

  if (!matchedUser || !matchedUser.passwordHash || !verifyPassword(password, matchedUser.passwordHash)) {
    recordFailedLogin(clientKey);
    return res.status(401).json({ error: 'Invalid company, username, or password.' });
  }

  if (!matchedUser.isActive) {
    return res.status(403).json({ error: 'This user account has been disabled by the firm administrator.' });
  }

  clearFailedLogin(clientKey);
  matchedUser.lastLoginAt = new Date().toISOString();
  saveDb(db, requestedTenantId);

  const safeUser = sanitizeUser(matchedUser);
  const { token, expiresAt } = issueSessionToken(safeUser, requestedTenantId);
  res.json({
    token,
    expiresAt,
    tenantId: requestedTenantId,
    user: safeUser,
  });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const token = extractBearerToken(req.header('authorization'));
  if (token) {
    revokeSessionToken(token);
  }
  res.json({ loggedOut: true });
});

// =============================================================================
// AUTHORITATIVE SESSION AUTH & TENANT BINDING MIDDLEWARE FOR ALL PROTECTED APIs
// =============================================================================
app.use('/api', (req: Request, res: Response, next) => {
  const token = extractBearerToken(req.header('authorization'));
  if (!token) {
    return res.status(401).json({ error: 'Sign in required. Please log into your company workspace.' });
  }

  const session = verifySessionToken(token);
  if (!session) {
    return res.status(401).json({ error: 'Session expired or signed out. Please sign in again.' });
  }

  if (!tenantExists(session.tenantId)) {
    return res.status(401).json({ error: 'Signed-in firm workspace is no longer available.' });
  }

  const db = loadDb(session.tenantId);
  const activeUser = db.users.find((u) => u.id === session.sub && u.isActive);
  if (!activeUser) {
    return res.status(401).json({ error: 'User account is inactive or no longer exists.' });
  }

  // Tenant scope is bound strictly to the verified session token (never overridden by client headers).
  (req as TenantRequest).tenantId = session.tenantId;
  (req as TenantRequest).authUser = sanitizeUser(activeUser);
  return next();
});

app.get('/api/auth/me', (req: Request, res: Response) => {
  res.json({
    tenantId: getTenantId(req),
    user: getAuthUser(req),
  });
});

// =============================================================================
// MULTI-TENANT FIRM MANAGEMENT
// =============================================================================
app.get('/api/tenants', (_req: Request, res: Response) => {
  res.json({
    tenants: listTenants(),
    defaultTenantId: getDefaultTenantId(),
  });
});

app.post('/api/tenants', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const created = createTenant({
      name: toStr(req.body?.name),
      gstin: toStr(req.body?.gstin),
      pan: toStr(req.body?.pan),
      udyamReg: toStr(req.body?.udyamReg),
      address: toStr(req.body?.address),
      city: toStr(req.body?.city),
      state: toStr(req.body?.state, 'Maharashtra'),
      stateCode: toStr(req.body?.stateCode),
      pincode: toStr(req.body?.pincode),
      phone: toStr(req.body?.phone),
      email: toStr(req.body?.email),
      bankName: toStr(req.body?.bankName),
      accountNumber: toStr(req.body?.accountNumber),
      ifscCode: toStr(req.body?.ifscCode),
      branchName: toStr(req.body?.branchName),
      upiId: toStr(req.body?.upiId),
      invoicePrefix: toStr(req.body?.invoicePrefix),
      logoDataUrl: typeof req.body?.logoDataUrl === 'string' ? req.body.logoDataUrl : '',
      watermarkDataUrl:
        typeof req.body?.watermarkDataUrl === 'string' ? req.body.watermarkDataUrl : '',
      watermarkOpacity: req.body?.watermarkOpacity,
      seedSampleData: Boolean(req.body?.seedSampleData),
      adminUsername: toStr(req.body?.adminUsername),
      adminFullName: toStr(req.body?.adminFullName),
      adminPassword: typeof req.body?.adminPassword === 'string' ? req.body.adminPassword : '',
    });
    res.status(201).json(created);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to create firm workspace.',
    });
  }
});

app.delete('/api/tenants/:id', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const targetId = String(req.params.id || '');
  if (targetId === getTenantId(req)) {
    return res.status(400).json({
      error: 'You cannot delete the company you are currently signed into. Logout and sign into another firm first.',
    });
  }
  try {
    const result = deleteTenant(targetId);
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to delete firm workspace.',
    });
  }
});

// =============================================================================
// DASHBOARD & BOOTSTRAP
// =============================================================================
app.get('/api/bootstrap', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  const db = loadDb(tenantId);
  recomputeContactBalances(db);
  res.json({
    activeTenantId: tenantId,
    currentUser: getAuthUser(req),
    tenants: listTenants(),
    companyProfile: db.companyProfile,
    fiscalYears: db.fiscalYears,
    activeFiscalYear: getActiveFiscalYear(db),
    users: db.users.map(sanitizeUser),
    lastSyncedAt: db.lastSyncedAt,
  });
});

app.get('/api/dashboard', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  const db = loadDb(tenantId);
  recomputeContactBalances(db);
  const activeFy = getActiveFiscalYear(db);
  const fyId = req.query.fiscalYearId ? toNum(req.query.fiscalYearId, activeFy.id) : activeFy.id;

  const fySales = db.salesOrders.filter((s) => s.fiscalYearId === fyId);
  const fyPurchases = db.purchaseOrders.filter(
    (p) => p.fiscalYearId === fyId && p.status !== 'Cancelled',
  );
  const fyPayments = db.payments.filter((p) => p.fiscalYearId === fyId);
  const fyCustomerPos = db.customerPos.filter((c) => c.fiscalYearId === fyId);

  const totalRevenue = round2(fySales.reduce((acc, s) => acc + s.grandTotal, 0));
  const totalPurchases = round2(fyPurchases.reduce((acc, p) => acc + p.grandTotal, 0));
  const stockValue = round2(
    db.items.reduce((acc, item) => acc + Math.max(0, item.currentStock) * item.costPrice, 0),
  );
  const totalReceivables = round2(
    db.contacts
      .filter((c) => c.type === 'Customer' && c.runningBalance > 0)
      .reduce((acc, c) => acc + c.runningBalance, 0),
  );
  const totalPayables = round2(
    db.contacts
      .filter((c) => c.type === 'Supplier' && c.runningBalance > 0)
      .reduce((acc, c) => acc + c.runningBalance, 0),
  );

  const lowStockItems = db.items.filter((i) => i.currentStock <= i.reorderLevel);
  const pendingCustomerPos = fyCustomerPos.filter(
    (c) => c.status === 'Open' || c.status === 'Partially Dispatched',
  );
  const pendingOrdersCount =
    fySales.filter((s) => s.paymentStatus !== 'Paid').length +
    fyPurchases.filter((p) => p.status === 'Ordered' || p.status === 'Draft').length;

  // Build monthly series for Apr..Mar or recent 6 months
  const months = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdxMap: Record<string, number> = {
    Jul: 6,
    Aug: 7,
    Sep: 8,
    Oct: 9,
    Nov: 10,
    Dec: 11,
  };
  const monthlySeries = months.map((m) => {
    const targetMonth = monthIdxMap[m];
    const sales = round2(
      fySales
        .filter((s) => new Date(s.invoiceDate).getMonth() === targetMonth)
        .reduce((acc, s) => acc + s.grandTotal, 0),
    );
    const purchases = round2(
      fyPurchases
        .filter((p) => new Date(p.orderDate).getMonth() === targetMonth)
        .reduce((acc, p) => acc + p.grandTotal, 0),
    );
    const collections = round2(
      fyPayments
        .filter((p) => p.direction === 'IN' && new Date(p.paymentDate).getMonth() === targetMonth)
        .reduce((acc, p) => acc + p.amount, 0),
    );
    return { month: m, sales, purchases, collections };
  });

  const summary: DashboardSummary = {
    totalRevenue,
    totalPurchases,
    stockValue,
    totalReceivables,
    totalPayables,
    pendingOrdersCount,
    openCustomerPosCount: pendingCustomerPos.length,
    lowStockItemsCount: lowStockItems.length,
    totalSkus: db.items.length,
    totalContacts: db.contacts.length,
    monthlySeries,
    recentSales: [...fySales].sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate)).slice(0, 6),
    lowStockItems,
    pendingCustomerPos,
  };

  res.json(summary);
});

// =============================================================================
// COMPANY PROFILE, FISCAL YEARS & USERS
// =============================================================================
app.put('/api/company-profile', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  const db = loadDb(tenantId);
  const body = req.body as Partial<CompanyProfile>;
  let logoDataUrl = db.companyProfile.logoDataUrl || '';
  let watermarkDataUrl = db.companyProfile.watermarkDataUrl || '';
  try {
    if (body.logoDataUrl !== undefined) {
      logoDataUrl = validateSafeImageDataUrl(body.logoDataUrl);
    }
    if (body.watermarkDataUrl !== undefined) {
      watermarkDataUrl = validateSafeImageDataUrl(body.watermarkDataUrl);
    }
  } catch (err: unknown) {
    return res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid logo or watermark image.',
    });
  }
  db.companyProfile = {
    ...db.companyProfile,
    companyName: toStr(body.companyName, db.companyProfile.companyName),
    gstin: toStr(body.gstin, db.companyProfile.gstin).toUpperCase(),
    pan: toStr(body.pan, db.companyProfile.pan).toUpperCase(),
    udyamReg: toStr(body.udyamReg, db.companyProfile.udyamReg).toUpperCase(),
    address: toStr(body.address, db.companyProfile.address),
    city: toStr(body.city, db.companyProfile.city),
    state: toStr(body.state, db.companyProfile.state),
    stateCode: toStr(body.stateCode, db.companyProfile.stateCode),
    pincode: toStr(body.pincode, db.companyProfile.pincode),
    phone: toStr(body.phone, db.companyProfile.phone),
    email: toStr(body.email, db.companyProfile.email),
    bankName: toStr(body.bankName, db.companyProfile.bankName),
    accountNumber: toStr(body.accountNumber, db.companyProfile.accountNumber),
    ifscCode: toStr(body.ifscCode, db.companyProfile.ifscCode).toUpperCase(),
    branchName: toStr(body.branchName, db.companyProfile.branchName),
    upiId: toStr(body.upiId, db.companyProfile.upiId || ''),
    qrMode: body.qrMode === 'upi_id' ? 'upi_id' : 'bank_ifsc',
    invoiceTerms: typeof body.invoiceTerms === 'string' ? body.invoiceTerms : db.companyProfile.invoiceTerms,
    invoicePrefix: toStr(body.invoicePrefix, db.companyProfile.invoicePrefix),
    gmailAddress: toStr(body.gmailAddress, db.companyProfile.gmailAddress),
    gmailKeywords: toStr(body.gmailKeywords, db.companyProfile.gmailKeywords),
    logoDataUrl,
    watermarkDataUrl,
    watermarkOpacity: clampWatermarkOpacity(
      body.watermarkOpacity,
      db.companyProfile.watermarkOpacity ?? 0.1,
    ),
  };
  saveDb(db, tenantId);
  syncTenantMetadataFromProfile(tenantId, db.companyProfile);
  res.json(db.companyProfile);
});

app.post('/api/fiscal-years', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const label = toStr(req.body.label);
  const startDate = toStr(req.body.startDate);
  const endDate = toStr(req.body.endDate);
  if (!label || !startDate || !endDate) {
    return res.status(400).json({ error: 'Fiscal year label, start date, and end date are required.' });
  }
  if (db.fiscalYears.some((f) => f.label === label)) {
    return res.status(409).json({ error: `Fiscal year ${label} already exists.` });
  }
  const fy = {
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
  saveDb(db, getTenantId(req));
  res.status(201).json(fy);
});

app.post('/api/fiscal-years/:id/activate', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const target = db.fiscalYears.find((f) => f.id === id);
  if (!target) return res.status(404).json({ error: 'Fiscal year not found.' });
  for (const fy of db.fiscalYears) {
    fy.isActive = fy.id === id;
  }
  saveDb(db, getTenantId(req));
  res.json(db.fiscalYears);
});

app.post('/api/fiscal-years/:id/close', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const target = db.fiscalYears.find((f) => f.id === id);
  if (!target) return res.status(404).json({ error: 'Fiscal year not found.' });
  const totalRev = round2(
    db.salesOrders.filter((s) => s.fiscalYearId === id).reduce((a, s) => a + s.grandTotal, 0),
  );
  const totalPur = round2(
    db.purchaseOrders
      .filter((p) => p.fiscalYearId === id && p.status !== 'Cancelled')
      .reduce((a, p) => a + p.grandTotal, 0),
  );
  target.isClosed = true;
  target.closedTotalRevenue = totalRev;
  target.closedTotalPurchases = totalPur;
  target.closedAt = new Date().toISOString();
  saveDb(db, getTenantId(req));
  res.json(target);
});

app.post('/api/users', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const db = loadDb(getTenantId(req));
  const username = toStr(req.body.username).toLowerCase();
  const email = toStr(req.body.email).toLowerCase();
  const fullName = toStr(req.body.fullName);
  const password = String(req.body.password || '');
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  if (!username || !email || !fullName || password.length < 6) {
    return res
      .status(400)
      .json({ error: 'Username, email, full name, and a password (min 6 chars) are required.' });
  }
  if (db.users.some((u) => u.username.toLowerCase() === username || u.email.toLowerCase() === email)) {
    return res.status(409).json({ error: 'A user with that username or email already exists.' });
  }
  const user = {
    id: nextId(db, 'users'),
    username,
    email,
    fullName,
    role: role as 'admin' | 'user',
    passwordHash: hashPassword(password),
    isActive: true,
    lastLoginAt: null,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  saveDb(db, getTenantId(req));
  res.status(201).json(sanitizeUser(user));
});

app.post('/api/users/:id/password', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  const targetId = toNum(req.params.id);
  const isSelf = authUser?.id === targetId;
  if (!isSelf && authUser?.role !== 'admin') {
    return res.status(403).json({ error: 'Only an administrator can reset another user password.' });
  }
  const newPassword = String(req.body?.password || '');
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  const db = loadDb(getTenantId(req));
  const target = db.users.find((u) => u.id === targetId);
  if (!target) {
    return res.status(404).json({ error: 'User not found.' });
  }
  target.passwordHash = hashPassword(newPassword);
  saveDb(db, getTenantId(req));
  res.json({ updated: true, user: sanitizeUser(target) });
});

app.patch('/api/users/:id/status', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const authUser = getAuthUser(req);
  const targetId = toNum(req.params.id);
  if (authUser?.id === targetId) {
    return res.status(400).json({ error: 'You cannot disable your own active administrator account.' });
  }
  const db = loadDb(getTenantId(req));
  const target = db.users.find((u) => u.id === targetId);
  if (!target) {
    return res.status(404).json({ error: 'User not found.' });
  }
  target.isActive = Boolean(req.body?.isActive);
  saveDb(db, getTenantId(req));
  res.json(sanitizeUser(target));
});

app.post('/api/auth/verify', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const username = toStr(req.body.username).toLowerCase();
  const password = String(req.body.password || '');
  const user = db.users.find(
    (u) => (u.username.toLowerCase() === username || u.email.toLowerCase() === username) && u.isActive,
  );
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid credentials.' });
  }
  user.lastLoginAt = new Date().toISOString();
  saveDb(db, getTenantId(req));
  res.json({ user: sanitizeUser(user) });
});

// =============================================================================
// ITEMS MASTER & BULK IMPORT
// =============================================================================
app.get('/api/items', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json(db.items);
});

app.post('/api/items', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const sku = toStr(req.body.sku).toUpperCase();
  const name = toStr(req.body.name);
  if (!sku || !name) {
    return res.status(400).json({ error: 'SKU and Item Name are required.' });
  }
  if (db.items.some((i) => i.sku.toLowerCase() === sku.toLowerCase())) {
    return res.status(409).json({ error: `Item with SKU ${sku} already exists.` });
  }
  const openingStock = Math.max(0, toNum(req.body.currentStock, 0));
  const item: Item = {
    id: nextId(db, 'items'),
    sku,
    barcode: toStr(req.body.barcode) || `8904120${String(Date.now()).slice(-6)}`,
    name,
    category: toStr(req.body.category, 'General'),
    hsnCode: toStr(req.body.hsnCode, '73072100'),
    unit: (toStr(req.body.unit, 'PCS') as Item['unit']) || 'PCS',
    costPrice: Math.max(0, toNum(req.body.costPrice, 0)),
    sellingPrice: Math.max(0, toNum(req.body.sellingPrice, 0)),
    currentStock: openingStock,
    reorderLevel: Math.max(0, toNum(req.body.reorderLevel, 10)),
    gstRate: Math.max(0, toNum(req.body.gstRate, 18)),
    createdAt: new Date().toISOString(),
  };
  db.items.push(item);

  if (openingStock > 0) {
    db.stockAdjustments.unshift({
      id: nextId(db, 'stockAdjustments'),
      itemId: item.id,
      sku: item.sku,
      itemName: item.name,
      unit: item.unit,
      adjustmentType: 'IN',
      reason: 'Opening Stock',
      quantityChange: openingStock,
      stockBefore: 0,
      stockAfter: openingStock,
      referenceCode: `OPEN-${item.sku}`,
      notes: 'Initial opening stock balance',
      createdBy: 'Rudresh Mishra',
      createdAt: new Date().toISOString(),
    });
  }
  saveDb(db, getTenantId(req));
  res.status(201).json(item);
});

app.put('/api/items/:id', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const idx = db.items.findIndex((i) => i.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Item not found.' });

  const existing = db.items[idx];
  const updated: Item = {
    ...existing,
    sku: toStr(req.body.sku, existing.sku).toUpperCase(),
    barcode: toStr(req.body.barcode, existing.barcode),
    name: toStr(req.body.name, existing.name),
    category: toStr(req.body.category, existing.category),
    hsnCode: toStr(req.body.hsnCode, existing.hsnCode),
    unit: (toStr(req.body.unit, existing.unit) as Item['unit']) || existing.unit,
    costPrice: Math.max(0, toNum(req.body.costPrice, existing.costPrice)),
    sellingPrice: Math.max(0, toNum(req.body.sellingPrice, existing.sellingPrice)),
    reorderLevel: Math.max(0, toNum(req.body.reorderLevel, existing.reorderLevel)),
    gstRate: Math.max(0, toNum(req.body.gstRate, existing.gstRate)),
  };
  db.items[idx] = updated;
  saveDb(db, getTenantId(req));
  res.json(updated);
});

app.delete('/api/items/:id', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const idx = db.items.findIndex((i) => i.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Item not found.' });
  db.items.splice(idx, 1);
  saveDb(db, getTenantId(req));
  res.json({ deleted: true });
});

app.post('/api/items/bulk-import', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  let created = 0;
  let updated = 0;

  for (const row of rows) {
    const sku = toStr(row.sku || row.SKU).toUpperCase();
    const name = toStr(row.name || row.Name || row['Item Name']);
    if (!sku || !name) continue;

    const existing = db.items.find((i) => i.sku.toLowerCase() === sku.toLowerCase());
    if (existing) {
      existing.name = name;
      existing.category = toStr(row.category || row.Category, existing.category);
      existing.hsnCode = toStr(row.hsnCode || row.HSN || row['HSN Code'], existing.hsnCode);
      existing.costPrice = Math.max(0, toNum(row.costPrice ?? row['Cost Price'], existing.costPrice));
      existing.sellingPrice = Math.max(
        0,
        toNum(row.sellingPrice ?? row['Selling Price'], existing.sellingPrice),
      );
      existing.reorderLevel = Math.max(
        0,
        toNum(row.reorderLevel ?? row['Reorder Level'], existing.reorderLevel),
      );
      existing.gstRate = Math.max(0, toNum(row.gstRate ?? row['GST %'], existing.gstRate));
      updated++;
    } else {
      const stock = Math.max(0, toNum(row.currentStock ?? row.Stock ?? row['Current Stock'], 0));
      db.items.push({
        id: nextId(db, 'items'),
        sku,
        barcode: toStr(row.barcode || row.Barcode) || `8904120${String(Date.now() + created).slice(-6)}`,
        name,
        category: toStr(row.category || row.Category, 'Imported'),
        hsnCode: toStr(row.hsnCode || row.HSN || row['HSN Code'], '73072100'),
        unit: (toStr(row.unit || row.Unit, 'PCS').toUpperCase() as Item['unit']) || 'PCS',
        costPrice: Math.max(0, toNum(row.costPrice ?? row['Cost Price'], 0)),
        sellingPrice: Math.max(0, toNum(row.sellingPrice ?? row['Selling Price'], 0)),
        currentStock: stock,
        reorderLevel: Math.max(0, toNum(row.reorderLevel ?? row['Reorder Level'], 10)),
        gstRate: Math.max(0, toNum(row.gstRate ?? row['GST %'], 18)),
        createdAt: new Date().toISOString(),
      });
      created++;
    }
  }
  saveDb(db, getTenantId(req));
  res.json({ created, updated, total: created + updated });
});

// =============================================================================
// STOCK LEDGER & ADJUSTMENTS
// =============================================================================
app.get('/api/stock-adjustments', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json(db.stockAdjustments);
});

app.post('/api/stock-adjustments', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const itemId = toNum(req.body.itemId);
  const item = db.items.find((i) => i.id === itemId);
  if (!item) return res.status(404).json({ error: 'Item not found.' });

  const adjustmentType = req.body.adjustmentType === 'OUT' ? 'OUT' : 'IN';
  const qty = Math.abs(toNum(req.body.quantity, 0));
  if (qty <= 0) return res.status(400).json({ error: 'Quantity must be greater than 0.' });

  const stockBefore = item.currentStock;
  const delta = adjustmentType === 'IN' ? qty : -qty;
  const stockAfter = round2(Math.max(0, stockBefore + delta));
  item.currentStock = stockAfter;

  const adj: StockAdjustment = {
    id: nextId(db, 'stockAdjustments'),
    itemId: item.id,
    sku: item.sku,
    itemName: item.name,
    unit: item.unit,
    adjustmentType,
    reason: (toStr(req.body.reason, 'Audit Correction') as StockAdjustment['reason']) || 'Audit Correction',
    quantityChange: delta,
    stockBefore,
    stockAfter,
    referenceCode: toStr(req.body.referenceCode) || `ADJ-${String(db.counters.stockAdjustments).padStart(4, '0')}`,
    notes: toStr(req.body.notes),
    createdBy: toStr(req.body.createdBy, 'Rudresh Mishra'),
    createdAt: new Date().toISOString(),
  };

  db.stockAdjustments.unshift(adj);
  saveDb(db, getTenantId(req));
  res.status(201).json({ adjustment: adj, item });
});

// =============================================================================
// CONTACTS (CUSTOMERS & SUPPLIERS)
// =============================================================================
app.get('/api/contacts', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  recomputeContactBalances(db);
  res.json(db.contacts);
});

app.post('/api/contacts', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const name = toStr(req.body.name);
  if (!name) return res.status(400).json({ error: 'Contact name is required.' });
  const type = req.body.type === 'Supplier' ? 'Supplier' : 'Customer';
  const gstin = toStr(req.body.gstin).toUpperCase();
  const pan = toStr(req.body.pan).toUpperCase() || (gstin.length >= 12 ? gstin.slice(2, 12) : '');
  const openingBalance = toNum(req.body.openingBalance, 0);

  const contact: Contact = {
    id: nextId(db, 'contacts'),
    type,
    name,
    contactPerson: toStr(req.body.contactPerson),
    phone: toStr(req.body.phone),
    email: toStr(req.body.email),
    gstin,
    pan,
    billingAddress: toStr(req.body.billingAddress),
    placeOfSupply: toStr(req.body.placeOfSupply, db.companyProfile.state),
    stateCode: toStr(req.body.stateCode, db.companyProfile.stateCode),
    openingBalance,
    runningBalance: openingBalance,
    createdAt: new Date().toISOString(),
  };
  db.contacts.push(contact);
  saveDb(db, getTenantId(req));
  res.status(201).json(contact);
});

app.put('/api/contacts/:id', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const idx = db.contacts.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Contact not found.' });
  const existing = db.contacts[idx];
  const gstin = toStr(req.body.gstin, existing.gstin).toUpperCase();
  const updated: Contact = {
    ...existing,
    type: req.body.type === 'Supplier' ? 'Supplier' : req.body.type === 'Customer' ? 'Customer' : existing.type,
    name: toStr(req.body.name, existing.name),
    contactPerson: toStr(req.body.contactPerson, existing.contactPerson),
    phone: toStr(req.body.phone, existing.phone),
    email: toStr(req.body.email, existing.email),
    gstin,
    pan: toStr(req.body.pan, existing.pan).toUpperCase(),
    billingAddress: toStr(req.body.billingAddress, existing.billingAddress),
    placeOfSupply: toStr(req.body.placeOfSupply, existing.placeOfSupply),
    stateCode: toStr(req.body.stateCode, existing.stateCode),
    openingBalance: toNum(req.body.openingBalance, existing.openingBalance),
  };
  db.contacts[idx] = updated;
  recomputeContactBalances(db);
  saveDb(db, getTenantId(req));
  res.json(db.contacts[idx]);
});

app.delete('/api/contacts/:id', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const idx = db.contacts.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Contact not found.' });
  db.contacts.splice(idx, 1);
  saveDb(db, getTenantId(req));
  res.json({ deleted: true });
});

app.post('/api/contacts/bulk-import', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  let created = 0;
  for (const row of rows) {
    const name = toStr(row.name || row.Name || row['Company Name']);
    if (!name) continue;
    const type =
      String(row.type || row.Type || 'Customer').toLowerCase() === 'supplier'
        ? 'Supplier'
        : 'Customer';
    const gstin = toStr(row.gstin || row.GSTIN).toUpperCase();
    const stateCode = toStr(row.stateCode || row['State Code']) || (gstin.length >= 2 ? gstin.slice(0, 2) : '27');
    db.contacts.push({
      id: nextId(db, 'contacts'),
      type,
      name,
      contactPerson: toStr(row.contactPerson || row['Contact Person']),
      phone: toStr(row.phone || row.Phone),
      email: toStr(row.email || row.Email),
      gstin,
      pan: toStr(row.pan || row.PAN) || (gstin.length >= 12 ? gstin.slice(2, 12) : ''),
      billingAddress: toStr(row.billingAddress || row.Address),
      placeOfSupply: toStr(row.placeOfSupply || row['Place of Supply'], 'Maharashtra'),
      stateCode,
      openingBalance: toNum(row.openingBalance, 0),
      runningBalance: toNum(row.openingBalance, 0),
      createdAt: new Date().toISOString(),
    });
    created++;
  }
  saveDb(db, getTenantId(req));
  res.json({ created });
});

app.post('/api/gst/search-taxpayer', async (req: Request, res: Response) => {
  const query = toStr(req.body?.query);
  if (query.length < 3 || query.length > 120) {
    return res.status(400).json({
      error: 'Please enter a 15-character GSTIN or a party name (at least 3 characters).',
    });
  }
  try {
    const result = await searchGstTaxpayer(query);
    res.json(result);
  } catch (err: unknown) {
    const rawMsg =
      err instanceof Error ? err.message : 'Unable to fetch GST taxpayer details right now.';
    let cleanMsg = rawMsg;
    let statusCode = 502;
    try {
      const parsed = JSON.parse(rawMsg) as { error?: { code?: number; status?: string; message?: string } };
      if (parsed?.error?.status === 'RESOURCE_EXHAUSTED' || parsed?.error?.code === 429) {
        statusCode = 429;
        cleanMsg =
          'GST search quota limit reached for the current API key. Please wait a moment and retry, or check your Gemini API quota in Settings > Secrets.';
      } else if (parsed?.error?.status === 'PERMISSION_DENIED' || parsed?.error?.code === 403) {
        statusCode = 403;
        cleanMsg =
          'API key permission error. Please verify your Gemini API key in Settings > Secrets.';
      } else if (parsed?.error?.message) {
        cleanMsg = parsed.error.message;
      }
    } catch {
      if (rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('429')) {
        statusCode = 429;
        cleanMsg =
          'GST search quota limit reached for the current API key. Please wait a moment and retry, or check your Gemini API quota in Settings > Secrets.';
      }
    }
    res.status(statusCode).json({ error: cleanMsg });
  }
});

// =============================================================================
// SALES ORDERS / GST TAX INVOICES
// =============================================================================
app.get('/api/sales', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json([...db.salesOrders].sort((a, b) => b.id - a.id));
});

app.post('/api/sales', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const contactId = toNum(req.body.contactId);
  const contact = db.contacts.find((c) => c.id === contactId);
  if (!contact) return res.status(400).json({ error: 'Please select a valid customer.' });

  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    return res.status(400).json({ error: 'At least one invoice line item is required.' });
  }

  const activeFy = getActiveFiscalYear(db);
  if (activeFy.isClosed) {
    return res.status(400).json({ error: `Fiscal year ${activeFy.label} is closed. Activate an open year.` });
  }

  const freight = Math.max(0, toNum(req.body.freight, 0));
  const partyStateCode = toStr(req.body.stateCode, contact.stateCode);
  const placeOfSupply = toStr(req.body.placeOfSupply, contact.placeOfSupply);

  const taxLines = rawItems.map((l: Record<string, unknown>) => {
    const catalogItem = l.itemId ? db.items.find((i) => i.id === toNum(l.itemId)) : undefined;
    return {
      itemId: catalogItem?.id ?? null,
      sku: toStr(l.sku, catalogItem?.sku || 'CUSTOM'),
      itemName: toStr(l.itemName, catalogItem?.name || 'Item'),
      hsnCode: toStr(l.hsnCode, catalogItem?.hsnCode || '73072100'),
      unit: toStr(l.unit, catalogItem?.unit || 'PCS'),
      quantity: Math.max(0.001, toNum(l.quantity, 1)),
      rate: Math.max(0, toNum(l.rate, catalogItem?.sellingPrice || 0)),
      gstRate: Math.max(0, toNum(l.gstRate, catalogItem?.gstRate ?? 18)),
    };
  });

  const calc = computeGstInvoice(db.companyProfile.stateCode, partyStateCode, taxLines, freight);
  const orderId = nextId(db, 'salesOrders');
  const seqNum = String(db.salesOrders.length + 1).padStart(3, '0');
  const invoiceNumber =
    toStr(req.body.invoiceNumber) || `${db.companyProfile.invoicePrefix}${seqNum}`;

  const order: SalesOrder = {
    id: orderId,
    invoiceNumber,
    fiscalYearId: activeFy.id,
    contactId: contact.id,
    customerName: contact.name,
    customerGstin: contact.gstin,
    placeOfSupply,
    stateCode: partyStateCode,
    invoiceType: contact.gstin ? 'B2B' : 'B2C',
    taxMode: calc.taxMode,
    invoiceDate: toStr(req.body.invoiceDate) || new Date().toISOString().slice(0, 10),
    dueDate: toStr(req.body.dueDate) || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
    vehicleNumber: toStr(req.body.vehicleNumber).toUpperCase(),
    ewayBillNumber: toStr(req.body.ewayBillNumber).toUpperCase(),
    poReference: toStr(req.body.poReference),
    subtotal: calc.subtotal,
    cgstTotal: calc.cgstTotal,
    sgstTotal: calc.sgstTotal,
    igstTotal: calc.igstTotal,
    freight: calc.freight,
    roundOff: calc.roundOff,
    grandTotal: calc.grandTotal,
    paidAmount: 0,
    paymentStatus: 'Unpaid',
    amountInWords: calc.amountInWords,
    notes: toStr(req.body.notes),
    createdAt: new Date().toISOString(),
    items: calc.lines.map((line) => ({
      ...line,
      id: nextId(db, 'salesOrderItems'),
      salesOrderId: orderId,
    })),
  };

  // Deduct stock and log ledger entries
  for (const line of order.items) {
    if (line.itemId) {
      const invItem = db.items.find((i) => i.id === line.itemId);
      if (invItem) {
        const before = invItem.currentStock;
        const after = round2(Math.max(0, before - line.quantity));
        invItem.currentStock = after;
        db.stockAdjustments.unshift({
          id: nextId(db, 'stockAdjustments'),
          itemId: invItem.id,
          sku: invItem.sku,
          itemName: invItem.name,
          unit: invItem.unit,
          adjustmentType: 'OUT',
          reason: 'Sales Invoice',
          quantityChange: -line.quantity,
          stockBefore: before,
          stockAfter: after,
          referenceCode: order.invoiceNumber,
          notes: `Sold to ${contact.name}`,
          createdBy: 'Rudresh Mishra',
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  db.salesOrders.push(order);
  recomputeContactBalances(db);
  saveDb(db, getTenantId(req));
  res.status(201).json(order);
});

// =============================================================================
// PURCHASE ORDERS (SUPPLIER POs)
// =============================================================================
app.get('/api/purchases', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json([...db.purchaseOrders].sort((a, b) => b.id - a.id));
});

app.post('/api/purchases', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const contactId = toNum(req.body.contactId);
  const supplier = db.contacts.find((c) => c.id === contactId);
  if (!supplier) return res.status(400).json({ error: 'Please select a valid supplier.' });

  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    return res.status(400).json({ error: 'At least one purchase item is required.' });
  }

  const activeFy = getActiveFiscalYear(db);
  const freight = Math.max(0, toNum(req.body.freight, 0));

  const taxLines = rawItems.map((l: Record<string, unknown>) => {
    const catalogItem = l.itemId ? db.items.find((i) => i.id === toNum(l.itemId)) : undefined;
    return {
      itemId: catalogItem?.id ?? null,
      sku: toStr(l.sku, catalogItem?.sku || 'CUSTOM'),
      itemName: toStr(l.itemName, catalogItem?.name || 'Material'),
      hsnCode: toStr(l.hsnCode, catalogItem?.hsnCode || '73072100'),
      unit: toStr(l.unit, catalogItem?.unit || 'PCS'),
      quantity: Math.max(0.001, toNum(l.quantity, 1)),
      rate: Math.max(0, toNum(l.rate, catalogItem?.costPrice || 0)),
      gstRate: Math.max(0, toNum(l.gstRate, catalogItem?.gstRate ?? 18)),
    };
  });

  const calc = computeGstInvoice(db.companyProfile.stateCode, supplier.stateCode, taxLines, freight);
  const poId = nextId(db, 'purchaseOrders');
  const poNumber =
    toStr(req.body.poNumber) || `PO/26-27/${String(db.purchaseOrders.length + 1).padStart(3, '0')}`;
  const status = (toStr(req.body.status, 'Ordered') as PurchaseOrder['status']) || 'Ordered';

  const po: PurchaseOrder = {
    id: poId,
    poNumber,
    fiscalYearId: activeFy.id,
    contactId: supplier.id,
    supplierName: supplier.name,
    supplierGstin: supplier.gstin,
    placeOfSupply: supplier.placeOfSupply,
    orderDate: toStr(req.body.orderDate) || new Date().toISOString().slice(0, 10),
    expectedDate:
      toStr(req.body.expectedDate) || new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
    status,
    subtotal: calc.subtotal,
    cgstTotal: calc.cgstTotal,
    sgstTotal: calc.sgstTotal,
    igstTotal: calc.igstTotal,
    freight: calc.freight,
    grandTotal: calc.grandTotal,
    paidAmount: 0,
    paymentStatus: 'Unpaid',
    notes: toStr(req.body.notes),
    createdAt: new Date().toISOString(),
    items: calc.lines.map((line) => ({
      id: nextId(db, 'purchaseOrderItems'),
      purchaseOrderId: poId,
      itemId: line.itemId,
      sku: line.sku,
      itemName: line.itemName,
      hsnCode: line.hsnCode,
      unit: line.unit,
      quantity: line.quantity,
      rate: line.rate,
      gstRate: line.gstRate,
      taxAmount: round2(line.cgstAmount + line.sgstAmount + line.igstAmount),
      lineTotal: line.lineTotal,
    })),
  };

  if (status === 'Received') {
    for (const line of po.items) {
      if (line.itemId) {
        const invItem = db.items.find((i) => i.id === line.itemId);
        if (invItem) {
          const before = invItem.currentStock;
          const after = round2(before + line.quantity);
          invItem.currentStock = after;
          db.stockAdjustments.unshift({
            id: nextId(db, 'stockAdjustments'),
            itemId: invItem.id,
            sku: invItem.sku,
            itemName: invItem.name,
            unit: invItem.unit,
            adjustmentType: 'IN',
            reason: 'Purchase Receipt',
            quantityChange: line.quantity,
            stockBefore: before,
            stockAfter: after,
            referenceCode: po.poNumber,
            notes: `Received from ${supplier.name}`,
            createdBy: 'Rudresh Mishra',
            createdAt: new Date().toISOString(),
          });
        }
      }
    }
  }

  db.purchaseOrders.push(po);
  recomputeContactBalances(db);
  saveDb(db, getTenantId(req));
  res.status(201).json(po);
});

app.post('/api/purchases/:id/receive', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const po = db.purchaseOrders.find((p) => p.id === id);
  if (!po) return res.status(404).json({ error: 'Purchase order not found.' });
  if (po.status === 'Received') {
    return res.status(400).json({ error: 'This purchase order has already been received into stock.' });
  }
  po.status = 'Received';
  for (const line of po.items) {
    if (line.itemId) {
      const invItem = db.items.find((i) => i.id === line.itemId);
      if (invItem) {
        const before = invItem.currentStock;
        const after = round2(before + line.quantity);
        invItem.currentStock = after;
        db.stockAdjustments.unshift({
          id: nextId(db, 'stockAdjustments'),
          itemId: invItem.id,
          sku: invItem.sku,
          itemName: invItem.name,
          unit: invItem.unit,
          adjustmentType: 'IN',
          reason: 'Purchase Receipt',
          quantityChange: line.quantity,
          stockBefore: before,
          stockAfter: after,
          referenceCode: po.poNumber,
          notes: `Goods received against ${po.poNumber} from ${po.supplierName}`,
          createdBy: 'Rudresh Mishra',
          createdAt: new Date().toISOString(),
        });
      }
    }
  }
  recomputeContactBalances(db);
  saveDb(db, getTenantId(req));
  res.json(po);
});

// =============================================================================
// CUSTOMER POs & PARTIAL DISPATCH TRACKING
// =============================================================================
app.get('/api/customer-pos', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json([...db.customerPos].sort((a, b) => b.id - a.id));
});

app.post('/api/customer-pos', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const customerPoNumber = toStr(req.body.customerPoNumber);
  if (!customerPoNumber) {
    return res.status(400).json({ error: 'Customer PO Number is required.' });
  }
  const contactId = req.body.contactId ? toNum(req.body.contactId) : null;
  const contact = contactId ? db.contacts.find((c) => c.id === contactId) : undefined;
  const customerName = contact?.name || toStr(req.body.customerName);
  if (!customerName) return res.status(400).json({ error: 'Customer name is required.' });

  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    return res.status(400).json({ error: 'At least one PO item is required.' });
  }

  const activeFy = getActiveFiscalYear(db);
  const cpoId = nextId(db, 'customerPos');
  const items: CustomerPo['items'] = rawItems.map((l: Record<string, unknown>) => {
    const catalog = l.itemId ? db.items.find((i) => i.id === toNum(l.itemId)) : undefined;
    return {
      id: nextId(db, 'customerPoItems'),
      customerPoId: cpoId,
      itemId: catalog?.id ?? null,
      sku: toStr(l.sku, catalog?.sku || 'CUSTOM'),
      itemName: toStr(l.itemName, catalog?.name || 'Item'),
      hsnCode: toStr(l.hsnCode, catalog?.hsnCode || '73072100'),
      unit: toStr(l.unit, catalog?.unit || 'PCS'),
      orderedQty: Math.max(0.001, toNum(l.orderedQty ?? l.quantity, 1)),
      dispatchedQty: 0,
      rate: Math.max(0, toNum(l.rate, catalog?.sellingPrice || 0)),
      gstRate: Math.max(0, toNum(l.gstRate, catalog?.gstRate ?? 18)),
    };
  });

  const totalValue = Math.round(
    items.reduce((sum: number, l) => sum + l.orderedQty * l.rate * (1 + l.gstRate / 100), 0),
  );

  const cpo: CustomerPo = {
    id: cpoId,
    customerPoNumber,
    fiscalYearId: activeFy.id,
    contactId: contact?.id ?? null,
    customerName,
    poDate: toStr(req.body.poDate) || new Date().toISOString().slice(0, 10),
    deliveryDate:
      toStr(req.body.deliveryDate) || new Date(Date.now() + 21 * 86400000).toISOString().slice(0, 10),
    status: 'Open',
    totalValue,
    source: req.body.source === 'AI Email Parser' ? 'AI Email Parser' : 'Manual',
    notes: toStr(req.body.notes),
    createdAt: new Date().toISOString(),
    items,
    dispatches: [],
  };

  db.customerPos.push(cpo);
  saveDb(db, getTenantId(req));
  res.status(201).json(cpo);
});

app.post('/api/customer-pos/:id/dispatch', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const cpo = db.customerPos.find((c) => c.id === id);
  if (!cpo) return res.status(404).json({ error: 'Customer PO not found.' });

  const dispatchDate = toStr(req.body.dispatchDate) || new Date().toISOString().slice(0, 10);
  const vehicleNumber = toStr(req.body.vehicleNumber).toUpperCase();
  const notes = toStr(req.body.notes);
  const createInvoice = Boolean(req.body.createInvoice);
  const requestedItems = Array.isArray(req.body.items) ? req.body.items : [];

  const validLines: Array<{
    poItem: CustomerPo['items'][number];
    qty: number;
  }> = [];

  for (const r of requestedItems) {
    const poItem = cpo.items.find((i) => i.id === toNum(r.customerPoItemId));
    const qty = toNum(r.qtyDispatched, 0);
    if (!poItem || qty <= 0) continue;
    const remaining = round2(poItem.orderedQty - poItem.dispatchedQty);
    if (qty > remaining + 0.001) {
      return res.status(400).json({
        error: `Dispatch qty (${qty}) exceeds remaining qty (${remaining}) for ${poItem.itemName}.`,
      });
    }
    validLines.push({ poItem, qty });
  }

  if (validLines.length === 0) {
    return res.status(400).json({ error: 'Enter a dispatch quantity greater than 0 for at least one line.' });
  }

  const dispatchId = nextId(db, 'customerPoDispatches');
  const dispatchNumber = `DSP/26-27/${String(dispatchId).padStart(3, '0')}`;

  let generatedSalesOrder: SalesOrder | null = null;
  const contact = cpo.contactId ? db.contacts.find((c) => c.id === cpo.contactId) : undefined;

  if (createInvoice && contact) {
    const activeFy = getActiveFiscalYear(db);
    const calc = computeGstInvoice(
      db.companyProfile.stateCode,
      contact.stateCode,
      validLines.map(({ poItem, qty }) => ({
        itemId: poItem.itemId,
        sku: poItem.sku,
        itemName: poItem.itemName,
        hsnCode: poItem.hsnCode,
        unit: poItem.unit,
        quantity: qty,
        rate: poItem.rate,
        gstRate: poItem.gstRate,
      })),
      0,
    );
    const orderId = nextId(db, 'salesOrders');
    const seqNum = String(db.salesOrders.length + 1).padStart(3, '0');
    generatedSalesOrder = {
      id: orderId,
      invoiceNumber: `${db.companyProfile.invoicePrefix}${seqNum}`,
      fiscalYearId: activeFy.id,
      contactId: contact.id,
      customerName: contact.name,
      customerGstin: contact.gstin,
      placeOfSupply: contact.placeOfSupply,
      stateCode: contact.stateCode,
      invoiceType: contact.gstin ? 'B2B' : 'B2C',
      taxMode: calc.taxMode,
      invoiceDate: dispatchDate,
      dueDate: new Date(new Date(dispatchDate).getTime() + 30 * 86400000).toISOString().slice(0, 10),
      vehicleNumber,
      ewayBillNumber: '',
      poReference: cpo.customerPoNumber,
      subtotal: calc.subtotal,
      cgstTotal: calc.cgstTotal,
      sgstTotal: calc.sgstTotal,
      igstTotal: calc.igstTotal,
      freight: 0,
      roundOff: calc.roundOff,
      grandTotal: calc.grandTotal,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      amountInWords: calc.amountInWords,
      notes: `Auto-generated from ${dispatchNumber} against PO ${cpo.customerPoNumber}`,
      createdAt: new Date().toISOString(),
      items: calc.lines.map((line) => ({
        ...line,
        id: nextId(db, 'salesOrderItems'),
        salesOrderId: orderId,
      })),
    };
    db.salesOrders.push(generatedSalesOrder);
  }

  // Update dispatched qty & deduct inventory stock
  for (const { poItem, qty } of validLines) {
    poItem.dispatchedQty = round2(poItem.dispatchedQty + qty);
    if (poItem.itemId) {
      const invItem = db.items.find((i) => i.id === poItem.itemId);
      if (invItem) {
        const before = invItem.currentStock;
        const after = round2(Math.max(0, before - qty));
        invItem.currentStock = after;
        db.stockAdjustments.unshift({
          id: nextId(db, 'stockAdjustments'),
          itemId: invItem.id,
          sku: invItem.sku,
          itemName: invItem.name,
          unit: invItem.unit,
          adjustmentType: 'OUT',
          reason: 'Customer PO Dispatch',
          quantityChange: -qty,
          stockBefore: before,
          stockAfter: after,
          referenceCode: generatedSalesOrder?.invoiceNumber || dispatchNumber,
          notes: `Dispatched against PO ${cpo.customerPoNumber} (${cpo.customerName})`,
          createdBy: 'Rudresh Mishra',
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  const dispatch: CustomerPoDispatch = {
    id: dispatchId,
    customerPoId: cpo.id,
    dispatchNumber,
    dispatchDate,
    vehicleNumber,
    salesOrderId: generatedSalesOrder?.id ?? null,
    invoiceNumber: generatedSalesOrder?.invoiceNumber ?? null,
    notes,
    items: validLines.map(({ poItem, qty }) => ({
      customerPoItemId: poItem.id,
      itemId: poItem.itemId,
      sku: poItem.sku,
      itemName: poItem.itemName,
      qtyDispatched: qty,
    })),
  };

  cpo.dispatches.unshift(dispatch);

  const allCompleted = cpo.items.every((i) => i.dispatchedQty >= i.orderedQty - 0.001);
  const anyDispatched = cpo.items.some((i) => i.dispatchedQty > 0);
  cpo.status = allCompleted ? 'Completed' : anyDispatched ? 'Partially Dispatched' : 'Open';

  recomputeContactBalances(db);
  saveDb(db, getTenantId(req));
  res.status(201).json({ customerPo: cpo, dispatch, generatedSalesOrder });
});

// =============================================================================
// PAYMENTS (INWARD RECEIPTS & OUTWARD PAYABLES)
// =============================================================================
app.get('/api/payments', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json([...db.payments].sort((a, b) => b.id - a.id));
});

app.post('/api/payments', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const direction = req.body.direction === 'OUT' ? 'OUT' : 'IN';
  const contactId = toNum(req.body.contactId);
  const contact = db.contacts.find((c) => c.id === contactId);
  if (!contact) return res.status(400).json({ error: 'Please select a valid party.' });

  const amount = round2(toNum(req.body.amount, 0));
  if (amount <= 0) return res.status(400).json({ error: 'Payment amount must be greater than 0.' });

  const orderType =
    req.body.orderType === 'Sales' || req.body.orderType === 'Purchase'
      ? req.body.orderType
      : 'OnAccount';
  const orderId = req.body.orderId ? toNum(req.body.orderId) : null;
  let orderNumber = 'On Account';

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

  const activeFy = getActiveFiscalYear(db);
  const paymentId = nextId(db, 'payments');
  const prefix = direction === 'IN' ? 'RCT/26-27/' : 'PAY/26-27/';
  const payment: Payment = {
    id: paymentId,
    receiptNumber: `${prefix}${String(paymentId).padStart(3, '0')}`,
    fiscalYearId: activeFy.id,
    direction,
    contactId: contact.id,
    contactName: contact.name,
    orderType,
    orderId,
    orderNumber,
    paymentDate: toStr(req.body.paymentDate) || new Date().toISOString().slice(0, 10),
    amount,
    mode: (toStr(req.body.mode, 'NEFT/RTGS') as Payment['mode']) || 'NEFT/RTGS',
    referenceNo: toStr(req.body.referenceNo),
    notes: toStr(req.body.notes),
    createdAt: new Date().toISOString(),
  };

  db.payments.push(payment);
  recomputeContactBalances(db);
  saveDb(db, getTenantId(req));
  res.status(201).json(payment);
});

// =============================================================================
// AI PO PARSER & PROCESSED EMAIL POs QUEUE
// =============================================================================
app.get('/api/email-pos', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  res.json([...db.processedEmailPos].sort((a, b) => b.id - a.id));
});

app.post('/api/ai/parse-po', async (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const rawText = toStr(req.body.rawText);
  const fileBase64 = typeof req.body.fileBase64 === 'string' ? req.body.fileBase64 : undefined;
  const mimeType = typeof req.body.mimeType === 'string' ? req.body.mimeType : undefined;
  const emailSubject = toStr(req.body.emailSubject) || 'Uploaded Purchase Order Document';
  const senderEmail = toStr(req.body.senderEmail) || 'procurement@client.in';

  if (!rawText && !fileBase64) {
    return res.status(400).json({ error: 'Provide PO email text or upload a PDF/image file.' });
  }

  try {
    const customers = db.contacts.filter((c) => c.type === 'Customer');
    const extracted = await parsePurchaseOrderWithGemini({
      rawText: rawText || undefined,
      fileBase64,
      mimeType,
      catalogItems: db.items,
      customers,
    });

    const record: ProcessedEmailPo = {
      id: nextId(db, 'processedEmailPos'),
      emailSubject,
      senderEmail,
      receivedAt: new Date().toISOString(),
      extractedPoNumber: extracted.poNumber,
      extractedCustomerName: extracted.customerName,
      matchedContactId: extracted.matchedContactId,
      extractedPoDate: extracted.poDate,
      extractedDeliveryDate: extracted.deliveryDate,
      extractedTotal: extracted.totalValue,
      extractedItems: extracted.items,
      confidence: extracted.confidence,
      status: 'Pending Review',
      importedCustomerPoId: null,
      rawSnippet: rawText ? rawText.slice(0, 400) : `Parsed attached ${mimeType || 'document'} via Gemini AI`,
    };

    db.processedEmailPos.unshift(record);
    saveDb(db, getTenantId(req));
    res.status(201).json(record);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'AI PO parsing failed.';
    console.error('AI PO Parse Error:', err);
    res.status(502).json({ error: message });
  }
});

app.post('/api/email-pos/:id/import', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const emailPo = db.processedEmailPos.find((e) => e.id === id);
  if (!emailPo) return res.status(404).json({ error: 'Parsed email PO not found.' });
  if (emailPo.status === 'Imported') {
    return res.status(400).json({ error: 'This PO has already been imported.' });
  }

  const activeFy = getActiveFiscalYear(db);
  const cpoId = nextId(db, 'customerPos');
  const items = emailPo.extractedItems.map((l) => ({
    id: nextId(db, 'customerPoItems'),
    customerPoId: cpoId,
    itemId: l.matchedItemId,
    sku: l.sku,
    itemName: l.itemName,
    hsnCode: l.hsnCode,
    unit: l.unit,
    orderedQty: l.quantity,
    dispatchedQty: 0,
    rate: l.rate,
    gstRate: l.gstRate,
  }));

  const cpo: CustomerPo = {
    id: cpoId,
    customerPoNumber: emailPo.extractedPoNumber,
    fiscalYearId: activeFy.id,
    contactId: emailPo.matchedContactId,
    customerName: emailPo.extractedCustomerName,
    poDate: emailPo.extractedPoDate,
    deliveryDate: emailPo.extractedDeliveryDate,
    status: 'Open',
    totalValue: emailPo.extractedTotal,
    source: 'AI Email Parser',
    notes: `Imported from ${emailPo.senderEmail} — ${emailPo.emailSubject}`,
    createdAt: new Date().toISOString(),
    items,
    dispatches: [],
  };

  db.customerPos.push(cpo);
  emailPo.status = 'Imported';
  emailPo.importedCustomerPoId = cpo.id;
  saveDb(db, getTenantId(req));
  res.status(201).json({ emailPo, customerPo: cpo });
});

app.post('/api/email-pos/:id/dismiss', (req: Request, res: Response) => {
  const db = loadDb(getTenantId(req));
  const id = toNum(req.params.id);
  const emailPo = db.processedEmailPos.find((e) => e.id === id);
  if (!emailPo) return res.status(404).json({ error: 'Record not found.' });
  emailPo.status = 'Dismissed';
  saveDb(db, getTenantId(req));
  res.json(emailPo);
});

// =============================================================================
// POSTGRESQL LIVE CONNECTION, TWO-WAY SYNC & BACKUP / RESTORE
// =============================================================================
app.get('/api/postgres/config', (req: Request, res: Response) => {
  res.json(getPostgresPublicConfig(getTenantId(req)));
});

app.put('/api/postgres/config', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const updated = updatePostgresConfig(
      {
        connectionString:
          typeof req.body?.connectionString === 'string' ? req.body.connectionString : undefined,
        host: typeof req.body?.host === 'string' ? req.body.host : undefined,
        port: req.body?.port,
        database: typeof req.body?.database === 'string' ? req.body.database : undefined,
        user: typeof req.body?.user === 'string' ? req.body.user : undefined,
        password: typeof req.body?.password === 'string' ? req.body.password : undefined,
        schema: typeof req.body?.schema === 'string' ? req.body.schema : undefined,
        ssl: typeof req.body?.ssl === 'boolean' ? req.body.ssl : undefined,
        autoSync: typeof req.body?.autoSync === 'boolean' ? req.body.autoSync : undefined,
      },
      getTenantId(req),
    );
    res.json(updated);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid PostgreSQL configuration.',
    });
  }
});

app.delete('/api/postgres/config', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.json(clearPostgresConfig(getTenantId(req)));
});

app.post('/api/postgres/test', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await testPostgresConnection(getTenantId(req));
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to connect to PostgreSQL.',
    });
  }
});

app.post('/api/postgres/pull', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const tenantId = getTenantId(req);
    const mode = req.body?.mode === 'replace' ? 'replace' : 'merge';
    const scope = req.body?.scope === 'inventory_only' ? 'inventory_only' : 'all';
    const customItemsTable =
      typeof req.body?.customItemsTable === 'string' ? req.body.customItemsTable.trim() : undefined;
    const db = loadDb(tenantId);
    const result = await pullFromPostgres(db, { mode, scope, customItemsTable, tenantId });
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to restore data from PostgreSQL.',
    });
  }
});

app.post('/api/postgres/push', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const tenantId = getTenantId(req);
    const db = loadDb(tenantId);
    const result = await pushToPostgres(db, tenantId);
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to push data to PostgreSQL.',
    });
  }
});

app.get('/api/postgres/schema', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/sql; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="n3rah_book_schema.sql"');
  res.send(generatePostgresSchemaDDL());
});

app.get('/api/postgres/sync-sql', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  const db = loadDb(tenantId);
  db.lastSyncedAt = new Date().toISOString();
  saveDb(db, tenantId);
  res.setHeader('Content-Type', 'text/sql; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="n3rah_book_${tenantId}_pg_sync.sql"`);
  res.send(generatePostgresSyncSql(db));
});

app.get('/api/backup/export', (req: Request, res: Response) => {
  const tenantId = getTenantId(req);
  const db = loadDb(tenantId);
  const safeExport = {
    ...db,
    users: db.users.map(sanitizeUser),
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="n3rah_book_${tenantId}_backup_${new Date().toISOString().slice(0, 10)}.json"`,
  );
  res.send(JSON.stringify(safeExport, null, 2));
});

app.post('/api/backup/restore', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const restored = restoreDbFromSnapshot(req.body, getTenantId(req));
    res.json({
      restored: true,
      itemsCount: restored.items.length,
      contactsCount: restored.contacts.length,
      salesCount: restored.salesOrders.length,
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid backup file.' });
  }
});

app.get('/api/backup/local-list', (req: Request, res: Response) => {
  res.json(listLocalBackupSnapshots(getTenantId(req)));
});

app.post('/api/backup/dual', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const tenantId = getTenantId(req);
    const label = typeof req.body?.label === 'string' && req.body.label.trim()
      ? req.body.label.trim()
      : 'Dual Backup (Local + PG)';
    const localBackup = createLocalBackupSnapshot(tenantId, label);

    const pgCfg = getPostgresPublicConfig(tenantId);
    if (!pgCfg.configured) {
      return res.json({
        localBackup,
        postgresSynced: false,
        postgresMessage:
          'Local backup saved on disk. Configure PostgreSQL host & database above to also sync live to PostgreSQL.',
        lastSyncedAt: loadDb(tenantId).lastSyncedAt,
      });
    }

    try {
      const db = loadDb(tenantId);
      const pgRes = await pushToPostgres(db, tenantId);
      return res.json({
        localBackup,
        postgresSynced: true,
        postgresMessage: `Synced ${pgRes.counts.items} items, ${pgRes.counts.contacts} contacts, and ${pgRes.counts.salesOrders} invoices to PostgreSQL (${pgCfg.database}).`,
        postgresCounts: pgRes.counts,
        lastSyncedAt: pgRes.lastSyncedAt,
      });
    } catch (pgErr: unknown) {
      return res.json({
        localBackup,
        postgresSynced: false,
        postgresMessage: `Local backup saved safely, but PostgreSQL sync failed: ${
          pgErr instanceof Error ? pgErr.message : 'Unable to reach PostgreSQL.'
        }`,
        lastSyncedAt: loadDb(tenantId).lastSyncedAt,
      });
    }
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Dual backup failed.' });
  }
});

app.get('/api/backup/local/:id/download', (req: Request, res: Response) => {
  try {
    const { meta, snapshot } = readLocalBackupSnapshot(getTenantId(req), String(req.params.id || ''));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${meta.filename}"`);
    res.send(JSON.stringify(snapshot, null, 2));
  } catch (err: unknown) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Backup not found.' });
  }
});

app.post('/api/backup/local/:id/restore', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const restored = restoreLocalBackupSnapshot(getTenantId(req), String(req.params.id || ''));
    res.json({
      restored: true,
      itemsCount: restored.items.length,
      contactsCount: restored.contacts.length,
      salesCount: restored.salesOrders.length,
    });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
  }
});

app.delete('/api/backup/local/:id', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const deleted = deleteLocalBackupSnapshot(getTenantId(req), String(req.params.id || ''));
    res.json({ deleted });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed.' });
  }
});

app.post('/api/backup/reset', (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const fresh = resetDbToSeed(getTenantId(req));
  res.json({ reset: true, itemsCount: fresh.items.length });
});

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// =============================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC SERVING
// =============================================================================
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = process.env.N3RAH_DIST_DIR
      ? path.resolve(process.env.N3RAH_DIST_DIR)
      : path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`N3RAH BOOK server listening on http://${HOST}:${PORT}`);
  });
}

startServer();
