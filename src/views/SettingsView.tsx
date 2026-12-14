import { ImagePlus, KeyRound, Lock, Plus, Save, Trash2, Upload, UserPlus } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { BankQrCode, buildBankQrPayload } from '../components/BankQrCode';
import { api } from '../lib/api';
import { getStateByCode, INDIAN_STATES } from '../lib/constants';
import { formatDate, formatINR } from '../lib/format';
import { processUploadedBrandImage } from '../lib/imageUpload';
import type { CompanyProfile, FiscalYear, UserRecord } from '../types';

interface SettingsViewProps {
  company: CompanyProfile;
  fiscalYears: FiscalYear[];
  users: UserRecord[];
  currentUser: UserRecord;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function SettingsView({
  company,
  fiscalYears,
  users,
  currentUser,
  onRefresh,
  onNotify,
}: SettingsViewProps) {
  const [tab, setTab] = useState<'company' | 'fiscal' | 'users'>('company');
  const [passwordTarget, setPasswordTarget] = useState<UserRecord | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [profileForm, setProfileForm] = useState<CompanyProfile>(company);
  const [saving, setSaving] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const watermarkInputRef = useRef<HTMLInputElement>(null);

  // Fiscal Year form
  const [fyLabel, setFyLabel] = useState('2027-2028');
  const [fyStart, setFyStart] = useState('2027-04-01');
  const [fyEnd, setFyEnd] = useState('2028-03-31');

  // New user form
  const [newUser, setNewUser] = useState({
    username: '',
    email: '',
    fullName: '',
    role: 'user' as 'admin' | 'user',
    password: '',
  });

  useEffect(() => {
    setProfileForm(company);
  }, [company]);

  async function handleBrandUpload(
    e: React.ChangeEvent<HTMLInputElement>,
    field: 'logoDataUrl' | 'watermarkDataUrl',
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await processUploadedBrandImage(file, field === 'logoDataUrl' ? 512 : 900);
      setProfileForm((prev) => ({ ...prev, [field]: dataUrl }));
      onNotify(
        field === 'logoDataUrl'
          ? 'Firm logo loaded — click Save Company Profile to apply to invoices'
          : 'Invoice watermark loaded — click Save Company Profile to apply to invoices',
      );
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Could not load image', 'error');
    }
  }

  async function handleSaveCompany(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await api.updateCompanyProfile(profileForm);
      onNotify('Company profile, logo, watermark & invoice settings saved');
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddFy(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.createFiscalYear({ label: fyLabel, startDate: fyStart, endDate: fyEnd });
      onNotify(`Created fiscal year ${fyLabel}`);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to add fiscal year', 'error');
    }
  }

  async function handleActivateFy(id: number) {
    try {
      await api.activateFiscalYear(id);
      onNotify('Switched active fiscal year');
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Activation failed', 'error');
    }
  }

  async function handleCloseFy(fy: FiscalYear) {
    try {
      await api.closeFiscalYear(fy.id);
      onNotify(`Closed fiscal year ${fy.label} with finalized totals`);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to close year', 'error');
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.createUser(newUser);
      onNotify(`Created ${newUser.role} account ${newUser.username}`);
      setNewUser({ username: '', email: '', fullName: '', role: 'user', password: '' });
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to create user', 'error');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5 sm:w-fit">
        {(
          [
            ['company', 'Company Profile & Tax'],
            ['fiscal', 'Fiscal Years'],
            ['users', 'Users & Access'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              tab === k
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'company' && (
        <form
          onSubmit={handleSaveCompany}
          className="space-y-6 rounded-lg border border-slate-200 bg-white p-6"
        >
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Organization Identity &amp; Statutory Registrations
            </h2>
            <p className="text-xs text-slate-500">
              Printed on GST Tax Invoices and used by the Smart Tax Engine for Intra/Inter-state GST split.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Legal Company Name</label>
              <input
                value={profileForm.companyName}
                onChange={(e) => setProfileForm({ ...profileForm, companyName: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Invoice Number Prefix</label>
              <input
                value={profileForm.invoicePrefix}
                onChange={(e) => setProfileForm({ ...profileForm, invoicePrefix: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">GSTIN</label>
              <input
                value={profileForm.gstin}
                onChange={(e) =>
                  setProfileForm({ ...profileForm, gstin: e.target.value.toUpperCase() })
                }
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">PAN</label>
              <input
                value={profileForm.pan}
                onChange={(e) =>
                  setProfileForm({ ...profileForm, pan: e.target.value.toUpperCase() })
                }
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Udyam Registration</label>
              <input
                value={profileForm.udyamReg}
                onChange={(e) =>
                  setProfileForm({ ...profileForm, udyamReg: e.target.value.toUpperCase() })
                }
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Registered Address</label>
              <input
                value={profileForm.address}
                onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">City &amp; Pincode</label>
              <input
                value={profileForm.city}
                onChange={(e) => setProfileForm({ ...profileForm, city: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Home State (GST)</label>
              <select
                value={profileForm.stateCode}
                onChange={(e) => {
                  const st = getStateByCode(e.target.value);
                  setProfileForm({
                    ...profileForm,
                    stateCode: e.target.value,
                    state: st ? st.name : profileForm.state,
                  });
                }}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Per-Firm Invoice Logo & Watermark Branding */}
          <div className="border-t border-slate-200 pt-5">
            <div className="mb-3 flex items-center gap-2">
              <ImagePlus className="h-4 w-4 text-blue-700" />
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Firm Invoice Logo &amp; Watermark
                </h3>
                <p className="text-xs text-slate-500">
                  Saved exclusively for <strong>{profileForm.companyName}</strong> and printed automatically on all 4 A4 Tax Invoice copies (Original, Duplicate, Triplicate &amp; Extra Copy).
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Firm Logo Upload */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 lg:col-span-4">
                <div className="text-xs font-semibold text-slate-800">1. Firm Invoice Logo</div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Appears in the top-left header of your Tax Invoices and in the Firm Switcher. PNG with transparent background works best.
                </p>
                <div className="mt-3 flex items-center gap-3.5">
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-white p-1.5">
                    {profileForm.logoDataUrl ? (
                      <img
                        src={profileForm.logoDataUrl}
                        alt="Firm Logo"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <img
                        src="/assets/aistudio/Gemini_Generated_Image_ptslosptslosptsl_44b2e386.png"
                        alt="Default Logo"
                        className="h-full w-full object-contain opacity-60"
                      />
                    )}
                  </div>
                  <div className="flex flex-col gap-2">
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => handleBrandUpload(e, 'logoDataUrl')}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => logoInputRef.current?.click()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {profileForm.logoDataUrl ? 'Replace Logo' : 'Upload Firm Logo'}
                    </button>
                    {profileForm.logoDataUrl && (
                      <button
                        type="button"
                        onClick={() => setProfileForm({ ...profileForm, logoDataUrl: '' })}
                        className="inline-flex h-7 items-center gap-1 text-xs font-medium text-red-600 hover:text-red-700"
                      >
                        <Trash2 className="h-3 w-3" /> Remove Custom Logo
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Firm Watermark Upload */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 lg:col-span-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-800">2. Firm Invoice Watermark</div>
                  <span className="font-mono text-[11px] text-slate-500">
                    Opacity: {Math.round((profileForm.watermarkOpacity ?? 0.1) * 100)}%
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Centered subtly behind the invoice items table on every A4 copy.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    ref={watermarkInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => handleBrandUpload(e, 'watermarkDataUrl')}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => watermarkInputRef.current?.click()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {profileForm.watermarkDataUrl ? 'Replace Watermark' : 'Upload Watermark'}
                  </button>
                  {profileForm.watermarkDataUrl && (
                    <button
                      type="button"
                      onClick={() => setProfileForm({ ...profileForm, watermarkDataUrl: '' })}
                      className="inline-flex h-8 items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 text-xs font-medium text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="h-3 w-3" /> Remove
                    </button>
                  )}
                </div>
                <div className="mt-3">
                  <label className="flex items-center justify-between text-[11px] text-slate-600">
                    <span>Watermark Visibility</span>
                    <span className="font-mono">4% — 30%</span>
                  </label>
                  <input
                    type="range"
                    min={0.04}
                    max={0.3}
                    step={0.01}
                    value={profileForm.watermarkOpacity ?? 0.1}
                    onChange={(e) =>
                      setProfileForm({
                        ...profileForm,
                        watermarkOpacity: Number(e.target.value),
                      })
                    }
                    className="mt-1 w-full accent-blue-700"
                  />
                </div>
              </div>

              {/* Miniature Live Invoice Preview */}
              <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-3 lg:col-span-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Live A4 Sheet Preview
                </div>
                <div className="relative mt-2 flex h-32 flex-col justify-between overflow-hidden rounded border border-slate-200 bg-white p-2.5">
                  {profileForm.watermarkDataUrl && (
                    <img
                      src={profileForm.watermarkDataUrl}
                      alt="Watermark preview"
                      style={{ opacity: profileForm.watermarkOpacity ?? 0.1 }}
                      className="pointer-events-none absolute top-1/2 left-1/2 max-h-20 max-w-[75%] -translate-x-1/2 -translate-y-1/2 object-contain"
                    />
                  )}
                  <div className="relative z-10 flex items-center justify-between border-b border-slate-300 pb-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <img
                        src={
                          profileForm.logoDataUrl ||
                          '/assets/aistudio/Gemini_Generated_Image_ptslosptslosptsl_44b2e386.png'
                        }
                        alt="Header Logo"
                        className="h-5 w-5 shrink-0 object-contain"
                      />
                      <span className="truncate text-[9px] font-bold text-slate-900">
                        {profileForm.companyName}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[7px] font-semibold text-slate-700">
                      TAX INVOICE
                    </span>
                  </div>
                  <div className="relative z-10 space-y-1">
                    <div className="h-1.5 w-full rounded-xs bg-slate-200/70" />
                    <div className="h-1.5 w-4/5 rounded-xs bg-slate-100/80" />
                    <div className="h-1.5 w-3/4 rounded-xs bg-slate-100/80" />
                  </div>
                  <div className="relative z-10 flex items-center justify-between border-t border-slate-200 pt-1 text-[7px] text-slate-400">
                    <span>Bank + QR</span>
                    <span>Authorized Signatory</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-slate-200 pt-5">
            <div className="mb-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Bank Account &amp; Invoice Payment QR Integration
              </h3>
              <p className="text-xs text-slate-500">
                Automatically prints a scannable payment QR code on all 4 Tax Invoice copies using your Bank Account + IFSC (NPCI standard) or UPI ID.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-8">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Bank Name</label>
                  <input
                    value={profileForm.bankName}
                    onChange={(e) => setProfileForm({ ...profileForm, bankName: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Branch</label>
                  <input
                    value={profileForm.branchName}
                    onChange={(e) => setProfileForm({ ...profileForm, branchName: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Account Number</label>
                  <input
                    value={profileForm.accountNumber}
                    onChange={(e) => setProfileForm({ ...profileForm, accountNumber: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">IFSC Code</label>
                  <input
                    value={profileForm.ifscCode}
                    onChange={(e) =>
                      setProfileForm({ ...profileForm, ifscCode: e.target.value.toUpperCase() })
                    }
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">QR Code Routing Mode</label>
                  <select
                    value={profileForm.qrMode || 'bank_ifsc'}
                    onChange={(e) =>
                      setProfileForm({
                        ...profileForm,
                        qrMode: e.target.value === 'upi_id' ? 'upi_id' : 'bank_ifsc',
                      })
                    }
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
                  >
                    <option value="bank_ifsc">Direct Bank Account (AccountNo@IFSC.ifsc.npci)</option>
                    <option value="upi_id">Custom Merchant UPI ID (VPA)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Merchant UPI ID (Optional)</label>
                  <input
                    value={profileForm.upiId || ''}
                    onChange={(e) => setProfileForm({ ...profileForm, upiId: e.target.value })}
                    placeholder="e.g. n3rahprecision@hdfcbank"
                    className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 lg:col-span-4">
                <BankQrCode company={profileForm} size={108} className="shrink-0" />
                <div className="min-w-0 text-xs">
                  <div className="font-semibold text-slate-900">Live Invoice QR Preview</div>
                  <div className="mt-1 text-slate-500">
                    {buildBankQrPayload(profileForm).label}
                  </div>
                  <div className="mt-1.5 break-all font-mono text-[11px] text-slate-700">
                    {buildBankQrPayload(profileForm).vpa}
                  </div>
                  <div className="mt-1.5 text-[11px] text-slate-500">
                    Pre-fills invoice amount &amp; number automatically when scanned.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">Invoice Terms &amp; Conditions</label>
              <textarea
                rows={3}
                value={profileForm.invoiceTerms}
                onChange={(e) => setProfileForm({ ...profileForm, invoiceTerms: e.target.value })}
                className="mt-1 w-full rounded-md border border-slate-300 p-2.5 text-xs"
              />
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">PO Ingestion Gmail Address</label>
                <input
                  value={profileForm.gmailAddress}
                  onChange={(e) => setProfileForm({ ...profileForm, gmailAddress: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">PO Scan Keywords</label>
                <input
                  value={profileForm.gmailKeywords}
                  onChange={(e) => setProfileForm({ ...profileForm, gmailKeywords: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-xs"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end border-t border-slate-200 pt-4">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save Company Profile'}
            </button>
          </div>
        </form>
      )}

      {tab === 'fiscal' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-8">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">Financial Year</th>
                  <th className="px-4 py-3">Period</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Closed Totals</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fiscalYears.map((fy) => (
                  <tr key={fy.id}>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                      FY {fy.label}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                      {formatDate(fy.startDate)} — {formatDate(fy.endDate)}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                      {fy.isClosed ? (
                        <span className="text-slate-500">Closed</span>
                      ) : fy.isActive ? (
                        <span className="text-emerald-700">Active</span>
                      ) : (
                        <span className="text-blue-700">Open</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {fy.isClosed && fy.closedTotalRevenue !== null
                        ? `Rev ${formatINR(fy.closedTotalRevenue)}`
                        : 'Live Ledger'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {!fy.isActive && (
                          <button
                            type="button"
                            onClick={() => handleActivateFy(fy.id)}
                            className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Set Active
                          </button>
                        )}
                        {!fy.isClosed && (
                          <button
                            type="button"
                            onClick={() => handleCloseFy(fy)}
                            className="inline-flex items-center gap-1 rounded border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                          >
                            <Lock className="h-3 w-3" /> Close Year
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>

          <form
            onSubmit={handleAddFy}
            className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-4"
          >
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Open New Fiscal Year
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700">Label</label>
              <input
                required
                value={fyLabel}
                onChange={(e) => setFyLabel(e.target.value)}
                placeholder="2027-2028"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Start Date</label>
              <input
                type="date"
                required
                value={fyStart}
                onChange={(e) => setFyStart(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">End Date</label>
              <input
                type="date"
                required
                value={fyEnd}
                onChange={(e) => setFyEnd(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-blue-700 text-xs font-medium text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" /> Add Fiscal Year
            </button>
          </form>
        </div>
      )}

      {tab === 'users' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-8">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Username</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Last Active</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => {
                  const isSelf = u.id === currentUser.id;
                  const canManagePassword = isSelf || currentUser.role === 'admin';
                  const canToggleStatus = !isSelf && currentUser.role === 'admin';
                  return (
                    <tr key={u.id}>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">
                          {u.fullName}{' '}
                          {isSelf && (
                            <span className="ml-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">{u.email}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">{u.username}</td>
                      <td className="px-4 py-3 text-xs font-medium capitalize text-slate-700">
                        {u.role}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">
                        {u.lastLoginAt ? formatDate(u.lastLoginAt) : 'Never'}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium">
                        <span className={u.isActive ? 'text-emerald-700' : 'text-rose-600'}>
                          {u.isActive ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {canManagePassword && (
                            <button
                              type="button"
                              onClick={() => {
                                setPasswordTarget(u);
                                setNewPasswordInput('');
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <KeyRound className="h-3 w-3" /> Set Password
                            </button>
                          )}
                          {canToggleStatus && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await api.toggleUserStatus(u.id, !u.isActive);
                                  onNotify(
                                    `${u.fullName} is now ${!u.isActive ? 'Active' : 'Disabled'}`,
                                  );
                                  await onRefresh();
                                } catch (err: unknown) {
                                  onNotify(
                                    err instanceof Error ? err.message : 'Status update failed',
                                    'error',
                                  );
                                }
                              }}
                              className="inline-flex h-7 items-center rounded border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {u.isActive ? 'Disable' : 'Enable'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </div>

          <form
            onSubmit={handleCreateUser}
            className="space-y-3.5 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-4"
          >
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Add Operator Account
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700">Full Name</label>
              <input
                required
                value={newUser.fullName}
                onChange={(e) => setNewUser({ ...newUser, fullName: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Username</label>
              <input
                required
                value={newUser.username}
                onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Email</label>
              <input
                type="email"
                required
                value={newUser.email}
                onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Role</label>
                <select
                  value={newUser.role}
                  onChange={(e) =>
                    setNewUser({ ...newUser, role: e.target.value as 'admin' | 'user' })
                  }
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm"
                >
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newUser.password}
                  onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={currentUser.role !== 'admin'}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-blue-700 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" /> Create Account
            </button>
            {currentUser.role !== 'admin' && (
              <p className="text-[11px] text-slate-500">
                Only firm administrators can create new operator accounts.
              </p>
            )}
          </form>
        </div>
      )}

      {passwordTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (newPasswordInput.length < 6) {
                onNotify('Password must be at least 6 characters', 'error');
                return;
              }
              setUpdatingPassword(true);
              try {
                await api.updateUserPassword(passwordTarget.id, newPasswordInput);
                onNotify(`Updated password for @${passwordTarget.username}`);
                setPasswordTarget(null);
                setNewPasswordInput('');
                await onRefresh();
              } catch (err: unknown) {
                onNotify(
                  err instanceof Error ? err.message : 'Failed to update password',
                  'error',
                );
              } finally {
                setUpdatingPassword(false);
              }
            }}
            className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-5 shadow-xl"
          >
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Set Password for @{passwordTarget.username}
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Choose a new password (minimum 6 characters) for {passwordTarget.fullName}.
            </p>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={newPasswordInput}
              onChange={(e) => setNewPasswordInput(e.target.value)}
              placeholder="Enter new password"
              className="mt-3 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPasswordTarget(null)}
                className="h-8 rounded-md border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updatingPassword}
                className="h-8 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {updatingPassword ? 'Saving...' : 'Save Password'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
