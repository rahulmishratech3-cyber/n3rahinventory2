import {
  Building2,
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';
import { getStateByCode, getStateCodeFromGstin, INDIAN_STATES } from '../lib/constants';
import { exportRowsToExcel, parseExcelOrCsvFile } from '../lib/excel';
import { formatINR } from '../lib/format';
import type { Contact, ContactType, GstLookupResponse, GstTaxpayerMatch } from '../types';

interface ContactsViewProps {
  contacts: Contact[];
  companyStateCode: string;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

const OFFICIAL_GST_PORTAL_URL = 'https://services.gst.gov.in/services/searchtp';

const EMPTY_CONTACT = {
  type: 'Customer' as ContactType,
  name: '',
  contactPerson: '',
  phone: '',
  email: '',
  gstin: '',
  pan: '',
  billingAddress: '',
  stateCode: '27',
  placeOfSupply: 'Maharashtra',
  openingBalance: '0',
};

function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function getStatusColorClass(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (normalized.includes('active')) return 'text-emerald-700';
  if (normalized.includes('cancel') || normalized.includes('suspend') || normalized.includes('inactive')) {
    return 'text-red-700';
  }
  return 'text-amber-700';
}

export function ContactsView({
  contacts,
  companyStateCode,
  onRefresh,
  onNotify,
}: ContactsViewProps) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | ContactType>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [form, setForm] = useState(EMPTY_CONTACT);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Inline GST lookup state inside Add/Edit Contact modal
  const [modalGstQuery, setModalGstQuery] = useState('');
  const [modalGstLoading, setModalGstLoading] = useState(false);
  const [modalGstError, setModalGstError] = useState<string | null>(null);
  const [modalGstResult, setModalGstResult] = useState<GstLookupResponse | null>(null);
  const [appliedTaxpayer, setAppliedTaxpayer] = useState<GstTaxpayerMatch | null>(null);

  // Standalone Search GST Taxpayer modal state
  const [gstModalOpen, setGstModalOpen] = useState(false);
  const [gstQuery, setGstQuery] = useState('');
  const [gstLoading, setGstLoading] = useState(false);
  const [gstError, setGstError] = useState<string | null>(null);
  const [gstResult, setGstResult] = useState<GstLookupResponse | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contacts.filter((c) => {
      if (typeFilter !== 'ALL' && c.type !== typeFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.gstin.toLowerCase().includes(q) ||
        c.contactPerson.toLowerCase().includes(q) ||
        c.placeOfSupply.toLowerCase().includes(q)
      );
    });
  }, [contacts, search, typeFilter]);

  function resetModalGstState() {
    setModalGstQuery('');
    setModalGstLoading(false);
    setModalGstError(null);
    setModalGstResult(null);
    setAppliedTaxpayer(null);
  }

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_CONTACT);
    resetModalGstState();
    setModalOpen(true);
  }

  function openEdit(c: Contact) {
    setEditing(c);
    setForm({
      type: c.type,
      name: c.name,
      contactPerson: c.contactPerson,
      phone: c.phone,
      email: c.email,
      gstin: c.gstin,
      pan: c.pan,
      billingAddress: c.billingAddress,
      stateCode: c.stateCode,
      placeOfSupply: c.placeOfSupply,
      openingBalance: String(c.openingBalance),
    });
    resetModalGstState();
    setModalGstQuery(c.gstin || c.name);
    setModalOpen(true);
  }

  function applyTaxpayerToForm(
    match: GstTaxpayerMatch,
    overrideType?: ContactType,
    sourcesResult?: GstLookupResponse | null,
  ) {
    const detectedStateCode =
      getStateCodeFromGstin(match.gstin) || match.stateCode || form.stateCode;
    const detectedState = getStateByCode(detectedStateCode);
    const derivedPan =
      match.pan || (match.gstin.length >= 12 ? match.gstin.slice(2, 12) : form.pan);
    const preferredName = match.tradeName || match.legalName || form.name;

    setForm((prev) => ({
      ...prev,
      type: overrideType ?? prev.type,
      name: preferredName,
      gstin: match.gstin || prev.gstin,
      pan: derivedPan,
      billingAddress: match.principalAddress || prev.billingAddress,
      stateCode: detectedState ? detectedState.code : detectedStateCode,
      placeOfSupply: detectedState
        ? detectedState.name
        : match.placeOfSupply || prev.placeOfSupply,
    }));
    setAppliedTaxpayer(match);
    if (sourcesResult) {
      setModalGstResult(sourcesResult);
    }
    onNotify(`Auto-filled GST taxpayer details for ${preferredName}`);
  }

  function openCreateFromTaxpayer(match: GstTaxpayerMatch, type: ContactType) {
    const detectedStateCode = getStateCodeFromGstin(match.gstin) || match.stateCode || '27';
    const detectedState = getStateByCode(detectedStateCode);
    const derivedPan = match.pan || (match.gstin.length >= 12 ? match.gstin.slice(2, 12) : '');
    const preferredName = match.tradeName || match.legalName;

    setEditing(null);
    setForm({
      ...EMPTY_CONTACT,
      type,
      name: preferredName,
      gstin: match.gstin,
      pan: derivedPan,
      billingAddress: match.principalAddress,
      stateCode: detectedState ? detectedState.code : detectedStateCode,
      placeOfSupply: detectedState ? detectedState.name : match.placeOfSupply || 'Maharashtra',
    });
    setModalGstQuery(match.gstin || preferredName);
    setModalGstError(null);
    setModalGstResult(gstResult);
    setAppliedTaxpayer(match);
    setGstModalOpen(false);
    setModalOpen(true);
    onNotify(`Pre-filled ${type} form from GST Taxpayer Search`);
  }

  function normalizeGstLookupResponse(raw: unknown, fallbackQuery: string): GstLookupResponse {
    if (!raw || typeof raw !== 'object' || !Array.isArray((raw as GstLookupResponse).matches)) {
      throw new Error('Unable to read GST taxpayer search results. Please try again.');
    }
    const typed = raw as Partial<GstLookupResponse>;
    return {
      query: typeof typed.query === 'string' && typed.query ? typed.query : fallbackQuery,
      queryType: typed.queryType === 'GSTIN' ? 'GSTIN' : 'PARTY_NAME',
      matches: Array.isArray(typed.matches) ? typed.matches : [],
      sources: Array.isArray(typed.sources) ? typed.sources : [],
      officialPortalUrl:
        typeof typed.officialPortalUrl === 'string' && typed.officialPortalUrl
          ? typed.officialPortalUrl
          : OFFICIAL_GST_PORTAL_URL,
    };
  }

  async function runModalGstLookup(rawInput?: string) {
    const q = (rawInput ?? modalGstQuery).trim();
    if (q.length < 3) {
      setModalGstError('Enter a 15-character GSTIN or party name (at least 3 characters).');
      return;
    }
    setModalGstQuery(q);
    setModalGstLoading(true);
    setModalGstError(null);
    try {
      const raw = await api.searchGstTaxpayer(q);
      const result = normalizeGstLookupResponse(raw, q);
      setModalGstResult(result);
      if (result.matches.length === 1) {
        applyTaxpayerToForm(result.matches[0], undefined, result);
      } else if (result.matches.length === 0) {
        setAppliedTaxpayer(null);
      }
    } catch (err: unknown) {
      setModalGstResult(null);
      setModalGstError(
        err instanceof Error ? err.message : 'Unable to fetch GST taxpayer details.',
      );
    } finally {
      setModalGstLoading(false);
    }
  }

  async function handleStandaloneGstSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = gstQuery.trim();
    if (q.length < 3) {
      setGstError('Enter a 15-character GSTIN or party name (at least 3 characters).');
      return;
    }
    setGstLoading(true);
    setGstError(null);
    try {
      const raw = await api.searchGstTaxpayer(q);
      const result = normalizeGstLookupResponse(raw, q);
      setGstResult(result);
    } catch (err: unknown) {
      setGstResult(null);
      setGstError(err instanceof Error ? err.message : 'Unable to fetch GST taxpayer details.');
    } finally {
      setGstLoading(false);
    }
  }

  function handleGstinChange(val: string) {
    const upper = val.toUpperCase();
    const detectedCode = getStateCodeFromGstin(upper);
    const detectedState = detectedCode ? getStateByCode(detectedCode) : undefined;
    const derivedPan = upper.length >= 12 ? upper.slice(2, 12) : form.pan;
    setForm({
      ...form,
      gstin: upper,
      pan: derivedPan,
      stateCode: detectedState ? detectedState.code : form.stateCode,
      placeOfSupply: detectedState ? detectedState.name : form.placeOfSupply,
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...form,
        openingBalance: Number(form.openingBalance) || 0,
      };
      if (editing) {
        await api.updateContact(editing.id, payload);
        onNotify(`Updated ${payload.name}`);
      } else {
        await api.createContact(payload);
        onNotify(`Added ${payload.type} ${payload.name}`);
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to save contact', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(c: Contact) {
    try {
      await api.deleteContact(c.id);
      onNotify(`Removed contact ${c.name}`);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  }

  function handleExport() {
    exportRowsToExcel(
      contacts.map((c) => ({
        Type: c.type,
        Name: c.name,
        'Contact Person': c.contactPerson,
        Phone: c.phone,
        Email: c.email,
        GSTIN: c.gstin,
        PAN: c.pan,
        'Place of Supply': c.placeOfSupply,
        'State Code': c.stateCode,
        'Running Balance': c.runningBalance,
      })),
      'Contacts',
      'n3rah_book_contacts.xlsx',
    );
    onNotify('Exported Contacts CRM to Excel (.xlsx)');
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await parseExcelOrCsvFile(file);
      const res = await api.bulkImportContacts(rows);
      onNotify(`Imported ${res.created} contacts from Excel`);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Import failed', 'error');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search party, GSTIN, state..."
              className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5">
            {(['ALL', 'Customer', 'Supplier'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  typeFilter === t
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t === 'ALL' ? `All Parties (${contacts.length})` : `${t}s`}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleImport}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => {
              setGstError(null);
              setGstModalOpen(true);
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50/70 px-3 text-xs font-medium text-blue-800 hover:bg-blue-100/70 whitespace-nowrap shrink-0"
          >
            <Building2 className="h-3.5 w-3.5" /> GST Search Taxpayer
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" /> Import Excel
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" /> Export Excel
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" /> Add Contact
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Party Name &amp; Contact</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">GSTIN / PAN</th>
                <th className="px-4 py-3">Place of Supply</th>
                <th className="px-4 py-3">GST Treatment</th>
                <th className="px-4 py-3 text-right">Running Balance</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">
                    No customers or suppliers match your filter.
                  </td>
                </tr>
              ) : (
                filtered.map((c) => {
                  const isIntra = c.stateCode === companyStateCode;
                  return (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        <div className="text-xs text-slate-500">
                          {c.contactPerson || '—'} · {c.phone || c.email || 'No contact info'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-xs font-medium whitespace-nowrap">
                        <span className={c.type === 'Customer' ? 'text-blue-700' : 'text-slate-700'}>
                          {c.type}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs whitespace-nowrap">
                        <div className="text-slate-900">{c.gstin || 'Unregistered (B2C)'}</div>
                        <div className="text-[11px] text-slate-400">PAN: {c.pan || '—'}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 whitespace-nowrap">
                        {c.stateCode} — {c.placeOfSupply}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                        {isIntra ? 'Intra-State (CGST + SGST)' : 'Inter-State (IGST)'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        <span
                          className={
                            c.runningBalance > 0
                              ? c.type === 'Customer'
                                ? 'font-semibold text-amber-700'
                                : 'font-semibold text-red-700'
                              : 'text-emerald-700'
                          }
                        >
                          {formatINR(c.runningBalance)}
                        </span>
                        <div className="font-sans text-[11px] text-slate-400">
                          {c.runningBalance === 0
                            ? 'Settled'
                            : c.type === 'Customer'
                              ? 'Receivable'
                              : 'Payable'}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEdit(c)}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                            title="Edit party"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(c)}
                            className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"
                            title="Delete party"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Standalone GST Search Taxpayer Modal */}
      <Modal
        open={gstModalOpen}
        onClose={() => setGstModalOpen(false)}
        title="GST Search Taxpayer"
        subtitle="Enter a 15-character GSTIN or business / party name to fetch verified GST registration details and add to CRM."
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          <form onSubmit={handleStandaloneGstSearch} className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={gstQuery}
                onChange={(e) => setGstQuery(e.target.value)}
                placeholder="e.g. 27AAACT2727Q1ZW or Bharat Forge Limited"
                className="h-10 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={gstLoading}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {gstLoading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching...
                </>
              ) : (
                <>
                  <Search className="h-3.5 w-3.5" /> Search Taxpayer
                </>
              )}
            </button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>Searches public Indian GST taxpayer registry records via live web grounding.</span>
            <a
              href={OFFICIAL_GST_PORTAL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline whitespace-nowrap"
            >
              Official GST Portal Search <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          {gstError && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {gstError}
            </div>
          )}

          {gstLoading && (
            <div className="flex items-center justify-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 py-10 text-xs text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin text-blue-700" />
              <span>Fetching taxpayer registration details from public GST records...</span>
            </div>
          )}

          {!gstLoading && gstResult && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 text-xs text-slate-500">
                <span>
                  Search ({gstResult.queryType === 'GSTIN' ? 'GSTIN' : 'Party Name'}):{' '}
                  <strong className="font-mono text-slate-800">{gstResult.query}</strong>
                </span>
                <span>
                  {(gstResult.matches ?? []).length}{' '}
                  {(gstResult.matches ?? []).length === 1 ? 'taxpayer record' : 'taxpayer records'}{' '}
                  found
                </span>
              </div>

              {(gstResult.matches ?? []).length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-600">
                  <p className="font-medium text-slate-800">
                    No matching public GST taxpayer record was found for &ldquo;{gstResult.query}
                    &rdquo;.
                  </p>
                  <p className="mt-1 text-slate-500">
                    Try searching with the full 15-character GSTIN or verify directly on the{' '}
                    <a
                      href={OFFICIAL_GST_PORTAL_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-blue-700 hover:underline"
                    >
                      Official GST Search Taxpayer Portal
                    </a>
                    .
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {(gstResult.matches ?? []).map((m, idx) => (
                    <div
                      key={`${m.gstin || m.legalName}-${idx}`}
                      className="rounded-lg border border-slate-200 bg-white p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900">
                            {m.tradeName || m.legalName}
                          </div>
                          {m.legalName && m.tradeName && m.legalName !== m.tradeName && (
                            <div className="mt-0.5 text-xs text-slate-500">
                              Legal Name: {m.legalName}
                            </div>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                            <span className="font-mono font-medium text-slate-800 tabular-nums">
                              {m.gstin || 'GSTIN unavailable'}
                            </span>
                            {m.pan && (
                              <>
                                <span className="text-slate-300">·</span>
                                <span className="font-mono text-slate-600 tabular-nums">
                                  PAN: {m.pan}
                                </span>
                              </>
                            )}
                            {m.status && (
                              <>
                                <span className="text-slate-300">·</span>
                                <span className={`font-medium ${getStatusColorClass(m.status)}`}>
                                  {m.status}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openCreateFromTaxpayer(m, 'Customer')}
                            className="inline-flex h-8 items-center gap-1 rounded-md bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add as Customer
                          </button>
                          <button
                            type="button"
                            onClick={() => openCreateFromTaxpayer(m, 'Supplier')}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add as Supplier
                          </button>
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 border-t border-slate-100 pt-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <span className="text-slate-400">Place of Supply</span>
                          <div className="font-medium text-slate-700">
                            {m.stateCode} — {m.placeOfSupply}
                          </div>
                        </div>
                        <div>
                          <span className="text-slate-400">Constitution of Business</span>
                          <div className="font-medium text-slate-700">{m.constitution || '—'}</div>
                        </div>
                        <div>
                          <span className="text-slate-400">Taxpayer Type / Reg. Date</span>
                          <div className="font-medium text-slate-700">
                            {m.taxpayerType || 'Regular'}
                            {m.registrationDate ? ` · ${m.registrationDate}` : ''}
                          </div>
                        </div>
                        <div className="sm:col-span-2 lg:col-span-3">
                          <span className="text-slate-400">Principal Place of Business</span>
                          <div className="text-slate-700">
                            {m.principalAddress || 'Address not listed in public snippet'}
                          </div>
                        </div>
                        {m.natureOfBusiness && (
                          <div className="sm:col-span-2 lg:col-span-3">
                            <span className="text-slate-400">Nature of Business</span>
                            <div className="text-slate-700">{m.natureOfBusiness}</div>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(gstResult.sources ?? []).length > 0 && (
                <div className="border-t border-slate-200 pt-2.5 text-[11px] text-slate-500">
                  <span className="font-medium text-slate-600">Verified Sources: </span>
                  {(gstResult.sources ?? [])
                    .filter((s) => isSafeExternalUrl(s.uri))
                    .map((s, idx) => (
                      <React.Fragment key={s.uri}>
                        {idx > 0 && <span className="mx-1.5 text-slate-300">·</span>}
                        <a
                          href={s.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-700 hover:underline"
                        >
                          {s.title}
                        </a>
                      </React.Fragment>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Add / Edit Contact Modal with Built-in GST Auto-Fill */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit ${editing.type}` : 'Add Customer / Supplier'}
        subtitle="Enter a GSTIN or Party Name below to auto-fetch details from GST Taxpayer records."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Built-in GST Search Taxpayer Auto-Fill Bar */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Building2 className="h-3.5 w-3.5 text-blue-700" />
                <span>Auto-Fill from GST Search Taxpayer</span>
              </div>
              <a
                href={OFFICIAL_GST_PORTAL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline"
              >
                GST Portal <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={modalGstQuery}
                onChange={(e) => setModalGstQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runModalGstLookup();
                  }
                }}
                placeholder="Enter 15-digit GSTIN or Party Name (e.g. 27AAACT2727Q1ZW)"
                className="h-9 flex-1 rounded-md border border-slate-300 bg-white px-3 text-xs focus:border-blue-600 focus:outline-none"
              />
              <button
                type="button"
                disabled={modalGstLoading}
                onClick={() => void runModalGstLookup()}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {modalGstLoading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Fetching...
                  </>
                ) : (
                  <>
                    <Search className="h-3.5 w-3.5" /> Fetch Details
                  </>
                )}
              </button>
            </div>

            {modalGstError && (
              <div className="text-xs text-red-700">{modalGstError}</div>
            )}

            {/* Applied Taxpayer Summary */}
            {appliedTaxpayer && (
              <div className="rounded-md border border-emerald-200 bg-white px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  <span className="font-semibold text-slate-900">
                    {appliedTaxpayer.legalName || appliedTaxpayer.tradeName}
                  </span>
                  {appliedTaxpayer.status && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className={`font-medium ${getStatusColorClass(appliedTaxpayer.status)}`}>
                        {appliedTaxpayer.status}
                      </span>
                    </>
                  )}
                  {appliedTaxpayer.taxpayerType && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-600">{appliedTaxpayer.taxpayerType}</span>
                    </>
                  )}
                  {appliedTaxpayer.constitution && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-600">{appliedTaxpayer.constitution}</span>
                    </>
                  )}
                  {appliedTaxpayer.registrationDate && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-500">
                        Reg. {appliedTaxpayer.registrationDate}
                      </span>
                    </>
                  )}
                </div>
                {appliedTaxpayer.natureOfBusiness && (
                  <div className="mt-1 text-[11px] text-slate-500">
                    Nature: {appliedTaxpayer.natureOfBusiness}
                  </div>
                )}
                {modalGstResult && (modalGstResult.sources ?? []).length > 0 && (
                  <div className="mt-1 text-[11px] text-slate-400">
                    Sources:{' '}
                    {(modalGstResult.sources ?? [])
                      .filter((s) => isSafeExternalUrl(s.uri))
                      .slice(0, 3)
                      .map((s, idx) => (
                        <React.Fragment key={s.uri}>
                          {idx > 0 && ' · '}
                          <a
                            href={s.uri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-700 hover:underline"
                          >
                            {s.title}
                          </a>
                        </React.Fragment>
                      ))}
                  </div>
                )}
              </div>
            )}

            {/* Multiple Matches Picker inside Modal */}
            {!modalGstLoading && modalGstResult && (modalGstResult.matches ?? []).length > 1 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-600">
                  Found {(modalGstResult.matches ?? []).length} GST registrations — select one to
                  auto-fill:
                </div>
                <div className="max-h-48 divide-y divide-slate-200 overflow-y-auto rounded-md border border-slate-200 bg-white">
                  {(modalGstResult.matches ?? []).map((m, idx) => (
                    <div
                      key={`${m.gstin || m.legalName}-${idx}`}
                      className="flex flex-col gap-2 p-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 text-xs">
                        <div className="truncate font-medium text-slate-900">
                          {m.tradeName || m.legalName}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
                          <span className="font-mono text-slate-700">{m.gstin || '—'}</span>
                          <span>·</span>
                          <span>
                            {m.stateCode} — {m.placeOfSupply}
                          </span>
                          {m.status && (
                            <>
                              <span>·</span>
                              <span className={getStatusColorClass(m.status)}>{m.status}</span>
                            </>
                          )}
                        </div>
                        {m.principalAddress && (
                          <div className="truncate text-[11px] text-slate-400">
                            {m.principalAddress}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => applyTaxpayerToForm(m, undefined, modalGstResult)}
                        className="inline-flex h-7 items-center justify-center rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100 whitespace-nowrap shrink-0"
                      >
                        Apply
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Empty Match Feedback */}
            {!modalGstLoading && modalGstResult && (modalGstResult.matches ?? []).length === 0 && (
              <div className="text-xs text-slate-600">
                No public GST record matched &ldquo;{modalGstResult.query}&rdquo;. You can enter the
                details manually or verify on the{' '}
                <a
                  href={OFFICIAL_GST_PORTAL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-blue-700 hover:underline"
                >
                  Official GST Search Taxpayer Portal
                </a>
                .
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Party Type *</label>
              <select
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value as ContactType })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="Customer">Customer</option>
                <option value="Supplier">Supplier</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Organization / Party Name *
              </label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Precision Gears India Pvt. Ltd."
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">GSTIN (15-digit)</label>
              <div className="mt-1 flex gap-1.5">
                <input
                  value={form.gstin}
                  onChange={(e) => handleGstinChange(e.target.value)}
                  placeholder="27AABCP1234F1Z5"
                  maxLength={15}
                  className="h-9 min-w-0 flex-1 rounded-md border border-slate-300 px-2.5 font-mono text-sm uppercase focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={modalGstLoading || form.gstin.trim().length < 3}
                  onClick={() => void runModalGstLookup(form.gstin)}
                  title="Fetch taxpayer details by GSTIN"
                  className="inline-flex h-9 items-center justify-center rounded-md border border-slate-300 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  {modalGstLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Fetch'}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">PAN</label>
              <input
                value={form.pan}
                onChange={(e) => setForm({ ...form, pan: e.target.value.toUpperCase() })}
                maxLength={10}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm uppercase focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Place of Supply *</label>
              <select
                value={form.stateCode}
                onChange={(e) => {
                  const st = getStateByCode(e.target.value);
                  setForm({
                    ...form,
                    stateCode: e.target.value,
                    placeOfSupply: st ? st.name : form.placeOfSupply,
                  });
                }}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none"
              >
                {INDIAN_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Contact Person</label>
              <input
                value={form.contactPerson}
                onChange={(e) => setForm({ ...form, contactPerson: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Phone</label>
              <input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Email</label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Billing Address</label>
              <input
                value={form.billingAddress}
                onChange={(e) => setForm({ ...form, billingAddress: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Opening Balance (₹)
              </label>
              <input
                type="number"
                step="0.01"
                value={form.openingBalance}
                onChange={(e) => setForm({ ...form, openingBalance: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="h-9 rounded-md border border-slate-300 px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Contact'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
