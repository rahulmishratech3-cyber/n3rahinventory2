import { jsPDF } from 'jspdf';
import { formatDate } from './format';
import type { CompanyProfile, Contact, SalesOrder } from '../types';

export interface PdfCopyDef {
  key: 'original' | 'duplicate' | 'triplicate' | 'extra';
  formalLabel: string;
  copyIndex: number;
}

export interface PdfHsnRow {
  hsn: string;
  gstRate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

function formatPdfRs(amount: number): string {
  const num = Number.isFinite(amount) ? amount : 0;
  return `Rs. ${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

interface LoadedImageInfo {
  dataUrl: string;
  width: number;
  height: number;
}

function loadImageToPng(
  src: string,
  options?: { opacity?: number; maxSize?: number },
): Promise<LoadedImageInfo | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
          resolve(null);
          return;
        }
        const maxSize = options?.maxSize ?? 640;
        const scale = Math.min(1, maxSize / Math.max(srcW, srcH));
        const w = Math.max(1, Math.round(srcW * scale));
        const h = Math.max(1, Math.round(srcH * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        if (options?.opacity !== undefined) {
          // Composite onto white at requested opacity so every PDF viewer renders exact subtle watermark
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.globalAlpha = Math.min(0.4, Math.max(0.03, options.opacity));
          ctx.drawImage(img, 0, 0, w, h);
          ctx.globalAlpha = 1;
        } else {
          ctx.clearRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
        }
        resolve({
          dataUrl: canvas.toDataURL('image/png'),
          width: w,
          height: h,
        });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function generateInvoiceA4Pdf(params: {
  invoice: SalesOrder;
  company: CompanyProfile;
  contact?: Contact;
  copies: PdfCopyDef[];
  hsnRows: PdfHsnRow[];
  qrDataUrl: string;
  logoSrc: string;
  qrMeta: { uri: string; vpa: string; label: string; shortLabel: string };
}): Promise<void> {
  const { invoice, company, contact, copies, hsnRows, qrDataUrl, logoSrc, qrMeta } = params;
  const isIntra = invoice.taxMode === 'INTRA';

  const [logoImg, watermarkImg] = await Promise.all([
    loadImageToPng(logoSrc, { maxSize: 320 }),
    company.watermarkDataUrl
      ? loadImageToPng(company.watermarkDataUrl, {
          opacity: company.watermarkOpacity ?? 0.1,
          maxSize: 700,
        })
      : Promise.resolve(null),
  ]);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = 210;
  const pageH = 297;
  const outerMargin = 8;
  const sheetX = outerMargin;
  const sheetY = outerMargin;
  const sheetW = pageW - outerMargin * 2; // 194mm
  const sheetH = pageH - outerMargin * 2; // 281mm
  const pad = 6;
  const leftX = sheetX + pad;
  const rightX = sheetX + sheetW - pad;
  const contentW = rightX - leftX; // 182mm

  copies.forEach((copyDef, pageIdx) => {
    if (pageIdx > 0) doc.addPage('a4', 'portrait');

    // White sheet background + crisp outer border
    doc.setFillColor(255, 255, 255);
    doc.rect(sheetX, sheetY, sheetW, sheetH, 'F');

    // Centered Firm Watermark (drawn FIRST behind everything)
    if (watermarkImg) {
      const maxWmW = 115;
      const maxWmH = 115;
      const ratio = Math.min(maxWmW / watermarkImg.width, maxWmH / watermarkImg.height);
      const wmW = watermarkImg.width * ratio;
      const wmH = watermarkImg.height * ratio;
      const wmX = sheetX + (sheetW - wmW) / 2;
      const wmY = sheetY + (sheetH - wmH) / 2 - 4;
      doc.addImage(watermarkImg.dataUrl, 'PNG', wmX, wmY, wmW, wmH, undefined, 'FAST');
    }

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.35);
    doc.rect(sheetX, sheetY, sheetW, sheetH);

    let y = sheetY + 6;

    // -------------------------------------------------------------------------
    // HEADER: Firm Logo + Identity (Left) | TAX INVOICE + Copy Tag (Right)
    // -------------------------------------------------------------------------
    let companyTextX = leftX;
    if (logoImg) {
      const boxSize = 15;
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.25);
      doc.rect(leftX, y, boxSize, boxSize);
      const r = Math.min((boxSize - 1.5) / logoImg.width, (boxSize - 1.5) / logoImg.height);
      const lw = logoImg.width * r;
      const lh = logoImg.height * r;
      doc.addImage(
        logoImg.dataUrl,
        'PNG',
        leftX + (boxSize - lw) / 2,
        y + (boxSize - lh) / 2,
        lw,
        lh,
        undefined,
        'FAST',
      );
      companyTextX = leftX + boxSize + 3.5;
    }

    // Company Name & Meta
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    const maxNameW = 104 - (companyTextX - leftX);
    const nameLines = doc.splitTextToSize(company.companyName || 'Company Name', maxNameW) as string[];
    doc.text(nameLines, companyTextX, y + 4);

    let leftY = y + 4 + nameLines.length * 4.6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    const addrStr = `${company.address}, ${company.city}, ${company.state} (${company.stateCode}) - ${company.pincode}`;
    const addrLines = doc.splitTextToSize(addrStr, maxNameW + 8) as string[];
    doc.text(addrLines, companyTextX, leftY);
    leftY += addrLines.length * 3.3;

    doc.setFont('courier', 'normal');
    doc.setFontSize(7.2);
    doc.text(
      `GSTIN: ${company.gstin || '-'} | PAN: ${company.pan || '-'} | Udyam: ${company.udyamReg || '-'}`,
      companyTextX,
      leftY,
    );
    leftY += 3.4;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.3);
    doc.text(`Phone: ${company.phone || '-'} | Email: ${company.email || '-'}`, companyTextX, leftY);
    leftY += 3;

    // Right: TAX INVOICE + Boxed Copy Tag + Invoice Number + Date
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text('TAX INVOICE', rightX, y + 4, { align: 'right' });

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.2);
    const tagText = copyDef.formalLabel;
    const tagW = doc.getTextWidth(tagText) + 4;
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.35);
    doc.rect(rightX - tagW, y + 6, tagW, 4.8);
    doc.text(tagText, rightX - 2, y + 9.4, { align: 'right' });

    doc.setFont('courier', 'bold');
    doc.setFontSize(9.5);
    doc.text(invoice.invoiceNumber, rightX, y + 14.8, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Date: ${formatDate(invoice.invoiceDate)} · Copy ${copyDef.copyIndex} of 4`,
      rightX,
      y + 18.6,
      { align: 'right' },
    );

    y = Math.max(leftY, y + 20.5) + 1.5;
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.6);
    doc.line(leftX, y, rightX, y);
    y += 4;

    // -------------------------------------------------------------------------
    // PARTY & DISPATCH META GRID
    // -------------------------------------------------------------------------
    const midX = leftX + contentW * 0.56;
    const partyStartY = y;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Billed To (Recipient)', leftX, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(invoice.customerName, leftX, y + 4.3);

    let pLeftY = y + 8;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    if (contact?.billingAddress) {
      const billLines = doc.splitTextToSize(contact.billingAddress, contentW * 0.52) as string[];
      doc.text(billLines, leftX, pLeftY);
      pLeftY += billLines.length * 3.3;
    }
    doc.setFont('courier', 'normal');
    doc.text(`GSTIN: ${invoice.customerGstin || 'Unregistered (B2C)'}`, leftX, pLeftY);
    pLeftY += 3.4;
    doc.setFont('helvetica', 'normal');
    doc.text(
      `Place of Supply: ${invoice.placeOfSupply} (Code ${invoice.stateCode}) · ${
        isIntra ? 'Intra-State' : 'Inter-State'
      }`,
      leftX,
      pLeftY,
    );
    pLeftY += 2.5;

    // Right dispatch details
    const metaPairs: [string, string][] = [
      ['Due Date:', formatDate(invoice.dueDate)],
      ['Buyer PO Ref:', invoice.poReference || '-'],
      ['Vehicle No.:', invoice.vehicleNumber || '-'],
      ['E-Way Bill:', invoice.ewayBillNumber || '-'],
    ];
    let pRightY = partyStartY + 1;
    for (const [label, value] of metaPairs) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(100, 116, 139);
      doc.text(label, midX + 4, pRightY);
      doc.setFont('courier', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(value, rightX, pRightY, { align: 'right' });
      pRightY += 4.2;
    }

    const partyBottomY = Math.max(pLeftY, pRightY) + 1.5;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(midX, partyStartY - 2, midX, partyBottomY - 1);
    doc.line(leftX, partyBottomY, rightX, partyBottomY);
    y = partyBottomY + 4;

    // -------------------------------------------------------------------------
    // LINE ITEMS TABLE
    // -------------------------------------------------------------------------
    const cols = [
      { label: '#', w: 8, align: 'center' as const },
      { label: 'Description of Goods', w: 62, align: 'left' as const },
      { label: 'HSN/SAC', w: 19, align: 'center' as const },
      { label: 'Qty', w: 18, align: 'right' as const },
      { label: 'Rate', w: 22, align: 'right' as const },
      { label: 'Taxable', w: 23, align: 'right' as const },
      { label: 'GST', w: 10, align: 'right' as const },
      { label: 'Total', w: 20, align: 'right' as const },
    ];

    // Header row
    const thH = 6.5;
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.rect(leftX, y, contentW, thH, 'FD');

    let colX = leftX;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(51, 65, 85);
    for (const c of cols) {
      if (colX > leftX) doc.line(colX, y, colX, y + thH);
      const tx =
        c.align === 'center' ? colX + c.w / 2 : c.align === 'right' ? colX + c.w - 1.5 : colX + 1.8;
      doc.text(c.label, tx, y + 4.4, { align: c.align });
      colX += c.w;
    }
    y += thH;

    // Body rows (transparent fill so watermark remains visible behind items!)
    const maxItemsBottomY = sheetY + sheetH - 96; // Reserve clean space for Bottom Summary + Footer
    invoice.items.forEach((line, idx) => {
      if (y > maxItemsBottomY) return;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      const descLines = doc.splitTextToSize(line.itemName, cols[1].w - 3) as string[];
      const rowH = Math.max(7.8, descLines.length * 3.3 + 4.2);

      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.25);
      doc.rect(leftX, y, contentW, rowH);

      let cx = leftX;
      cols.forEach((c, ci) => {
        if (ci > 0) doc.line(cx, y, cx, y + rowH);
        cx += c.w;
      });

      const vals = [
        String(idx + 1),
        '', // custom multi-line
        line.hsnCode || '-',
        `${line.quantity} ${line.unit}`,
        formatPdfRs(line.rate),
        formatPdfRs(line.taxableValue),
        `${line.gstRate}%`,
        formatPdfRs(line.lineTotal),
      ];

      cx = leftX;
      cols.forEach((c, ci) => {
        if (ci === 1) {
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.5);
          doc.setTextColor(15, 23, 42);
          doc.text(descLines, cx + 1.8, y + 3.6);
          doc.setFont('courier', 'normal');
          doc.setFontSize(6.5);
          doc.setTextColor(100, 116, 139);
          doc.text(`SKU: ${line.sku}`, cx + 1.8, y + 3.6 + descLines.length * 3.2);
        } else {
          doc.setFont('courier', ci === 7 ? 'bold' : 'normal');
          doc.setFontSize(7.2);
          doc.setTextColor(15, 23, 42);
          const tx =
            c.align === 'center' ? cx + c.w / 2 : c.align === 'right' ? cx + c.w - 1.5 : cx + 1.8;
          doc.text(vals[ci], tx, y + 4.1, { align: c.align });
        }
        cx += c.w;
      });

      y += rowH;
    });

    // -------------------------------------------------------------------------
    // BOTTOM SECTION (Anchored at bottom of A4 so extra space stays ABOVE totals)
    // -------------------------------------------------------------------------
    const hsnHeight = 6 + Math.min(4, Math.max(1, hsnRows.length)) * 5.2 + 5;
    const summaryHeight = Math.max(38, 15 + hsnHeight);
    const footerHeight = 40;
    const bottomBlockH = summaryHeight + footerHeight + 4;
    const bottomStartY = Math.max(y + 6, sheetY + sheetH - pad - bottomBlockH);

    // Summary Grid (Left 58% = Amount in Words + HSN Table | Right 40% = Totals Box)
    const sumLeftW = contentW * 0.58;
    const sumRightX = leftX + sumLeftW + 4;
    const sumRightW = rightX - sumRightX;

    // Amount in words box
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    const wordLines = doc.splitTextToSize(invoice.amountInWords || '-', sumLeftW - 5) as string[];
    const wordsH = Math.max(11, 5.5 + wordLines.length * 3.4);
    doc.rect(leftX, bottomStartY, sumLeftW, wordsH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text('Amount Chargeable (in words)', leftX + 2.5, bottomStartY + 3.8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(15, 23, 42);
    doc.text(wordLines, leftX + 2.5, bottomStartY + 7.8);

    // HSN / SAC Tax Summary Table
    let hsnY = bottomStartY + wordsH + 3.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    doc.setTextColor(71, 85, 105);
    doc.text('HSN / SAC Tax Summary', leftX, hsnY);
    hsnY += 1.8;

    const hsnCols = isIntra
      ? [
          { label: 'HSN', w: sumLeftW * 0.31, align: 'left' as const },
          { label: 'Taxable', w: sumLeftW * 0.25, align: 'right' as const },
          { label: 'CGST', w: sumLeftW * 0.22, align: 'right' as const },
          { label: 'SGST', w: sumLeftW * 0.22, align: 'right' as const },
        ]
      : [
          { label: 'HSN', w: sumLeftW * 0.4, align: 'left' as const },
          { label: 'Taxable', w: sumLeftW * 0.3, align: 'right' as const },
          { label: 'IGST', w: sumLeftW * 0.3, align: 'right' as const },
        ];

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.rect(leftX, hsnY, sumLeftW, 5.2, 'FD');
    let hx = leftX;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(71, 85, 105);
    hsnCols.forEach((hc, hi) => {
      if (hi > 0) doc.line(hx, hsnY, hx, hsnY + 5.2);
      const tx = hc.align === 'right' ? hx + hc.w - 1.5 : hx + 1.5;
      doc.text(hc.label, tx, hsnY + 3.6, { align: hc.align });
      hx += hc.w;
    });
    hsnY += 5.2;

    hsnRows.slice(0, 4).forEach((hr) => {
      doc.setDrawColor(226, 232, 240);
      doc.rect(leftX, hsnY, sumLeftW, 4.8);
      hx = leftX;
      const hVals = isIntra
        ? [`${hr.hsn} (${hr.gstRate}%)`, formatPdfRs(hr.taxable), formatPdfRs(hr.cgst), formatPdfRs(hr.sgst)]
        : [`${hr.hsn} (${hr.gstRate}%)`, formatPdfRs(hr.taxable), formatPdfRs(hr.igst)];
      doc.setFont('courier', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(15, 23, 42);
      hsnCols.forEach((hc, hi) => {
        if (hi > 0) doc.line(hx, hsnY, hx, hsnY + 4.8);
        const tx = hc.align === 'right' ? hx + hc.w - 1.5 : hx + 1.5;
        doc.text(hVals[hi], tx, hsnY + 3.4, { align: hc.align });
        hx += hc.w;
      });
      hsnY += 4.8;
    });

    // Right Totals Box
    const totRows: [string, string][] = [
      ['Taxable Subtotal', formatPdfRs(invoice.subtotal)],
      ...(isIntra
        ? ([
            ['CGST', formatPdfRs(invoice.cgstTotal)],
            ['SGST', formatPdfRs(invoice.sgstTotal)],
          ] as [string, string][])
        : ([['IGST', formatPdfRs(invoice.igstTotal)]] as [string, string][])),
      ...(invoice.freight > 0
        ? ([['Freight & Forwarding', formatPdfRs(invoice.freight)]] as [string, string][])
        : []),
      [
        'Round Off',
        invoice.roundOff >= 0 ? `+${invoice.roundOff.toFixed(2)}` : invoice.roundOff.toFixed(2),
      ],
    ];

    let ty = bottomStartY;
    const rowStep = 5.4;
    const grandH = 7.2;
    const boxTotalH = totRows.length * rowStep + grandH;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.rect(sumRightX, ty, sumRightW, boxTotalH);

    for (const [label, val] of totRows) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(71, 85, 105);
      doc.text(label, sumRightX + 2.5, ty + 3.8);
      doc.setFont('courier', 'normal');
      doc.setTextColor(15, 23, 42);
      doc.text(val, sumRightX + sumRightW - 2.5, ty + 3.8, { align: 'right' });
      ty += rowStep;
      doc.setDrawColor(226, 232, 240);
      doc.line(sumRightX, ty, sumRightX + sumRightW, ty);
    }

    doc.setFillColor(241, 245, 249);
    doc.rect(sumRightX, ty, sumRightW, grandH, 'F');
    doc.setDrawColor(203, 213, 225);
    doc.rect(sumRightX, ty, sumRightW, grandH);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text('Grand Total', sumRightX + 2.5, ty + 4.9);
    doc.setFont('courier', 'bold');
    doc.text(formatPdfRs(invoice.grandTotal), sumRightX + sumRightW - 2.5, ty + 4.9, {
      align: 'right',
    });

    // -------------------------------------------------------------------------
    // FOOTER: Bank Details + Compact QR Card + Authorized Signatory
    // -------------------------------------------------------------------------
    const footerY = Math.max(hsnY + 3, ty + grandH + 3.5);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.35);
    doc.line(leftX, footerY, rightX, footerY);

    const fTop = footerY + 4;
    const bankColW = contentW * 0.39;
    const qrColX = leftX + bankColW + 3;
    const qrColW = contentW * 0.37;
    const signColX = qrColX + qrColW + 3;
    const signColW = rightX - signColX;

    // Col 1: Bank Details + Terms
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(30, 41, 59);
    doc.text('Company Bank Details', leftX, fTop);

    doc.setFont('courier', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(71, 85, 105);
    doc.text(`Bank: ${company.bankName || '-'}`, leftX, fTop + 3.6);
    doc.text(`Branch: ${company.branchName || '-'}`, leftX, fTop + 6.9);
    doc.setFont('courier', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(`A/c No.: ${company.accountNumber || '-'}`, leftX, fTop + 10.2);
    doc.text(`IFSC: ${company.ifscCode || '-'}`, leftX, fTop + 13.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    doc.setTextColor(30, 41, 59);
    doc.text('Terms & Conditions', leftX, fTop + 18.2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    const termLines = (doc.splitTextToSize(company.invoiceTerms || '', bankColW) as string[]).slice(
      0,
      4,
    );
    doc.text(termLines, leftX, fTop + 21.4);

    // Col 2: Compact Balanced QR Card
    const qrCardH = 25;
    const qrCardY = fTop + 2;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.roundedRect(qrColX, qrCardY, qrColW, qrCardH, 1.2, 1.2, 'FD');

    const qrSize = 18.5;
    if (qrDataUrl) {
      doc.setFillColor(255, 255, 255);
      doc.rect(qrColX + 2.2, qrCardY + 3.2, qrSize, qrSize, 'FD');
      doc.addImage(qrDataUrl, 'PNG', qrColX + 2.5, qrCardY + 3.5, qrSize - 0.6, qrSize - 0.6);
    }

    const qTextX = qrColX + qrSize + 4.5;
    const qTextW = qrColW - qrSize - 6.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(15, 23, 42);
    doc.text('Scan to Pay', qTextX, qrCardY + 6);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(qrMeta.shortLabel, qTextX, qrCardY + 9.2);

    doc.setFont('courier', 'normal');
    doc.setFontSize(6);
    doc.setTextColor(51, 65, 85);
    const vpaLines = (doc.splitTextToSize(qrMeta.vpa, qTextW) as string[]).slice(0, 2);
    doc.text(vpaLines, qTextX, qrCardY + 12.6);

    doc.setFont('courier', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(15, 23, 42);
    doc.text(`Payable: ${formatPdfRs(invoice.grandTotal)}`, qTextX, qrCardY + 18.6);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    doc.setTextColor(148, 163, 184);
    doc.text('UPI · GPay · PhonePe · Paytm', qTextX, qrCardY + 22);

    // Col 3: Authorized Signatory
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(30, 41, 59);
    const forLines = (
      doc.splitTextToSize(`For ${company.companyName}`, signColW) as string[]
    ).slice(0, 2);
    doc.text(forLines, rightX, fTop + 1, { align: 'right' });

    const signLineY = sheetY + sheetH - pad - 4;
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.3);
    doc.line(signColX, signLineY, rightX, signLineY);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    doc.text('Authorized Signatory', rightX, signLineY + 3.5, { align: 'right' });
  });

  const safeInv = invoice.invoiceNumber.replace(/[^A-Za-z0-9_-]+/g, '_');
  const suffix = copies.length === 4 ? 'All_4_Copies_A4' : copies[0]?.key || 'Copy';
  const filename = `Invoice_${safeInv}_${suffix}.pdf`;

  const androidBridge = (
    window as Window & {
      N3rahAndroid?: { saveFile?: (b64: string, name: string, mime: string) => boolean };
    }
  ).N3rahAndroid;

  if (androidBridge?.saveFile) {
    const dataUri = doc.output('datauristring');
    const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
    const ok = androidBridge.saveFile(base64, filename, 'application/pdf');
    if (!ok) {
      throw new Error('Could not save PDF to Android Downloads folder.');
    }
    return;
  }

  doc.save(filename);
}
