import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CheckCircle2,
  Database,
  Download,
  FileUp,
  HardDriveDownload,
  History,
  Loader2,
  Mail,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { api, isUsingOfflineEngine } from '../lib/api';
import { formatDate, formatINR } from '../lib/format';
import type {
  CompanyProfile,
  DualBackupResult,
  LocalBackupSnapshotMeta,
  PostgresConfigPublic,
  PostgresTestResult,
  ProcessedEmailPo,
} from '../types';

interface AutomationsViewProps {
  emailPos: ProcessedEmailPo[];
  company: CompanyProfile;
  lastSyncedAt: string | null;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

const SAMPLE_PO_EMAIL = `Subject: Purchase Order #KIA/PO/26-27/1205 — Q4 Plant Maintenance Spares
From: purchase@kaveriautomation.com

Dear N3RAH Precision Team,

Please treat this email as our firm Purchase Order #KIA/PO/26-27/1205 dated 2026-12-08 for Kaveri Industrial Automation (Chennai, Tamil Nadu).

Line Items:
1. CNC Machined SS304 Weld Neck Flange 100mm (SKU: SS304-FLG-100) — Qty: 45 PCS @ Rs. 1,650.00/PC + 18% GST
2. Forged Brass Non-Return Check Valve 25mm (SKU: BRS-VLV-25MM) — Qty: 30 PCS @ Rs. 780.00/PC + 18% GST
3. Virgin PTFE Ring Gasket DN150 3mm Thick — Qty: 40 SET @ Rs. 340.00/SET + 12% GST

Delivery required at Ambattur Industrial Estate Plant by 2026-12-24.
Regards,
Suresh Subramanian`;

export function AutomationsView({
  emailPos,
  company,
  lastSyncedAt,
  onRefresh,
  onNotify,
}: AutomationsViewProps) {
  // AI PO Parser state
  const [rawText, setRawText] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [uploadedFile, setUploadedFile] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const [parsing, setParsing] = useState(false);
  const [importingId, setImportingId] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const poFileInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  // Live PostgreSQL Connection & Sync state
  const [pgInputMode, setPgInputMode] = useState<'fields' | 'uri'>('fields');
  const [pgConfig, setPgConfig] = useState<PostgresConfigPublic | null>(null);
  const [pgHost, setPgHost] = useState('localhost');
  const [pgPort, setPgPort] = useState('5432');
  const [pgDatabase, setPgDatabase] = useState('');
  const [pgUser, setPgUser] = useState('postgres');
  const [pgPassword, setPgPassword] = useState('');
  const [pgSchema, setPgSchema] = useState('public');
  const [pgSsl, setPgSsl] = useState(false);
  const [pgAutoSync, setPgAutoSync] = useState(false);
  const [pgUri, setPgUri] = useState('');

  const [pgSaving, setPgSaving] = useState(false);
  const [pgTesting, setPgTesting] = useState(false);
  const [pgPulling, setPgPulling] = useState(false);
  const [pgPushing, setPgPushing] = useState(false);
  const [pgTestResult, setPgTestResult] = useState<PostgresTestResult | null>(null);
  const [pgError, setPgError] = useState<string | null>(null);

  // Dual Backup & Local Snapshot History state
  const [dualBackingUp, setDualBackingUp] = useState(false);
  const [downloadingBoth, setDownloadingBoth] = useState(false);
  const [lastDualResult, setLastDualResult] = useState<DualBackupResult | null>(null);
  const [localBackups, setLocalBackups] = useState<LocalBackupSnapshotMeta[]>([]);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoringSnapshotId, setRestoringSnapshotId] = useState<string | null>(null);
  const offlineMode = isUsingOfflineEngine();

  // Pull / Restore options
  const [pullScope, setPullScope] = useState<'all' | 'inventory_only'>('all');
  const [pullMode, setPullMode] = useState<'replace' | 'merge'>('replace');
  const [customItemsTable, setCustomItemsTable] = useState('');

  async function refreshBackupHistory() {
    try {
      const list = await api.listLocalBackups();
      setLocalBackups(list);
    } catch {
      // Ignore transient errors
    }
  }

  useEffect(() => {
    api
      .getPostgresConfig()
      .then((cfg) => {
        setPgConfig(cfg);
        setPgHost(cfg.host || 'localhost');
        setPgPort(String(cfg.port || 5432));
        setPgDatabase(cfg.database || '');
        setPgUser(cfg.user || 'postgres');
        setPgSchema(cfg.schema || 'public');
        setPgSsl(Boolean(cfg.ssl));
        setPgAutoSync(Boolean(cfg.autoSync));
      })
      .catch(() => {});
    void refreshBackupHistory();
  }, []);

  async function savePgConfigInternal(): Promise<PostgresConfigPublic> {
    const payload =
      pgInputMode === 'uri'
        ? {
            connectionString: pgUri.trim(),
            schema: pgSchema.trim() || 'public',
            ssl: pgSsl,
            autoSync: pgAutoSync,
          }
        : {
            host: pgHost.trim(),
            port: Number(pgPort) || 5432,
            database: pgDatabase.trim(),
            user: pgUser.trim() || 'postgres',
            password: pgPassword || undefined,
            schema: pgSchema.trim() || 'public',
            ssl: pgSsl,
            autoSync: pgAutoSync,
          };

    const updated = await api.updatePostgresConfig(payload);
    setPgConfig(updated);
    setPgHost(updated.host);
    setPgPort(String(updated.port));
    setPgDatabase(updated.database);
    setPgUser(updated.user);
    setPgSchema(updated.schema);
    setPgSsl(updated.ssl);
    setPgAutoSync(Boolean(updated.autoSync));
    if (pgInputMode === 'uri') {
      setPgUri('');
      setPgInputMode('fields');
    } else {
      setPgPassword('');
    }
    return updated;
  }

  async function handleRunDualBackup() {
    setDualBackingUp(true);
    setPgError(null);
    try {
      if (
        !offlineMode &&
        ((pgInputMode === 'uri' && pgUri.trim().length > 0) ||
          (pgInputMode === 'fields' && pgHost.trim() && pgDatabase.trim() && pgPassword))
      ) {
        await savePgConfigInternal();
      }
      const res = await api.runDualBackup(
        offlineMode ? 'Android Dual Backup (Local + PG SQL)' : 'Dual Backup (Local + PostgreSQL)',
      );
      setLastDualResult(res);
      await refreshBackupHistory();

      if (offlineMode) {
        await api.downloadBothBackups();
        onNotify(
          'Saved local backup snapshot + exported both Local (.json) and PostgreSQL (.sql) files to Downloads/N3RAH BOOK/',
        );
      } else if (res.postgresSynced) {
        onNotify(`Dual backup complete: Local snapshot saved & synced to PostgreSQL!`);
        await onRefresh();
      } else {
        onNotify(`Local backup saved (${res.localBackup.filename}). ${res.postgresMessage}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Dual backup failed';
      setPgError(msg);
      onNotify(msg, 'error');
    } finally {
      setDualBackingUp(false);
    }
  }

  async function handleDownloadBothFiles() {
    setDownloadingBoth(true);
    try {
      await api.downloadBothBackups();
      onNotify('Downloaded both Local JSON backup and PostgreSQL Sync (.sql) backup');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Download failed', 'error');
    } finally {
      setDownloadingBoth(false);
    }
  }

  async function handleRestoreLocalSnapshot(snap: LocalBackupSnapshotMeta) {
    setRestoringSnapshotId(snap.id);
    try {
      const res = await api.restoreLocalBackup(snap.id);
      setConfirmRestoreId(null);
      onNotify(
        `Restored local snapshot (${res.itemsCount} items, ${res.contactsCount} contacts, ${res.salesCount} invoices)`,
      );
      await refreshBackupHistory();
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to restore local backup', 'error');
    } finally {
      setRestoringSnapshotId(null);
    }
  }

  async function handleDeleteLocalSnapshot(id: string) {
    try {
      await api.deleteLocalBackup(id);
      await refreshBackupHistory();
      onNotify('Deleted local backup snapshot');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete snapshot', 'error');
    }
  }

  async function handleSavePgConfig(e: React.FormEvent) {
    e.preventDefault();
    setPgSaving(true);
    setPgError(null);
    try {
      const updated = await savePgConfigInternal();
      onNotify(`Saved PostgreSQL target ${updated.host}:${updated.port}/${updated.database}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save PostgreSQL settings';
      setPgError(msg);
      onNotify(msg, 'error');
    } finally {
      setPgSaving(false);
    }
  }

  async function handleTestPgConnection() {
    setPgTesting(true);
    setPgError(null);
    try {
      // Save any pending edits in the form before testing
      if (
        (pgInputMode === 'uri' && pgUri.trim().length > 0) ||
        (pgInputMode === 'fields' && pgHost.trim() && pgDatabase.trim())
      ) {
        await savePgConfigInternal();
      }
      const res = await api.testPostgresConnection();
      setPgTestResult(res);
      if (res.detectedInventoryTable && !customItemsTable) {
        setCustomItemsTable(res.detectedInventoryTable);
      }
      onNotify(`Connected to PostgreSQL (${res.database}) — ${res.tables.length} tables detected`);
    } catch (err: unknown) {
      setPgTestResult(null);
      const msg = err instanceof Error ? err.message : 'PostgreSQL connection failed';
      setPgError(msg);
      onNotify(msg, 'error');
    } finally {
      setPgTesting(false);
    }
  }

  async function handlePullFromPostgres() {
    setPgPulling(true);
    setPgError(null);
    try {
      if (
        (pgInputMode === 'uri' && pgUri.trim().length > 0) ||
        (pgInputMode === 'fields' && pgHost.trim() && pgDatabase.trim() && (pgPassword || !pgConfig?.configured))
      ) {
        await savePgConfigInternal();
      }
      const res = await api.pullFromPostgres({
        mode: pullMode,
        scope: pullScope,
        customItemsTable: customItemsTable.trim() || undefined,
      });
      const summaryParts = [
        res.counts.users ? `${res.counts.users} users` : null,
        `${res.counts.items} items`,
        res.counts.contacts ? `${res.counts.contacts} contacts` : null,
        res.counts.salesOrders ? `${res.counts.salesOrders} invoices` : null,
        res.counts.purchaseOrders ? `${res.counts.purchaseOrders} POs` : null,
        res.counts.customerPos ? `${res.counts.customerPos} customer POs` : null,
        res.counts.payments ? `${res.counts.payments} payments` : null,
        res.counts.processedEmailPos ? `${res.counts.processedEmailPos} email POs` : null,
      ].filter(Boolean);
      onNotify(`Restored from PostgreSQL (15 tables): ${summaryParts.join(', ')}`);
      await onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to restore from PostgreSQL';
      setPgError(msg);
      onNotify(msg, 'error');
    } finally {
      setPgPulling(false);
    }
  }

  async function handlePushToPostgres() {
    setPgPushing(true);
    setPgError(null);
    try {
      if (
        (pgInputMode === 'uri' && pgUri.trim().length > 0) ||
        (pgInputMode === 'fields' && pgHost.trim() && pgDatabase.trim() && (pgPassword || !pgConfig?.configured))
      ) {
        await savePgConfigInternal();
      }
      const res = await api.pushToPostgres();
      onNotify(
        `Synced all 15 tables to PostgreSQL: ${res.counts.users} users, ${res.counts.items} items, ${res.counts.contacts} contacts, ${res.counts.salesOrders} invoices, ${res.counts.payments} payments`,
      );
      await onRefresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to push data to PostgreSQL';
      setPgError(msg);
      onNotify(msg, 'error');
    } finally {
      setPgPushing(false);
    }
  }

  async function handlePoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      onNotify('File exceeds 8 MB limit.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setUploadedFile({
        name: file.name,
        mimeType: file.type || 'application/pdf',
        base64,
      });
      if (!emailSubject) setEmailSubject(`PO Document: ${file.name}`);
    };
    reader.readAsDataURL(file);
  }

  async function handleRunAiParser(e: React.FormEvent) {
    e.preventDefault();
    if (!rawText.trim() && !uploadedFile) {
      onNotify('Paste PO email text or attach a PDF/image PO document first.', 'error');
      return;
    }
    setParsing(true);
    try {
      const parsed = await api.parsePoWithAi({
        rawText: rawText.trim() || undefined,
        fileBase64: uploadedFile?.base64,
        mimeType: uploadedFile?.mimeType,
        emailSubject: emailSubject || 'Incoming Purchase Order',
        senderEmail: senderEmail || 'buyer@client.in',
      });
      onNotify(
        `AI extracted PO ${parsed.extractedPoNumber} (${parsed.extractedItems.length} line items)`,
      );
      setRawText('');
      setEmailSubject('');
      setSenderEmail('');
      setUploadedFile(null);
      if (poFileInputRef.current) poFileInputRef.current.value = '';
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'AI PO parsing failed', 'error');
    } finally {
      setParsing(false);
    }
  }

  async function handleImportPo(id: number) {
    setImportingId(id);
    try {
      const res = await api.importEmailPo(id);
      onNotify(`Imported ${res.customerPo.customerPoNumber} into Customer POs`);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      setImportingId(null);
    }
  }

  async function handleDismissPo(id: number) {
    try {
      await api.dismissEmailPo(id);
      onNotify('Dismissed parsed email PO');
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Dismiss failed', 'error');
    }
  }

  async function handleRestoreBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoring(true);
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await api.restoreBackup(json);
      onNotify(
        `Restored backup (${res.itemsCount} items, ${res.contactsCount} contacts, ${res.salesCount} invoices)`,
      );
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Backup restore failed', 'error');
    } finally {
      setRestoring(false);
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  }

  return (
    <div className="space-y-6">
      {/* Dual Backup Control Bar (Local + PostgreSQL) */}
      <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-blue-700" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Dual Backup — Local Storage + PostgreSQL
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {offlineMode
                ? 'One tap saves a local on-device snapshot and exports both Local (.json) and PostgreSQL (.sql) backups to Downloads/N3RAH BOOK/. Connect to your N3RAH Server on the Login screen for live automatic PostgreSQL sync.'
                : 'Keep every firm safely backed up in both local disk snapshots and your PostgreSQL database at the same time.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={dualBackingUp}
              onClick={handleRunDualBackup}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              {dualBackingUp ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              {dualBackingUp ? 'Backing Up Both...' : 'Backup Now (Local + PostgreSQL)'}
            </button>
            <button
              type="button"
              disabled={downloadingBoth}
              onClick={handleDownloadBothFiles}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              {downloadingBoth ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Download Both (.json + .sql)
            </button>
          </div>
        </div>

        {lastDualResult && (
          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-blue-200/70 pt-3 text-xs sm:grid-cols-2">
            <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-white px-3 py-2 text-emerald-900">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
              <div>
                <div className="font-semibold">Local Snapshot Saved</div>
                <div className="font-mono text-[11px] text-slate-600">
                  {lastDualResult.localBackup.filename} ({lastDualResult.localBackup.itemsCount}{' '}
                  items, {lastDualResult.localBackup.salesCount} invoices)
                </div>
              </div>
            </div>
            <div
              className={`flex items-start gap-2 rounded-md border px-3 py-2 ${
                lastDualResult.postgresSynced
                  ? 'border-emerald-200 bg-white text-emerald-900'
                  : 'border-amber-200 bg-white text-amber-900'
              }`}
            >
              <Database
                className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                  lastDualResult.postgresSynced ? 'text-emerald-700' : 'text-amber-600'
                }`}
              />
              <div>
                <div className="font-semibold">
                  {lastDualResult.postgresSynced ? 'PostgreSQL Backup Synced' : 'PostgreSQL Backup'}
                </div>
                <div className="text-[11px] text-slate-600">{lastDualResult.postgresMessage}</div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Live PostgreSQL Database Connection, Restore & Two-Way Sync */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-blue-700" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                PostgreSQL Live Connection &amp; Inventory Restore
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Edit your PostgreSQL database connection to directly restore all existing inventory,
              contacts, and invoices into N3RAH BOOK, or mirror every local change to PostgreSQL.
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5 self-start shrink-0">
            <button
              type="button"
              onClick={() => setPgInputMode('fields')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                pgInputMode === 'fields'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Connection Fields
            </button>
            <button
              type="button"
              onClick={() => setPgInputMode('uri')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                pgInputMode === 'uri'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Connection URI
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Editable PostgreSQL Connection Form */}
          <form onSubmit={handleSavePgConfig} className="space-y-3.5 lg:col-span-7">
            {pgInputMode === 'uri' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    PostgreSQL Connection String *
                  </label>
                  <input
                    type="password"
                    value={pgUri}
                    onChange={(e) => setPgUri(e.target.value)}
                    placeholder="postgresql://postgres:password@localhost:5432/your_database"
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Supports local PostgreSQL, LAN servers, Neon, Supabase, RDS, and Cloud SQL
                    URIs. Password stays strictly in server memory.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Schema</label>
                    <input
                      value={pgSchema}
                      onChange={(e) => setPgSchema(e.target.value)}
                      placeholder="public"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <label className="flex items-center gap-2 pt-5 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={pgSsl}
                      onChange={(e) => setPgSsl(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Require SSL (enable for cloud PostgreSQL)
                  </label>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-blue-900">
                  <input
                    type="checkbox"
                    checked={pgAutoSync}
                    onChange={(e) => setPgAutoSync(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Auto-Sync every local save to PostgreSQL (Dual Storage: Local + PostgreSQL)
                </label>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="sm:col-span-6">
                    <label className="block text-xs font-medium text-slate-700">Host / IP *</label>
                    <input
                      required
                      value={pgHost}
                      onChange={(e) => setPgHost(e.target.value)}
                      placeholder="localhost or 192.168.1.10"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700">Port *</label>
                    <input
                      required
                      type="number"
                      value={pgPort}
                      onChange={(e) => setPgPort(e.target.value)}
                      placeholder="5432"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-medium text-slate-700">
                      Database Name *
                    </label>
                    <input
                      required
                      value={pgDatabase}
                      onChange={(e) => setPgDatabase(e.target.value)}
                      placeholder="n3rah_book"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <label className="block text-xs font-medium text-slate-700">Username *</label>
                    <input
                      required
                      value={pgUser}
                      onChange={(e) => setPgUser(e.target.value)}
                      placeholder="postgres"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block text-xs font-medium text-slate-700">
                      Password{' '}
                      {pgConfig?.hasPassword && (
                        <span className="font-normal text-emerald-700">(loaded in session)</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={pgPassword}
                      onChange={(e) => setPgPassword(e.target.value)}
                      placeholder={
                        pgConfig?.hasPassword ? 'Leave blank to keep current' : 'Enter DB password'
                      }
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-xs font-medium text-slate-700">Schema</label>
                    <input
                      value={pgSchema}
                      onChange={(e) => setPgSchema(e.target.value)}
                      placeholder="public"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-2 pt-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={pgSsl}
                        onChange={(e) => setPgSsl(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                      Use SSL / TLS (required for cloud PostgreSQL)
                    </label>
                    <span className="text-[11px] text-slate-400">
                      Last sync: {lastSyncedAt ? formatDate(lastSyncedAt) : 'Not synced yet'}
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-blue-900">
                    <input
                      type="checkbox"
                      checked={pgAutoSync}
                      onChange={(e) => setPgAutoSync(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Auto-Sync every local save to PostgreSQL (Dual Storage: Local + PostgreSQL)
                  </label>
                  {pgConfig?.lastAutoSyncError && (
                    <div className="text-[11px] text-amber-700">
                      Last background sync note: {pgConfig.lastAutoSyncError}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={pgSaving}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                {pgSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                Save Connection
              </button>
              <button
                type="button"
                disabled={pgTesting}
                onClick={handleTestPgConnection}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                {pgTesting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" />
                )}
                {pgTesting ? 'Connecting...' : 'Test & Inspect Tables'}
              </button>
            </div>

            {pgError && (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {pgError}
              </div>
            )}

            {pgTestResult && (
              <div className="rounded-md border border-emerald-200 bg-emerald-50/50 p-3 text-xs">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-emerald-900">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                  <span className="font-semibold">Connected to {pgTestResult.database}</span>
                  <span className="text-emerald-400">·</span>
                  <span className="font-mono text-[11px]">{pgTestResult.serverVersion}</span>
                </div>
                {pgTestResult.tables.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-slate-700">
                    {pgTestResult.tables.slice(0, 15).map((t) => (
                      <span key={t.tableName}>
                        {t.tableName} ({t.rowCount})
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="mt-1.5 text-[11px] text-slate-600">
                    Connected to empty schema &ldquo;{pgTestResult.schema}&rdquo;. Click{' '}
                    <strong>Push Local Data to PostgreSQL</strong> to initialize all 15 tables.
                  </div>
                )}
              </div>
            )}
          </form>

          {/* Right: Restore from PostgreSQL & Push to PostgreSQL Controls */}
          <div className="flex flex-col justify-between space-y-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4 lg:col-span-5">
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-900">
                Restore Current Inventory &amp; Two-Way Sync
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600">
                    Restore Scope
                  </label>
                  <select
                    value={pullScope}
                    onChange={(e) => setPullScope(e.target.value as 'all' | 'inventory_only')}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs focus:border-blue-600 focus:outline-none"
                  >
                    <option value="all">All Tables (Full Restore)</option>
                    <option value="inventory_only">Inventory / Items Only</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600">
                    Restore Mode
                  </label>
                  <select
                    value={pullMode}
                    onChange={(e) => setPullMode(e.target.value as 'replace' | 'merge')}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs focus:border-blue-600 focus:outline-none"
                  >
                    <option value="replace">Replace Local Data</option>
                    <option value="merge">Merge by SKU / ID</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Existing Inventory Table Name (optional)
                </label>
                {pgTestResult && pgTestResult.tables.length > 0 ? (
                  <select
                    value={customItemsTable}
                    onChange={(e) => setCustomItemsTable(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 font-mono text-xs focus:border-blue-600 focus:outline-none"
                  >
                    <option value="">Auto-detect (items / inventory / products)</option>
                    {pgTestResult.tables.map((t) => (
                      <option key={t.tableName} value={t.tableName}>
                        {t.tableName} ({t.rowCount} rows)
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={customItemsTable}
                    onChange={(e) => setCustomItemsTable(e.target.value)}
                    placeholder="Auto-detects items / inventory / products"
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                  />
                )}
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                disabled={pgPulling}
                onClick={handlePullFromPostgres}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {pgPulling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                )}
                {pgPulling ? 'Restoring from PostgreSQL...' : 'Restore Data from PostgreSQL'}
              </button>

              <button
                type="button"
                disabled={pgPushing}
                onClick={handlePushToPostgres}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                {pgPushing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ArrowUpFromLine className="h-3.5 w-3.5" />
                )}
                {pgPushing ? 'Syncing to PostgreSQL...' : 'Push Local Changes to PostgreSQL'}
              </button>

              <p className="pt-1 font-mono text-[10px] leading-relaxed text-slate-500">
                15 mapped tables: users, company_profile, fiscal_years, contacts, items,
                stock_adjustments, sales_orders, sales_order_items, purchase_orders,
                purchase_order_items, customer_pos, customer_po_items, customer_po_dispatches,
                payments, processed_email_pos
              </p>
            </div>
          </div>
        </div>

        {/* Offline SQL Exports & Local JSON Backup / Restore */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
          <div className="text-xs text-slate-500">
            Offline SQL scripts &amp; local JSON snapshots (for air-gapped or manual restore)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.downloadPostgresSyncSql();
                  onNotify('Downloaded PostgreSQL Sync SQL (DDL + Upsert Data)');
                } catch (err: unknown) {
                  onNotify(err instanceof Error ? err.message : 'Download failed', 'error');
                }
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" /> Export PG Sync (.sql)
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.downloadPostgresSchemaSql();
                  onNotify('Downloaded PostgreSQL Schema DDL (.sql)');
                } catch (err: unknown) {
                  onNotify(err instanceof Error ? err.message : 'Download failed', 'error');
                }
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" /> Schema DDL (.sql)
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.downloadBackupJson();
                  onNotify('Downloaded local JSON database backup');
                } catch (err: unknown) {
                  onNotify(err instanceof Error ? err.message : 'Download failed', 'error');
                }
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <HardDriveDownload className="h-3.5 w-3.5" /> Backup Snapshot
            </button>
            <div>
              <input
                ref={restoreInputRef}
                type="file"
                accept="application/json"
                onChange={handleRestoreBackup}
                className="hidden"
              />
              <button
                type="button"
                disabled={restoring}
                onClick={() => restoreInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" /> {restoring ? 'Restoring...' : 'Restore JSON'}
              </button>
            </div>
          </div>
        </div>

        {/* Saved Local Backup Snapshots History */}
        <div className="mt-5 border-t border-slate-200 pt-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-slate-600" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Saved Local Backup History ({localBackups.length})
              </h3>
            </div>
            <span className="text-[11px] text-slate-500">
              {offlineMode
                ? 'Stored on device · Up to 15 snapshots retained'
                : 'Stored locally on disk · Up to 20 snapshots retained'}
            </span>
          </div>

          {localBackups.length === 0 ? (
            <div className="mt-3 rounded-md border border-dashed border-slate-200 px-4 py-4 text-center text-xs text-slate-500">
              No local backup snapshots saved yet. Click{' '}
              <strong>Backup Now (Local + PostgreSQL)</strong> above to create your first dual
              backup.
            </div>
          ) : (
            <div className="mt-3 overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-3 py-2 font-medium">Saved At</th>
                    <th className="px-3 py-2 font-medium">Label</th>
                    <th className="px-3 py-2 font-medium">Contents</th>
                    <th className="px-3 py-2 font-medium text-right">Size</th>
                    <th className="px-3 py-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {localBackups.map((snap) => (
                    <tr key={snap.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                        {new Date(snap.createdAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-medium text-slate-800">{snap.label}</td>
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                        {snap.itemsCount} items · {snap.contactsCount} parties · {snap.salesCount}{' '}
                        invoices
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[11px] text-slate-600 whitespace-nowrap">
                        {Math.max(1, Math.round(snap.sizeBytes / 1024))} KB
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => api.downloadLocalBackup(snap.id, snap.filename)}
                            className="inline-flex h-7 items-center gap-1 rounded border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Download className="h-3 w-3" /> JSON
                          </button>
                          {confirmRestoreId === snap.id ? (
                            <>
                              <button
                                type="button"
                                disabled={restoringSnapshotId === snap.id}
                                onClick={() => handleRestoreLocalSnapshot(snap)}
                                className="inline-flex h-7 items-center gap-1 rounded bg-blue-700 px-2 text-[11px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                              >
                                {restoringSnapshotId === snap.id ? 'Restoring...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRestoreId(null)}
                                className="inline-flex h-7 items-center rounded border border-slate-300 bg-white px-2 text-[11px] text-slate-600 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRestoreId(snap.id)}
                              className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50/50 px-2 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                            >
                              <RotateCcw className="h-3 w-3" /> Restore
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteLocalSnapshot(snap.id)}
                            aria-label="Delete snapshot"
                            className="inline-flex h-7 items-center rounded border border-slate-200 bg-white px-1.5 text-slate-500 hover:border-red-200 hover:text-red-700"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* AI Purchase Order Parser */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              AI Purchase Order Parser
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Upload a customer PO (PDF/PNG/JPG) or paste an incoming PO email (Monitored inbox:{' '}
              <span className="font-mono text-slate-700">{company.gmailAddress}</span>) to extract
              SKUs, quantities, rates, and GST automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEmailSubject('Purchase Order #KIA/PO/26-27/1205 — Q4 Plant Spares');
              setSenderEmail('purchase@kaveriautomation.com');
              setRawText(SAMPLE_PO_EMAIL);
            }}
            className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
          >
            Load Sample PO Email
          </button>
        </div>

        <form onSubmit={handleRunAiParser} className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input
              value={emailSubject}
              onChange={(e) => setEmailSubject(e.target.value)}
              placeholder="Email Subject (optional)"
              className="h-9 rounded-md border border-slate-300 px-3 text-xs focus:border-blue-600 focus:outline-none"
            />
            <input
              value={senderEmail}
              onChange={(e) => setSenderEmail(e.target.value)}
              placeholder="Sender Email (optional)"
              className="h-9 rounded-md border border-slate-300 px-3 text-xs focus:border-blue-600 focus:outline-none"
            />
          </div>

          <textarea
            rows={4}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder="Paste incoming customer purchase order email body here..."
            className="w-full rounded-md border border-slate-300 p-3 font-mono text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <input
                ref={poFileInputRef}
                type="file"
                accept="application/pdf,image/png,image/jpeg,image/webp"
                onChange={handlePoFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => poFileInputRef.current?.click()}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <FileUp className="h-3.5 w-3.5" />
                {uploadedFile ? uploadedFile.name : 'Attach PO PDF / Image'}
              </button>
              {uploadedFile && (
                <button
                  type="button"
                  onClick={() => setUploadedFile(null)}
                  className="text-xs text-slate-500 hover:text-red-700"
                >
                  Remove
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={parsing}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${parsing ? 'animate-spin' : ''}`} />
              {parsing ? 'Extracting PO...' : 'Extract Purchase Order'}
            </button>
          </div>
        </form>
      </div>

      {/* Processed Email PO Queue */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-slate-600" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Processed Email PO Queue
              </h2>
              <p className="text-xs text-slate-500">
                Review AI-parsed purchase orders before importing them into Customer PO Tracking.
              </p>
            </div>
          </div>
          <span className="font-mono text-xs text-slate-500">{emailPos.length} records</span>
        </div>

        <div className="divide-y divide-slate-200">
          {emailPos.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No parsed email purchase orders in the queue.
            </div>
          ) : (
            emailPos.map((ep) => (
              <div key={ep.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900">
                        {ep.extractedPoNumber}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="text-sm font-medium text-slate-800">
                        {ep.extractedCustomerName}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          ep.status === 'Imported'
                            ? 'text-emerald-700'
                            : ep.status === 'Dismissed'
                              ? 'text-slate-400'
                              : 'text-amber-700'
                        }`}
                      >
                        {ep.status}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      From <span className="font-mono">{ep.senderEmail}</span> · Subject:{' '}
                      {ep.emailSubject}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>PO Date: {formatDate(ep.extractedPoDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Delivery Due: {formatDate(ep.extractedDeliveryDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Confidence: {ep.confidence}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono font-medium text-slate-800 tabular-nums">
                        Est. Total: {formatINR(ep.extractedTotal)}
                      </span>
                    </div>
                  </div>

                  {ep.status === 'Pending Review' && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDismissPo(ep.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        <X className="h-3.5 w-3.5" /> Dismiss
                      </button>
                      <button
                        type="button"
                        disabled={importingId === ep.id}
                        onClick={() => handleImportPo(ep.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {importingId === ep.id ? 'Importing...' : 'Import to Customer POs'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Extracted Items Table */}
                <div className="mt-3 overflow-x-auto rounded border border-slate-200">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                        <th className="px-3 py-1.5">SKU / Catalog Match</th>
                        <th className="px-3 py-1.5">Description</th>
                        <th className="px-3 py-1.5 text-right">Qty</th>
                        <th className="px-3 py-1.5 text-right">Rate</th>
                        <th className="px-3 py-1.5 text-right">GST</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ep.extractedItems.map((it, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-1.5 font-mono text-slate-700">
                            {it.sku}{' '}
                            <span className="font-sans text-[11px] text-emerald-700">
                              {it.matchedItemId ? '(Matched)' : '(New)'}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 text-slate-800">{it.itemName}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {it.quantity} {it.unit}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {formatINR(it.rate)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                            {it.gstRate}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
