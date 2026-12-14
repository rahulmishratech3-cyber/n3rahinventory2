import { ArrowDownLeft, ArrowUpRight, Plus, Search } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';
import { PAYMENT_MODES } from '../lib/constants';
import { formatDate, formatINR, todayISO } from '../lib/format';
import type { Contact, Payment, PaymentMode, PurchaseOrder, SalesOrder } from '../types';

interface PaymentsViewProps {
  payments: Payment[];
  contacts: Contact[];
  sales: SalesOrder[];
  purchases: PurchaseOrder[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function PaymentsView({
  payments,
  contacts,
  sales,
  purchases,
  onRefresh,
  onNotify,
}: PaymentsViewProps) {
  const [search, setSearch] = useState('');
  const [dirFilter, setDirFilter] = useState<'ALL' | 'IN' | 'OUT'>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [contactId, setContactId] = useState('');
  const [orderId, setOrderId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayISO());
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<PaymentMode>('NEFT/RTGS');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');

  const eligibleParties = useMemo(
    () => contacts.filter((c) => (direction === 'IN' ? c.type === 'Customer' : c.type === 'Supplier')),
    [contacts, direction],
  );

  const openOrdersForParty = useMemo(() => {
    const cid = Number(contactId);
    if (!cid) return [];
    if (direction === 'IN') {
      return sales
        .filter((s) => s.contactId === cid && s.paymentStatus !== 'Paid')
        .map((s) => ({
          id: s.id,
          label: `${s.invoiceNumber} (Due ${formatINR(s.grandTotal - s.paidAmount)})`,
          due: s.grandTotal - s.paidAmount,
        }));
    }
    return purchases
      .filter((p) => p.contactId === cid && p.paymentStatus !== 'Paid' && p.status !== 'Cancelled')
      .map((p) => ({
        id: p.id,
        label: `${p.poNumber} (Due ${formatINR(p.grandTotal - p.paidAmount)})`,
        due: p.grandTotal - p.paidAmount,
      }));
  }, [contactId, direction, sales, purchases]);

  const totalIn = useMemo(
    () => payments.filter((p) => p.direction === 'IN').reduce((a, p) => a + p.amount, 0),
    [payments],
  );
  const totalOut = useMemo(
    () => payments.filter((p) => p.direction === 'OUT').reduce((a, p) => a + p.amount, 0),
    [payments],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return payments.filter((p) => {
      if (dirFilter !== 'ALL' && p.direction !== dirFilter) return false;
      if (!q) return true;
      return (
        p.receiptNumber.toLowerCase().includes(q) ||
        p.contactName.toLowerCase().includes(q) ||
        p.orderNumber.toLowerCase().includes(q) ||
        p.referenceNo.toLowerCase().includes(q)
      );
    });
  }, [payments, search, dirFilter]);

  function openNewPayment(dir: 'IN' | 'OUT') {
    setDirection(dir);
    const parties = contacts.filter((c) => (dir === 'IN' ? c.type === 'Customer' : c.type === 'Supplier'));
    const first = parties[0];
    setContactId(first ? String(first.id) : '');
    setOrderId('');
    setPaymentDate(todayISO());
    setAmount('');
    setMode('NEFT/RTGS');
    setReferenceNo('');
    setNotes('');
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await api.createPayment({
        direction,
        contactId: Number(contactId),
        orderType: orderId ? (direction === 'IN' ? 'Sales' : 'Purchase') : 'OnAccount',
        orderId: orderId ? Number(orderId) : null,
        paymentDate,
        amount: Number(amount),
        mode,
        referenceNo,
        notes,
      });
      onNotify(`Recorded ${created.receiptNumber} (${formatINR(created.amount)})`);
      setModalOpen(false);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Payment failed', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Cashflow Summary Bar */}
      <div className="grid grid-cols-1 divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white sm:grid-cols-3 sm:divide-y-0 sm:divide-x">
        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">Total Receipts (Inward)</div>
          <div className="mt-1 font-mono text-xl font-semibold text-emerald-700 tabular-nums">
            {formatINR(totalIn)}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">Total Payouts (Outward)</div>
          <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {formatINR(totalOut)}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs font-medium text-slate-500">Net Cashflow</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              totalIn - totalOut >= 0 ? 'text-blue-700' : 'text-red-700'
            }`}
          >
            {formatINR(totalIn - totalOut)}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt #, party, UTR..."
              className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5">
            {(['ALL', 'IN', 'OUT'] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDirFilter(d)}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  dirFilter === d
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {d === 'ALL' ? 'All Entries' : d === 'IN' ? 'Inward (AR)' : 'Outward (AP)'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openNewPayment('OUT')}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" /> Pay Supplier
          </button>
          <button
            type="button"
            onClick={() => openNewPayment('IN')}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" /> Receive Payment
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Voucher #</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Party Name</th>
                <th className="px-4 py-3">Linked Order</th>
                <th className="px-4 py-3">Mode &amp; Reference</th>
                <th className="px-4 py-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">
                    No payment records found.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {p.receiptNumber}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      {formatDate(p.paymentDate)}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 ${
                          p.direction === 'IN' ? 'text-emerald-700' : 'text-slate-700'
                        }`}
                      >
                        {p.direction === 'IN' ? (
                          <ArrowDownLeft className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        )}
                        {p.direction === 'IN' ? 'Receipt (In)' : 'Payout (Out)'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{p.contactName}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {p.orderNumber}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      <span>{p.mode}</span>
                      {p.referenceNo && (
                        <span className="font-mono text-slate-400"> · {p.referenceNo}</span>
                      )}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                        p.direction === 'IN' ? 'text-emerald-700' : 'text-slate-900'
                      }`}
                    >
                      {p.direction === 'IN' ? '+' : '-'}
                      {formatINR(p.amount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={direction === 'IN' ? 'Record Customer Receipt (Inward)' : 'Record Supplier Payment (Outward)'}
        subtitle="Automatically updates linked invoice payment status and party running balance."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                {direction === 'IN' ? 'Customer *' : 'Supplier *'}
              </label>
              <select
                required
                value={contactId}
                onChange={(e) => {
                  setContactId(e.target.value);
                  setOrderId('');
                }}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                {eligibleParties.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} (Bal: {formatINR(c.runningBalance)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Against {direction === 'IN' ? 'Tax Invoice' : 'Purchase Order'}
              </label>
              <select
                value={orderId}
                onChange={(e) => {
                  setOrderId(e.target.value);
                  const found = openOrdersForParty.find((o) => String(o.id) === e.target.value);
                  if (found) setAmount(String(found.due));
                }}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                <option value="">On Account (Unallocated)</option>
                {openOrdersForParty.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Payment Date</label>
              <input
                type="date"
                required
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Amount (₹) *</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Payment Mode</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as PaymentMode)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                {PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">UTR / Cheque / UPI Ref</label>
              <input
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="e.g. UTR-HDFC2634100821"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Notes</label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional settlement remarks"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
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
              {saving ? 'Recording...' : 'Save Payment Entry'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
