import { GoogleGenAI, Type } from '@google/genai';
import type { Contact, Item, ParsedPoLineItem } from '../types.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface AiParsedPoResult {
  poNumber: string;
  customerName: string;
  matchedContactId: number | null;
  poDate: string;
  deliveryDate: string;
  notes: string;
  confidence: string;
  items: ParsedPoLineItem[];
  totalValue: number;
}

export async function parsePurchaseOrderWithGemini(params: {
  rawText?: string;
  fileBase64?: string;
  mimeType?: string;
  catalogItems: Item[];
  customers: Contact[];
}): Promise<AiParsedPoResult> {
  const ai = getAiClient();

  const catalogSummary = params.catalogItems
    .map(
      (i) =>
        `ID:${i.id} | SKU:${i.sku} | Name:${i.name} | HSN:${i.hsnCode} | Unit:${i.unit} | Rate:${i.sellingPrice} | GST:${i.gstRate}%`,
    )
    .join('\n');

  const customerSummary = params.customers
    .map((c) => `ID:${c.id} | Name:${c.name} | GSTIN:${c.gstin} | State:${c.placeOfSupply}`)
    .join('\n');

  const prompt = `You are an Indian B2B Enterprise ERP Purchase Order extraction engine for N3RAH BOOK.
Extract structured Purchase Order fields from the provided email text and/or attached document.
Match the buyer to our CRM Customer list if possible (return matchedContactId or null), and match each line item to our Inventory Catalog if possible (return matchedItemId or null, and fill SKU/HSN/unit/gstRate from the catalog when missing in the document).
Dates must be ISO YYYY-MM-DD format. If delivery date is missing, default to 14 days after PO date.

EXISTING CRM CUSTOMERS:
${customerSummary}

EXISTING INVENTORY CATALOG:
${catalogSummary}

${params.rawText ? `INCOMING EMAIL / PO TEXT:\n${params.rawText}` : 'Parse the attached Purchase Order document.'}`;

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (params.fileBase64 && params.mimeType) {
    parts.push({
      inlineData: {
        mimeType: params.mimeType,
        data: params.fileBase64,
      },
    });
  }
  parts.push({ text: prompt });

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: { parts },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          poNumber: { type: Type.STRING, description: 'Extracted Purchase Order number' },
          customerName: { type: Type.STRING, description: 'Buyer / customer company name' },
          matchedContactId: {
            type: Type.INTEGER,
            nullable: true,
            description: 'Matched ID from EXISTING CRM CUSTOMERS or null',
          },
          poDate: { type: Type.STRING, description: 'PO date in YYYY-MM-DD format' },
          deliveryDate: { type: Type.STRING, description: 'Requested delivery date in YYYY-MM-DD' },
          notes: { type: Type.STRING, description: 'Delivery instructions or payment terms' },
          confidence: { type: Type.STRING, description: 'Confidence label like High (96%)' },
          items: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sku: { type: Type.STRING },
                itemName: { type: Type.STRING },
                matchedItemId: { type: Type.INTEGER, nullable: true },
                hsnCode: { type: Type.STRING },
                unit: { type: Type.STRING },
                quantity: { type: Type.NUMBER },
                rate: { type: Type.NUMBER },
                gstRate: { type: Type.NUMBER },
              },
              required: ['itemName', 'quantity', 'rate', 'gstRate'],
            },
          },
        },
        required: ['poNumber', 'customerName', 'poDate', 'items'],
      },
    },
  });

  const text = (response.text ?? '{}').trim();
  const parsed = JSON.parse(text);

  const items: ParsedPoLineItem[] = Array.isArray(parsed.items)
    ? parsed.items.map((it: Partial<ParsedPoLineItem>) => {
        const matched =
          params.catalogItems.find((c) => c.id === it.matchedItemId) ??
          params.catalogItems.find(
            (c) =>
              (it.sku && c.sku.toLowerCase() === it.sku.toLowerCase()) ||
              (it.itemName && c.name.toLowerCase().includes(it.itemName.toLowerCase().slice(0, 14))),
          );
        return {
          sku: it.sku || matched?.sku || 'CUSTOM',
          itemName: it.itemName || matched?.name || 'Unspecified Item',
          matchedItemId: matched?.id ?? null,
          hsnCode: it.hsnCode || matched?.hsnCode || '73072100',
          unit: it.unit || matched?.unit || 'PCS',
          quantity: Math.max(1, Number(it.quantity) || 1),
          rate: Math.max(0, Number(it.rate) || matched?.sellingPrice || 0),
          gstRate: Number.isFinite(Number(it.gstRate)) ? Number(it.gstRate) : matched?.gstRate ?? 18,
        };
      })
    : [];

  const totalValue = Math.round(
    items.reduce((sum, l) => sum + l.quantity * l.rate * (1 + l.gstRate / 100), 0),
  );

  const matchedCustomer =
    params.customers.find((c) => c.id === parsed.matchedContactId) ??
    params.customers.find(
      (c) =>
        parsed.customerName &&
        c.name.toLowerCase().includes(String(parsed.customerName).toLowerCase().slice(0, 10)),
    );

  const today = new Date().toISOString().slice(0, 10);
  const poDate = parsed.poDate || today;
  const deliveryDate =
    parsed.deliveryDate || new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

  return {
    poNumber: parsed.poNumber || `PO-${Date.now().toString().slice(-5)}`,
    customerName: matchedCustomer?.name || parsed.customerName || 'Unknown Buyer',
    matchedContactId: matchedCustomer?.id ?? null,
    poDate,
    deliveryDate,
    notes: parsed.notes || '',
    confidence: parsed.confidence || 'High (95%)',
    items,
    totalValue,
  };
}
