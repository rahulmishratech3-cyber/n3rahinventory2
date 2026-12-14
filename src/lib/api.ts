import type {
  AuthCompanyOption,
  AuthSessionResponse,
  CompanyProfile,
  Contact,
  CustomerPo,
  DashboardSummary,
  FiscalYear,
  Item,
  Payment,
  ProcessedEmailPo,
  PurchaseOrder,
  SalesOrder,
  StockAdjustment,
  TenantSummary,
  UserRecord,
} from '../types';
import { generateLocalDownloadPayload, handleLocalApiRequest } from './localErpEngine';

interface AndroidBridgeWindow extends Window {
  Capacitor?: { isNativePlatform?: () => boolean };
  N3rahAndroid?: {
    saveFile?: (base64: string, filename: string, mimeType: string) => boolean;
    printPage?: () => void;
  };
}

const REMOTE_SERVER_URL_KEY = 'n3rah_android_server_url';

// Bearer session token is kept strictly in JS/React memory (never written to localStorage or sessionStorage).
let memoryAuthToken = '';
let unauthorizedHandler: (() => void) | null = null;

export function isAndroidAppRuntime(): boolean {
  const win = typeof window !== 'undefined' ? (window as AndroidBridgeWindow) : undefined;
  return (
    import.meta.env.VITE_ANDROID_STANDALONE === 'true' ||
    Boolean(win?.Capacitor?.isNativePlatform?.())
  );
}

export function getRemoteServerUrl(): string {
  try {
    return (localStorage.getItem(REMOTE_SERVER_URL_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setRemoteServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    try {
      localStorage.removeItem(REMOTE_SERVER_URL_KEY);
    } catch {
      // ignore
    }
    return '';
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid server URL starting with https:// or http://');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Server URL must start with https:// or http://');
  }
  const normalized = parsed.origin + parsed.pathname.replace(/\/+$/, '');
  try {
    localStorage.setItem(REMOTE_SERVER_URL_KEY, normalized);
  } catch {
    // ignore
  }
  return normalized;
}

export function isUsingOfflineEngine(): boolean {
  return isAndroidAppRuntime() && !getRemoteServerUrl();
}

function resolveApiUrl(url: string): string {
  const remoteBase = isAndroidAppRuntime() ? getRemoteServerUrl() : '';
  if (remoteBase && url.startsWith('/')) {
    return `${remoteBase}${url}`;
  }
  return url;
}

export function getAuthToken(): string {
  return memoryAuthToken;
}

export function setAuthToken(token: string): void {
  memoryAuthToken = token || '';
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function saveBlobOrAndroidFile(blob: Blob, filename: string, mimeType: string): Promise<void> {
  const win = typeof window !== 'undefined' ? (window as AndroidBridgeWindow) : undefined;
  if (win?.N3rahAndroid?.saveFile) {
    return blob.arrayBuffer().then((buf) => {
      const b64 = bytesToBase64(new Uint8Array(buf));
      const saved = win.N3rahAndroid?.saveFile?.(b64, filename, mimeType);
      if (!saved) {
        throw new Error('Could not save file to Android Downloads folder.');
      }
    });
  }
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return Promise.resolve();
}

async function request<T>(
  url: string,
  options?: RequestInit,
  opts?: { skipAuthRedirect?: boolean },
): Promise<T> {
  if (isUsingOfflineEngine()) {
    try {
      return await handleLocalApiRequest<T>(url, options, memoryAuthToken);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Offline request failed';
      if (
        !opts?.skipAuthRedirect &&
        memoryAuthToken &&
        (msg.includes('Sign in required') || msg.includes('Session expired'))
      ) {
        memoryAuthToken = '';
        unauthorizedHandler?.();
      }
      throw new Error(msg);
    }
  }

  const res = await fetch(resolveApiUrl(url), {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(memoryAuthToken ? { Authorization: `Bearer ${memoryAuthToken}` } : {}),
      ...(options?.headers || {}),
    },
  });
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  let data: unknown = null;
  let parsedJson = false;
  if (text) {
    try {
      data = JSON.parse(text);
      parsedJson = true;
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !opts?.skipAuthRedirect && memoryAuthToken) {
      memoryAuthToken = '';
      unauthorizedHandler?.();
    }
    const msg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  if (text && !parsedJson && !contentType.includes('application/json')) {
    throw new Error('Server returned an unexpected response format. Please reload and try again.');
  }
  return data as T;
}

async function authenticatedDownload(
  url: string,
  fallbackFilename: string,
  localType: 'pg_sync_sql' | 'pg_schema_sql' | 'backup_json' | `local_snapshot:${string}`,
): Promise<void> {
  if (isUsingOfflineEngine()) {
    const payload = await generateLocalDownloadPayload(localType, memoryAuthToken);
    const blob = new Blob([payload.content], { type: `${payload.mimeType};charset=utf-8` });
    await saveBlobOrAndroidFile(blob, payload.filename, payload.mimeType);
    return;
  }

  const res = await fetch(resolveApiUrl(url), {
    headers: {
      ...(memoryAuthToken ? { Authorization: `Bearer ${memoryAuthToken}` } : {}),
    },
  });
  if (!res.ok) {
    if (res.status === 401 && memoryAuthToken) {
      memoryAuthToken = '';
      unauthorizedHandler?.();
    }
    let msg = `Download failed (${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson?.error) msg = errJson.error;
    } catch {
      // ignore non-json error
    }
    throw new Error(msg);
  }
  const disposition = res.headers.get('content-disposition') || '';
  const match = /filename="?([^";\n]+)"?/i.exec(disposition);
  const filename = match?.[1] || fallbackFilename;
  const mimeType = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
  const blob = await res.blob();
  await saveBlobOrAndroidFile(blob, filename, mimeType);
}

export interface BootstrapResponse {
  activeTenantId: string;
  currentUser: UserRecord;
  tenants: TenantSummary[];
  companyProfile: CompanyProfile;
  fiscalYears: FiscalYear[];
  activeFiscalYear: FiscalYear;
  users: UserRecord[];
  lastSyncedAt: string | null;
}

export const api = {
  // Public authentication endpoints
  getAuthCompanies: () =>
    request<{ companies: AuthCompanyOption[]; defaultTenantId: string }>(
      '/api/auth/companies',
      undefined,
      { skipAuthRedirect: true },
    ),
  setupAdmin: (payload: {
    tenantId: string;
    username: string;
    fullName?: string;
    email?: string;
    password: string;
  }) =>
    request<AuthSessionResponse>(
      '/api/auth/setup',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { skipAuthRedirect: true },
    ),
  login: (payload: { tenantId: string; username: string; password: string }) =>
    request<AuthSessionResponse>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { skipAuthRedirect: true },
    ),
  logout: async () => {
    try {
      await request<{ loggedOut: boolean }>(
        '/api/auth/logout',
        { method: 'POST' },
        { skipAuthRedirect: true },
      );
    } finally {
      memoryAuthToken = '';
    }
  },
  getMe: () => request<{ tenantId: string; user: UserRecord }>('/api/auth/me'),

  // Tenant / Firm management
  getTenants: () =>
    request<{ tenants: TenantSummary[]; defaultTenantId: string }>('/api/tenants'),
  createTenant: (payload: {
    name: string;
    gstin?: string;
    pan?: string;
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
  }) =>
    request<TenantSummary>('/api/tenants', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteTenant: (id: string) =>
    request<{ deleted: boolean; nextDefaultTenantId: string }>(
      `/api/tenants/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  bootstrap: () => request<BootstrapResponse>('/api/bootstrap'),
  dashboard: (fiscalYearId?: number) =>
    request<DashboardSummary>(
      fiscalYearId ? `/api/dashboard?fiscalYearId=${fiscalYearId}` : '/api/dashboard',
    ),

  updateCompanyProfile: (payload: Partial<CompanyProfile>) =>
    request<CompanyProfile>('/api/company-profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  createFiscalYear: (payload: { label: string; startDate: string; endDate: string }) =>
    request<FiscalYear>('/api/fiscal-years', { method: 'POST', body: JSON.stringify(payload) }),
  activateFiscalYear: (id: number) =>
    request<FiscalYear[]>(`/api/fiscal-years/${id}/activate`, { method: 'POST' }),
  closeFiscalYear: (id: number) =>
    request<FiscalYear>(`/api/fiscal-years/${id}/close`, { method: 'POST' }),

  createUser: (payload: {
    username: string;
    email: string;
    fullName: string;
    role: 'admin' | 'user';
    password: string;
  }) => request<UserRecord>('/api/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUserPassword: (id: number, password: string) =>
    request<{ updated: boolean; user: UserRecord }>(`/api/users/${id}/password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  toggleUserStatus: (id: number, isActive: boolean) =>
    request<UserRecord>(`/api/users/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    }),
  verifyUser: (payload: { username: string; password: string }) =>
    request<{ user: UserRecord }>('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getItems: () => request<Item[]>('/api/items'),
  createItem: (payload: Partial<Item>) =>
    request<Item>('/api/items', { method: 'POST', body: JSON.stringify(payload) }),
  updateItem: (id: number, payload: Partial<Item>) =>
    request<Item>(`/api/items/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteItem: (id: number) =>
    request<{ deleted: boolean }>(`/api/items/${id}`, { method: 'DELETE' }),
  bulkImportItems: (rows: Record<string, unknown>[]) =>
    request<{ created: number; updated: number; total: number }>('/api/items/bulk-import', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),

  getStockAdjustments: () => request<StockAdjustment[]>('/api/stock-adjustments'),
  createStockAdjustment: (payload: {
    itemId: number;
    adjustmentType: 'IN' | 'OUT';
    reason: string;
    quantity: number;
    referenceCode?: string;
    notes?: string;
  }) =>
    request<{ adjustment: StockAdjustment; item: Item }>('/api/stock-adjustments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getContacts: () => request<Contact[]>('/api/contacts'),
  createContact: (payload: Partial<Contact>) =>
    request<Contact>('/api/contacts', { method: 'POST', body: JSON.stringify(payload) }),
  updateContact: (id: number, payload: Partial<Contact>) =>
    request<Contact>(`/api/contacts/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteContact: (id: number) =>
    request<{ deleted: boolean }>(`/api/contacts/${id}`, { method: 'DELETE' }),
  bulkImportContacts: (rows: Record<string, unknown>[]) =>
    request<{ created: number }>('/api/contacts/bulk-import', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),
  searchGstTaxpayer: (query: string) =>
    request<import('../types').GstLookupResponse>('/api/gst/search-taxpayer', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  getSales: () => request<SalesOrder[]>('/api/sales'),
  createSale: (payload: Record<string, unknown>) =>
    request<SalesOrder>('/api/sales', { method: 'POST', body: JSON.stringify(payload) }),

  getPurchases: () => request<PurchaseOrder[]>('/api/purchases'),
  createPurchase: (payload: Record<string, unknown>) =>
    request<PurchaseOrder>('/api/purchases', { method: 'POST', body: JSON.stringify(payload) }),
  receivePurchase: (id: number) =>
    request<PurchaseOrder>(`/api/purchases/${id}/receive`, { method: 'POST' }),

  getCustomerPos: () => request<CustomerPo[]>('/api/customer-pos'),
  createCustomerPo: (payload: Record<string, unknown>) =>
    request<CustomerPo>('/api/customer-pos', { method: 'POST', body: JSON.stringify(payload) }),
  dispatchCustomerPo: (
    id: number,
    payload: {
      dispatchDate: string;
      vehicleNumber: string;
      notes: string;
      createInvoice: boolean;
      items: { customerPoItemId: number; qtyDispatched: number }[];
    },
  ) =>
    request<{
      customerPo: CustomerPo;
      dispatch: CustomerPo['dispatches'][number];
      generatedSalesOrder: SalesOrder | null;
    }>(`/api/customer-pos/${id}/dispatch`, { method: 'POST', body: JSON.stringify(payload) }),

  getPayments: () => request<Payment[]>('/api/payments'),
  createPayment: (payload: Record<string, unknown>) =>
    request<Payment>('/api/payments', { method: 'POST', body: JSON.stringify(payload) }),

  getEmailPos: () => request<ProcessedEmailPo[]>('/api/email-pos'),
  parsePoWithAi: (payload: {
    rawText?: string;
    fileBase64?: string;
    mimeType?: string;
    emailSubject?: string;
    senderEmail?: string;
  }) =>
    request<ProcessedEmailPo>('/api/ai/parse-po', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importEmailPo: (id: number) =>
    request<{ emailPo: ProcessedEmailPo; customerPo: CustomerPo }>(`/api/email-pos/${id}/import`, {
      method: 'POST',
    }),
  dismissEmailPo: (id: number) =>
    request<ProcessedEmailPo>(`/api/email-pos/${id}/dismiss`, { method: 'POST' }),

  downloadPostgresSyncSql: () =>
    authenticatedDownload('/api/postgres/sync-sql', 'n3rah_book_pg_sync.sql', 'pg_sync_sql'),
  downloadPostgresSchemaSql: () =>
    authenticatedDownload('/api/postgres/schema', 'n3rah_book_schema.sql', 'pg_schema_sql'),
  downloadBackupJson: () =>
    authenticatedDownload('/api/backup/export', 'n3rah_book_backup.json', 'backup_json'),
  downloadBothBackups: async () => {
    await authenticatedDownload('/api/backup/export', 'n3rah_book_backup.json', 'backup_json');
    await new Promise((r) => setTimeout(r, 300));
    await authenticatedDownload('/api/postgres/sync-sql', 'n3rah_book_pg_sync.sql', 'pg_sync_sql');
  },

  listLocalBackups: () =>
    request<import('../types').LocalBackupSnapshotMeta[]>('/api/backup/local-list'),
  runDualBackup: (label?: string) =>
    request<import('../types').DualBackupResult>('/api/backup/dual', {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),
  downloadLocalBackup: (id: string, filename: string) =>
    authenticatedDownload(
      `/api/backup/local/${encodeURIComponent(id)}/download`,
      filename,
      `local_snapshot:${id}`,
    ),
  restoreLocalBackup: (id: string) =>
    request<{ restored: boolean; itemsCount: number; contactsCount: number; salesCount: number }>(
      `/api/backup/local/${encodeURIComponent(id)}/restore`,
      { method: 'POST' },
    ),
  deleteLocalBackup: (id: string) =>
    request<{ deleted: boolean }>(`/api/backup/local/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  restoreBackup: (snapshot: Record<string, unknown>) =>
    request<{ restored: boolean; itemsCount: number; contactsCount: number; salesCount: number }>(
      '/api/backup/restore',
      { method: 'POST', body: JSON.stringify(snapshot) },
    ),
  resetSeed: () => request<{ reset: boolean }>('/api/backup/reset', { method: 'POST' }),

  getPostgresConfig: () => request<import('../types').PostgresConfigPublic>('/api/postgres/config'),
  updatePostgresConfig: (payload: {
    connectionString?: string;
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    password?: string;
    schema?: string;
    ssl?: boolean;
    autoSync?: boolean;
  }) =>
    request<import('../types').PostgresConfigPublic>('/api/postgres/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  clearPostgresConfig: () =>
    request<import('../types').PostgresConfigPublic>('/api/postgres/config', {
      method: 'DELETE',
    }),
  testPostgresConnection: () =>
    request<import('../types').PostgresTestResult>('/api/postgres/test', { method: 'POST' }),
  pullFromPostgres: (payload: {
    mode: 'merge' | 'replace';
    scope: 'all' | 'inventory_only';
    customItemsTable?: string;
  }) =>
    request<import('../types').PostgresPullResult>('/api/postgres/pull', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pushToPostgres: () =>
    request<import('../types').PostgresPushResult>('/api/postgres/push', { method: 'POST' }),
};
