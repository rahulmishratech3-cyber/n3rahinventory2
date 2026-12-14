import { GoogleGenAI } from '@google/genai';
import { getStateByCode } from '../lib/constants.ts';
import type { GstLookupResponse, GstTaxpayerMatch } from '../types.ts';

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/;
const OFFICIAL_GST_SEARCH_URL = 'https://services.gst.gov.in/services/searchtp';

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

function isSafeHttpUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function extractJsonBlock(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
  } catch {
    return null;
  }
}

function normalizeMatch(raw: Record<string, unknown>, fallbackGstin?: string): GstTaxpayerMatch | null {
  const rawGstin = String(raw.gstin || fallbackGstin || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');

  const legalName = String(raw.legalName || raw.tradeName || '').trim();
  const tradeName = String(raw.tradeName || raw.legalName || '').trim();
  if (!rawGstin && !legalName) return null;

  const derivedStateCode =
    rawGstin.length >= 2 && /^\d{2}$/.test(rawGstin.slice(0, 2))
      ? rawGstin.slice(0, 2)
      : String(raw.stateCode || '27').slice(0, 2);

  const stateInfo = getStateByCode(derivedStateCode);
  const derivedPan =
    rawGstin.length >= 12 ? rawGstin.slice(2, 12) : String(raw.pan || '').trim().toUpperCase();

  return {
    gstin: rawGstin,
    legalName: legalName || tradeName,
    tradeName: tradeName || legalName,
    pan: derivedPan,
    status: String(raw.status || 'Active').trim(),
    constitution: String(raw.constitution || '').trim(),
    taxpayerType: String(raw.taxpayerType || 'Regular').trim(),
    registrationDate: String(raw.registrationDate || '').trim(),
    principalAddress: String(raw.principalAddress || '').trim(),
    stateCode: stateInfo?.code || derivedStateCode || '27',
    placeOfSupply: stateInfo?.name || String(raw.placeOfSupply || 'Maharashtra').trim(),
    natureOfBusiness: String(raw.natureOfBusiness || '').trim(),
  };
}

export async function searchGstTaxpayer(rawQuery: string): Promise<GstLookupResponse> {
  const cleaned = rawQuery.trim();
  const upperNoSpace = cleaned.toUpperCase().replace(/\s+/g, '');
  const isGstin = GSTIN_REGEX.test(upperNoSpace);
  const queryType: 'GSTIN' | 'PARTY_NAME' = isGstin ? 'GSTIN' : 'PARTY_NAME';

  const ai = getAiClient();

  const prompt = isGstin
    ? `Search public Indian GST taxpayer registry records for GSTIN "${upperNoSpace}".
Find the exact official GST taxpayer details as shown in the GST Portal Search Taxpayer section:
- GSTIN (15 characters)
- Legal Name of Business
- Trade Name
- PAN (10 characters)
- GSTN / Taxpayer Status (e.g., Active, Cancelled, Suspended)
- Constitution of Business (e.g., Private Limited Company, Proprietorship, Partnership)
- Taxpayer Type (e.g., Regular, Composition)
- Date of Registration
- Principal Place of Business (full registered address)
- State Code (2-digit GST code) & State Name
- Nature of Business Activity

IMPORTANT: Only return factual details grounded in search results. Do NOT invent or guess an address or legal name if not found in search results—leave unknown fields as empty strings, or return an empty matches array if no taxpayer record is found.

Respond ONLY with a valid JSON object inside a \`\`\`json code block matching this exact schema:
\`\`\`json
{
  "matches": [
    {
      "gstin": "${upperNoSpace}",
      "legalName": "",
      "tradeName": "",
      "pan": "",
      "status": "",
      "constitution": "",
      "taxpayerType": "",
      "registrationDate": "",
      "principalAddress": "",
      "stateCode": "",
      "placeOfSupply": "",
      "natureOfBusiness": ""
    }
  ]
}
\`\`\``
    : `Search public Indian GST taxpayer registry records for the Indian business / party name "${cleaned}".
Find up to 5 verified matching GST taxpayer registrations (different state branches or matching legal/trade names) with their official GST Search Taxpayer details:
- GSTIN (15 characters)
- Legal Name of Business
- Trade Name
- PAN (10 characters)
- GSTN / Taxpayer Status (Active / Cancelled / Suspended)
- Constitution of Business
- Taxpayer Type (Regular / Composition)
- Date of Registration
- Principal Place of Business (full registered address)
- State Code (2-digit GST code) & State Name
- Nature of Business Activity

IMPORTANT: Only return real Indian businesses found in search results with valid GST details. Do NOT hallucinate GSTINs or addresses. If no public GST record is found, return {"matches": []}.

Respond ONLY with a valid JSON object inside a \`\`\`json code block matching this exact schema:
\`\`\`json
{
  "matches": [
    {
      "gstin": "",
      "legalName": "",
      "tradeName": "",
      "pan": "",
      "status": "",
      "constitution": "",
      "taxpayerType": "",
      "registrationDate": "",
      "principalAddress": "",
      "stateCode": "",
      "placeOfSupply": "",
      "natureOfBusiness": ""
    }
  ]
}
\`\`\``;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  const parsed = extractJsonBlock(response.text ?? '') as { matches?: unknown[] } | null;
  const rawMatches = Array.isArray(parsed?.matches) ? parsed.matches : [];

  const matches: GstTaxpayerMatch[] = [];
  for (const item of rawMatches) {
    if (item && typeof item === 'object') {
      const normalized = normalizeMatch(
        item as Record<string, unknown>,
        isGstin ? upperNoSpace : undefined,
      );
      if (normalized && (normalized.legalName || normalized.gstin)) {
        matches.push(normalized);
      }
    }
  }

  // Extract verified grounded web citations
  const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seenUris = new Set<string>();
  const sources: { title: string; uri: string }[] = [];
  for (const chunk of rawChunks) {
    const uri = chunk?.web?.uri;
    const title = chunk?.web?.title;
    if (isSafeHttpUrl(uri) && !seenUris.has(uri)) {
      seenUris.add(uri);
      sources.push({
        title: title?.trim() || new URL(uri).hostname,
        uri,
      });
    }
  }

  return {
    query: isGstin ? upperNoSpace : cleaned,
    queryType,
    matches,
    sources: sources.slice(0, 6),
    officialPortalUrl: OFFICIAL_GST_SEARCH_URL,
  };
}
