import {
  Building2,
  Check,
  ImagePlus,
  Layers,
  Plus,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import React, { useRef, useState } from 'react';
import { api } from '../lib/api';
import { getStateByCode, INDIAN_STATES } from '../lib/constants';
import { formatDate, formatINR } from '../lib/format';
import { processUploadedBrandImage } from '../lib/imageUpload';
import type { TenantSummary } from '../types';

interface TenantsViewProps {
  tenants: TenantSummary[];
  activeTenantId: string;
  onSwitchTenant: (tenantId: string) => Promise<void>;
  onOpenSettings: () => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function TenantsView({
  tenants,
  activeTenantId,
  onSwitchTenant,
  onOpenSettings,
  onRefresh,
  onNotify,
}: TenantsViewProps) {
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<TenantSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const logoInputRef = useRef<HTMLInputElement>(null);
  const watermarkInputRef = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState({
    name: '',
    gstin: '',
    stateCode: '27',
    state: 'Maharashtra',
    invoicePrefix: '',
    city: '',
    address: '',
    phone: '',
    email: '',
    bankName: '',
    accountNumber: '',
    ifscCode: '',
    branchName: '',
    logoDataUrl: '',
    watermarkDataUrl: '',
    watermarkOpacity: 0.1,
    seedSampleData: false,
    adminUsername: 'admin',
    adminPassword: '',
  });

  function resetForm() {
    setForm({
      name: '',
      gstin: '',
      stateCode: '27',
      state: 'Maharashtra',
      invoicePrefix: '',
      city: '',
      address: '',
      phone: '',
      email: '',
      bankName: '',
      accountNumber: '',
      ifscCode: '',
      branchName: '',
      logoDataUrl: '',
      watermarkDataUrl: '',
      watermarkOpacity: 0.1,
      seedSampleData: false,
      adminUsername: 'admin',
      adminPassword: '',
    });
  }

  function handleGstinChange(val: string) {
    const clean = val.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15);
    const code = clean.slice(0, 2);
    const matched = /^\d{2}$/.test(code) ? getStateByCode(code) : undefined;
    setForm((prev) => ({
      ...prev,
      gstin: clean,
      stateCode: matched ? matched.code : prev.stateCode,
      state: matched ? matched.name : prev.state,
    }));
  }

  async function handleImagePick(
    e: React.ChangeEvent<HTMLInputElement>,
    field: 'logoDataUrl' | 'watermarkDataUrl',
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const processed = await processUploadedBrandImage(file, field === 'logoDataUrl' ? 512 : 900);
      setForm((prev) => ({ ...prev, [field]: processed }));
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to process image', 'error');
    }
  }

  async function handleCreateFirm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return;
    setCreating(true);
    try {
      const created = await api.createTenant({
        ...form,
        name: form.name.trim(),
      });
      onNotify(`Created isolated workspace for ${created.name}`);
      setShowCreateModal(false);
      resetForm();
      await onSwitchTenant(created.id);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Could not create firm', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleSwitch(id: string) {
    if (id === activeTenantId) return;
    setSwitchingId(id);
    try {
      await onSwitchTenant(id);
    } finally {
      setSwitchingId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      const res = await api.deleteTenant(confirmDelete.id);
      onNotify(`Deleted firm workspace "${confirmDelete.name}"`);
      const deletedWasActive = confirmDelete.id === activeTenantId;
      setConfirmDelete(null);
      if (deletedWasActive) {
        await onSwitchTenant(res.nextDefaultTenantId);
      } else {
        await onRefresh();
      }
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Delete failed', 'error');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Top Action Header */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Multi-Tenant Firm Workspaces ({tenants.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Each firm has strictly isolated Inventory, GST Invoices, CRM Contacts, Stock Ledger,
              PostgreSQL Sync, Invoice Logo, and Watermark.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" /> Add New Firm (Tenant)
        </button>
      </div>

      {/* Firm Cards Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {tenants.map((tenant) => {
          const isActive = tenant.id === activeTenantId;
          return (
            <div
              key={tenant.id}
              className={`flex flex-col justify-between rounded-lg border bg-white p-5 transition-shadow ${
                isActive
                  ? 'border-blue-600 ring-1 ring-blue-600/20 shadow-sm'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    {tenant.logoDataUrl ? (
                      <img
                        src={tenant.logoDataUrl}
                        alt={tenant.name}
                        className="h-11 w-11 shrink-0 rounded-md border border-slate-200 bg-white object-contain p-1"
                      />
                    ) : (
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-100 font-display text-sm font-bold text-slate-700">
                        {tenant.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-display text-sm font-semibold text-slate-900">
                        {tenant.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                        {tenant.gstin ? `GSTIN ${tenant.gstin}` : 'GSTIN not set'}
                      </div>
                    </div>
                  </div>
                  {isActive && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      <Check className="h-3 w-3" /> Active
                    </span>
                  )}
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-md border border-slate-100 bg-slate-50 p-3 text-xs">
                  <div>
                    <div className="text-[11px] text-slate-500">Inventory SKUs</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                      {tenant.itemsCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">GST Invoices</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                      {tenant.invoicesCount}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Stock Valuation</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                      {formatINR(tenant.stockValue)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">CRM Parties</div>
                    <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                      {tenant.contactsCount}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                  <span>
                    State: <strong className="text-slate-700">{tenant.state || '—'}</strong> (
                    {tenant.stateCode})
                  </span>
                  <span>
                    Prefix: <strong className="font-mono text-slate-700">{tenant.invoicePrefix}</strong>
                  </span>
                  <span>
                    Branding:{' '}
                    <strong className="text-slate-700">
                      {tenant.logoDataUrl ? 'Logo' : 'Default Logo'}
                      {tenant.hasWatermark ? ' + Watermark' : ''}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3.5">
                <div className="text-[10.5px] text-slate-400">
                  ID: <span className="font-mono">{tenant.id}</span> · {formatDate(tenant.createdAt)}
                </div>
                <div className="flex items-center gap-1.5">
                  {isActive ? (
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Settings className="h-3.5 w-3.5" /> Logo &amp; Profile
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={switchingId === tenant.id}
                      onClick={() => handleSwitch(tenant.id)}
                      className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      <Building2 className="h-3.5 w-3.5" />
                      {switchingId === tenant.id ? 'Signing out...' : 'Logout & Sign In'}
                    </button>
                  )}
                  {tenants.length > 1 && !isActive && (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(tenant)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-red-200 text-red-600 hover:bg-red-50"
                      title="Delete firm workspace"
                      aria-label={`Delete ${tenant.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Isolation Architecture Note */}
      <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
        <span>
          <strong>Strict Tenant Isolation:</strong> Switching firms changes your active database
          partition immediately. Invoices, SKUs, stock counts, CRM parties, custom firm logos,
          watermarks, and PostgreSQL sync settings never mix between firms.
        </span>
      </div>

      {/* Create New Firm Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/55 p-4">
          <form
            onSubmit={handleCreateFirm}
            className="my-auto w-full max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Add New Firm / Tenant Workspace
                </h3>
                <p className="text-xs text-slate-500">
                  Creates a completely isolated inventory, GST billing, CRM, and branding workspace.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[75vh] space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Firm / Legal Company Name *
                  </label>
                  <input
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Apex Steel Traders Pvt. Ltd."
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Invoice Prefix</label>
                  <input
                    value={form.invoicePrefix}
                    onChange={(e) => setForm({ ...form, invoicePrefix: e.target.value })}
                    placeholder="e.g. AST/26-27/"
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">GSTIN</label>
                  <input
                    value={form.gstin}
                    onChange={(e) => handleGstinChange(e.target.value)}
                    placeholder="27AABCA1234K1Z5"
                    maxLength={15}
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Home State (GST)</label>
                  <select
                    value={form.stateCode}
                    onChange={(e) => {
                      const st = getStateByCode(e.target.value);
                      setForm({
                        ...form,
                        stateCode: e.target.value,
                        state: st ? st.name : form.state,
                      });
                    }}
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm"
                  >
                    {INDIAN_STATES.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">City</label>
                  <input
                    value={form.city}
                    onChange={(e) => setForm({ ...form, city: e.target.value })}
                    placeholder="Mumbai / Pune / Delhi"
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Registered Address</label>
                  <input
                    value={form.address}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    placeholder="Plot / Street / Industrial Area"
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Phone</label>
                    <input
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      placeholder="+91 98..."
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Email</label>
                    <input
                      type="email"
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      placeholder="accounts@firm.in"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 px-2.5 text-sm"
                    />
                  </div>
                </div>
              </div>

              {/* Firm Logo & Watermark Upload Section */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="mb-3 flex items-center gap-2">
                  <ImagePlus className="h-4 w-4 text-blue-700" />
                  <h4 className="text-xs font-semibold text-slate-900">
                    Firm Invoice Logo &amp; Watermark (Optional — Editable Anytime)
                  </h4>
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {/* Logo Upload */}
                  <div className="rounded-md border border-slate-200 bg-white p-3">
                    <div className="text-xs font-medium text-slate-700">Firm Logo</div>
                    <div className="mt-2 flex items-center gap-3">
                      {form.logoDataUrl ? (
                        <img
                          src={form.logoDataUrl}
                          alt="Firm logo preview"
                          className="h-12 w-12 rounded border border-slate-200 object-contain p-1"
                        />
                      ) : (
                        <div className="flex h-12 w-12 items-center justify-center rounded border border-dashed border-slate-300 text-[10px] text-slate-400">
                          Logo
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        <input
                          ref={logoInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => handleImagePick(e, 'logoDataUrl')}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => logoInputRef.current?.click()}
                          className="inline-flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Upload className="h-3 w-3" /> Upload Logo
                        </button>
                        {form.logoDataUrl && (
                          <button
                            type="button"
                            onClick={() => setForm((p) => ({ ...p, logoDataUrl: '' }))}
                            className="inline-flex h-8 items-center rounded border border-red-200 px-2 text-xs text-red-600 hover:bg-red-50"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Watermark Upload */}
                  <div className="rounded-md border border-slate-200 bg-white p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-700">Invoice Watermark</span>
                      {form.watermarkDataUrl && (
                        <span className="font-mono text-[10px] text-slate-500">
                          {Math.round(form.watermarkOpacity * 100)}% opacity
                        </span>
                      )}
                    </div>
                    <div className="mt-2 flex items-center gap-3">
                      {form.watermarkDataUrl ? (
                        <img
                          src={form.watermarkDataUrl}
                          alt="Watermark preview"
                          style={{ opacity: Math.max(0.25, form.watermarkOpacity * 2.5) }}
                          className="h-12 w-12 rounded border border-slate-200 object-contain p-1"
                        />
                      ) : (
                        <div className="flex h-12 w-12 items-center justify-center rounded border border-dashed border-slate-300 text-[10px] text-slate-400">
                          WM
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        <input
                          ref={watermarkInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => handleImagePick(e, 'watermarkDataUrl')}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => watermarkInputRef.current?.click()}
                          className="inline-flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Upload className="h-3 w-3" /> Upload Watermark
                        </button>
                        {form.watermarkDataUrl && (
                          <button
                            type="button"
                            onClick={() => setForm((p) => ({ ...p, watermarkDataUrl: '' }))}
                            className="inline-flex h-8 items-center rounded border border-red-200 px-2 text-xs text-red-600 hover:bg-red-50"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                <div className="text-xs font-semibold text-slate-800">
                  Initial Firm Administrator Login (Optional)
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Set an initial password now, or leave blank to set it on first sign-in to this firm.
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Admin Username</label>
                    <input
                      value={form.adminUsername}
                      onChange={(e) => setForm({ ...form, adminUsername: e.target.value })}
                      placeholder="admin"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Admin Password <span className="text-slate-400">(min 6 chars)</span>
                    </label>
                    <input
                      type="password"
                      minLength={6}
                      value={form.adminPassword}
                      onChange={(e) => setForm({ ...form, adminPassword: e.target.value })}
                      placeholder="Optional"
                      className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                    />
                  </div>
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={form.seedSampleData}
                  onChange={(e) => setForm({ ...form, seedSampleData: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>Pre-populate with sample starter items, parties, and demo GST invoices</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3.5">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="h-9 rounded-md border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {creating ? 'Creating Workspace...' : 'Create & Sign In to Firm'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Delete Firm Workspace?
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              This will permanently remove <strong>{confirmDelete.name}</strong> along with its{' '}
              {confirmDelete.itemsCount} inventory items, {confirmDelete.invoicesCount} invoices, and
              branding assets. Other firms are unaffected.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="h-9 rounded-md border border-slate-300 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="h-9 rounded-md bg-red-600 px-4 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete Firm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
