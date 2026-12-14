const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * Safely validates and resizes an uploaded raster image (PNG/JPEG/WebP) to a clean PNG data URL
 * preserving transparent backgrounds for crisp firm logos and invoice watermarks.
 */
export async function processUploadedBrandImage(
  file: File,
  maxDimension: number,
): Promise<string> {
  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    throw new Error('Please upload a PNG, JPG, or WebP image file.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Image file is larger than 5 MB. Please choose a smaller image.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.readAsDataURL(file);
  });

  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      if (!srcW || !srcH) {
        reject(new Error('Could not decode image dimensions.'));
        return;
      }
      const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context is unavailable in this browser.'));
        return;
      }
      ctx.clearRect(0, 0, dstW, dstH);
      ctx.drawImage(img, 0, 0, dstW, dstH);

      // Keep PNG to preserve transparent backgrounds for logos and watermarks; fall back to JPEG if unusually large
      let out = canvas.toDataURL('image/png');
      if (out.length > 1_400_000) {
        out = canvas.toDataURL('image/webp', 0.86);
      }
      if (out.length > 1_600_000) {
        out = canvas.toDataURL('image/jpeg', 0.82);
      }
      resolve(out);
    };
    img.onerror = () => reject(new Error('Invalid or corrupted image file.'));
    img.src = rawDataUrl;
  });
}
