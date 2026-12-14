import { ArrowDownLeft, ArrowUpRight, Plus, Search } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { Modal } from '../components/Modal';
import { api } from '../lib/api';
import { STOCK_REASONS } from '../lib/constants';
import { formatDate } from '../lib/format';
import type { Item, StockAdjustment } from '../types';

interface StockViewProps {
  items: Item[];
  adjustments: StockAdjustment[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export function StockView({ items, adjustments, onRefresh, onNotify }: StockViewProps) {
  const [search, setSearch] = useState('');
  const [dirFilter, setDirFilter] = useState<'ALL' | 'IN' | 'OUT'>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    itemId: items[0]?.id ? String(items[0].id) : '',
    adjustmentType: 'OUT' as 'IN' | 'OUT',
    reason: 'Damage / Shrinkage',
    quantity: '',
    referenceCode: '',
    notes: '',
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return adjustments.filter((a) => {
      if (dirFilter !== 'ALL' && a.adjustmentType !== dirFilter) return false;
      if (!q) return true;
      return (
        a.itemName.toLowerCase().includes(q) ||
        a.sku.toLowerCase().includes(q) ||
        a.referenceCode.toLowerCase().includes(q) ||
        a.reason.toLowerCase().includes(q)
      );
    });
  }, [adjustments, search, dirFilter]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const targetId = Number(form.itemId) || items[0]?.id;
      if (!targetId) throw new Error('Select an item first.');
      await api.createStockAdjustment({
        itemId: targetId,
        adjustmentType: form.adjustmentType,
        reason: form.reason,
        quantity: Number(form.quantity),
        referenceCode: form.referenceCode,
        notes: form.notes,
      });
      onNotify('Stock adjustment recorded in audit ledger');
      setModalOpen(false);
      setForm({
        itemId: String(targetId),
        adjustmentType: 'OUT',
        reason: 'Damage / Shrinkage',
        quantity: '',
        referenceCode: '',
        notes: '',
      });
      await onRefresh();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Adjustment failed', 'error');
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
              placeholder="Search SKU, reference, reason..."
              className="h-9 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5">
            {(['ALL', 'IN', 'OUT'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => setDirFilter(dir)}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  dirFilter === dir
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {dir === 'ALL' ? 'All Movements' : dir === 'IN' ? 'Inward (IN)' : 'Outward (OUT)'}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setForm((prev) => ({ ...prev, itemId: prev.itemId || String(items[0]?.id || '') }));
            setModalOpen(true);
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" /> Record Stock Adjustment
        </button>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Reference</th>
                <th className="px-4 py-3">Item / SKU</th>
                <th className="px-4 py-3">Movement &amp; Reason</th>
                <th className="px-4 py-3 text-right">Qty Delta</th>
                <th className="px-4 py-3 text-right">Before</th>
                <th className="px-4 py-3 text-right">After</th>
                <th className="px-4 py-3">Notes / User</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-10 text-center text-sm text-slate-500">
                    No stock ledger entries found.
                  </td>
                </tr>
              ) : (
                filtered.map((adj) => (
                  <tr key={adj.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                      {formatDate(adj.createdAt)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs font-medium text-slate-900 whitespace-nowrap">
                      {adj.referenceCode}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{adj.itemName}</div>
                      <div className="font-mono text-xs text-slate-500">{adj.sku}</div>
                    </td>
                    <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          adj.adjustmentType === 'IN' ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {adj.adjustmentType === 'IN' ? (
                          <ArrowDownLeft className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        )}
                        {adj.reason}
                      </span>
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                        adj.quantityChange >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {adj.quantityChange > 0 ? `+${adj.quantityChange}` : adj.quantityChange}{' '}
                      {adj.unit}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {adj.stockBefore}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-medium text-slate-900 tabular-nums whitespace-nowrap">
                      {adj.stockAfter} {adj.unit}
                    </td>
                    <td className="max-w-[220px] px-4 py-2.5 text-xs text-slate-500">
                      <div className="truncate">{adj.notes || '—'}</div>
                      <div className="text-[11px] text-slate-400">By {adj.createdBy}</div>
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
        title="Manual Stock Adjustment"
        subtitle="Audit-logged inventory addition or reduction for shrinkage, damages, or physical verification."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700">Select Item *</label>
            <select
              required
              value={form.itemId}
              onChange={(e) => setForm({ ...form, itemId: e.target.value })}
              className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none"
            >
              {items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.sku} — {it.name} (On Hand: {it.currentStock} {it.unit})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Direction</label>
              <select
                value={form.adjustmentType}
                onChange={(e) =>
                  setForm({ ...form, adjustmentType: e.target.value as 'IN' | 'OUT' })
                }
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="OUT">Stock OUT (Reduce)</option>
                <option value="IN">Stock IN (Add)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Reason</label>
              <select
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-blue-600 focus:outline-none"
              >
                {STOCK_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Quantity *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">Reference Code</label>
              <input
                value={form.referenceCode}
                onChange={(e) => setForm({ ...form, referenceCode: e.target.value })}
                placeholder="e.g. QC-REJ-102"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 font-mono text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Audit Notes</label>
              <input
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Explain discrepancy or QC note"
                className="mt-1 h-9 w-full rounded-md border border-slate-300 px-3 text-sm focus:border-blue-600 focus:outline-none"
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
              {saving ? 'Recording...' : 'Save Adjustment'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
