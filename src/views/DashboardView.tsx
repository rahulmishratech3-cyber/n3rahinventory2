import { ArrowUpRight, AlertTriangle } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDate, formatINR, formatINRCompact } from '../lib/format';
import type { DashboardSummary, ModuleKey } from '../types';

interface DashboardViewProps {
  summary: DashboardSummary | null;
  loading: boolean;
  fiscalYearLabel: string;
  onNavigate: (mod: ModuleKey) => void;
}

export function DashboardView({
  summary,
  loading,
  fiscalYearLabel,
  onNavigate,
}: DashboardViewProps) {
  if (loading || !summary) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 animate-pulse rounded-lg border border-slate-200 bg-white p-5" />
          ))}
        </div>
        <div className="h-80 animate-pulse rounded-lg border border-slate-200 bg-white" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white sm:grid-cols-2 sm:divide-y-0 sm:divide-x xl:grid-cols-4">
        <div className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Revenue</span>
            <span>FY {fiscalYearLabel}</span>
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {formatINRCompact(summary.totalRevenue)}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
            <span>Receivables: {formatINRCompact(summary.totalReceivables)}</span>
            <button
              type="button"
              onClick={() => onNavigate('sales')}
              className="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Invoices <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Inventory Valuation</span>
            <span>{summary.totalSkus} SKUs</span>
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {formatINRCompact(summary.stockValue)}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
            <span>At landed cost basis</span>
            <button
              type="button"
              onClick={() => onNavigate('items')}
              className="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Item Master <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Pending Orders</span>
            <span>Open POs: {summary.openCustomerPosCount}</span>
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {summary.pendingOrdersCount}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
            <span>Payables: {formatINRCompact(summary.totalPayables)}</span>
            <button
              type="button"
              onClick={() => onNavigate('customer_pos')}
              className="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Dispatches <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Low Stock Alerts</span>
            <span className={summary.lowStockItemsCount > 0 ? 'font-medium text-red-700' : 'text-emerald-700'}>
              {summary.lowStockItemsCount > 0 ? 'Reorder Required' : 'Healthy'}
            </span>
          </div>
          <div
            className={`mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums ${
              summary.lowStockItemsCount > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {summary.lowStockItemsCount}
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
            <span>Below reorder threshold</span>
            <button
              type="button"
              onClick={() => onNavigate('purchases')}
              className="inline-flex items-center gap-0.5 font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Raise PO <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Chart + Low Stock Alerts Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Revenue, Purchases &amp; Collections
              </h2>
              <p className="text-xs text-slate-500">
                Monthly billing vs inward cashflow for FY {fiscalYearLabel}
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span>Sales (Blue)</span>
              <span aria-hidden="true">·</span>
              <span>Collections (Emerald)</span>
              <span aria-hidden="true">·</span>
              <span>Purchases (Slate)</span>
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.monthlySeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis
                  dataKey="month"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 12 }}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  tickFormatter={(v: number) => (v >= 100000 ? `${(v / 100000).toFixed(1)}L` : `${v / 1000}k`)}
                />
                <Tooltip
                  formatter={(value: unknown) => formatINR(Number(value) || 0)}
                  contentStyle={{
                    borderRadius: '6px',
                    borderColor: '#cbd5e1',
                    fontSize: '12px',
                    fontFamily: 'var(--font-mono)',
                  }}
                />
                <Bar dataKey="sales" name="Sales Invoiced" fill="#1d4ed8" radius={[3, 3, 0, 0]} maxBarSize={24} />
                <Bar
                  dataKey="collections"
                  name="Cash Collected"
                  fill="#059669"
                  radius={[3, 3, 0, 0]}
                  maxBarSize={24}
                />
                <Bar dataKey="purchases" name="Purchases" fill="#94a3b8" radius={[3, 3, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Low Stock Alert Panel */}
        <div className="flex flex-col rounded-lg border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Low Stock Watchlist
              </h2>
              <p className="text-xs text-slate-500">Items at or below reorder threshold</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('stock')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Stock Ledger
            </button>
          </div>
          {summary.lowStockItems.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <p className="text-sm font-medium text-slate-700">All SKUs above reorder levels</p>
              <p className="mt-1 text-xs text-slate-500">No urgent replenishment alerts right now.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {summary.lowStockItems.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-4 px-5 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-900">{item.name}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
                      <span>{item.sku}</span>
                      <span aria-hidden="true">·</span>
                      <span>Min {item.reorderLevel} {item.unit}</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="inline-flex items-center gap-1 font-mono text-sm font-semibold text-red-700 tabular-nums">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {item.currentStock} {item.unit}
                    </div>
                    <div className="text-xs text-slate-500">
                      Deficit {Math.max(0, item.reorderLevel - item.currentStock)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Split: Recent Tax Invoices & Active Customer POs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Recent GST Tax Invoices
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('sales')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              View All
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="px-5 py-2.5">Invoice #</th>
                  <th className="px-4 py-2.5">Customer</th>
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Tax Split</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-5 py-2.5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.recentSales.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-2.5 font-mono text-xs font-medium text-slate-900 whitespace-nowrap">
                      {inv.invoiceNumber}
                    </td>
                    <td className="max-w-[200px] truncate px-4 py-2.5 text-slate-800">
                      {inv.customerName}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                      {formatDate(inv.invoiceDate)}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                      {inv.taxMode === 'INTRA' ? 'CGST + SGST' : 'IGST'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-medium text-slate-900 tabular-nums whitespace-nowrap">
                      {formatINR(inv.grandTotal)}
                    </td>
                    <td className="px-5 py-2.5 text-right text-xs font-medium whitespace-nowrap">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Open Customer POs
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('customer_pos')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
            >
              Manage Dispatches
            </button>
          </div>
          {summary.pendingCustomerPos.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              All customer purchase orders have been fully dispatched.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {summary.pendingCustomerPos.map((cpo) => {
                const ordered = cpo.items.reduce((a, i) => a + i.orderedQty, 0);
                const dispatched = cpo.items.reduce((a, i) => a + i.dispatchedQty, 0);
                const pct = ordered > 0 ? Math.round((dispatched / ordered) * 100) : 0;
                return (
                  <div key={cpo.id} className="px-5 py-3.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900">
                        {cpo.customerPoNumber}
                      </span>
                      <span className="font-mono text-xs text-slate-700 tabular-nums">
                        {formatINR(cpo.totalValue)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="truncate">{cpo.customerName}</span>
                      <span className="shrink-0">Due {formatDate(cpo.deliveryDate)}</span>
                    </div>
                    <div className="mt-2 flex items-center gap-3">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full bg-blue-700 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="font-mono text-xs text-slate-600 tabular-nums">
                        {dispatched}/{ordered} ({pct}%)
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
