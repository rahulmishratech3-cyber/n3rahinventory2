import { Plus, Search, Truck } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';
import { addDaysISO, formatDate, formatINR, todayISO } from '../lib/format';
import type { Contact, CustomerPo, Item } from '../types';

interface CustomerPosViewProps {
  customerPos: CustomerPo[];
  contacts: Contact[];
  items: Item[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function CustomerPosView({
  customerPos,
  contacts,
  items,
  onRefresh,
  onNotify,
}: CustomerPosViewProps) {
  const customers = useMemo(() => contacts.filter((c) => c.type === 'Customer'), [contacts]);
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<CustomerPo | null>(null);
  const [saving, setSaving] = useState(false);

  // Create form state
  const [poNumber, setPoNumber] = useState('');
  const [contactId, setContactId] = useState('');
  const [poDate, setPoDate] = useState(todayISO());
  const [deliveryDate, setDeliveryDate] = useState(addDaysISO(todayISO(), 21));
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<
    Array<{ itemId: string; orderedQty: string; rate: string; gstRate: string }>
  >([]);

  // Dispatch modal state
  const [dispatchDate, setDispatchDate] = useState(todayISO());
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [dispatchNotes, setDispatchNotes] = useState('');
  const [createInvoice, setCreateInvoice] = useState(true);
  const [dispatchQtyMap, setDispatchQtyMap] = useState<Record<number, string>>({});

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customerPos;
    return customerPos.filter(
      (c) =>
        c.customerPoNumber.toLowerCase().includes(q) ||
        c.customerName.toLowerCase().includes(q) ||
        c.status.toLowerCase().includes(q),
    );
  }, [customerPos, search]);

  function openCreate() {
    setPoNumber('');
    setContactId(customers[0] ? String(customers[0].id) : '');
    const today = todayISO();
    setPoDate(today);
    setDeliveryDate(addDaysISO(today, 21));
    setNotes('');
    const first = items[0];
    setLines(
      first
        ? [
            {
              itemId: String(first.id),
              orderedQty: '50',
              rate: String(first.sellingPrice),
              gstRate: String(first.gstRate),
            },
          ]
        : [],
    );
    setCreateOpen(true);
  }

  function openDispatch(cpo: CustomerPo) {
    setDispatchTarget(cpo);
    setDispatchDate(todayISO());
    setVehicleNumber('');
    setDispatchNotes('');
    setCreateInvoice(Boolean(cpo.contactId));
    const map: Record<number, string> = {};
    for (const item of cpo.items) {
      const rem = Math.max(0, item.orderedQty - item.dispatchedQty);
      map[item.id] = rem > 0 ? String(rem) : '0';
    }
    setDispatchQtyMap(map);
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await api.createCustomerPo({
        customerPoNumber: poNumber,
        contactId: Number(contactId) || null,
        poDate,
        deliveryDate,
        notes,
        items: lines.map((l) => {
          const it = items.find((x) => String(x.id) === l.itemId);
          return {
            itemId: it?.id ?? null,
            sku: it?.sku || 'CUSTOM',
            itemName: it?.name || 'Item',
            hsnCode: it?.hsnCode || '73072100',
            unit: it?.unit || 'PCS',
            orderedQty: Number(l.orderedQty) || 1,
            rate: Number(l.rate) || 0,
            gstRate: Number(l.gstRate) || 18,
          };
        }),
      });
      onNotify(`Logged Customer PO ${created.customerPoNumber}`);
      setCreateOpen(false);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to create customer PO', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDispatchSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!dispatchTarget) return;
    setSaving(true);
    try {
      const payloadItems = Object.entries(dispatchQtyMap)
        .map(([idStr, qtyStr]) => ({
          customerPoItemId: Number(idStr),
          qtyDispatched: Number(qtyStr) || 0,
        }))
        .filter((x) => x.qtyDispatched > 0);

      const res = await api.dispatchCustomerPo(dispatchTarget.id, {
        dispatchDate,
        vehicleNumber,
        notes: dispatchNotes,
        createInvoice,
        items: payloadItems,
      });

      onNotify(
        res.generatedSalesOrder
          ? `Recorded ${res.dispatch.dispatchNumber} & generated Tax Invoice ${res.generatedSalesOrder.invoiceNumber}`
          : `Recorded partial dispatch ${res.dispatch.dispatchNumber} — stock deducted`,
      );
      setDispatchTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Dispatch failed', 'error');
    } finally {
      setSaving(false);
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
            placeholder="Search customer PO #, buyer..."
            className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" /> Record Customer PO
        </button>
      </div>

      {/* PO Cards with Itemized Fulfillment Tables */}
      <div className="space-y-4">
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            No inbound customer purchase orders found. Record one manually or import via AI PO Email Parser.
          </div>
        ) : (
          filtered.map((cpo) => {
            const totalOrdered = cpo.items.reduce((a, i) => a + i.orderedQty, 0);
            const totalDispatched = cpo.items.reduce((a, i) => a + i.dispatchedQty, 0);
            const pct = totalOrdered > 0 ? Math.round((totalDispatched / totalOrdered) * 100) : 0;

            return (
              <div key={cpo.id} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-900">
                        {cpo.customerPoNumber}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="text-sm font-medium text-slate-800">{cpo.customerName}</span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          cpo.status === 'Completed'
                            ? 'text-emerald-700'
                            : cpo.status === 'Partially Dispatched'
                              ? 'text-amber-700'
                              : 'text-blue-700'
                        }`}
                      >
                        {cpo.status}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>PO Date: {formatDate(cpo.poDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Delivery Due: {formatDate(cpo.deliveryDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Source: {cpo.source}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-700 tabular-nums">
                        Total Value: {formatINR(cpo.totalValue)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="w-36">
                      <div className="flex justify-between font-mono text-[11px] text-slate-600 tabular-nums">
                        <span>Dispatched</span>
                        <span>{pct}%</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full bg-blue-700" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                    {cpo.status !== 'Completed' && (
                      <button
                        type="button"
                        onClick={() => openDispatch(cpo)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
                      >
                        <Truck className="h-3.5 w-3.5" /> Record Dispatch
                      </button>
                    )}
                  </div>
                </div>

                {/* Line Items Progress */}
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 bg-slate-50/70 text-slate-500">
                        <th className="px-5 py-2">SKU &amp; Item</th>
                        <th className="px-4 py-2 text-right">Rate</th>
                        <th className="px-4 py-2 text-right">Ordered</th>
                        <th className="px-4 py-2 text-right">Dispatched</th>
                        <th className="px-5 py-2 text-right">Pending Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {cpo.items.map((item) => {
                        const pending = Math.max(0, item.orderedQty - item.dispatchedQty);
                        return (
                          <tr key={item.id}>
                            <td className="px-5 py-2">
                              <span className="font-mono text-slate-500">{item.sku}</span>{' '}
                              <span className="font-medium text-slate-900">{item.itemName}</span>
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-600">
                              {formatINR(item.rate)}
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-800">
                              {item.orderedQty} {item.unit}
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-emerald-700">
                              {item.dispatchedQty} {item.unit}
                            </td>
                            <td className="px-5 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                              {pending} {item.unit}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Dispatch Log Footer */}
                {cpo.dispatches.length > 0 && (
                  <div className="border-t border-slate-200 bg-slate-50/50 px-5 py-3">
                    <div className="text-[11px] font-semibold text-slate-500">
                      Dispatch History ({cpo.dispatches.length})
                    </div>
                    <div className="mt-1.5 space-y-1">
                      {cpo.dispatches.map((d) => (
                        <div
                          key={d.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-medium text-slate-900">
                              {d.dispatchNumber}
                            </span>
                            <span>{formatDate(d.dispatchDate)}</span>
                            {d.vehicleNumber && (
                              <span className="font-mono text-slate-500">· {d.vehicleNumber}</span>
                            )}
                            {d.invoiceNumber && (
                              <span className="font-mono text-blue-700">
                                · Invoice {d.invoiceNumber}
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[11px] text-slate-500">
                            {d.items.map((x) => `${x.sku}: ${x.qtyDispatched}`).join(', ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Create Customer PO Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Record Inbound Customer PO"
        subtitle="Track multi-lot partial deliveries and remaining quantities against a buyer's purchase order."
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">Customer PO Number *</label>
              <input
                required
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="e.g. BAA/PO/26-27/519"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Customer *</label>
              <select
                required
                value={contactId}
                onChange={(e) => setContactId(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">PO Date</label>
              <input
                type="date"
                value={poDate}
                onChange={(e) => setPoDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Delivery Schedule Due</label>
              <input
                type="date"
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Ordered Line Items</span>
              <button
                type="button"
                onClick={() => {
                  const it = items[0];
                  setLines((prev) => [
                    ...prev,
                    {
                      itemId: it ? String(it.id) : '',
                      orderedQty: '20',
                      rate: it ? String(it.sellingPrice) : '0',
                      gstRate: it ? String(it.gstRate) : '18',
                    },
                  ]);
                }}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                + Add Line
              </button>
            </div>
            {lines.map((l, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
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
                              rate: String(it.sellingPrice),
                              gstRate: String(it.gstRate),
                            }
                          : row,
                      ),
                    );
                  }}
                  className="col-span-7 h-9 rounded border border-slate-300 bg-white px-2 text-xs"
                >
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} — {it.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="1"
                  value={l.orderedQty}
                  onChange={(e) =>
                    setLines((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, orderedQty: e.target.value } : row)),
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
              </div>
            ))}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">Remarks</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Delivery gate, schedule notes..."
              className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="h-9 rounded-md border border-slate-300 px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Customer PO'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Partial / Full Dispatch Modal */}
      <Modal
        open={Boolean(dispatchTarget)}
        onClose={() => setDispatchTarget(null)}
        title={`Record Dispatch — ${dispatchTarget?.customerPoNumber ?? ''}`}
        subtitle="Enter quantities for this delivery lot. Inventory stock is deducted automatically."
      >
        {dispatchTarget && (
          <form onSubmit={handleDispatchSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Dispatch Date</label>
                <input
                  type="date"
                  required
                  value={dispatchDate}
                  onChange={(e) => setDispatchDate(e.target.value)}
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Vehicle Number</label>
                <input
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value)}
                  placeholder="MH-14-HG-4821"
                  className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm uppercase"
                />
              </div>
            </div>

            <div className="overflow-hidden rounded-md border border-slate-200">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2 text-right">Remaining</th>
                    <th className="w-32 px-3 py-2 text-right">Dispatch Now</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dispatchTarget.items.map((item) => {
                    const remaining = Math.max(0, item.orderedQty - item.dispatchedQty);
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-900">{item.itemName}</div>
                          <div className="font-mono text-[11px] text-slate-400">{item.sku}</div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                          {remaining} {item.unit}
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            max={remaining}
                            step="0.01"
                            disabled={remaining <= 0}
                            value={dispatchQtyMap[item.id] ?? '0'}
                            onChange={(e) =>
                              setDispatchQtyMap((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            className="h-8 w-full rounded border border-slate-300 px-2 text-right font-mono text-xs disabled:bg-slate-100"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">Dispatch Notes</label>
              <input
                value={dispatchNotes}
                onChange={(e) => setDispatchNotes(e.target.value)}
                placeholder="Packing lot, gate pass or challan notes..."
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm"
              />
            </div>

            {dispatchTarget.contactId && (
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={createInvoice}
                  onChange={(e) => setCreateInvoice(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                Automatically generate GST Tax Invoice for this dispatched lot
              </label>
            )}

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => setDispatchTarget(null)}
                className="h-9 rounded-md border border-slate-300 px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-9 rounded-md bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {saving ? 'Processing...' : 'Confirm Dispatch'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
