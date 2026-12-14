import { Copy, Download, Loader2, Printer, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { formatDate, formatINR } from '../lib/format';
import { generateInvoiceA4Pdf, type PdfCopyDef, type PdfHsnRow } from '../lib/invoicePdf';
import type { CompanyProfile, Contact, SalesOrder } from '../types';
import { BankQrCode, buildBankQrPayload, generateBankQrDataUrl } from './BankQrCode';

export type InvoiceCopyKey = 'all' | 'original' | 'duplicate' | 'triplicate' | 'extra';

interface CopyDefinition extends PdfCopyDef {
  shortLabel: string;
}

const DEFAULT_LOGO_PATH = '/assets/aistudio/Gemini_Generated_Image_ptslosptslosptsl_44b2e386.png';

const INVOICE_COPIES: CopyDefinition[] = [
  {
    key: 'original',
    shortLabel: 'Original',
    formalLabel: 'ORIGINAL FOR RECIPIENT',
    copyIndex: 1,
  },
  {
    key: 'duplicate',
    shortLabel: 'Duplicate',
    formalLabel: 'DUPLICATE FOR TRANSPORTER',
    copyIndex: 2,
  },
  {
    key: 'triplicate',
    shortLabel: 'Triplicate',
    formalLabel: 'TRIPLICATE FOR SUPPLIER',
    copyIndex: 3,
  },
  {
    key: 'extra',
    shortLabel: 'Extra Copy',
    formalLabel: 'EXTRA COPY',
    copyIndex: 4,
  },
];

interface InvoicePrintModalProps {
  invoice: SalesOrder | null;
  company: CompanyProfile;
  contact?: Contact;
  onClose: () => void;
}

function InvoiceSheet({
  invoice,
  company,
  contact,
  copyDef,
  isLastCopy,
  hsnRows,
  qrMeta,
  logoSrc,
}: {
  invoice: SalesOrder;
  company: CompanyProfile;
  contact?: Contact;
  copyDef: CopyDefinition;
  isLastCopy: boolean;
  hsnRows: PdfHsnRow[];
  qrMeta: { uri: string; vpa: string; label: string; shortLabel: string };
  logoSrc: string;
}) {
  const watermarkUrl = company.watermarkDataUrl || '';
  const watermarkOpacity = company.watermarkOpacity ?? 0.1;

  return (
    <div
      className={`print-only-container relative flex flex-col justify-between overflow-x-auto rounded-lg border border-slate-300 bg-white p-5 text-slate-900 shadow-xl sm:min-h-[297mm] sm:p-8 ${
        !isLastCopy ? 'invoice-copy-break' : ''
      }`}
    >
      {/* Firm Watermark Centered Behind Sheet Content */}
      {watermarkUrl && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden p-12"
        >
          <img
            src={watermarkUrl}
            alt=""
            style={{ opacity: watermarkOpacity }}
            className="max-h-[55%] max-w-[68%] select-none object-contain"
          />
        </div>
      )}

      {/* Top Section: Header + Party Meta + Line Items */}
      <div className="relative z-10 min-w-[640px] print:min-w-0">
        {/* Header */}
        <div className="flex items-start justify-between gap-6 border-b-2 border-slate-900 pb-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <img
              src={logoSrc}
              alt={`${company.companyName} Logo`}
              className="h-14 w-14 shrink-0 rounded border border-slate-200 bg-white object-contain p-0.5"
            />
            <div className="min-w-0">
              <div className="font-display text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
                {company.companyName}
              </div>
              <div className="mt-1 text-xs leading-relaxed text-slate-600">
                <div>
                  {company.address}, {company.city}, {company.state} ({company.stateCode}) —{' '}
                  {company.pincode}
                </div>
                <div className="mt-0.5 font-mono">
                  GSTIN: {company.gstin} · PAN: {company.pan} · Udyam: {company.udyamReg}
                </div>
                <div>
                  Phone: {company.phone} · Email: {company.email}
                </div>
              </div>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="font-display text-lg font-bold tracking-wide text-slate-900">
              TAX INVOICE
            </div>
            <div className="mt-1 border border-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-slate-900">
              {copyDef.formalLabel}
            </div>
            <div className="mt-2 font-mono text-sm font-semibold text-slate-900">
              {invoice.invoiceNumber}
            </div>
            <div className="text-xs text-slate-600">
              Date: {formatDate(invoice.invoiceDate)} · Copy {copyDef.copyIndex} of 4
            </div>
          </div>
        </div>

        {/* Party & Dispatch Meta */}
        <div className="grid grid-cols-2 divide-x divide-slate-200 border-b border-slate-200 py-3.5 text-xs">
          <div className="pr-4">
            <div className="font-semibold text-slate-500">Billed To (Recipient)</div>
            <div className="mt-1 text-sm font-semibold text-slate-900">{invoice.customerName}</div>
            {contact?.billingAddress && (
              <div className="mt-0.5 text-slate-600">{contact.billingAddress}</div>
            )}
            <div className="mt-1 font-mono text-slate-700">
              GSTIN: {invoice.customerGstin || 'Unregistered (B2C)'}
            </div>
            <div className="text-slate-600">
              Place of Supply: {invoice.placeOfSupply} (Code {invoice.stateCode}) ·{' '}
              {invoice.taxMode === 'INTRA' ? 'Intra-State' : 'Inter-State'}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-y-1.5 pl-4">
            <div className="text-slate-500">Due Date:</div>
            <div className="font-mono font-medium text-slate-900">{formatDate(invoice.dueDate)}</div>
            <div className="text-slate-500">Buyer PO Ref:</div>
            <div className="font-mono font-medium text-slate-900">{invoice.poReference || '—'}</div>
            <div className="text-slate-500">Vehicle No.:</div>
            <div className="font-mono font-medium text-slate-900">
              {invoice.vehicleNumber || '—'}
            </div>
            <div className="text-slate-500">E-Way Bill:</div>
            <div className="font-mono font-medium text-slate-900">
              {invoice.ewayBillNumber || '—'}
            </div>
          </div>
        </div>

        {/* Line Items Table (transparent row backgrounds so firm watermark shines through cleanly) */}
        <div className="mt-4">
          <table className="w-full border-collapse border border-slate-300 bg-transparent text-xs">
            <thead>
              <tr className="bg-slate-100/85 text-slate-700">
                <th className="border border-slate-300 px-2 py-2 text-center">#</th>
                <th className="border border-slate-300 px-2.5 py-2 text-left">
                  Description of Goods
                </th>
                <th className="border border-slate-300 px-2 py-2 text-center">HSN/SAC</th>
                <th className="border border-slate-300 px-2 py-2 text-right">Qty</th>
                <th className="border border-slate-300 px-2 py-2 text-right">Rate</th>
                <th className="border border-slate-300 px-2 py-2 text-right">Taxable</th>
                <th className="border border-slate-300 px-2 py-2 text-right">GST</th>
                <th className="border border-slate-300 px-2 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {invoice.items.map((line, idx) => (
                <tr key={line.id} className="bg-transparent">
                  <td className="border border-slate-300 px-2 py-1.5 text-center font-mono">
                    {idx + 1}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5">
                    <div className="font-medium text-slate-900">{line.itemName}</div>
                    <div className="font-mono text-[10px] text-slate-500">SKU: {line.sku}</div>
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-center font-mono">
                    {line.hsnCode}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                    {line.quantity} {line.unit}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                    {formatINR(line.rate)}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                    {formatINR(line.taxableValue)}
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-right font-mono tabular-nums">
                    {line.gstRate}%
                  </td>
                  <td className="border border-slate-300 px-2 py-1.5 text-right font-mono font-medium tabular-nums">
                    {formatINR(line.lineTotal)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bottom Section: Totals & HSN Summary + Bank Details / QR / Signatory grouped together */}
      <div className="relative z-10 mt-auto min-w-[640px] pt-6 print:min-w-0">
        {/* Totals & HSN Summary */}
        <div className="grid grid-cols-12 gap-4">
          <div className="col-span-7 flex flex-col justify-between">
            <div className="rounded border border-slate-200 bg-slate-50/90 p-2.5 text-xs">
              <div className="font-semibold text-slate-500">Amount Chargeable (in words)</div>
              <div className="mt-0.5 font-medium text-slate-900">{invoice.amountInWords}</div>
            </div>

            <div className="mt-3">
              <div className="mb-1 text-[11px] font-semibold text-slate-600">
                HSN / SAC Tax Summary
              </div>
              <table className="w-full border-collapse border border-slate-200 bg-white/85 text-[11px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-600">
                    <th className="border border-slate-200 px-2 py-1 text-left">HSN</th>
                    <th className="border border-slate-200 px-2 py-1 text-right">Taxable</th>
                    {invoice.taxMode === 'INTRA' ? (
                      <>
                        <th className="border border-slate-200 px-2 py-1 text-right">CGST</th>
                        <th className="border border-slate-200 px-2 py-1 text-right">SGST</th>
                      </>
                    ) : (
                      <th className="border border-slate-200 px-2 py-1 text-right">IGST</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {hsnRows.map((h) => (
                    <tr key={`${h.hsn}-${h.gstRate}`}>
                      <td className="border border-slate-200 px-2 py-1 font-mono">
                        {h.hsn} ({h.gstRate}%)
                      </td>
                      <td className="border border-slate-200 px-2 py-1 text-right font-mono tabular-nums">
                        {formatINR(h.taxable)}
                      </td>
                      {invoice.taxMode === 'INTRA' ? (
                        <>
                          <td className="border border-slate-200 px-2 py-1 text-right font-mono tabular-nums">
                            {formatINR(h.cgst)}
                          </td>
                          <td className="border border-slate-200 px-2 py-1 text-right font-mono tabular-nums">
                            {formatINR(h.sgst)}
                          </td>
                        </>
                      ) : (
                        <td className="border border-slate-200 px-2 py-1 text-right font-mono tabular-nums">
                          {formatINR(h.igst)}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="col-span-5">
            <div className="divide-y divide-slate-200 rounded border border-slate-300 bg-white/90 text-xs">
              <div className="flex justify-between px-3 py-1.5">
                <span className="text-slate-600">Taxable Subtotal</span>
                <span className="font-mono tabular-nums">{formatINR(invoice.subtotal)}</span>
              </div>
              {invoice.taxMode === 'INTRA' ? (
                <>
                  <div className="flex justify-between px-3 py-1.5">
                    <span className="text-slate-600">CGST</span>
                    <span className="font-mono tabular-nums">{formatINR(invoice.cgstTotal)}</span>
                  </div>
                  <div className="flex justify-between px-3 py-1.5">
                    <span className="text-slate-600">SGST</span>
                    <span className="font-mono tabular-nums">{formatINR(invoice.sgstTotal)}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between px-3 py-1.5">
                  <span className="text-slate-600">IGST</span>
                  <span className="font-mono tabular-nums">{formatINR(invoice.igstTotal)}</span>
                </div>
              )}
              {invoice.freight > 0 && (
                <div className="flex justify-between px-3 py-1.5">
                  <span className="text-slate-600">Freight &amp; Forwarding</span>
                  <span className="font-mono tabular-nums">{formatINR(invoice.freight)}</span>
                </div>
              )}
              <div className="flex justify-between px-3 py-1.5">
                <span className="text-slate-600">Round Off</span>
                <span className="font-mono tabular-nums">
                  {invoice.roundOff >= 0
                    ? `+${invoice.roundOff.toFixed(2)}`
                    : invoice.roundOff.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between bg-slate-100 px-3 py-2 text-sm font-bold text-slate-900">
                <span>Grand Total</span>
                <span className="font-mono tabular-nums">{formatINR(invoice.grandTotal)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer: Bank Details + Compact Balanced Payment QR + Signatory */}
        <div className="mt-4 border-t border-slate-300 pt-3.5 text-xs">
          <div className="grid grid-cols-12 items-stretch gap-3.5">
            <div className="col-span-5 space-y-2.5">
              <div>
                <div className="text-[11px] font-semibold text-slate-800">Company Bank Details</div>
                <div className="mt-1 font-mono text-[10.5px] leading-relaxed text-slate-600">
                  Bank: {company.bankName}
                  <br />
                  Branch: {company.branchName}
                  <br />
                  A/c No.:{' '}
                  <span className="font-semibold text-slate-900">{company.accountNumber}</span>
                  <br />
                  IFSC: <span className="font-semibold text-slate-900">{company.ifscCode}</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold text-slate-800">Terms &amp; Conditions</div>
                <div className="mt-0.5 whitespace-pre-line text-[10px] leading-snug text-slate-600">
                  {company.invoiceTerms}
                </div>
              </div>
            </div>

            {/* Compact, Balanced Direct Bank / UPI QR Block */}
            <div className="col-span-4 flex items-center">
              <div className="flex w-full items-center gap-2.5 rounded border border-slate-200 bg-slate-50/85 p-2">
                <BankQrCode
                  company={company}
                  amount={invoice.grandTotal}
                  invoiceNumber={invoice.invoiceNumber}
                  size={64}
                  className="shrink-0"
                />
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="text-[11px] font-semibold text-slate-900">Scan to Pay</div>
                  <div className="mt-0.5 text-[9.5px] text-slate-500">{qrMeta.shortLabel}</div>
                  <div className="mt-1 break-all font-mono text-[9px] leading-tight text-slate-700">
                    {qrMeta.vpa}
                  </div>
                  <div className="mt-1 font-mono text-[10px] font-semibold text-slate-900 tabular-nums">
                    Payable: {formatINR(invoice.grandTotal)}
                  </div>
                  <div className="mt-0.5 text-[8.5px] text-slate-400">
                    UPI · GPay · PhonePe · Paytm
                  </div>
                </div>
              </div>
            </div>

            <div className="col-span-3 flex flex-col items-end justify-between text-right">
              <div className="text-[11px] font-semibold text-slate-800">
                For {company.companyName}
              </div>
              <div className="mt-12 w-full border-t border-slate-400 pt-1 text-[10.5px] text-slate-600">
                Authorized Signatory
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function InvoicePrintModal({
  invoice,
  company,
  contact,
  onClose,
}: InvoicePrintModalProps) {
  const [selectedCopy, setSelectedCopy] = useState<InvoiceCopyKey>('all');
  const [printMode, setPrintMode] = useState<InvoiceCopyKey>('all');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [printNotice, setPrintNotice] = useState<string | null>(null);

  const activeLogoSrc = company.logoDataUrl || DEFAULT_LOGO_PATH;

  useEffect(() => {
    if (!invoice) return;
    setSelectedCopy('all');
    setPrintMode('all');
    setPrintNotice(null);
    document.body.classList.add('n3rah-print-active');
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.classList.remove('n3rah-print-active');
      window.removeEventListener('keydown', handleKey);
    };
  }, [invoice, onClose]);

  const qrMeta = useMemo(
    () => buildBankQrPayload(company, invoice?.grandTotal, invoice?.invoiceNumber),
    [company, invoice?.grandTotal, invoice?.invoiceNumber],
  );

  // Pre-generate high-DPI QR PNG data URL for instant A4 PDF export
  useEffect(() => {
    if (!invoice) return;
    let cancelled = false;
    generateBankQrDataUrl(qrMeta.uri, 240)
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [invoice, qrMeta.uri]);

  const hsnRows = useMemo<PdfHsnRow[]>(() => {
    if (!invoice) return [];
    const hsnMap = new Map<string, PdfHsnRow>();
    for (const line of invoice.items) {
      const key = `${line.hsnCode}-${line.gstRate}`;
      const existing = hsnMap.get(key) ?? {
        hsn: line.hsnCode,
        gstRate: line.gstRate,
        taxable: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
      };
      existing.taxable += line.taxableValue;
      existing.cgst += line.cgstAmount;
      existing.sgst += line.sgstAmount;
      existing.igst += line.igstAmount;
      hsnMap.set(key, existing);
    }
    return Array.from(hsnMap.values());
  }, [invoice]);

  if (!invoice) return null;

  const copiesToRender =
    selectedCopy === 'all'
      ? INVOICE_COPIES
      : INVOICE_COPIES.filter((c) => c.key === selectedCopy);

  const copiesForPrintPortal =
    printMode === 'all' ? INVOICE_COPIES : INVOICE_COPIES.filter((c) => c.key === printMode);

  async function handleDownloadPdf(mode: InvoiceCopyKey, autoReason?: string) {
    if (!invoice) return;
    setDownloadingPdf(true);
    try {
      const copies =
        mode === 'all' ? INVOICE_COPIES : INVOICE_COPIES.filter((c) => c.key === mode);
      const ensuredQr = qrDataUrl || (await generateBankQrDataUrl(qrMeta.uri, 240).catch(() => ''));
      await generateInvoiceA4Pdf({
        invoice,
        company,
        contact,
        copies,
        hsnRows,
        qrDataUrl: ensuredQr,
        logoSrc: activeLogoSrc,
        qrMeta,
      });
      if (autoReason) {
        setPrintNotice(autoReason);
      } else {
        setPrintNotice(
          mode === 'all'
            ? 'Downloaded 4-Copy A4 PDF (Original, Duplicate, Triplicate & Extra Copy) — ready to print.'
            : 'Downloaded A4 PDF copy — ready to print.',
        );
      }
    } catch {
      setPrintNotice('Could not build PDF automatically. Please try again or press Ctrl+P.');
    } finally {
      setDownloadingPdf(false);
    }
  }

  function triggerA4Print(mode: InvoiceCopyKey) {
    if (!invoice) return;
    setPrintNotice(null);

    // Synchronously flush the portal to exact requested copy/copies BEFORE printing
    flushSync(() => {
      setSelectedCopy(mode);
      setPrintMode(mode);
    });

    const androidBridge = (
      window as Window & { N3rahAndroid?: { printPage?: () => void } }
    ).N3rahAndroid;
    if (androidBridge?.printPage) {
      androidBridge.printPage();
      return;
    }

    let dialogTriggered = false;
    const onBeforePrint = () => {
      dialogTriggered = true;
    };
    window.addEventListener('beforeprint', onBeforePrint, { once: true });

    const startedAt = Date.now();
    try {
      window.focus();
      window.print();
    } catch {
      dialogTriggered = false;
    }
    const elapsedMs = Date.now() - startedAt;

    // If window.print() returned immediately and beforeprint never fired (sandboxed preview iframe),
    // automatically generate & download the exact 4-Copy A4 PDF so the button ALWAYS delivers!
    setTimeout(() => {
      window.removeEventListener('beforeprint', onBeforePrint);
      if (!dialogTriggered && elapsedMs < 120) {
        void handleDownloadPdf(
          mode,
          mode === 'all'
            ? 'Your browser preview blocked the direct print popup, so all 4 A4 copies were downloaded as a ready-to-print PDF.'
            : 'Your browser preview blocked the direct print popup, so this A4 copy was downloaded as a ready-to-print PDF.',
        );
      }
    }, 180);
  }

  return (
    <>
      {/* On-Screen Modal Preview */}
      <div className="no-print fixed inset-0 z-50 flex flex-col overflow-y-auto bg-slate-900/65 p-3 sm:p-5">
        {/* Sticky Control Bar */}
        <div className="sticky top-0 z-20 mx-auto mb-4 flex w-full max-w-[210mm] flex-col gap-2.5 rounded-lg border border-slate-200 bg-white p-3 shadow-md">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
              <div className="text-xs font-medium text-slate-800 whitespace-nowrap">
                Invoice <span className="font-mono font-semibold">{invoice.invoiceNumber}</span>
                <span className="ml-1.5 text-[11px] text-slate-400">· A4</span>
              </div>

              <div className="flex items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedCopy('all')}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedCopy === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All 4 Copies
                </button>
                {INVOICE_COPIES.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setSelectedCopy(c.key)}
                    className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selectedCopy === c.key
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {c.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
              {selectedCopy !== 'all' && (
                <button
                  type="button"
                  onClick={() => triggerA4Print(selectedCopy)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Printer className="h-3.5 w-3.5" /> Print This Copy
                </button>
              )}
              <button
                type="button"
                disabled={downloadingPdf}
                onClick={() => handleDownloadPdf(selectedCopy)}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {downloadingPdf ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {selectedCopy === 'all' ? 'Download 4-Copy PDF' : 'Download PDF'}
              </button>
              <button
                type="button"
                disabled={downloadingPdf}
                onClick={() => triggerA4Print('all')}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Copy className="h-3.5 w-3.5" /> Print All 4 Copies (A4)
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-50"
                aria-label="Close invoice preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {printNotice && (
            <div className="rounded border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs text-blue-800">
              {printNotice}
            </div>
          )}
        </div>

        {/* Rendered Invoice Copy Sheets (Exact A4 210mm proportion) */}
        <div className="mx-auto w-full max-w-[210mm] space-y-6">
          {copiesToRender.map((copyDef, copyIdx) => (
            <InvoiceSheet
              key={copyDef.key}
              invoice={invoice}
              company={company}
              contact={contact}
              copyDef={copyDef}
              isLastCopy={copyIdx === copiesToRender.length - 1}
              hsnRows={hsnRows}
              qrMeta={qrMeta}
              logoSrc={activeLogoSrc}
            />
          ))}
        </div>
      </div>

      {/* Dedicated Body-Level Print Portal (Only visible in @media print) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div className="n3rah-print-portal">
            {copiesForPrintPortal.map((copyDef, copyIdx) => (
              <InvoiceSheet
                key={`print-${copyDef.key}`}
                invoice={invoice}
                company={company}
                contact={contact}
                copyDef={copyDef}
                isLastCopy={copyIdx === copiesForPrintPortal.length - 1}
                hsnRows={hsnRows}
                qrMeta={qrMeta}
                logoSrc={activeLogoSrc}
              />
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
