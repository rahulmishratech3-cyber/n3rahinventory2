import { CheckCircle2, Plus, Search, Trash2 } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';
import { addDaysISO, formatDate, formatINR, todayISO } from '../lib/format';
import type { Contact, Item, PurchaseOrder } from '../types';

interface PurchasesViewProps {
  purchases: PurchaseOrder[];
  contacts: Contact[];
  items: Item[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function PurchasesView({
  purchases,
  contacts,
  items,
  onRefresh,
  onNotify,
}: PurchasesViewProps) {
  const suppliers = useMemo(() => contacts.filter((c) => c.type === 'Supplier'), [contacts]);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [receivingId, setReceivingId] = useState<number | null>(null);

  const [contactId, setContactId] = useState('');
  const [orderDate, setOrderDate] = useState(todayISO());
  const [expectedDate, setExpectedDate] = useState(addDaysISO(todayISO(), 10));
  const [status, setStatus] = useState<'Ordered' | 'Received'>('Ordered');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<
    Array<{ itemId: string; quantity: string; rate: string; gstRate: string }>
  >([]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return purchases;
    return purchases.filter(
      (p) =>
        p.poNumber.toLowerCase().includes(q) ||
        p.supplierName.toLowerCase().includes(q) ||
        p.status.toLowerCase().includes(q),
    );
  }, [purchases, search]);

  function openNewPo() {
    setContactId(suppliers[0] ? String(suppliers[0].id) : '');
    const today = todayISO();
    setOrderDate(today);
    setExpectedDate(addDaysISO(today, 10));
    setStatus('Ordered');
    setNotes('');
    const lowItem = items.find((i) => i.currentStock <= i.reorderLevel) ?? items[0];
    setLines(
      lowItem
        ? [
            {
              itemId: String(lowItem.id),
              quantity: String(Math.max(25, lowItem.reorderLevel * 2 - lowItem.currentStock)),
              rate: String(lowItem.costPrice),
              gstRate: String(lowItem.gstRate),
            },
          ]
        : [],
    );
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!contactId || lines.length === 0) return;
    setSaving(true);
    try {
      const created = await api.createPurchase({
        contactId: Number(contactId),
        orderDate,
        expectedDate,
        status,
        notes,
        items: lines.map((l) => {
          const it = items.find((x) => String(x.id) === l.itemId);
          return {
            itemId: it?.id ?? null,
            sku: it?.sku || 'CUSTOM',
            itemName: it?.name || 'Material',
            hsnCode: it?.hsnCode || '73072100',
            unit: it?.unit || 'PCS',
            quantity: Number(l.quantity) || 1,
            rate: Number(l.rate) || 0,
            gstRate: Number(l.gstRate) || 18,
          };
        }),
      });
      onNotify(
        status === 'Received'
          ? `Purchase ${created.poNumber} saved & stock updated`
          : `Supplier PO ${created.poNumber} created`,
      );
      setModalOpen(false);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to create PO', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleReceive(po: PurchaseOrder) {
    setReceivingId(po.id);
    try {
      await api.receivePurchase(po.id);
      onNotify(`Received goods for ${po.poNumber} — inventory stock incremented`);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to receive PO', 'error');
    } finally {
      setReceivingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search supplier PO #, vendor..."
            className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={openNewPo}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" /> Raise Supplier PO
        </button>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">PO #</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">Order / Expected</th>
                <th className="px-4 py-3">Items</th>
                <th className="px-4 py-3 text-right">Total Value</th>
                <th className="px-4 py-3">Delivery Status</th>
                <th className="px-4 py-3 text-right">Payment</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-10 text-center text-sm text-slate-500">
                    No purchase orders recorded yet.
                  </td>
                </tr>
              ) : (
                filtered.map((po) => (
                  <tr key={po.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {po.poNumber}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{po.supplierName}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {po.supplierGstin} · {po.placeOfSupply}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      <div>{formatDate(po.orderDate)}</div>
                      <div className="text-[11px] text-slate-400">
                        ETA {formatDate(po.expectedDate)}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">
                      {po.items.map((l) => (
                        <div key={l.id} className="truncate max-w-[230px]">
                          {l.quantity} {l.unit} · {l.itemName}
                        </div>
                      ))}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatINR(po.grandTotal)}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium whitespace-nowrap">
                      <span
                        className={
                          po.status === 'Received'
                            ? 'text-emerald-700'
                            : po.status === 'Ordered'
                              ? 'text-amber-700'
                              : 'text-slate-600'
                        }
                      >
                        {po.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right text-xs font-medium whitespace-nowrap">
                      <span
                        className={
                          po.paymentStatus === 'Paid'
                            ? 'text-emerald-700'
                            : po.paymentStatus === 'Partial'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {po.paymentStatus}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {po.status !== 'Received' ? (
                        <button
                          type="button"
                          disabled={receivingId === po.id}
                          onClick={() => handleReceive(po)}
                          className="inline-flex items-center gap-1 rounded border border-emerald-700 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {receivingId === po.id ? 'Receiving...' : 'Receive Stock'}
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">Stock Inwarded</span>
                      )}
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
        title="Create Supplier Purchase Order"
        subtitle="Issue an outbound procurement order to a vendor and optionally receive goods immediately into stock."
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Supplier *</label>
              <select
                required
                value={contactId}
                onChange={(e) => setContactId(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.placeOfSupply})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Initial Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as 'Ordered' | 'Received')}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                <option value="Ordered">Ordered (Pending Receipt)</option>
                <option value="Received">Received (Add Stock Now)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">Order Date</label>
              <input
                type="date"
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Expected Delivery</label>
              <input
                type="date"
                value={expectedDate}
                onChange={(e) => setExpectedDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Order Items</span>
              <button
                type="button"
                onClick={() => {
                  const it = items[0];
                  setLines((prev) => [
                    ...prev,
                    {
                      itemId: it ? String(it.id) : '',
                      quantity: '10',
                      rate: it ? String(it.costPrice) : '0',
                      gstRate: it ? String(it.gstRate) : '18',
                    },
                  ]);
                }}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                + Add Item
              </button>
            </div>
            <div className="space-y-2">
              {lines.map((l, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2">
                  <select
                    value={l.itemId}
                    onChange={(e) => {
                      const it = items.find((x) => String(x.id) === e.target.value);
                      setLines((prev) =>
                        prev.map((row, i) =>
                          i === idx && it
                            ? {
                                ...row,
                                itemId: String(it.id),
                                rate: String(it.costPrice),
                                gstRate: String(it.gstRate),
                              }
                            : row,
                        ),
                      );
                    }}
                    className="col-span-6 h-9 rounded border border-slate-300 bg-white px-2 text-xs"
                  >
                    {items.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.sku} — {it.name} (Stock: {it.currentStock})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    value={l.quantity}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)),
                      )
                    }
                    placeholder="Qty"
                    className="col-span-2 h-9 rounded border border-slate-300 px-2 text-right font-mono text-xs"
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={l.rate}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, rate: e.target.value } : row)),
                      )
                    }
                    placeholder="Rate"
                    className="col-span-3 h-9 rounded border border-slate-300 px-2 text-right font-mono text-xs"
                  />
                  <button
                    type="button"
                    disabled={lines.length <= 1}
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="col-span-1 flex justify-center text-slate-400 hover:text-red-700 disabled:opacity-30"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">Vendor Notes</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Include mill test certificate, delivery instructions..."
              className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
            />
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
              {saving ? 'Saving...' : 'Save Purchase Order'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
