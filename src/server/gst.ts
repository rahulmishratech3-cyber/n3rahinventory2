import { amountToIndianWords } from './num2words.ts';

export interface TaxLineInput {
  itemId: number | null;
  sku: string;
  itemName: string;
  hsnCode: string;
  unit: string;
  quantity: number;
  rate: number;
  gstRate: number;
}

export interface ComputedTaxLine extends TaxLineInput {
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
}

export interface ComputedInvoiceTotals {
  taxMode: 'INTRA' | 'INTER';
  lines: ComputedTaxLine[];
  subtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  freight: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function computeGstInvoice(
  companyStateCode: string,
  partyStateCode: string,
  items: TaxLineInput[],
  freightInput = 0,
): ComputedInvoiceTotals {
  const normalizedCompanyState = (companyStateCode || '27').trim().slice(0, 2);
  const normalizedPartyState = (partyStateCode || normalizedCompanyState).trim().slice(0, 2);
  const taxMode: 'INTRA' | 'INTER' =
    normalizedCompanyState === normalizedPartyState ? 'INTRA' : 'INTER';

  let subtotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;

  const lines: ComputedTaxLine[] = items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const rate = Number(item.rate) || 0;
    const gstRate = Number(item.gstRate) || 0;
    const taxableValue = round2(qty * rate);
    const totalTax = round2((taxableValue * gstRate) / 100);

    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;

    if (taxMode === 'INTRA') {
      cgstAmount = round2(totalTax / 2);
      sgstAmount = round2(totalTax - cgstAmount);
    } else {
      igstAmount = totalTax;
    }

    const lineTotal = round2(taxableValue + cgstAmount + sgstAmount + igstAmount);

    subtotal = round2(subtotal + taxableValue);
    cgstTotal = round2(cgstTotal + cgstAmount);
    sgstTotal = round2(sgstTotal + sgstAmount);
    igstTotal = round2(igstTotal + igstAmount);

    return {
      ...item,
      quantity: qty,
      rate,
      gstRate,
      taxableValue,
      cgstAmount,
      sgstAmount,
      igstAmount,
      lineTotal,
    };
  });

  const freight = round2(Math.max(0, Number(freightInput) || 0));
  const rawTotal = round2(subtotal + cgstTotal + sgstTotal + igstTotal + freight);
  const grandTotal = Math.round(rawTotal);
  const roundOff = round2(grandTotal - rawTotal);

  return {
    taxMode,
    lines,
    subtotal,
    cgstTotal,
    sgstTotal,
    igstTotal,
    freight,
    roundOff,
    grandTotal,
    amountInWords: amountToIndianWords(grandTotal),
  };
}
