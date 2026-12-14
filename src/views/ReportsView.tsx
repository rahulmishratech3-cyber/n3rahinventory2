import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { exportRowsToExcel } from '../lib/excel';
import { formatDate, formatINR } from '../lib/format';
import type { Contact, Item, PurchaseOrder, SalesOrder } from '../types';

interface ReportsViewProps {
  sales: SalesOrder[];
  purchases: PurchaseOrder[];
  items: Item[];
  contacts: Contact[];
  fiscalYearLabel: string;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

type ReportTab = 'gstr1' | 'purchases' | 'hsn' | 'stock' | 'outstanding';

export function ReportsView({
  sales,
  purchases,
  items,
  contacts,
  fiscalYearLabel,
  onNotify,
}: ReportsViewProps) {
  const [tab, setTab] = useState<ReportTab>('gstr1');

  const hsnSummary = useMemo(() => {
    const map = new Map<
      string,
      {
        hsnCode: string;
        description: string;
        unit: string;
        gstRate: number;
        totalQty: number;
        taxableValue: number;
        cgst: number;
        sgst: number;
        igst: number;
        totalValue: number;
      }
    >();
    for (const s of sales) {
      for (const l of s.items) {
        const key = `${l.hsnCode}-${l.gstRate}`;
        const cur = map.get(key) ?? {
          hsnCode: l.hsnCode,
          description: l.itemName,
          unit: l.unit,
          gstRate: l.gstRate,
          totalQty: 0,
          taxableValue: 0,
          cgst: 0,
          sgst: 0,
          igst: 0,
          totalValue: 0,
        };
        cur.totalQty += l.quantity;
        cur.taxableValue += l.taxableValue;
        cur.cgst += l.cgstAmount;
        cur.sgst += l.sgstAmount;
        cur.igst += l.igstAmount;
        cur.totalValue += l.lineTotal;
        map.set(key, cur);
      }
    }
    return Array.from(map.values());
  }, [sales]);

  const outstandingContacts = useMemo(
    () => contacts.filter((c) => Math.abs(c.runningBalance) > 0.01),
    [contacts],
  );

  function handleExportActiveReport() {
    if (tab === 'gstr1') {
      exportRowsToExcel(
        sales.map((s) => ({
          'Invoice Number': s.invoiceNumber,
          'Invoice Date': s.invoiceDate,
          'Party Name': s.customerName,
          GSTIN: s.customerGstin || 'B2C',
          'Place of Supply': `${s.stateCode}-${s.placeOfSupply}`,
          'Invoice Type': s.invoiceType,
          'Taxable Value': s.subtotal,
          CGST: s.cgstTotal,
          SGST: s.sgstTotal,
          IGST: s.igstTotal,
          Freight: s.freight,
          'Invoice Value': s.grandTotal,
          'Payment Status': s.paymentStatus,
        })),
        'GSTR1_Sales',
        `n3rah_gstr1_sales_${fiscalYearLabel}.xlsx`,
      );
      onNotify('Exported GSTR-1 Sales Register (.xlsx)');
    } else if (tab === 'purchases') {
      exportRowsToExcel(
        purchases.map((p) => ({
          'PO Number': p.poNumber,
          'Order Date': p.orderDate,
          Supplier: p.supplierName,
          'Supplier GSTIN': p.supplierGstin,
          'Place of Supply': p.placeOfSupply,
          Status: p.status,
          'Taxable Value': p.subtotal,
          CGST: p.cgstTotal,
          SGST: p.sgstTotal,
          IGST: p.igstTotal,
          'Total Value': p.grandTotal,
          'Payment Status': p.paymentStatus,
        })),
        'Purchase_Register',
        `n3rah_purchase_register_${fiscalYearLabel}.xlsx`,
      );
      onNotify('Exported Purchase Register (.xlsx)');
    } else if (tab === 'hsn') {
      exportRowsToExcel(
        hsnSummary.map((h) => ({
          'HSN Code': h.hsnCode,
          Description: h.description,
          UQC: h.unit,
          'Total Quantity': h.totalQty,
          'GST %': h.gstRate,
          'Taxable Value': h.taxableValue,
          CGST: h.cgst,
          SGST: h.sgst,
          IGST: h.igst,
          'Total Value': h.totalValue,
        })),
        'HSN_Summary',
        `n3rah_hsn_summary_${fiscalYearLabel}.xlsx`,
      );
      onNotify('Exported HSN Summary Report (.xlsx)');
    } else if (tab === 'stock') {
      exportRowsToExcel(
        items.map((i) => ({
          SKU: i.sku,
          'Item Name': i.name,
          HSN: i.hsnCode,
          Unit: i.unit,
          'On Hand Qty': i.currentStock,
          'Cost Price': i.costPrice,
          'Stock Valuation': i.currentStock * i.costPrice,
          'Selling Price': i.sellingPrice,
          'Reorder Level': i.reorderLevel,
        })),
        'Stock_Valuation',
        `n3rah_stock_valuation_${fiscalYearLabel}.xlsx`,
      );
      onNotify('Exported Stock Valuation Report (.xlsx)');
    } else {
      exportRowsToExcel(
        outstandingContacts.map((c) => ({
          Type: c.type,
          'Party Name': c.name,
          GSTIN: c.gstin,
          'Place of Supply': c.placeOfSupply,
          'Running Balance': c.runningBalance,
          Nature: c.type === 'Customer' ? 'Receivable' : 'Payable',
        })),
        'Party_Outstanding',
        `n3rah_party_outstanding_${fiscalYearLabel}.xlsx`,
      );
      onNotify('Exported Party Outstanding Ledger (.xlsx)');
    }
  }

  const tabs: Array<{ key: ReportTab; label: string }> = [
    { key: 'gstr1', label: 'GSTR-1 Sales Register' },
    { key: 'purchases', label: 'Purchase Register' },
    { key: 'hsn', label: 'HSN Summary' },
    { key: 'stock', label: 'Stock Valuation' },
    { key: 'outstanding', label: 'Party Outstanding (AR/AP)' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                tab === t.key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={handleExportActiveReport}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-700 px-3.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" /> Export Accountant Excel (.xlsx)
        </button>
      </div>

      {/* Report Table Container */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          {tab === 'gstr1' && (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                  <th className="px-4 py-3">Invoice #</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Buyer &amp; GSTIN</th>
                  <th className="px-4 py-3">POS</th>
                  <th className="px-4 py-3 text-right">Taxable</th>
                  <th className="px-4 py-3 text-right">CGST</th>
                  <th className="px-4 py-3 text-right">SGST</th>
                  <th className="px-4 py-3 text-right">IGST</th>
                  <th className="px-4 py-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sales.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                      {s.invoiceNumber}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {formatDate(s.invoiceDate)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{s.customerName}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {s.customerGstin || 'B2C'}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {s.stateCode}-{s.placeOfSupply}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(s.subtotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(s.cgstTotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(s.sgstTotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(s.igstTotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatINR(s.grandTotal)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'purchases' && (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                  <th className="px-4 py-3">PO #</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Supplier &amp; GSTIN</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Taxable</th>
                  <th className="px-4 py-3 text-right">Input Tax</th>
                  <th className="px-4 py-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchases.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                      {p.poNumber}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{formatDate(p.orderDate)}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{p.supplierName}</div>
                      <div className="font-mono text-[11px] text-slate-400">{p.supplierGstin}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{p.status}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(p.subtotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(p.cgstTotal + p.sgstTotal + p.igstTotal)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatINR(p.grandTotal)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'hsn' && (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                  <th className="px-4 py-3">HSN Code</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Total Qty</th>
                  <th className="px-4 py-3 text-right">GST %</th>
                  <th className="px-4 py-3 text-right">Taxable</th>
                  <th className="px-4 py-3 text-right">CGST</th>
                  <th className="px-4 py-3 text-right">SGST</th>
                  <th className="px-4 py-3 text-right">IGST</th>
                  <th className="px-4 py-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hsnSummary.map((h) => (
                  <tr key={`${h.hsnCode}-${h.gstRate}`} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                      {h.hsnCode}
                    </td>
                    <td className="px-4 py-2.5 text-slate-800">{h.description}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {h.totalQty} {h.unit}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{h.gstRate}%</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(h.taxableValue)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(h.cgst)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(h.sgst)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(h.igst)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatINR(h.totalValue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'stock' && (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                  <th className="px-4 py-3">SKU</th>
                  <th className="px-4 py-3">Item Name</th>
                  <th className="px-4 py-3">HSN</th>
                  <th className="px-4 py-3 text-right">On Hand</th>
                  <th className="px-4 py-3 text-right">Unit Cost</th>
                  <th className="px-4 py-3 text-right">Stock Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((i) => (
                  <tr key={i.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{i.sku}</td>
                    <td className="px-4 py-2.5 text-slate-800">{i.name}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-600">{i.hsnCode}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {i.currentStock} {i.unit}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {formatINR(i.costPrice)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatINR(i.currentStock * i.costPrice)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'outstanding' && (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                  <th className="px-4 py-3">Party Name</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">GSTIN</th>
                  <th className="px-4 py-3">State</th>
                  <th className="px-4 py-3 text-right">Balance</th>
                  <th className="px-4 py-3 text-right">Ledger Nature</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {outstandingContacts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-10 text-center text-slate-500">
                      No open receivables or payables.
                    </td>
                  </tr>
                ) : (
                  outstandingContacts.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-slate-900">{c.name}</td>
                      <td className="px-4 py-2.5 text-slate-600">{c.type}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{c.gstin}</td>
                      <td className="px-4 py-2.5 text-slate-600">{c.placeOfSupply}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(c.runningBalance)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium">
                        <span className={c.type === 'Customer' ? 'text-amber-700' : 'text-red-700'}>
                          {c.type === 'Customer' ? 'Accounts Receivable' : 'Accounts Payable'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
