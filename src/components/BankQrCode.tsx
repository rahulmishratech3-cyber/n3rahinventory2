import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import type { CompanyProfile } from '../types';

export function buildBankQrPayload(
  company: CompanyProfile,
  amount?: number,
  invoiceNumber?: string,
): { uri: string; vpa: string; label: string; shortLabel: string } {
  const acct = (company.accountNumber || '').replace(/\s+/g, '');
  const ifsc = (company.ifscCode || '').replace(/\s+/g, '').toUpperCase();
  const customUpi = (company.upiId || '').trim();
  const useUpiId = company.qrMode === 'upi_id' && customUpi.length > 0;

  // NPCI official Direct Bank Account UPI VPA format: <AccountNumber>@<IFSC>.ifsc.npci
  const vpa = useUpiId ? customUpi : `${acct}@${ifsc}.ifsc.npci`;
  const params = new URLSearchParams();
  params.set('pa', vpa);
  params.set('pn', company.companyName || 'N3RAH BOOK');
  params.set('cu', 'INR');
  if (amount && Number.isFinite(amount) && amount > 0) {
    params.set('am', amount.toFixed(2));
  }
  if (invoiceNumber) {
    params.set('tn', `Inv ${invoiceNumber}`);
  }

  return {
    uri: `upi://pay?${params.toString()}`,
    vpa,
    label: useUpiId ? 'UPI ID Payment QR' : 'Direct Bank Account QR (IFSC)',
    shortLabel: useUpiId ? 'UPI Payment' : 'Direct Bank UPI',
  };
}

export async function generateBankQrDataUrl(uri: string, pixelSize = 240): Promise<string> {
  return QRCode.toDataURL(uri, {
    width: pixelSize,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

interface BankQrCodeProps {
  company: CompanyProfile;
  amount?: number;
  invoiceNumber?: string;
  size?: number;
  className?: string;
}

export function BankQrCode({
  company,
  amount,
  invoiceNumber,
  size = 96,
  className = '',
}: BankQrCodeProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const { uri } = buildBankQrPayload(company, amount, invoiceNumber);

  useEffect(() => {
    let cancelled = false;
    generateBankQrDataUrl(uri, Math.max(size * 3, 240))
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch((err) => {
        console.error('QR generation failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [uri, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ width: `${size}px`, height: `${size}px` }}
        className={`flex items-center justify-center rounded border border-slate-200 bg-white text-[9px] text-slate-400 ${className}`}
      >
        QR
      </div>
    );
  }

  return (
    <img
      src={dataUrl}
      width={size}
      height={size}
      style={{ width: `${size}px`, height: `${size}px` }}
      className={`block rounded border border-slate-200 bg-white object-contain ${className}`}
      alt={`Bank payment QR code for ${company.companyName}`}
    />
  );
}
