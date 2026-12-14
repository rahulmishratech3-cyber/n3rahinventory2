import { FileText, Plus, Printer, Search, Trash2 } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { InvoicePrintModal } from '../components/InvoicePrintModal';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';
import { GST_RATES } from '../lib/constants';
import { addDaysISO, formatDate, formatINR, todayISO } from '../lib/format';
import type { CompanyProfile, Contact, Item, SalesOrder } from '../types';

interface SalesViewProps {
  sales: SalesOrder[];
  contacts: Contact[];
  items: Item[];
  company: CompanyProfile;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

interface DraftLine {
  itemId: string;
  sku: string;
  itemName: string;
  hsnCode: string;
  unit: string;
  quantity: string;
  rate: string;
  gstRate: string;
}

export function SalesView({
  sales,
  contacts,
  items,
  company,
  onRefresh,
  onNotify,
}: SalesViewProps) {
  const customers = useMemo(() => contacts.filter((c) => c.type === 'Customer'), [contacts]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'Paid' | 'Partial' | 'Unpaid'>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [printInvoice, setPrintInvoice] = useState<SalesOrder | null>(null);
  const [saving, setSaving] = useState(false);

  const [contactId, setContactId] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [dueDate, setDueDate] = useState(addDaysISO(todayISO(), 30));
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [ewayBillNumber, setEwayBillNumber] = useState('');
  const [poReference, setPoReference] = useState('');
  const [freight, setFreight] = useState('0');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => String(c.id) === contactId),
    [customers, contactId],
  );
  const isIntraState =
    !selectedCustomer || selectedCustomer.stateCode === company.stateCode;

  const liveTotals = useMemo(() => {
    let subtotal = 0;
    let totalTax = 0;
    for (const l of lines) {
      const qty = Number(l.quantity) || 0;
      const rate = Number(l.rate) || 0;
      const gst = Number(l.gstRate) || 0;
      const taxable = qty * rate;
      subtotal += taxable;
      totalTax += (taxable * gst) / 100;
    }
    const f = Number(freight) || 0;
    const raw = subtotal + totalTax + f;
    const grandTotal = Math.round(raw);
    return {
      subtotal,
      cgst: isIntraState ? totalTax / 2 : 0,
      sgst: isIntraState ? totalTax / 2 : 0,
      igst: isIntraState ? 0 : totalTax,
      freight: f,
      roundOff: grandTotal - raw,
      grandTotal,
    };
  }, [lines, freight, isIntraState]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => {
      if (statusFilter !== 'ALL' && s.paymentStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        s.invoiceNumber.toLowerCase().includes(q) ||
        s.customerName.toLowerCase().includes(q) ||
        s.poReference.toLowerCase().includes(q) ||
        s.customerGstin.toLowerCase().includes(q)
      );
    });
  }, [sales, search, statusFilter]);

  function openNewInvoice() {
    const firstCustomer = customers[0];
    const firstItem = items[0];
    setContactId(firstCustomer ? String(firstCustomer.id) : '');
    const today = todayISO();
    setInvoiceDate(today);
    setDueDate(addDaysISO(today, 30));
    setVehicleNumber('');
    setEwayBillNumber('');
    setPoReference('');
    setFreight('0');
    setNotes('');
    setLines(
      firstItem
        ? [
            {
              itemId: String(firstItem.id),
              sku: firstItem.sku,
              itemName: firstItem.name,
              hsnCode: firstItem.hsnCode,
              unit: firstItem.unit,
              quantity: '10',
              rate: String(firstItem.sellingPrice),
              gstRate: String(firstItem.gstRate),
            },
          ]
        : [],
    );
    setModalOpen(true);
  }

  function addLine() {
    const item = items[0];
    setLines((prev) => [
      ...prev,
      {
        itemId: item ? String(item.id) : '',
        sku: item?.sku || '',
        itemName: item?.name || '',
        hsnCode: item?.hsnCode || '73072100',
        unit: item?.unit || 'PCS',
        quantity: '1',
        rate: item ? String(item.sellingPrice) : '0',
        gstRate: item ? String(item.gstRate) : '18',
      },
    ]);
  }

  function updateLineItemSelect(index: number, newItemId: string) {
    const item = items.find((i) => String(i.id) === newItemId);
    setLines((prev) =>
      prev.map((l, idx) =>
        idx === index && item
          ? {
              ...l,
              itemId: String(item.id),
              sku: item.sku,
              itemName: item.name,
              hsnCode: item.hsnCode,
              unit: item.unit,
              rate: String(item.sellingPrice),
              gstRate: String(item.gstRate),
            }
          : l,
      ),
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!contactId || lines.length === 0) return;
    setSaving(true);
    try {
      const created = await api.createSale({
        contactId: Number(contactId),
        invoiceDate,
        dueDate,
        vehicleNumber,
        ewayBillNumber,
        poReference,
        freight: Number(freight) || 0,
        notes,
        items: lines.map((l) => ({
          itemId: l.itemId ? Number(l.itemId) : null,
          sku: l.sku,
          itemName: l.itemName,
          hsnCode: l.hsnCode,
          unit: l.unit,
          quantity: Number(l.quantity) || 1,
          rate: Number(l.rate) || 0,
          gstRate: Number(l.gstRate) || 18,
        })),
      });
      onNotify(`Generated GST Tax Invoice ${created.invoiceNumber}`);
      setModalOpen(false);
      await onRefresh();
      setPrintInvoice(created);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to create invoice', 'error');
    } finally {
      setSaving(false);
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
              placeholder="Search invoice #, buyer, PO ref..."
              className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5">
            {(['ALL', 'Paid', 'Partial', 'Unpaid'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'ALL' ? `All (${sales.length})` : st}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={openNewInvoice}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" /> Create Tax Invoice
        </button>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Invoice #</th>
                <th className="px-4 py-3">Customer / GSTIN</th>
                <th className="px-4 py-3">Date &amp; Ref</th>
                <th className="px-4 py-3">Tax Breakdown</th>
                <th className="px-4 py-3 text-right">Taxable</th>
                <th className="px-4 py-3 text-right">Grand Total</th>
                <th className="px-4 py-3 text-right">Status</th>
                <th className="px-4 py-3 text-right">PDF</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-10 text-center text-sm text-slate-500">
                    No tax invoices match your filter.
                  </td>
                </tr>
              ) : (
                filtered.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <div className="font-mono text-xs font-semibold text-slate-900">
                        {inv.invoiceNumber}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {inv.invoiceType} · {inv.items.length} items
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{inv.customerName}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {inv.customerGstin || 'B2C'} · {inv.placeOfSupply}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      <div>{formatDate(inv.invoiceDate)}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        PO: {inv.poReference || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {inv.taxMode === 'INTRA' ? (
                        <span>
                          CGST {formatINR(inv.cgstTotal)} · SGST {formatINR(inv.sgstTotal)}
                        </span>
                      ) : (
                        <span>IGST {formatINR(inv.igstTotal)}</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {formatINR(inv.subtotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatINR(inv.grandTotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-xs font-medium whitespace-nowrap">
                      <span
                        className={
                          inv.paymentStatus === 'Paid'
                            ? 'text-emerald-700'
                            : inv.paymentStatus === 'Partial'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {inv.paymentStatus}
                      </span>
                      {inv.paymentStatus === 'Partial' && (
                        <div className="font-mono text-[11px] text-slate-400">
                          Bal {formatINR(inv.grandTotal - inv.paidAmount)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setPrintInvoice(inv)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <Printer className="h-3.5 w-3.5" /> 4-Copy PDF
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Tax Invoice Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="New GST Tax Invoice"
        subtitle="Smart Tax Engine automatically splits CGST/SGST (Intra-State) or IGST (Inter-State) from the customer's Place of Supply."
        maxWidthClass="max-w-4xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Customer *</label>
              <select
                required
                value={contactId}
                onChange={(e) => setContactId(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.placeOfSupply} · {c.gstin || 'B2C'})
                  </option>
                ))}
              </select>
              {selectedCustomer && (
                <div className="mt-1 text-xs text-slate-500">
                  Tax Mode:{' '}
                  <span className="font-medium text-blue-700">
                    {isIntraState
                      ? `Intra-State (${company.state}) — CGST + SGST`
                      : `Inter-State (${company.state} → ${selectedCustomer.placeOfSupply}) — IGST`}
                  </span>
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Invoice Date *</label>
              <input
                type="date"
                required
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div>
              <label className="block text-xs font-medium text-slate-700">Due Date</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Buyer PO Reference</label>
              <input
                value={poReference}
                onChange={(e) => setPoReference(e.target.value)}
                placeholder="e.g. PO-2026-412"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Vehicle Number</label>
              <input
                value={vehicleNumber}
                onChange={(e) => setVehicleNumber(e.target.value)}
                placeholder="MH-14-HG-4821"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm uppercase focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">E-Way Bill No.</label>
              <input
                value={ewayBillNumber}
                onChange={(e) => setEwayBillNumber(e.target.value)}
                placeholder="Optional"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm uppercase focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {/* Line Items */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Invoice Line Items</span>
              <button
                type="button"
                onClick={addLine}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
              >
                <Plus className="h-3.5 w-3.5" /> Add Line
              </button>
            </div>
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-2.5 py-2">Item</th>
                    <th className="w-24 px-2 py-2">HSN</th>
                    <th className="w-20 px-2 py-2 text-right">Qty</th>
                    <th className="w-28 px-2 py-2 text-right">Rate (₹)</th>
                    <th className="w-20 px-2 py-2 text-right">GST %</th>
                    <th className="w-28 px-2 py-2 text-right">Total</th>
                    <th className="w-8 px-1 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => {
                    const qty = Number(line.quantity) || 0;
                    const rate = Number(line.rate) || 0;
                    const gst = Number(line.gstRate) || 0;
                    const lineTotal = qty * rate * (1 + gst / 100);
                    return (
                      <tr key={idx}>
                        <td className="px-2 py-1.5">
                          <select
                            value={line.itemId}
                            onChange={(e) => updateLineItemSelect(idx, e.target.value)}
                            className="h-8 w-full rounded border border-slate-300 bg-white px-2 text-xs focus:border-blue-600 focus:outline-none"
                          >
                            {items.map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.sku} — {it.name} (Stock: {it.currentStock})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-1.5">
                          <input
                            value={line.hsnCode}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, hsnCode: e.target.value } : x)),
                              )
                            }
                            className="h-8 w-full rounded border border-slate-300 px-2 font-mono text-xs"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            value={line.quantity}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)),
                              )
                            }
                            className="h-8 w-full rounded border border-slate-300 px-2 text-right font-mono text-xs"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={line.rate}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, rate: e.target.value } : x)),
                              )
                            }
                            className="h-8 w-full rounded border border-slate-300 px-2 text-right font-mono text-xs"
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <select
                            value={line.gstRate}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, gstRate: e.target.value } : x)),
                              )
                            }
                            className="h-8 w-full rounded border border-slate-300 bg-white px-1.5 font-mono text-xs"
                          >
                            {GST_RATES.map((g) => (
                              <option key={g} value={g}>
                                {g}%
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono font-medium tabular-nums">
                          {formatINR(lineTotal)}
                        </td>
                        <td className="px-1 py-1.5 text-center">
                          <button
                            type="button"
                            disabled={lines.length <= 1}
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="rounded p-1 text-slate-400 hover:text-red-700 disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Summary & Freight */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
            <div className="space-y-3 sm:col-span-7">
              <div>
                <label className="block text-xs font-medium text-slate-700">Freight Charges (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={freight}
                  onChange={(e) => setFreight(e.target.value)}
                  className="mt-1 h-9 w-40 rounded-md border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Dispatch / Invoice Notes</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Transporter name, LR no., packing list remarks..."
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
            <div className="divide-y divide-slate-200 rounded-md border border-slate-200 bg-slate-50 text-xs sm:col-span-5">
              <div className="flex justify-between px-3.5 py-2">
                <span className="text-slate-600">Taxable Subtotal</span>
                <span className="font-mono tabular-nums">{formatINR(liveTotals.subtotal)}</span>
              </div>
              {isIntraState ? (
                <>
                  <div className="flex justify-between px-3.5 py-2">
                    <span className="text-slate-600">CGST</span>
                    <span className="font-mono tabular-nums">{formatINR(liveTotals.cgst)}</span>
                  </div>
                  <div className="flex justify-between px-3.5 py-2">
                    <span className="text-slate-600">SGST</span>
                    <span className="font-mono tabular-nums">{formatINR(liveTotals.sgst)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between px-3.5 py-2">
                  <span className="text-slate-600">IGST</span>
                  <span className="font-mono tabular-nums">{formatINR(liveTotals.igst)}</span>
                </div>
              )}
              <div className="flex justify-between px-3.5 py-2">
                <span className="text-slate-600">Freight &amp; Round-Off</span>
                <span className="font-mono tabular-nums">
                  {formatINR(liveTotals.freight)} ({liveTotals.roundOff >= 0 ? '+' : ''}
                  {liveTotals.roundOff.toFixed(2)})
                </span>
              </div>
              <div className="flex justify-between bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-900">
                <span>Grand Total</span>
                <span className="font-mono tabular-nums">{formatINR(liveTotals.grandTotal)}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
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
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" />
              {saving ? 'Generating...' : 'Save & Preview PDF Invoice'}
            </button>
          </div>
        </form>
      </Modal>

      <InvoicePrintModal
        invoice={printInvoice}
        company={company}
        contact={contacts.find((c) => c.id === printInvoice?.contactId)}
        onClose={() => setPrintInvoice(null)}
      />
    </div>
  );
}
