import fs from 'fs';
import path from 'path';
import { Client } from 'pg';
import type {
  Contact,
  CustomerPo,
  CustomerPoDispatch,
  CustomerPoItem,
  FiscalYear,
  Item,
  Payment,
  PaymentMode,
  PostgresConfigPublic,
  PostgresPullResult,
  PostgresPushResult,
  PostgresTableStat,
  ProcessedEmailPo,
  PurchaseOrder,
  PurchaseOrderItem,
  SalesOrder,
  SalesOrderItem,
  StockAdjustment,
  StockAdjustmentReason,
  UnitType,
} from '../types.ts';
import { generatePostgresSchemaDDL } from './pgExport.ts';
import {
  clampWatermarkOpacity,
  DEFAULT_TENANT_ID,
  isValidTenantId,
  recomputeContactBalances,
  saveDb,
  syncTenantMetadataFromProfile,
  validateSafeImageDataUrl,
  type DatabaseState,
  type StoredUser,
} from './store.ts';

interface StoredPgMeta {
  host: string;
  port: number;
  database: string;
  user: string;
  schema: string;
  ssl: boolean;
  autoSync?: boolean;
}

export interface PgConfigUpdateInput {
  connectionString?: string;
  host?: string;
  port?: number | string;
  database?: string;
  user?: string;
  password?: string;
  schema?: string;
  ssl?: boolean;
  autoSync?: boolean;
}

const DATA_DIR = process.env.N3RAH_DATA_DIR
  ? path.resolve(process.env.N3RAH_DATA_DIR)
  : path.resolve(process.cwd(), '.data');
const TENANTS_DIR = path.join(DATA_DIR, 'tenants');
const LEGACY_PG_META_FILE = path.join(DATA_DIR, 'pg_connection.json');

const IDENTIFIER_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

// Passwords are NEVER persisted to plaintext JSON files on disk.
// They are held strictly in server memory per tenant for the active session or read from process.env.
const runtimeMetaMap = new Map<string, StoredPgMeta>();
const runtimePasswordMap = new Map<string, string>();
const autoSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoSyncInFlight = new Set<string>();
const autoSyncPending = new Map<string, DatabaseState>();
const lastAutoSyncAtMap = new Map<string, string>();
const lastAutoSyncErrorMap = new Map<string, string | null>();

function normalizeTenantKey(tenantId?: string): string {
  if (tenantId && isValidTenantId(tenantId)) return tenantId;
  return DEFAULT_TENANT_ID;
}

function resolveTenantPgMetaFile(tenantId: string): string {
  const safeId = normalizeTenantKey(tenantId);
  const baseDir = path.resolve(TENANTS_DIR);
  const resolved = path.resolve(baseDir, `${safeId}.pg.json`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid tenant PostgreSQL config path.');
  }
  return resolved;
}

function validateIdentifier(name: string, fallback = 'public'): string {
  const cleaned = (name || '').trim();
  if (IDENTIFIER_REGEX.test(cleaned)) return cleaned;
  return fallback;
}

function quoteIdent(name: string): string {
  if (!IDENTIFIER_REGEX.test(name)) {
    throw new Error(`Invalid SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function parseConnectionUri(rawUri: string): { meta: StoredPgMeta; password: string } {
  const trimmed = rawUri.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'Invalid PostgreSQL connection string. Use format: postgresql://user:password@host:5432/database',
    );
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Connection string must start with postgres:// or postgresql://');
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!parsed.hostname || !database) {
    throw new Error('Connection string must include both a hostname and a database name.');
  }
  const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
  const sslParam = (parsed.searchParams.get('ssl') || '').toLowerCase();
  const ssl =
    sslParam === 'true' ||
    sslParam === '1' ||
    (sslMode !== '' && sslMode !== 'disable' && sslMode !== 'allow');

  return {
    meta: {
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) || 5432 : 5432,
      database,
      user: decodeURIComponent(parsed.username || 'postgres'),
      schema: validateIdentifier(parsed.searchParams.get('schema') || 'public'),
      ssl,
    },
    password: decodeURIComponent(parsed.password || ''),
  };
}

function loadMetaFromDisk(tenantId: string): StoredPgMeta | null {
  try {
    const safeId = normalizeTenantKey(tenantId);
    let targetFile = resolveTenantPgMetaFile(safeId);
    if (!fs.existsSync(targetFile) && safeId === DEFAULT_TENANT_ID && fs.existsSync(LEGACY_PG_META_FILE)) {
      targetFile = LEGACY_PG_META_FILE;
    }
    if (!fs.existsSync(targetFile)) return null;
    const raw = JSON.parse(fs.readFileSync(targetFile, 'utf-8')) as Partial<StoredPgMeta>;
    if (!raw || typeof raw.host !== 'string' || typeof raw.database !== 'string') return null;
    return {
      host: raw.host.trim(),
      port: Number(raw.port) || 5432,
      database: raw.database.trim(),
      user: typeof raw.user === 'string' ? raw.user.trim() : 'postgres',
      schema: validateIdentifier(typeof raw.schema === 'string' ? raw.schema : 'public'),
      ssl: Boolean(raw.ssl),
      autoSync: Boolean(raw.autoSync),
    };
  } catch {
    return null;
  }
}

function saveMetaToDisk(tenantId: string, meta: StoredPgMeta): void {
  if (!fs.existsSync(TENANTS_DIR)) {
    fs.mkdirSync(TENANTS_DIR, { recursive: true });
  }
  const safeMeta: StoredPgMeta = {
    host: meta.host,
    port: meta.port,
    database: meta.database,
    user: meta.user,
    schema: validateIdentifier(meta.schema),
    ssl: Boolean(meta.ssl),
    autoSync: Boolean(meta.autoSync),
  };
  const targetFile = resolveTenantPgMetaFile(tenantId);
  const tmp = `${targetFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(safeMeta, null, 2), 'utf-8');
  fs.renameSync(tmp, targetFile);
}

function getEnvDefaults(): { meta: StoredPgMeta; password: string } | null {
  const envUrl = (process.env.DATABASE_URL || process.env.POSTGRES_URI || '').trim();
  if (envUrl) {
    try {
      return parseConnectionUri(envUrl);
    } catch {
      return null;
    }
  }
  if (process.env.PGHOST && process.env.PGDATABASE) {
    return {
      meta: {
        host: process.env.PGHOST.trim(),
        port: Number(process.env.PGPORT) || 5432,
        database: process.env.PGDATABASE.trim(),
        user: (process.env.PGUSER || 'postgres').trim(),
        schema: validateIdentifier(process.env.PGSCHEMA || 'public'),
        ssl: String(process.env.PGSSLMODE || '').toLowerCase() === 'require',
      },
      password: process.env.PGPASSWORD || '',
    };
  }
  return null;
}

function resolveEffectiveConnection(tenantId?: string): {
  meta: StoredPgMeta | null;
  password: string;
  source: 'env' | 'runtime' | 'none';
} {
  const safeId = normalizeTenantKey(tenantId);
  const diskMeta = runtimeMetaMap.get(safeId) ?? loadMetaFromDisk(safeId);
  const envDefault = getEnvDefaults();

  if (diskMeta && diskMeta.host && diskMeta.database) {
    const pwd = runtimePasswordMap.has(safeId)
      ? (runtimePasswordMap.get(safeId) ?? '')
      : safeId === DEFAULT_TENANT_ID
        ? (envDefault?.password ?? '')
        : '';
    return {
      meta: diskMeta,
      password: pwd,
      source: 'runtime',
    };
  }

  if (envDefault && safeId === DEFAULT_TENANT_ID) {
    return {
      meta: envDefault.meta,
      password: envDefault.password,
      source: 'env',
    };
  }

  return {
    meta: null,
    password: '',
    source: 'none',
  };
}

export function getPostgresPublicConfig(tenantId?: string): PostgresConfigPublic {
  const safeId = normalizeTenantKey(tenantId);
  const { meta, password, source } = resolveEffectiveConnection(safeId);
  if (!meta) {
    return {
      host: 'localhost',
      port: 5432,
      database: '',
      user: 'postgres',
      schema: 'public',
      ssl: false,
      autoSync: false,
      hasPassword: false,
      configured: false,
      source: 'none',
      lastAutoSyncAt: lastAutoSyncAtMap.get(safeId) ?? null,
      lastAutoSyncError: lastAutoSyncErrorMap.get(safeId) ?? null,
    };
  }
  return {
    host: meta.host,
    port: meta.port,
    database: meta.database,
    user: meta.user,
    schema: meta.schema,
    ssl: meta.ssl,
    autoSync: Boolean(meta.autoSync),
    hasPassword: password.length > 0,
    configured: Boolean(meta.host && meta.database),
    source,
    lastAutoSyncAt: lastAutoSyncAtMap.get(safeId) ?? null,
    lastAutoSyncError: lastAutoSyncErrorMap.get(safeId) ?? null,
  };
}

export function updatePostgresConfig(
  input: PgConfigUpdateInput,
  tenantId?: string,
): PostgresConfigPublic {
  const safeId = normalizeTenantKey(tenantId);
  const existingMeta = resolveEffectiveConnection(safeId).meta;
  const resolvedAutoSync =
    typeof input.autoSync === 'boolean' ? input.autoSync : Boolean(existingMeta?.autoSync);

  if (typeof input.connectionString === 'string' && input.connectionString.trim().length > 0) {
    const parsed = parseConnectionUri(input.connectionString);
    if (typeof input.schema === 'string' && input.schema.trim()) {
      parsed.meta.schema = validateIdentifier(input.schema);
    }
    if (typeof input.ssl === 'boolean') {
      parsed.meta.ssl = input.ssl;
    }
    parsed.meta.autoSync = resolvedAutoSync;
    runtimeMetaMap.set(safeId, parsed.meta);
    if (parsed.password) {
      runtimePasswordMap.set(safeId, parsed.password);
    }
    saveMetaToDisk(safeId, parsed.meta);
    return getPostgresPublicConfig(safeId);
  }

  const host = String(input.host || '').trim();
  const database = String(input.database || '').trim();
  const user = String(input.user || 'postgres').trim() || 'postgres';
  const port = Math.min(65535, Math.max(1, Number(input.port) || 5432));
  const schema = validateIdentifier(String(input.schema || 'public'));
  const ssl = Boolean(input.ssl);

  if (!host) {
    throw new Error('PostgreSQL host is required (e.g. localhost or db.example.com).');
  }
  if (!database) {
    throw new Error('PostgreSQL database name is required.');
  }

  const meta: StoredPgMeta = { host, port, database, user, schema, ssl, autoSync: resolvedAutoSync };
  runtimeMetaMap.set(safeId, meta);
  if (typeof input.password === 'string' && input.password.length > 0) {
    runtimePasswordMap.set(safeId, input.password);
  }
  saveMetaToDisk(safeId, meta);
  return getPostgresPublicConfig(safeId);
}

export function clearPostgresConfig(tenantId?: string): PostgresConfigPublic {
  const safeId = normalizeTenantKey(tenantId);
  runtimeMetaMap.delete(safeId);
  runtimePasswordMap.delete(safeId);
  lastAutoSyncErrorMap.delete(safeId);
  const timer = autoSyncTimers.get(safeId);
  if (timer) {
    clearTimeout(timer);
    autoSyncTimers.delete(safeId);
  }
  try {
    const targetFile = resolveTenantPgMetaFile(safeId);
    if (fs.existsSync(targetFile)) {
      fs.unlinkSync(targetFile);
    }
  } catch {
    // Ignore cleanup errors
  }
  return getPostgresPublicConfig(safeId);
}

async function withPgClient<T>(
  tenantId: string | undefined,
  fn: (client: Client, schema: string) => Promise<T>,
): Promise<T> {
  const { meta, password } = resolveEffectiveConnection(tenantId);
  if (!meta || !meta.host || !meta.database) {
    throw new Error(
      'PostgreSQL connection is not configured yet. Enter your PostgreSQL Host, Database, Username, and Password first.',
    );
  }

  const client = new Client({
    host: meta.host,
    port: meta.port,
    database: meta.database,
    user: meta.user,
    password: password || undefined,
    ssl: meta.ssl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 8000,
    query_timeout: 20000,
    statement_timeout: 20000,
  });

  await client.connect();
  try {
    const safeSchema = validateIdentifier(meta.schema);
    if (safeSchema !== 'public') {
      await client.query(`SET search_path TO ${quoteIdent(safeSchema)}, public`);
    }
    return await fn(client, safeSchema);
  } finally {
    await client.end().catch(() => {});
  }
}

function formatPgError(err: unknown): string {
  if (!(err instanceof Error)) return 'PostgreSQL operation failed.';
  const pgErr = err as Error & { code?: string; detail?: string };
  if (pgErr.code === 'ECONNREFUSED') {
    return 'Connection refused by PostgreSQL server. Verify host, port, and that PostgreSQL is running and accepting connections.';
  }
  if (pgErr.code === 'ENOTFOUND') {
    return 'PostgreSQL host not found. Double-check the hostname or IP address.';
  }
  if (pgErr.code === '28P01') {
    return 'PostgreSQL authentication failed. Check username and password.';
  }
  if (pgErr.code === '3D000') {
    return 'PostgreSQL database does not exist. Verify the database name.';
  }
  if (pgErr.code === '28000') {
    return 'PostgreSQL rejected the connection (check pg_hba.conf or toggle SSL Required).';
  }
  return pgErr.detail ? `${pgErr.message} (${pgErr.detail})` : pgErr.message;
}

const INVENTORY_TABLE_CANDIDATES = [
  'items',
  'inventory',
  'inventory_items',
  'products',
  'stock_items',
  'item_master',
];

function detectInventoryTable(tableNames: string[]): string | null {
  const lowerMap = new Map(tableNames.map((t) => [t.toLowerCase(), t]));
  for (const candidate of INVENTORY_TABLE_CANDIDATES) {
    const hit = lowerMap.get(candidate);
    if (hit) return hit;
  }
  return null;
}

export async function testPostgresConnection(tenantId?: string): Promise<{
  connected: boolean;
  serverVersion: string;
  database: string;
  schema: string;
  tables: PostgresTableStat[];
  detectedInventoryTable: string | null;
}> {
  try {
    return await withPgClient(tenantId, async (client, schema) => {
      const infoRes = await client.query<{ version: string; db: string }>(
        'SELECT version() AS version, current_database() AS db',
      );
      const versionLine = (infoRes.rows[0]?.version || 'PostgreSQL').split(',')[0];
      const dbName = infoRes.rows[0]?.db || '';

      const tablesRes = await client.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE'
         ORDER BY table_name ASC`,
        [schema],
      );

      const tableNames = tablesRes.rows
        .map((r) => r.table_name)
        .filter((name) => IDENTIFIER_REGEX.test(name));

      const tables: PostgresTableStat[] = [];
      for (const tbl of tableNames.slice(0, 40)) {
        const countRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM ${quoteIdent(schema)}.${quoteIdent(tbl)}`,
        );
        tables.push({
          tableName: tbl,
          rowCount: Number(countRes.rows[0]?.cnt || 0),
        });
      }

      return {
        connected: true,
        serverVersion: versionLine,
        database: dbName,
        schema,
        tables,
        detectedInventoryTable: detectInventoryTable(tableNames),
      };
    });
  } catch (err: unknown) {
    throw new Error(formatPgError(err));
  }
}

function pickStr(row: Record<string, unknown>, keys: string[], fallback = ''): string {
  for (const key of keys) {
    const val = row[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return fallback;
}

function pickNum(row: Record<string, unknown>, keys: string[], fallback = 0): number {
  for (const key of keys) {
    const val = row[key];
    if (val !== undefined && val !== null && val !== '') {
      const n = Number(val);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

function pickDate(row: Record<string, unknown>, keys: string[], fallback = ''): string {
  for (const key of keys) {
    const val = row[key];
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
      return val.toISOString().slice(0, 10);
    }
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      const str = String(val).trim();
      return str.length >= 10 ? str.slice(0, 10) : str;
    }
  }
  return fallback || new Date().toISOString().slice(0, 10);
}

function pickIso(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = row[key];
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
      return val.toISOString();
    }
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return new Date().toISOString();
}

function toUnitType(raw: string): UnitType {
  const upper = raw.trim().toUpperCase();
  if (upper === 'KG' || upper === 'KGS' || upper === 'KILOGRAM' || upper === 'KILOGRAMS') return 'KGS';
  if (upper === 'PC' || upper === 'PCS' || upper === 'PIECE' || upper === 'PIECES') return 'PCS';
  if (upper === 'NO' || upper === 'NOS' || upper === 'NUMBERS' || upper === 'UNIT' || upper === 'UNITS') return 'NOS';
  if (upper === 'M' || upper === 'MTR' || upper === 'MTRS' || upper === 'METER' || upper === 'METERS') return 'MTR';
  if (upper === 'BOX' || upper === 'BOXES' || upper === 'CTN' || upper === 'CARTON') return 'BOX';
  if (upper === 'L' || upper === 'LTR' || upper === 'LTRS' || upper === 'LITRE' || upper === 'LITER') return 'LTR';
  if (upper === 'SET' || upper === 'SETS' || upper === 'PAIR') return 'SET';
  return 'PCS';
}

function mapPgItemRow(row: Record<string, unknown>, fallbackId: number): Item {
  const id = Math.max(1, Math.floor(pickNum(row, ['id', 'item_id', 'product_id'], fallbackId)));
  const name = pickStr(row, ['name', 'item_name', 'product_name', 'description', 'title'], `Item #${id}`);
  const sku = pickStr(row, ['sku', 'item_code', 'product_code', 'code', 'part_no'], `SKU-${id}`);
  return {
    id,
    sku,
    barcode: pickStr(row, ['barcode', 'ean', 'upc'], ''),
    name,
    category: pickStr(row, ['category', 'item_category', 'group_name', 'type'], 'General'),
    hsnCode: pickStr(row, ['hsn_code', 'hsn', 'hsn_sac', 'sac_code'], '8481'),
    unit: toUnitType(pickStr(row, ['unit', 'uom', 'unit_of_measure'], 'PCS')),
    costPrice: pickNum(row, ['cost_price', 'purchase_price', 'buy_price', 'landing_cost'], 0),
    sellingPrice: pickNum(row, ['selling_price', 'sale_price', 'rate', 'unit_price', 'price', 'mrp'], 0),
    currentStock: pickNum(row, ['current_stock', 'stock', 'quantity', 'qty', 'stock_qty', 'closing_stock', 'available_qty'], 0),
    reorderLevel: pickNum(row, ['reorder_level', 'min_stock', 'reorder_qty', 'min_qty'], 0),
    gstRate: pickNum(row, ['gst_rate', 'tax_rate', 'gst', 'gst_percent'], 18),
    createdAt: pickIso(row, ['created_at', 'updated_at']),
  };
}

function mapPgContactRow(row: Record<string, unknown>, fallbackId: number): Contact {
  const id = Math.max(1, Math.floor(pickNum(row, ['id', 'contact_id', 'party_id'], fallbackId)));
  const rawType = pickStr(row, ['type', 'contact_type', 'party_type', 'role'], 'Customer').toLowerCase();
  const type: Contact['type'] = rawType === 'supplier' || rawType === 'vendor' ? 'Supplier' : 'Customer';
  const gstin = pickStr(row, ['gstin', 'gst_no', 'gst_number'], '').toUpperCase();
  const stateCode =
    pickStr(row, ['state_code'], '') || (gstin.length >= 2 && /^\d{2}$/.test(gstin.slice(0, 2)) ? gstin.slice(0, 2) : '27');
  const pan =
    pickStr(row, ['pan', 'pan_no', 'pan_number'], '').toUpperCase() ||
    (gstin.length >= 12 ? gstin.slice(2, 12) : '');
  const openingBalance = pickNum(row, ['opening_balance'], 0);
  const runningBalance = pickNum(row, ['running_balance', 'balance', 'closing_balance'], openingBalance);
  return {
    id,
    type,
    name: pickStr(row, ['name', 'party_name', 'company_name', 'legal_name'], `Party #${id}`),
    contactPerson: pickStr(row, ['contact_person', 'contact_name'], ''),
    phone: pickStr(row, ['phone', 'mobile', 'phone_no'], ''),
    email: pickStr(row, ['email', 'email_id'], ''),
    gstin,
    pan,
    billingAddress: pickStr(row, ['billing_address', 'address'], ''),
    placeOfSupply: pickStr(row, ['place_of_supply', 'state'], 'Maharashtra'),
    stateCode,
    openingBalance,
    runningBalance,
    createdAt: pickIso(row, ['created_at']),
  };
}

function syncCounters(db: DatabaseState): void {
  const maxId = (arr: { id: number }[]) => arr.reduce((m, x) => Math.max(m, x.id || 0), 0);
  db.counters = {
    ...db.counters,
    users: Math.max(db.counters.users || 0, maxId(db.users)),
    fiscalYears: Math.max(db.counters.fiscalYears || 0, maxId(db.fiscalYears)),
    contacts: Math.max(db.counters.contacts || 0, maxId(db.contacts)),
    items: Math.max(db.counters.items || 0, maxId(db.items)),
    salesOrders: Math.max(db.counters.salesOrders || 0, maxId(db.salesOrders)),
    salesOrderItems: Math.max(
      db.counters.salesOrderItems || 0,
      db.salesOrders.flatMap((s) => s.items).reduce((m, x) => Math.max(m, x.id || 0), 0),
    ),
    purchaseOrders: Math.max(db.counters.purchaseOrders || 0, maxId(db.purchaseOrders)),
    purchaseOrderItems: Math.max(
      db.counters.purchaseOrderItems || 0,
      db.purchaseOrders.flatMap((p) => p.items).reduce((m, x) => Math.max(m, x.id || 0), 0),
    ),
    customerPos: Math.max(db.counters.customerPos || 0, maxId(db.customerPos)),
    customerPoItems: Math.max(
      db.counters.customerPoItems || 0,
      db.customerPos.flatMap((c) => c.items).reduce((m, x) => Math.max(m, x.id || 0), 0),
    ),
    customerPoDispatches: Math.max(
      db.counters.customerPoDispatches || 0,
      db.customerPos.flatMap((c) => c.dispatches).reduce((m, x) => Math.max(m, x.id || 0), 0),
    ),
    stockAdjustments: Math.max(db.counters.stockAdjustments || 0, maxId(db.stockAdjustments)),
    payments: Math.max(db.counters.payments || 0, maxId(db.payments)),
    processedEmailPos: Math.max(db.counters.processedEmailPos || 0, maxId(db.processedEmailPos)),
  };
}

export async function pullFromPostgres(
  db: DatabaseState,
  options: {
    mode: 'merge' | 'replace';
    scope: 'all' | 'inventory_only';
    customItemsTable?: string;
    tenantId?: string;
  },
): Promise<PostgresPullResult> {
  try {
    return await withPgClient(options.tenantId, async (client, schema) => {
      const tablesRes = await client.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
        [schema],
      );
      const availableTables = new Map(
        tablesRes.rows
          .map((r) => r.table_name)
          .filter((t) => IDENTIFIER_REGEX.test(t))
          .map((t) => [t.toLowerCase(), t]),
      );

      async function fetchTable(exactName: string | null): Promise<Record<string, unknown>[]> {
        if (!exactName) return [];
        const resolved = availableTables.get(exactName.toLowerCase());
        if (!resolved) return [];
        const res = await client.query<Record<string, unknown>>(
          `SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(resolved)}`,
        );
        return res.rows;
      }

      const requestedCustom = (options.customItemsTable || '').trim();
      const inventoryTable =
        (requestedCustom && availableTables.get(requestedCustom.toLowerCase())) ||
        detectInventoryTable(Array.from(availableTables.values()));

      const counts = {
        users: 0,
        items: 0,
        contacts: 0,
        salesOrders: 0,
        purchaseOrders: 0,
        customerPos: 0,
        payments: 0,
        stockAdjustments: 0,
        fiscalYears: 0,
        processedEmailPos: 0,
        companyProfileUpdated: false,
      };

      // 1. Items / Inventory (always restored in both scopes)
      if (inventoryTable) {
        const rawItems = await fetchTable(inventoryTable);
        const mappedItems = rawItems.map((row, idx) => mapPgItemRow(row, idx + 1));
        counts.items = mappedItems.length;

        if (options.mode === 'replace') {
          db.items = mappedItems;
        } else {
          const bySku = new Map(db.items.map((it) => [it.sku.toLowerCase(), it]));
          let nextLocalId = db.items.reduce((m, it) => Math.max(m, it.id), 0) + 1;
          for (const incoming of mappedItems) {
            const existing = bySku.get(incoming.sku.toLowerCase());
            if (existing) {
              Object.assign(existing, {
                ...incoming,
                id: existing.id,
              });
            } else {
              const idExists = db.items.some((i) => i.id === incoming.id);
              const toInsert = idExists ? { ...incoming, id: nextLocalId++ } : incoming;
              db.items.push(toInsert);
              bySku.set(toInsert.sku.toLowerCase(), toInsert);
            }
          }
        }
      }

      if (options.scope === 'all') {
        // 2. Company Profile
        const profileRows = await fetchTable('company_profile');
        if (profileRows.length > 0) {
          const r = profileRows[0];
          db.companyProfile = {
            ...db.companyProfile,
            companyName: pickStr(r, ['company_name'], db.companyProfile.companyName),
            gstin: pickStr(r, ['gstin'], db.companyProfile.gstin),
            pan: pickStr(r, ['pan'], db.companyProfile.pan),
            udyamReg: pickStr(r, ['udyam_reg'], db.companyProfile.udyamReg),
            address: pickStr(r, ['address'], db.companyProfile.address),
            city: pickStr(r, ['city'], db.companyProfile.city),
            state: pickStr(r, ['state'], db.companyProfile.state),
            stateCode: pickStr(r, ['state_code'], db.companyProfile.stateCode),
            pincode: pickStr(r, ['pincode'], db.companyProfile.pincode),
            phone: pickStr(r, ['phone'], db.companyProfile.phone),
            email: pickStr(r, ['email'], db.companyProfile.email),
            bankName: pickStr(r, ['bank_name'], db.companyProfile.bankName),
            accountNumber: pickStr(r, ['account_number'], db.companyProfile.accountNumber),
            ifscCode: pickStr(r, ['ifsc_code'], db.companyProfile.ifscCode),
            branchName: pickStr(r, ['branch_name'], db.companyProfile.branchName),
            upiId: pickStr(r, ['upi_id'], db.companyProfile.upiId || ''),
            qrMode:
              pickStr(r, ['qr_mode'], db.companyProfile.qrMode || 'bank_ifsc') === 'upi_id'
                ? 'upi_id'
                : 'bank_ifsc',
            invoiceTerms: pickStr(r, ['invoice_terms'], db.companyProfile.invoiceTerms),
            invoicePrefix: pickStr(r, ['invoice_prefix'], db.companyProfile.invoicePrefix),
            logoDataUrl: (() => {
              const rawLogo = pickStr(r, ['logo_data_url'], '');
              if (!rawLogo) return db.companyProfile.logoDataUrl || '';
              try {
                return validateSafeImageDataUrl(rawLogo);
              } catch {
                return db.companyProfile.logoDataUrl || '';
              }
            })(),
            watermarkDataUrl: (() => {
              const rawWm = pickStr(r, ['watermark_data_url'], '');
              if (!rawWm) return db.companyProfile.watermarkDataUrl || '';
              try {
                return validateSafeImageDataUrl(rawWm);
              } catch {
                return db.companyProfile.watermarkDataUrl || '';
              }
            })(),
            watermarkOpacity: clampWatermarkOpacity(
              r.watermark_opacity,
              db.companyProfile.watermarkOpacity ?? 0.1,
            ),
          };
          counts.companyProfileUpdated = true;
        }

        // 3. Fiscal Years
        const fyRows = await fetchTable('fiscal_years');
        if (fyRows.length > 0) {
          const mappedFys: FiscalYear[] = fyRows.map((r, idx) => ({
            id: Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1))),
            label: pickStr(r, ['label'], `2026-27`),
            startDate: pickDate(r, ['start_date'], '2026-04-01'),
            endDate: pickDate(r, ['end_date'], '2027-03-31'),
            isActive: Boolean(r.is_active),
            isClosed: Boolean(r.is_closed),
            closedTotalRevenue:
              r.closed_total_revenue !== null && r.closed_total_revenue !== undefined
                ? Number(r.closed_total_revenue)
                : null,
            closedTotalPurchases:
              r.closed_total_purchases !== null && r.closed_total_purchases !== undefined
                ? Number(r.closed_total_purchases)
                : null,
            closedAt: r.closed_at ? String(r.closed_at) : null,
          }));
          if (!mappedFys.some((f) => f.isActive) && mappedFys.length > 0) {
            mappedFys[0].isActive = true;
          }
          counts.fiscalYears = mappedFys.length;
          if (options.mode === 'replace') {
            db.fiscalYears = mappedFys;
          } else {
            const byLabel = new Map(db.fiscalYears.map((f) => [f.label, f]));
            for (const fy of mappedFys) {
              const existing = byLabel.get(fy.label);
              if (existing) Object.assign(existing, { ...fy, id: existing.id });
              else db.fiscalYears.push(fy);
            }
          }
        }

        // 4. Contacts
        const contactRows = await fetchTable('contacts');
        if (contactRows.length > 0) {
          const mappedContacts = contactRows.map((r, idx) => mapPgContactRow(r, idx + 1));
          counts.contacts = mappedContacts.length;
          if (options.mode === 'replace') {
            db.contacts = mappedContacts;
          } else {
            const byId = new Map(db.contacts.map((c) => [c.id, c]));
            for (const c of mappedContacts) {
              const existing = byId.get(c.id);
              if (existing) Object.assign(existing, c);
              else db.contacts.push(c);
            }
          }
        }

        // 5. Sales Orders + Items
        const salesRows = await fetchTable('sales_orders');
        const salesItemRows = await fetchTable('sales_order_items');
        if (salesRows.length > 0) {
          const itemsByOrderId = new Map<number, SalesOrderItem[]>();
          for (let i = 0; i < salesItemRows.length; i++) {
            const r = salesItemRows[i];
            const orderId = Math.floor(pickNum(r, ['sales_order_id'], 0));
            const list = itemsByOrderId.get(orderId) ?? [];
            list.push({
              id: Math.max(1, Math.floor(pickNum(r, ['id'], i + 1))),
              salesOrderId: orderId,
              itemId: r.item_id ? Math.floor(Number(r.item_id)) : null,
              sku: pickStr(r, ['sku'], ''),
              itemName: pickStr(r, ['item_name'], 'Line Item'),
              hsnCode: pickStr(r, ['hsn_code'], ''),
              unit: pickStr(r, ['unit'], 'PCS'),
              quantity: pickNum(r, ['quantity'], 0),
              rate: pickNum(r, ['rate'], 0),
              taxableValue: pickNum(r, ['taxable_value'], 0),
              gstRate: pickNum(r, ['gst_rate'], 18),
              cgstAmount: pickNum(r, ['cgst_amount'], 0),
              sgstAmount: pickNum(r, ['sgst_amount'], 0),
              igstAmount: pickNum(r, ['igst_amount'], 0),
              lineTotal: pickNum(r, ['line_total'], 0),
            });
            itemsByOrderId.set(orderId, list);
          }

          const mappedSales: SalesOrder[] = salesRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1)));
            const payStatus = pickStr(r, ['payment_status'], 'Unpaid');
            return {
              id,
              invoiceNumber: pickStr(r, ['invoice_number'], `INV-${id}`),
              fiscalYearId: Math.max(1, Math.floor(pickNum(r, ['fiscal_year_id'], 1))),
              contactId: Math.floor(pickNum(r, ['contact_id'], 0)),
              customerName: pickStr(r, ['customer_name'], 'Customer'),
              customerGstin: pickStr(r, ['customer_gstin'], ''),
              placeOfSupply: pickStr(r, ['place_of_supply'], db.companyProfile.state),
              stateCode: pickStr(r, ['state_code'], db.companyProfile.stateCode),
              invoiceType: pickStr(r, ['invoice_type'], 'B2B') === 'B2C' ? 'B2C' : 'B2B',
              taxMode: pickStr(r, ['tax_mode'], 'INTRA') === 'INTER' ? 'INTER' : 'INTRA',
              invoiceDate: pickDate(r, ['invoice_date']),
              dueDate: pickDate(r, ['due_date']),
              vehicleNumber: pickStr(r, ['vehicle_number'], ''),
              ewayBillNumber: pickStr(r, ['eway_bill_number'], ''),
              poReference: pickStr(r, ['po_reference'], ''),
              subtotal: pickNum(r, ['subtotal'], 0),
              cgstTotal: pickNum(r, ['cgst_total'], 0),
              sgstTotal: pickNum(r, ['sgst_total'], 0),
              igstTotal: pickNum(r, ['igst_total'], 0),
              freight: pickNum(r, ['freight'], 0),
              roundOff: pickNum(r, ['round_off'], 0),
              grandTotal: pickNum(r, ['grand_total'], 0),
              paidAmount: pickNum(r, ['paid_amount'], 0),
              paymentStatus:
                payStatus === 'Paid' || payStatus === 'Partial' ? payStatus : 'Unpaid',
              amountInWords: pickStr(r, ['amount_in_words'], ''),
              notes: pickStr(r, ['notes'], ''),
              createdAt: pickIso(r, ['created_at']),
              items: itemsByOrderId.get(id) ?? [],
            };
          });
          counts.salesOrders = mappedSales.length;
          if (options.mode === 'replace') {
            db.salesOrders = mappedSales;
          } else {
            const byInv = new Map(db.salesOrders.map((s) => [s.invoiceNumber, s]));
            for (const so of mappedSales) {
              const existing = byInv.get(so.invoiceNumber);
              if (existing) Object.assign(existing, { ...so, id: existing.id });
              else db.salesOrders.push(so);
            }
          }
        }

        // 6. Purchase Orders + Items
        const poRows = await fetchTable('purchase_orders');
        const poItemRows = await fetchTable('purchase_order_items');
        if (poRows.length > 0) {
          const itemsByPoId = new Map<number, PurchaseOrderItem[]>();
          for (let i = 0; i < poItemRows.length; i++) {
            const r = poItemRows[i];
            const poId = Math.floor(pickNum(r, ['purchase_order_id'], 0));
            const list = itemsByPoId.get(poId) ?? [];
            list.push({
              id: Math.max(1, Math.floor(pickNum(r, ['id'], i + 1))),
              purchaseOrderId: poId,
              itemId: r.item_id ? Math.floor(Number(r.item_id)) : null,
              sku: pickStr(r, ['sku'], ''),
              itemName: pickStr(r, ['item_name'], 'Line Item'),
              hsnCode: pickStr(r, ['hsn_code'], ''),
              unit: pickStr(r, ['unit'], 'PCS'),
              quantity: pickNum(r, ['quantity'], 0),
              rate: pickNum(r, ['rate'], 0),
              gstRate: pickNum(r, ['gst_rate'], 18),
              taxAmount: pickNum(r, ['tax_amount'], 0),
              lineTotal: pickNum(r, ['line_total'], 0),
            });
            itemsByPoId.set(poId, list);
          }

          const mappedPos: PurchaseOrder[] = poRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1)));
            const status = pickStr(r, ['status'], 'Ordered');
            const payStatus = pickStr(r, ['payment_status'], 'Unpaid');
            return {
              id,
              poNumber: pickStr(r, ['po_number'], `PO-${id}`),
              fiscalYearId: Math.max(1, Math.floor(pickNum(r, ['fiscal_year_id'], 1))),
              contactId: Math.floor(pickNum(r, ['contact_id'], 0)),
              supplierName: pickStr(r, ['supplier_name'], 'Supplier'),
              supplierGstin: pickStr(r, ['supplier_gstin'], ''),
              placeOfSupply: pickStr(r, ['place_of_supply'], db.companyProfile.state),
              orderDate: pickDate(r, ['order_date']),
              expectedDate: pickDate(r, ['expected_date']),
              status:
                status === 'Draft' || status === 'Received' || status === 'Cancelled'
                  ? status
                  : 'Ordered',
              subtotal: pickNum(r, ['subtotal'], 0),
              cgstTotal: pickNum(r, ['cgst_total'], 0),
              sgstTotal: pickNum(r, ['sgst_total'], 0),
              igstTotal: pickNum(r, ['igst_total'], 0),
              freight: pickNum(r, ['freight'], 0),
              grandTotal: pickNum(r, ['grand_total'], 0),
              paidAmount: pickNum(r, ['paid_amount'], 0),
              paymentStatus:
                payStatus === 'Paid' || payStatus === 'Partial' ? payStatus : 'Unpaid',
              notes: pickStr(r, ['notes'], ''),
              createdAt: pickIso(r, ['created_at']),
              items: itemsByPoId.get(id) ?? [],
            };
          });
          counts.purchaseOrders = mappedPos.length;
          if (options.mode === 'replace') {
            db.purchaseOrders = mappedPos;
          } else {
            const byNo = new Map(db.purchaseOrders.map((p) => [p.poNumber, p]));
            for (const po of mappedPos) {
              const existing = byNo.get(po.poNumber);
              if (existing) Object.assign(existing, { ...po, id: existing.id });
              else db.purchaseOrders.push(po);
            }
          }
        }

        // 7. Customer POs + Items + Dispatches
        const cpoRows = await fetchTable('customer_pos');
        const cpoItemRows = await fetchTable('customer_po_items');
        const cpoDspRows = await fetchTable('customer_po_dispatches');
        if (cpoRows.length > 0) {
          const itemsByCpoId = new Map<number, CustomerPoItem[]>();
          for (let i = 0; i < cpoItemRows.length; i++) {
            const r = cpoItemRows[i];
            const cpoId = Math.floor(pickNum(r, ['customer_po_id'], 0));
            const list = itemsByCpoId.get(cpoId) ?? [];
            list.push({
              id: Math.max(1, Math.floor(pickNum(r, ['id'], i + 1))),
              customerPoId: cpoId,
              itemId: r.item_id ? Math.floor(Number(r.item_id)) : null,
              sku: pickStr(r, ['sku'], ''),
              itemName: pickStr(r, ['item_name'], 'Line Item'),
              hsnCode: pickStr(r, ['hsn_code'], ''),
              unit: pickStr(r, ['unit'], 'PCS'),
              orderedQty: pickNum(r, ['ordered_qty'], 0),
              dispatchedQty: pickNum(r, ['dispatched_qty'], 0),
              rate: pickNum(r, ['rate'], 0),
              gstRate: pickNum(r, ['gst_rate'], 18),
            });
            itemsByCpoId.set(cpoId, list);
          }

          const dspsByCpoId = new Map<number, CustomerPoDispatch[]>();
          for (let i = 0; i < cpoDspRows.length; i++) {
            const r = cpoDspRows[i];
            const cpoId = Math.floor(pickNum(r, ['customer_po_id'], 0));
            const list = dspsByCpoId.get(cpoId) ?? [];
            const rawItems = Array.isArray(r.items_json)
              ? r.items_json
              : typeof r.items_json === 'string'
                ? JSON.parse(r.items_json || '[]')
                : [];
            list.push({
              id: Math.max(1, Math.floor(pickNum(r, ['id'], i + 1))),
              customerPoId: cpoId,
              dispatchNumber: pickStr(r, ['dispatch_number'], `DSP-${i + 1}`),
              dispatchDate: pickDate(r, ['dispatch_date']),
              vehicleNumber: pickStr(r, ['vehicle_number'], ''),
              salesOrderId: r.sales_order_id ? Math.floor(Number(r.sales_order_id)) : null,
              invoiceNumber: pickStr(r, ['invoice_number'], '') || null,
              notes: pickStr(r, ['notes'], ''),
              items: Array.isArray(rawItems) ? rawItems : [],
            });
            dspsByCpoId.set(cpoId, list);
          }

          const mappedCpos: CustomerPo[] = cpoRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1)));
            const status = pickStr(r, ['status'], 'Open');
            return {
              id,
              customerPoNumber: pickStr(r, ['customer_po_number'], `CPO-${id}`),
              fiscalYearId: Math.max(1, Math.floor(pickNum(r, ['fiscal_year_id'], 1))),
              contactId: r.contact_id ? Math.floor(Number(r.contact_id)) : null,
              customerName: pickStr(r, ['customer_name'], 'Customer'),
              poDate: pickDate(r, ['po_date']),
              deliveryDate: pickDate(r, ['delivery_date']),
              status:
                status === 'Partially Dispatched' || status === 'Completed' || status === 'Cancelled'
                  ? status
                  : 'Open',
              totalValue: pickNum(r, ['total_value'], 0),
              source: pickStr(r, ['source'], 'Manual') === 'AI Email Parser' ? 'AI Email Parser' : 'Manual',
              notes: pickStr(r, ['notes'], ''),
              createdAt: pickIso(r, ['created_at']),
              items: itemsByCpoId.get(id) ?? [],
              dispatches: dspsByCpoId.get(id) ?? [],
            };
          });
          counts.customerPos = mappedCpos.length;
          if (options.mode === 'replace') {
            db.customerPos = mappedCpos;
          } else {
            const byId = new Map(db.customerPos.map((c) => [c.id, c]));
            for (const cpo of mappedCpos) {
              const existing = byId.get(cpo.id);
              if (existing) Object.assign(existing, cpo);
              else db.customerPos.push(cpo);
            }
          }
        }

        // 8. Stock Adjustments
        const adjRows = await fetchTable('stock_adjustments');
        if (adjRows.length > 0) {
          const allowedReasons: StockAdjustmentReason[] = [
            'Opening Stock',
            'Sales Invoice',
            'Purchase Receipt',
            'Customer PO Dispatch',
            'Damage / Shrinkage',
            'Audit Correction',
            'Return',
          ];
          const mappedAdjs: StockAdjustment[] = adjRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1)));
            const rawReason = pickStr(r, ['reason'], 'Audit Correction');
            const normalizedReason: StockAdjustmentReason = allowedReasons.includes(
              rawReason as StockAdjustmentReason,
            )
              ? (rawReason as StockAdjustmentReason)
              : rawReason === 'Sale'
                ? 'Sales Invoice'
                : rawReason === 'Damage / Scrap'
                  ? 'Damage / Shrinkage'
                  : 'Audit Correction';
            return {
              id,
              itemId: Math.floor(pickNum(r, ['item_id'], 0)),
              sku: pickStr(r, ['sku'], ''),
              itemName: pickStr(r, ['item_name'], ''),
              unit: pickStr(r, ['unit'], 'PCS'),
              adjustmentType: pickStr(r, ['adjustment_type'], 'IN') === 'OUT' ? 'OUT' : 'IN',
              reason: normalizedReason,
              quantityChange: pickNum(r, ['quantity_change'], 0),
              stockBefore: pickNum(r, ['stock_before'], 0),
              stockAfter: pickNum(r, ['stock_after'], 0),
              referenceCode: pickStr(r, ['reference_code'], ''),
              notes: pickStr(r, ['notes'], ''),
              createdBy: pickStr(r, ['created_by'], 'PostgreSQL Sync'),
              createdAt: pickIso(r, ['created_at']),
            };
          });
          counts.stockAdjustments = mappedAdjs.length;
          if (options.mode === 'replace') {
            db.stockAdjustments = mappedAdjs;
          } else {
            const byId = new Map(db.stockAdjustments.map((a) => [a.id, a]));
            for (const adj of mappedAdjs) {
              if (!byId.has(adj.id)) db.stockAdjustments.push(adj);
            }
          }
        }

        // 9. Payments
        const payRows = await fetchTable('payments');
        if (payRows.length > 0) {
          const allowedModes: PaymentMode[] = ['Cash', 'UPI', 'NEFT/RTGS', 'Cheque', 'Card'];
          const mappedPayments: Payment[] = payRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1)));
            const orderType = pickStr(r, ['order_type'], 'OnAccount');
            const rawMode = pickStr(r, ['mode'], 'NEFT/RTGS');
            const normalizedMode: PaymentMode = allowedModes.includes(rawMode as PaymentMode)
              ? (rawMode as PaymentMode)
              : 'NEFT/RTGS';
            return {
              id,
              receiptNumber: pickStr(r, ['receipt_number'], `RCP-${id}`),
              fiscalYearId: Math.max(1, Math.floor(pickNum(r, ['fiscal_year_id'], 1))),
              direction: pickStr(r, ['direction'], 'IN') === 'OUT' ? 'OUT' : 'IN',
              contactId: Math.floor(pickNum(r, ['contact_id'], 0)),
              contactName: pickStr(r, ['contact_name'], ''),
              orderType:
                orderType === 'Sales' || orderType === 'Purchase' ? orderType : 'OnAccount',
              orderId: r.order_id ? Math.floor(Number(r.order_id)) : null,
              orderNumber: pickStr(r, ['order_number'], ''),
              paymentDate: pickDate(r, ['payment_date']),
              amount: pickNum(r, ['amount'], 0),
              mode: normalizedMode,
              referenceNo: pickStr(r, ['reference_no'], ''),
              notes: pickStr(r, ['notes'], ''),
              createdAt: pickIso(r, ['created_at']),
            };
          });
          counts.payments = mappedPayments.length;
          if (options.mode === 'replace') {
            db.payments = mappedPayments;
          } else {
            const byReceipt = new Map(db.payments.map((p) => [p.receiptNumber, p]));
            for (const p of mappedPayments) {
              if (!byReceipt.has(p.receiptNumber)) db.payments.push(p);
            }
          }
        }

        // 10. Users
        const userRows = await fetchTable('users');
        if (userRows.length > 0) {
          const mappedUsers: StoredUser[] = userRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id', 'user_id'], idx + 1)));
            const rawRole = pickStr(r, ['role'], 'user').toLowerCase();
            return {
              id,
              username: pickStr(r, ['username', 'user_name'], `user_${id}`),
              email: pickStr(r, ['email', 'email_id'], `user_${id}@firm.local`),
              fullName: pickStr(r, ['full_name', 'fullname', 'name'], `User #${id}`),
              role: rawRole === 'admin' ? 'admin' : 'user',
              passwordHash: pickStr(r, ['password_hash', 'passwordHash'], ''),
              isActive: r.is_active === undefined ? true : Boolean(r.is_active),
              lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
              createdAt: pickIso(r, ['created_at']),
            };
          });
          counts.users = mappedUsers.length;
          if (options.mode === 'replace') {
            const hasRestoredAdmin = mappedUsers.some((u) => u.role === 'admin' && u.isActive);
            if (hasRestoredAdmin) {
              db.users = mappedUsers;
            } else {
              const existingAdmins = db.users.filter((u) => u.role === 'admin' && u.isActive);
              const existingUsernames = new Set(mappedUsers.map((u) => u.username.toLowerCase()));
              db.users = [
                ...mappedUsers,
                ...existingAdmins.filter((a) => !existingUsernames.has(a.username.toLowerCase())),
              ];
            }
          } else {
            const byUsername = new Map(db.users.map((u) => [u.username.toLowerCase(), u]));
            for (const u of mappedUsers) {
              const existing = byUsername.get(u.username.toLowerCase());
              if (existing) {
                Object.assign(existing, {
                  ...u,
                  id: existing.id,
                  passwordHash: u.passwordHash || existing.passwordHash,
                });
              } else {
                db.users.push(u);
                byUsername.set(u.username.toLowerCase(), u);
              }
            }
          }
          if (db.users.some((u) => Boolean(u.passwordHash))) {
            db.authInitialized = true;
          }
        }

        // 11. Processed Email POs
        const emailPoRows = await fetchTable('processed_email_pos');
        if (emailPoRows.length > 0) {
          const mappedEmailPos: ProcessedEmailPo[] = emailPoRows.map((r, idx) => {
            const id = Math.max(1, Math.floor(pickNum(r, ['id'], idx + 1)));
            const rawStatus = pickStr(r, ['status'], 'Pending Review');
            let parsedItems: ProcessedEmailPo['extractedItems'] = [];
            if (Array.isArray(r.extracted_items_json)) {
              parsedItems = r.extracted_items_json as ProcessedEmailPo['extractedItems'];
            } else if (typeof r.extracted_items_json === 'string' && r.extracted_items_json.trim()) {
              try {
                const candidate = JSON.parse(r.extracted_items_json);
                if (Array.isArray(candidate)) parsedItems = candidate;
              } catch {
                parsedItems = [];
              }
            }
            return {
              id,
              emailSubject: pickStr(r, ['email_subject'], ''),
              senderEmail: pickStr(r, ['sender_email'], ''),
              receivedAt: pickIso(r, ['received_at']),
              extractedPoNumber: pickStr(r, ['extracted_po_number'], `EPO-${id}`),
              extractedCustomerName: pickStr(r, ['extracted_customer_name'], 'Customer'),
              matchedContactId: r.matched_contact_id ? Math.floor(Number(r.matched_contact_id)) : null,
              extractedPoDate: pickDate(r, ['extracted_po_date']),
              extractedDeliveryDate: pickDate(r, ['extracted_delivery_date', 'extracted_po_date']),
              extractedTotal: pickNum(r, ['extracted_total'], 0),
              extractedItems: parsedItems,
              confidence: pickStr(r, ['confidence'], 'Medium'),
              status:
                rawStatus === 'Imported' || rawStatus === 'Dismissed'
                  ? rawStatus
                  : 'Pending Review',
              importedCustomerPoId: r.imported_customer_po_id
                ? Math.floor(Number(r.imported_customer_po_id))
                : null,
              rawSnippet: pickStr(r, ['raw_snippet'], ''),
            };
          });
          counts.processedEmailPos = mappedEmailPos.length;
          if (options.mode === 'replace') {
            db.processedEmailPos = mappedEmailPos;
          } else {
            const byId = new Map(db.processedEmailPos.map((e) => [e.id, e]));
            for (const ep of mappedEmailPos) {
              const existing = byId.get(ep.id);
              if (existing) Object.assign(existing, ep);
              else db.processedEmailPos.push(ep);
            }
          }
        }
      }

      if (
        counts.users === 0 &&
        counts.items === 0 &&
        counts.contacts === 0 &&
        counts.salesOrders === 0 &&
        counts.purchaseOrders === 0 &&
        counts.customerPos === 0 &&
        counts.payments === 0 &&
        counts.stockAdjustments === 0 &&
        counts.fiscalYears === 0 &&
        counts.processedEmailPos === 0 &&
        !counts.companyProfileUpdated
      ) {
        throw new Error(
          inventoryTable
            ? `Connected to PostgreSQL, but "${inventoryTable}" and N3RAH tables currently have 0 rows to restore.`
            : `Connected to PostgreSQL, but no matching inventory/items table was found in schema "${schema}". Select your existing table name in the Restore form.`,
        );
      }

      recomputeContactBalances(db);
      syncCounters(db);
      const nowIso = new Date().toISOString();
      db.lastSyncedAt = nowIso;
      saveDb(db, options.tenantId, { skipHooks: true });
      if (options.tenantId) {
        syncTenantMetadataFromProfile(options.tenantId, db.companyProfile);
      }

      return {
        restored: true,
        mode: options.mode,
        scope: options.scope,
        inventoryTableUsed: inventoryTable,
        counts,
        lastSyncedAt: nowIso,
      };
    });
  } catch (err: unknown) {
    throw new Error(formatPgError(err));
  }
}

export async function pushToPostgres(
  db: DatabaseState,
  tenantId?: string,
): Promise<PostgresPushResult> {
  try {
    return await withPgClient(tenantId, async (client, schema) => {
      await client.query('BEGIN');
      try {
        // Ensure all 15 normalized tables and columns exist
        await client.query(generatePostgresSchemaDDL());

        const validFyIds = new Set(db.fiscalYears.map((f) => f.id));
        const validContactIds = new Set(db.contacts.map((ct) => ct.id));
        const validItemIds = new Set(db.items.map((it) => it.id));
        const validSalesIds = new Set(db.salesOrders.map((so) => so.id));
        const validCpoIds = new Set(db.customerPos.map((cpo) => cpo.id));

        // 0. Users
        for (const u of db.users) {
          await client.query(
            `INSERT INTO users (
              id, username, email, full_name, role, password_hash, is_active, last_login_at, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            ON CONFLICT (id) DO UPDATE SET
              username = EXCLUDED.username,
              email = EXCLUDED.email,
              full_name = EXCLUDED.full_name,
              role = EXCLUDED.role,
              password_hash = CASE WHEN EXCLUDED.password_hash <> '' THEN EXCLUDED.password_hash ELSE users.password_hash END,
              is_active = EXCLUDED.is_active,
              last_login_at = EXCLUDED.last_login_at`,
            [
              u.id,
              u.username,
              u.email,
              u.fullName,
              u.role,
              u.passwordHash || '',
              u.isActive,
              u.lastLoginAt || null,
              u.createdAt,
            ],
          );
        }

        // 1. Company profile (parameterized)
        const c = db.companyProfile;
        await client.query(
          `INSERT INTO company_profile (
            id, company_name, gstin, pan, udyam_reg, address, city, state, state_code, pincode,
            phone, email, bank_name, account_number, ifsc_code, branch_name, upi_id, qr_mode,
            invoice_terms, invoice_prefix, logo_data_url, watermark_data_url, watermark_opacity
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23
          ) ON CONFLICT (id) DO UPDATE SET
            company_name = EXCLUDED.company_name,
            gstin = EXCLUDED.gstin,
            pan = EXCLUDED.pan,
            udyam_reg = EXCLUDED.udyam_reg,
            address = EXCLUDED.address,
            city = EXCLUDED.city,
            state = EXCLUDED.state,
            state_code = EXCLUDED.state_code,
            pincode = EXCLUDED.pincode,
            phone = EXCLUDED.phone,
            email = EXCLUDED.email,
            bank_name = EXCLUDED.bank_name,
            account_number = EXCLUDED.account_number,
            ifsc_code = EXCLUDED.ifsc_code,
            branch_name = EXCLUDED.branch_name,
            upi_id = EXCLUDED.upi_id,
            qr_mode = EXCLUDED.qr_mode,
            invoice_terms = EXCLUDED.invoice_terms,
            invoice_prefix = EXCLUDED.invoice_prefix,
            logo_data_url = EXCLUDED.logo_data_url,
            watermark_data_url = EXCLUDED.watermark_data_url,
            watermark_opacity = EXCLUDED.watermark_opacity`,
          [
            c.id,
            c.companyName,
            c.gstin,
            c.pan,
            c.udyamReg,
            c.address,
            c.city,
            c.state,
            c.stateCode,
            c.pincode,
            c.phone,
            c.email,
            c.bankName,
            c.accountNumber,
            c.ifscCode,
            c.branchName,
            c.upiId || '',
            c.qrMode || 'bank_ifsc',
            c.invoiceTerms,
            c.invoicePrefix,
            c.logoDataUrl || '',
            c.watermarkDataUrl || '',
            c.watermarkOpacity ?? 0.1,
          ],
        );

        // 2. Fiscal years
        for (const fy of db.fiscalYears) {
          await client.query(
            `INSERT INTO fiscal_years (
              id, label, start_date, end_date, is_active, is_closed,
              closed_total_revenue, closed_total_purchases, closed_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            ON CONFLICT (id) DO UPDATE SET
              label = EXCLUDED.label,
              start_date = EXCLUDED.start_date,
              end_date = EXCLUDED.end_date,
              is_active = EXCLUDED.is_active,
              is_closed = EXCLUDED.is_closed,
              closed_total_revenue = EXCLUDED.closed_total_revenue,
              closed_total_purchases = EXCLUDED.closed_total_purchases,
              closed_at = EXCLUDED.closed_at`,
            [
              fy.id,
              fy.label,
              fy.startDate,
              fy.endDate,
              fy.isActive,
              fy.isClosed,
              fy.closedTotalRevenue,
              fy.closedTotalPurchases,
              fy.closedAt,
            ],
          );
        }

        // 3. Contacts
        for (const ct of db.contacts) {
          await client.query(
            `INSERT INTO contacts (
              id, type, name, contact_person, phone, email, gstin, pan,
              billing_address, place_of_supply, state_code, opening_balance,
              running_balance, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (id) DO UPDATE SET
              type = EXCLUDED.type,
              name = EXCLUDED.name,
              contact_person = EXCLUDED.contact_person,
              phone = EXCLUDED.phone,
              email = EXCLUDED.email,
              gstin = EXCLUDED.gstin,
              pan = EXCLUDED.pan,
              billing_address = EXCLUDED.billing_address,
              place_of_supply = EXCLUDED.place_of_supply,
              state_code = EXCLUDED.state_code,
              opening_balance = EXCLUDED.opening_balance,
              running_balance = EXCLUDED.running_balance`,
            [
              ct.id,
              ct.type,
              ct.name,
              ct.contactPerson,
              ct.phone,
              ct.email,
              ct.gstin,
              ct.pan,
              ct.billingAddress,
              ct.placeOfSupply,
              ct.stateCode,
              ct.openingBalance,
              ct.runningBalance,
              ct.createdAt,
            ],
          );
        }

        // 4. Items
        for (const it of db.items) {
          await client.query(
            `INSERT INTO items (
              id, sku, barcode, name, category, hsn_code, unit,
              cost_price, selling_price, current_stock, reorder_level, gst_rate, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
            ON CONFLICT (id) DO UPDATE SET
              sku = EXCLUDED.sku,
              barcode = EXCLUDED.barcode,
              name = EXCLUDED.name,
              category = EXCLUDED.category,
              hsn_code = EXCLUDED.hsn_code,
              unit = EXCLUDED.unit,
              cost_price = EXCLUDED.cost_price,
              selling_price = EXCLUDED.selling_price,
              current_stock = EXCLUDED.current_stock,
              reorder_level = EXCLUDED.reorder_level,
              gst_rate = EXCLUDED.gst_rate`,
            [
              it.id,
              it.sku,
              it.barcode,
              it.name,
              it.category,
              it.hsnCode,
              it.unit,
              it.costPrice,
              it.sellingPrice,
              it.currentStock,
              it.reorderLevel,
              it.gstRate,
              it.createdAt,
            ],
          );
        }

        // 5. Sales Orders & Items
        for (const so of db.salesOrders) {
          await client.query(
            `INSERT INTO sales_orders (
              id, invoice_number, fiscal_year_id, contact_id, customer_name, customer_gstin,
              place_of_supply, state_code, invoice_type, tax_mode, invoice_date, due_date,
              vehicle_number, eway_bill_number, po_reference, subtotal, cgst_total, sgst_total,
              igst_total, freight, round_off, grand_total, paid_amount, payment_status,
              amount_in_words, notes, created_at
            ) VALUES (
              $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
            ) ON CONFLICT (id) DO UPDATE SET
              paid_amount = EXCLUDED.paid_amount,
              payment_status = EXCLUDED.payment_status,
              notes = EXCLUDED.notes`,
            [
              so.id,
              so.invoiceNumber,
              validFyIds.has(so.fiscalYearId) ? so.fiscalYearId : null,
              so.contactId && validContactIds.has(so.contactId) ? so.contactId : null,
              so.customerName,
              so.customerGstin,
              so.placeOfSupply,
              so.stateCode,
              so.invoiceType,
              so.taxMode,
              so.invoiceDate,
              so.dueDate || null,
              so.vehicleNumber,
              so.ewayBillNumber,
              so.poReference,
              so.subtotal,
              so.cgstTotal,
              so.sgstTotal,
              so.igstTotal,
              so.freight,
              so.roundOff,
              so.grandTotal,
              so.paidAmount,
              so.paymentStatus,
              so.amountInWords,
              so.notes,
              so.createdAt,
            ],
          );

          for (const line of so.items) {
            await client.query(
              `INSERT INTO sales_order_items (
                id, sales_order_id, item_id, sku, item_name, hsn_code, unit,
                quantity, rate, taxable_value, gst_rate, cgst_amount, sgst_amount, igst_amount, line_total
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
              ON CONFLICT (id) DO NOTHING`,
              [
                line.id,
                so.id,
                line.itemId && validItemIds.has(line.itemId) ? line.itemId : null,
                line.sku,
                line.itemName,
                line.hsnCode,
                line.unit,
                line.quantity,
                line.rate,
                line.taxableValue,
                line.gstRate,
                line.cgstAmount,
                line.sgstAmount,
                line.igstAmount,
                line.lineTotal,
              ],
            );
          }
        }

        // 6. Purchase Orders & Items
        for (const po of db.purchaseOrders) {
          await client.query(
            `INSERT INTO purchase_orders (
              id, po_number, fiscal_year_id, contact_id, supplier_name, supplier_gstin,
              place_of_supply, order_date, expected_date, status, subtotal, cgst_total,
              sgst_total, igst_total, freight, grand_total, paid_amount, payment_status,
              notes, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
            ON CONFLICT (id) DO UPDATE SET
              status = EXCLUDED.status,
              paid_amount = EXCLUDED.paid_amount,
              payment_status = EXCLUDED.payment_status`,
            [
              po.id,
              po.poNumber,
              validFyIds.has(po.fiscalYearId) ? po.fiscalYearId : null,
              po.contactId && validContactIds.has(po.contactId) ? po.contactId : null,
              po.supplierName,
              po.supplierGstin,
              po.placeOfSupply,
              po.orderDate,
              po.expectedDate || null,
              po.status,
              po.subtotal,
              po.cgstTotal,
              po.sgstTotal,
              po.igstTotal,
              po.freight,
              po.grandTotal,
              po.paidAmount,
              po.paymentStatus,
              po.notes,
              po.createdAt,
            ],
          );

          for (const line of po.items) {
            await client.query(
              `INSERT INTO purchase_order_items (
                id, purchase_order_id, item_id, sku, item_name, hsn_code, unit,
                quantity, rate, gst_rate, tax_amount, line_total
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
              ON CONFLICT (id) DO NOTHING`,
              [
                line.id,
                po.id,
                line.itemId && validItemIds.has(line.itemId) ? line.itemId : null,
                line.sku,
                line.itemName,
                line.hsnCode,
                line.unit,
                line.quantity,
                line.rate,
                line.gstRate,
                line.taxAmount,
                line.lineTotal,
              ],
            );
          }
        }

        // 7. Customer POs, Items, and Dispatches
        for (const cpo of db.customerPos) {
          await client.query(
            `INSERT INTO customer_pos (
              id, customer_po_number, fiscal_year_id, contact_id, customer_name,
              po_date, delivery_date, status, total_value, source, notes, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            ON CONFLICT (id) DO UPDATE SET
              status = EXCLUDED.status,
              total_value = EXCLUDED.total_value`,
            [
              cpo.id,
              cpo.customerPoNumber,
              validFyIds.has(cpo.fiscalYearId) ? cpo.fiscalYearId : null,
              cpo.contactId && validContactIds.has(cpo.contactId) ? cpo.contactId : null,
              cpo.customerName,
              cpo.poDate,
              cpo.deliveryDate || null,
              cpo.status,
              cpo.totalValue,
              cpo.source,
              cpo.notes,
              cpo.createdAt,
            ],
          );

          for (const line of cpo.items) {
            await client.query(
              `INSERT INTO customer_po_items (
                id, customer_po_id, item_id, sku, item_name, hsn_code, unit,
                ordered_qty, dispatched_qty, rate, gst_rate
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
              ON CONFLICT (id) DO UPDATE SET
                dispatched_qty = EXCLUDED.dispatched_qty`,
              [
                line.id,
                cpo.id,
                line.itemId && validItemIds.has(line.itemId) ? line.itemId : null,
                line.sku,
                line.itemName,
                line.hsnCode,
                line.unit,
                line.orderedQty,
                line.dispatchedQty,
                line.rate,
                line.gstRate,
              ],
            );
          }

          for (const dsp of cpo.dispatches) {
            await client.query(
              `INSERT INTO customer_po_dispatches (
                id, customer_po_id, dispatch_number, dispatch_date, vehicle_number,
                sales_order_id, invoice_number, notes, items_json
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
              ON CONFLICT (id) DO UPDATE SET
                invoice_number = EXCLUDED.invoice_number,
                notes = EXCLUDED.notes,
                items_json = EXCLUDED.items_json`,
              [
                dsp.id,
                cpo.id,
                dsp.dispatchNumber,
                dsp.dispatchDate,
                dsp.vehicleNumber,
                dsp.salesOrderId && validSalesIds.has(dsp.salesOrderId) ? dsp.salesOrderId : null,
                dsp.invoiceNumber || null,
                dsp.notes,
                JSON.stringify(dsp.items || []),
              ],
            );
          }
        }

        // 8. Stock Adjustments
        for (const adj of db.stockAdjustments) {
          if (!validItemIds.has(adj.itemId)) continue;
          await client.query(
            `INSERT INTO stock_adjustments (
              id, item_id, sku, item_name, unit, adjustment_type, reason,
              quantity_change, stock_before, stock_after, reference_code, notes, created_by, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (id) DO NOTHING`,
            [
              adj.id,
              adj.itemId,
              adj.sku,
              adj.itemName,
              adj.unit || 'PCS',
              adj.adjustmentType,
              adj.reason,
              adj.quantityChange,
              adj.stockBefore,
              adj.stockAfter,
              adj.referenceCode,
              adj.notes,
              adj.createdBy,
              adj.createdAt,
            ],
          );
        }

        // 9. Payments
        for (const pay of db.payments) {
          await client.query(
            `INSERT INTO payments (
              id, receipt_number, fiscal_year_id, direction, contact_id, contact_name,
              order_type, order_id, order_number, payment_date, amount, mode,
              reference_no, notes, created_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
            ON CONFLICT (id) DO NOTHING`,
            [
              pay.id,
              pay.receiptNumber,
              validFyIds.has(pay.fiscalYearId) ? pay.fiscalYearId : null,
              pay.direction,
              pay.contactId && validContactIds.has(pay.contactId) ? pay.contactId : null,
              pay.contactName,
              pay.orderType,
              pay.orderId || null,
              pay.orderNumber,
              pay.paymentDate,
              pay.amount,
              pay.mode,
              pay.referenceNo,
              pay.notes,
              pay.createdAt,
            ],
          );
        }

        // 10. Processed Email POs
        for (const ep of db.processedEmailPos) {
          await client.query(
            `INSERT INTO processed_email_pos (
              id, email_subject, sender_email, received_at, extracted_po_number,
              extracted_customer_name, matched_contact_id, extracted_po_date,
              extracted_delivery_date, extracted_total, extracted_items_json,
              confidence, status, imported_customer_po_id, raw_snippet
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15)
            ON CONFLICT (id) DO UPDATE SET
              status = EXCLUDED.status,
              imported_customer_po_id = EXCLUDED.imported_customer_po_id`,
            [
              ep.id,
              ep.emailSubject,
              ep.senderEmail,
              ep.receivedAt,
              ep.extractedPoNumber,
              ep.extractedCustomerName,
              ep.matchedContactId && validContactIds.has(ep.matchedContactId)
                ? ep.matchedContactId
                : null,
              ep.extractedPoDate || null,
              ep.extractedDeliveryDate || null,
              ep.extractedTotal,
              JSON.stringify(ep.extractedItems || []),
              ep.confidence,
              ep.status,
              ep.importedCustomerPoId && validCpoIds.has(ep.importedCustomerPoId)
                ? ep.importedCustomerPoId
                : null,
              ep.rawSnippet,
            ],
          );
        }

        // Keep PostgreSQL SERIAL sequences aligned with max IDs across all 15 tables
        const seqTables = [
          'users',
          'company_profile',
          'fiscal_years',
          'contacts',
          'items',
          'sales_orders',
          'sales_order_items',
          'purchase_orders',
          'purchase_order_items',
          'customer_pos',
          'customer_po_items',
          'customer_po_dispatches',
          'stock_adjustments',
          'payments',
          'processed_email_pos',
        ];
        for (const tbl of seqTables) {
          await client.query(
            `SELECT CASE
               WHEN pg_get_serial_sequence($1, 'id') IS NOT NULL
               THEN setval(pg_get_serial_sequence($1, 'id'), COALESCE((SELECT MAX(id) FROM ${quoteIdent(schema)}.${quoteIdent(tbl)}), 1), true)
               ELSE NULL
             END`,
            [`${schema}.${tbl}`],
          );
        }

        await client.query('COMMIT');
      } catch (innerErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw innerErr;
      }

      const nowIso = new Date().toISOString();
      db.lastSyncedAt = nowIso;
      saveDb(db, tenantId, { skipHooks: true });
      const safeKey = normalizeTenantKey(tenantId);
      lastAutoSyncAtMap.set(safeKey, nowIso);
      lastAutoSyncErrorMap.set(safeKey, null);

      return {
        pushed: true,
        counts: {
          users: db.users.length,
          items: db.items.length,
          contacts: db.contacts.length,
          salesOrders: db.salesOrders.length,
          purchaseOrders: db.purchaseOrders.length,
          customerPos: db.customerPos.length,
          payments: db.payments.length,
          stockAdjustments: db.stockAdjustments.length,
          fiscalYears: db.fiscalYears.length,
          processedEmailPos: db.processedEmailPos.length,
        },
        lastSyncedAt: nowIso,
      };
    });
  } catch (err: unknown) {
    throw new Error(formatPgError(err));
  }
}

export function scheduleAutoPostgresSync(tenantId: string, state: DatabaseState): void {
  const safeId = normalizeTenantKey(tenantId);
  const { meta } = resolveEffectiveConnection(safeId);
  if (!meta || !meta.autoSync || !meta.host || !meta.database) return;

  autoSyncPending.set(safeId, state);
  const existingTimer = autoSyncTimers.get(safeId);
  if (existingTimer) clearTimeout(existingTimer);

  const timer = setTimeout(() => {
    autoSyncTimers.delete(safeId);
    void flushAutoPostgresSync(safeId);
  }, 2500);
  autoSyncTimers.set(safeId, timer);
}

async function flushAutoPostgresSync(safeId: string): Promise<void> {
  if (autoSyncInFlight.has(safeId)) return;
  const state = autoSyncPending.get(safeId);
  if (!state) return;
  autoSyncPending.delete(safeId);

  const { meta } = resolveEffectiveConnection(safeId);
  if (!meta || !meta.autoSync || !meta.host || !meta.database) return;

  autoSyncInFlight.add(safeId);
  try {
    await pushToPostgres(state, safeId);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Auto-sync to PostgreSQL failed.';
    lastAutoSyncErrorMap.set(safeId, msg);
  } finally {
    autoSyncInFlight.delete(safeId);
    if (autoSyncPending.has(safeId)) {
      const nextTimer = setTimeout(() => {
        autoSyncTimers.delete(safeId);
        void flushAutoPostgresSync(safeId);
      }, 2000);
      autoSyncTimers.set(safeId, nextTimer);
    }
  }
}
