export interface LabelOrderPayload {
  index: number;
  orderId: string;
  finalReceiptNumber: string;
  storeName: string;
  customerName: string;
  phone1: string;
  phone2: string;
  governorate: string;
  region: string;
  addressDetails: string;
  priceVal: number;
  totalQuantity: number;
  productNames: string;
  notes: string;
  formattedDate: string;
  formattedTime: string;
}

export interface FastPdfExportOptions {
  orders: LabelOrderPayload[];
  size: '100x100' | '100x150' | '80x120';
  template?: 'default';
  onProgress?: (current: number, total: number) => void;
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFileName(fileName) || 'download';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

export function openPdfBlobInBrowser(
  blob: Blob,
  fileName: string,
  preOpenedWin?: Window | null
): { opened: boolean; url: string } {
  const pdfBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  const url = URL.createObjectURL(pdfBlob);
  const safeTitle = (sanitizeFileName(fileName) || 'labels.pdf')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  let win: Window | null = preOpenedWin && !preOpenedWin.closed ? preOpenedWin : null;
  if (!win) {
    try {
      win = window.open('', '_blank');
    } catch (_) {
      win = null;
    }
  }

  if (win && !win.closed) {
    try {
      win.document.open();
      win.document.write(
        `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${safeTitle}</title><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;overflow:hidden;border:0;background:#1e293b;}</style></head><body><iframe src="${url}" type="application/pdf"></iframe></body></html>`
      );
      win.document.close();
      return { opened: true, url };
    } catch (_) {
      try {
        win.location.href = url;
        return { opened: true, url };
      } catch (_) {}
    }
  }

  return { opened: false, url };
}

function drawWrappedRtlText(
  ctx: CanvasRenderingContext2D,
  text: string,
  rightX: number,
  startY: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number
): number {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return startY;

  const lines: string[] = [];
  let current = '';

  for (const w of words) {
    const test = current ? `${current} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = w;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  let y = startY;
  for (const line of lines) {
    ctx.fillText(line, rightX, y);
    y += lineHeight;
  }
  return y;
}

export async function generateFastLabelsPdfBlob({
  orders,
  size,
  onProgress
}: FastPdfExportOptions): Promise<Blob> {
  const [{ jsPDF }, qriousMod, jsbarcodeMod] = await Promise.all([
    import('jspdf'),
    // @ts-ignore - qrious has no bundled TypeScript types
    import('qrious'),
    import('jsbarcode')
  ]);

  const QRious: any = (qriousMod as any).default || qriousMod;
  const JsBarcode: any = (jsbarcodeMod as any).default || jsbarcodeMod;

  const widthMm = size === '80x120' ? 80 : 100;
  const heightMm = size === '100x150' ? 150 : size === '80x120' ? 120 : 100;

  // 6 px per mm (~152 DPI): ultra-sharp thermal print quality, ~2ms per label!
  const pxPerMm = 6;
  const W = widthMm * pxPerMm;
  const H = heightMm * pxPerMm;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const qrCanvas = document.createElement('canvas');
  const barcodeCanvas = document.createElement('canvas');

  const fontFamily = '"Cairo", "Segoe UI", Tahoma, Arial, sans-serif';
  const isTall = size === '100x150' || size === '80x120';
  const scaleFactor = size === '80x120' ? 0.82 : 1;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, heightMm],
    compress: true
  });

  for (let i = 0; i < orders.length; i++) {
    const o = orders[i];
    onProgress?.(i + 1, orders.length);

    // Clear white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'top';

    const priceFormatted = `${new Intl.NumberFormat('en-US').format(o.priceVal)} د.ع`;
    const notesFull = [o.productNames, o.notes ? `ملاحظة: ${o.notes}` : ''].filter(Boolean).join(' | ');

    {
      // AL-WASATA (default) template — exact match to original HTML receipt
      const pad = Math.round((isTall ? 26 : 16) * scaleFactor);
      let y = pad;

      // 1. Top Date Row
      ctx.direction = 'rtl';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#000000';
      ctx.font = `900 ${Math.round((isTall ? 21 : 18) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('شركة الوساطة للتوصيل السريع', W - pad, y);

      ctx.direction = 'rtl';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#000000';
      ctx.font = `800 ${Math.round((isTall ? 15 : 13) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText(`تاريخ انشاء الشحنة  ${o.formattedDate}`, pad, y);
      ctx.fillStyle = '#555555';
      ctx.font = `800 ${Math.round((isTall ? 13 : 12) * scaleFactor)}px Arial, sans-serif`;
      ctx.fillText(o.formattedTime, pad, y + Math.round((isTall ? 20 : 17) * scaleFactor));
      y += Math.round((isTall ? 44 : 34) * scaleFactor);

      // 2. Row 1: Top Banner Arrow (من المركز | الى المحافظة + المنطقة)
      const bannerH = Math.round((isTall ? 88 : 54) * scaleFactor);
      const blackW = Math.round((isTall ? 210 : 145) * scaleFactor);
      const arrowDepth = Math.round((isTall ? 34 : 22) * scaleFactor);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.strokeRect(pad, y, W - pad * 2, bannerH);

      ctx.fillStyle = '#000000';
      ctx.beginPath();
      ctx.moveTo(W - pad, y);
      ctx.lineTo(W - pad - blackW + arrowDepth, y);
      ctx.lineTo(W - pad - blackW, y + bannerH / 2);
      ctx.lineTo(W - pad - blackW + arrowDepth, y + bannerH);
      ctx.lineTo(W - pad, y + bannerH);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.font = `800 ${Math.round((isTall ? 21 : 17) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('من المركز', W - pad - blackW / 2 + arrowDepth / 4, y + bannerH / 2 - Math.round(13 * scaleFactor));

      const destCenterX = pad + (W - pad * 2 - blackW) / 2;
      ctx.fillStyle = '#000000';
      ctx.font = `900 ${Math.round((isTall ? 26 : 21) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText(`الى ${o.governorate || '---'}`, destCenterX, y + Math.round((isTall ? 14 : 6) * scaleFactor));
      ctx.font = `700 ${Math.round((isTall ? 17 : 14) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText((o.region || '').slice(0, 36), destCenterX, y + Math.round((isTall ? 48 : 31) * scaleFactor));
      y += bannerH + Math.round((isTall ? 16 : 6) * scaleFactor);

      // 3. Row 2: Store Info (Right) + Mini QR & Receipt # (Left — never overlaps store name)
      const miniQrSize = Math.round((isTall ? 52 : 38) * scaleFactor);
      const storeRowH = miniQrSize + Math.round((isTall ? 32 : 24) * scaleFactor);
      const miniQrBlockW = Math.max(miniQrSize, Math.round((isTall ? 82 : 68) * scaleFactor));
      const miniQrCenterX = pad + miniQrBlockW / 2;
      const miniQrX = Math.round(miniQrCenterX - miniQrSize / 2);

      // Draw Mini QR & Receipt # on the left side
      try {
        new QRious({
          element: qrCanvas,
          value: String(o.orderId || '0'),
          size: miniQrSize,
          padding: 1,
          level: 'M'
        });
        ctx.drawImage(qrCanvas, miniQrX, y, miniQrSize, miniQrSize);
      } catch (_) {}
      ctx.fillStyle = '#666666';
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(11 * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('رقم الوصل', miniQrCenterX, y + miniQrSize + 2);
      ctx.fillStyle = '#000000';
      ctx.font = `800 ${Math.round(14 * scaleFactor)}px Arial, sans-serif`;
      ctx.fillText(String(o.orderId), miniQrCenterX, y + miniQrSize + Math.round(15 * scaleFactor));

      // Draw Store Name on the right with wrapping so it can never collide with the QR code
      const storeText = `اسم المتجر: ${o.storeName || 'متجرنا'}`;
      const storeFont = Math.round((isTall ? 21 : 17) * scaleFactor);
      const storeLineH = Math.round(storeFont * 1.3);
      const storeMaxW = W - pad * 2 - miniQrBlockW - Math.round(16 * scaleFactor);
      ctx.direction = 'rtl';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#000000';
      ctx.font = `800 ${storeFont}px ${fontFamily}`;
      const isMultiLineStore = ctx.measureText(storeText).width > storeMaxW;
      const storeStartY = isMultiLineStore
        ? y + Math.max(0, Math.round((storeRowH - storeLineH * 2) / 2))
        : y + Math.round((storeRowH - storeFont) / 2);
      drawWrappedRtlText(ctx, storeText, W - pad, storeStartY, storeMaxW, storeLineH, 2);

      y += storeRowH + Math.round((isTall ? 12 : 4) * scaleFactor);

      // 4. Row 3: Middle Box (Customer Info Right 69% + QR Left 31%)
      const footerH = Math.round((isTall ? 88 : 66) * scaleFactor);
      const notesH = Math.round((isTall ? 115 : 74) * scaleFactor);
      const availableMidH = H - y - footerH - notesH - pad - Math.round((isTall ? 30 : 14) * scaleFactor);
      const boxH = Math.max(Math.round((isTall ? 290 : 185) * scaleFactor), availableMidH);
      const qrColW = Math.round((W - pad * 2) * (isTall ? 0.31 : 0.30));
      const infoColW = W - pad * 2 - qrColW;

      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.strokeRect(pad, y, W - pad * 2, boxH);
      ctx.beginPath();
      ctx.moveTo(pad + qrColW, y);
      ctx.lineTo(pad + qrColW, y + boxH);
      ctx.stroke();

      // Left column: Big QR + Receipt Number
      const qrBoxSize = Math.round((isTall ? 128 : 90) * scaleFactor);
      const qrLeftX = pad + (qrColW - qrBoxSize) / 2;
      const qrTopY = y + Math.round((boxH - qrBoxSize - 44 * scaleFactor) / 2);
      try {
        new QRious({
          element: qrCanvas,
          value: String(o.orderId || '0'),
          size: qrBoxSize,
          padding: 2,
          level: 'H'
        });
        ctx.drawImage(qrCanvas, qrLeftX, qrTopY, qrBoxSize, qrBoxSize);
      } catch (_) {}
      ctx.fillStyle = '#666666';
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(13 * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('رقم الوصل', pad + qrColW / 2, qrTopY + qrBoxSize + 8);
      ctx.fillStyle = '#000000';
      ctx.font = `900 ${Math.round((isTall ? 19 : 15) * scaleFactor)}px Arial, sans-serif`;
      ctx.fillText(String(o.orderId), pad + qrColW / 2, qrTopY + qrBoxSize + Math.round(27 * scaleFactor));

      // Right column: Header + Notched Black Price Ribbon
      const infoRightX = W - pad - Math.round(10 * scaleFactor);
      const priceBoxW = Math.round((isTall ? 170 : 140) * scaleFactor);
      const priceBoxH = Math.round((isTall ? 38 : 30) * scaleFactor);
      const priceX = pad + qrColW;
      const priceY = y + Math.round((isTall ? 14 : 6) * scaleFactor);

      // Notched ribbon polygon: flat on left, V-notch on right
      ctx.fillStyle = '#000000';
      ctx.beginPath();
      ctx.moveTo(priceX, priceY);
      ctx.lineTo(priceX + priceBoxW, priceY);
      ctx.lineTo(priceX + priceBoxW - Math.round(20 * scaleFactor), priceY + priceBoxH / 2);
      ctx.lineTo(priceX + priceBoxW, priceY + priceBoxH);
      ctx.lineTo(priceX, priceY + priceBoxH);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.font = `900 ${Math.round((isTall ? 18 : 16) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText(priceFormatted, priceX + (priceBoxW - Math.round(16 * scaleFactor)) / 2, priceY + Math.round((isTall ? 7 : 4) * scaleFactor));

      ctx.fillStyle = '#000000';
      ctx.textAlign = 'right';
      ctx.font = `900 ${Math.round((isTall ? 20 : 16) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('معلومات الزبون', infoRightX, priceY + Math.round(4 * scaleFactor));

      // Aligned 2-column customer info table (enlarged for clear readability)
      let iy = priceY + priceBoxH + Math.round((isTall ? 16 : 8) * scaleFactor);
      const lblFont = Math.round((isTall ? 18 : 14.5) * scaleFactor);
      const valFont = Math.round((isTall ? 22 : 17) * scaleFactor);
      const phoneFont = Math.round((isTall ? 23 : 17.5) * scaleFactor);
      const iLine = Math.round(valFont * (isTall ? 1.42 : 1.28));
      const rowGap = Math.round((isTall ? (o.phone2 ? 4 : 8) : (o.phone2 ? 1 : 3)) * scaleFactor);
      const labelColW = Math.round((isTall ? 108 : 88) * scaleFactor);
      const valMaxW = infoColW - labelColW - Math.round(18 * scaleFactor);

      const drawInfoRow = (lbl: string, val: string, isLtr = false) => {
        ctx.direction = 'rtl';
        ctx.textAlign = 'right';
        ctx.fillStyle = '#000000';
        ctx.font = `700 ${lblFont}px ${fontFamily}`;
        ctx.fillText(lbl, infoRightX, iy + Math.round((valFont - lblFont) / 2));

        if (isLtr) {
          ctx.font = `900 ${phoneFont}px Arial, sans-serif`;
          ctx.direction = 'ltr';
          ctx.textAlign = 'right';
          ctx.fillText(val || '---', infoRightX - labelColW, iy, valMaxW);
          iy += iLine + rowGap;
        } else {
          ctx.font = `800 ${valFont}px ${fontFamily}`;
          const nextY = drawWrappedRtlText(ctx, val || '---', infoRightX - labelColW, iy, valMaxW, iLine, 2);
          iy = Math.max(iy + iLine, nextY) + rowGap;
        }
      };

      drawInfoRow('اسم الزبون:', o.customerName || '---');
      drawInfoRow('هاتف الزبون:', o.phone1 || '---', true);
      if (o.phone2) drawInfoRow('هاتف احتياطي:', o.phone2, true);
      if (isTall) {
        drawInfoRow('المحافظة:', o.governorate || '---');
        drawInfoRow('المنطقة:', o.region || '---');
      } else {
        drawInfoRow('العنوان:', `${o.governorate || ''} / ${o.region || ''}`);
      }
      drawInfoRow('العدد:', String(o.totalQuantity));

      y += boxH + Math.round((isTall ? 14 : 6) * scaleFactor);

      // 5. Row 3.5: Notes Box
      const notesTagW = Math.round((isTall ? 120 : 100) * scaleFactor);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.strokeRect(pad, y, W - pad * 2, notesH);
      ctx.fillStyle = '#000000';
      ctx.fillRect(W - pad - notesTagW, y, notesTagW, notesH);
      ctx.fillStyle = '#ffffff';
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.font = `900 ${Math.round((isTall ? 19 : 16) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('الملاحظات', W - pad - notesTagW / 2, y + notesH / 2 - Math.round(12 * scaleFactor));

      const notesText = notesFull || '---';
      const notesLen = notesText.length;
      const notesMaxW = W - pad * 2 - notesTagW - 20;
      const notesFontBase = isTall
        ? (notesLen > 100 ? 19 : notesLen > 45 ? 22 : 26)
        : (notesLen > 100 ? 14.5 : notesLen > 45 ? 17 : 20);
      const notesFont = Math.round(notesFontBase * scaleFactor);
      const notesLineH = Math.round(notesFont * 1.32);
      const notesMaxLines = isTall ? (notesLen > 100 ? 4 : 3) : 3;

      ctx.fillStyle = '#000000';
      ctx.font = `800 ${notesFont}px ${fontFamily}`;
      const isSingleLineNotes = ctx.measureText(notesText).width <= notesMaxW;
      const notesStartY = isSingleLineNotes
        ? y + Math.round((notesH - notesFont) / 2)
        : y + Math.round((isTall ? 12 : 8) * scaleFactor);
      drawWrappedRtlText(
        ctx,
        notesText,
        W - pad - notesTagW - 10,
        notesStartY,
        notesMaxW,
        notesLineH,
        notesMaxLines
      );

      // 6. Row 4: Bottom Footer Row (Barcode Right | Sequence Box Center | Fragile Icon & Text Left)
      const footY = H - pad - footerH + Math.round(8 * scaleFactor);

      // Right: CODE128 Linear Barcode
      try {
        JsBarcode(barcodeCanvas, String(o.orderId || '000000'), {
          format: 'CODE128',
          displayValue: true,
          fontSize: Math.round((isTall ? 18 : 14) * scaleFactor),
          textMargin: 2,
          margin: 0,
          width: isTall ? 2 : 1.6,
          height: Math.round((isTall ? 48 : 34) * scaleFactor)
        });
        const maxBcW = Math.round((isTall ? 210 : 185) * scaleFactor);
        const bcW = Math.min(maxBcW, barcodeCanvas.width);
        const bcH = Math.min(footerH - 4, barcodeCanvas.height);
        ctx.drawImage(barcodeCanvas, W - pad - bcW, footY + (footerH - bcH) / 2, bcW, bcH);
      } catch (_) {}

      // Center: Bordered Sequence Number Box
      const seqText = String(o.index + 1);
      ctx.font = `900 ${Math.round((isTall ? 26 : 22) * scaleFactor)}px Arial, sans-serif`;
      const seqBoxW = Math.max(Math.round(52 * scaleFactor), Math.round(ctx.measureText(seqText).width + 24));
      const seqBoxH = Math.round((isTall ? 44 : 36) * scaleFactor);
      const seqX = W / 2 - seqBoxW / 2;
      const seqY = footY + (footerH - seqBoxH) / 2;
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.roundRect(seqX, seqY, seqBoxW, seqBoxH, 7);
      ctx.stroke();
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'center';
      ctx.fillText(seqText, W / 2, seqY + Math.round(6 * scaleFactor));

      // Left: Fragile Wine Glass Icon + Divider + "قابل للكسر / تعامل بعناية"
      const iconX = pad + Math.round(18 * scaleFactor);
      const iconCy = footY + footerH / 2;
      ctx.save();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Wine glass cup
      ctx.beginPath();
      ctx.moveTo(iconX - 11, iconCy - 16);
      ctx.lineTo(iconX + 11, iconCy - 16);
      ctx.lineTo(iconX + 11, iconCy - 6);
      ctx.quadraticCurveTo(iconX + 11, iconCy + 4, iconX, iconCy + 6);
      ctx.quadraticCurveTo(iconX - 11, iconCy + 4, iconX - 11, iconCy - 6);
      ctx.closePath();
      ctx.stroke();
      // Stem & base
      ctx.beginPath();
      ctx.moveTo(iconX, iconCy + 6);
      ctx.lineTo(iconX, iconCy + 17);
      ctx.moveTo(iconX - 9, iconCy + 17);
      ctx.lineTo(iconX + 9, iconCy + 17);
      // Crack line
      ctx.moveTo(iconX - 2, iconCy - 16);
      ctx.lineTo(iconX - 4, iconCy - 10);
      ctx.lineTo(iconX + 1, iconCy - 8);
      ctx.lineTo(iconX - 1, iconCy - 3);
      ctx.stroke();
      ctx.restore();

      // Vertical divider
      const divX = iconX + Math.round(22 * scaleFactor);
      ctx.fillStyle = '#000000';
      ctx.fillRect(divX, iconCy - Math.round(18 * scaleFactor), 3, Math.round(36 * scaleFactor));

      // Fragile text
      ctx.direction = 'rtl';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#000000';
      ctx.font = `800 ${Math.round((isTall ? 15 : 13) * scaleFactor)}px ${fontFamily}`;
      ctx.fillText('قابل للكسر', divX + Math.round(10 * scaleFactor), iconCy - Math.round(17 * scaleFactor));
      ctx.fillText('تعامل بعناية', divX + Math.round(10 * scaleFactor), iconCy + Math.round(3 * scaleFactor));
    }

    const imgData = canvas.toDataURL('image/jpeg', 0.88);
    if (i > 0) {
      pdf.addPage([widthMm, heightMm], 'portrait');
    }
    pdf.addImage(imgData, 'JPEG', 0, 0, widthMm, heightMm, undefined, 'FAST');

    // Yield every 25 labels so UI progress bar stays buttery smooth
    if ((i + 1) % 25 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return pdf.output('blob');
}

export async function downloadPdfsAsZip(
  files: { fileName: string; blob: Blob }[],
  zipFileName: string,
  innerFolderName?: string
): Promise<void> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const target = innerFolderName ? zip.folder(sanitizeFileName(innerFolderName)) || zip : zip;

  const usedNames = new Set<string>();
  for (const file of files) {
    const base = sanitizeFileName(file.fileName).replace(/\.pdf$/i, '') || 'labels';
    let finalName = `${base}.pdf`;
    let counter = 2;
    while (usedNames.has(finalName.toLowerCase())) {
      finalName = `${base} (${counter}).pdf`;
      counter++;
    }
    usedNames.add(finalName.toLowerCase());
    target.file(finalName, file.blob);
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const safeZip = sanitizeFileName(zipFileName) || 'labels';
  triggerBlobDownload(zipBlob, safeZip.endsWith('.zip') ? safeZip : `${safeZip}.zip`);
}

export async function openDatedSubDirectory(folderName: string): Promise<any | null> {
  const picker = (window as any).showDirectoryPicker;
  if (typeof picker !== 'function') {
    return null;
  }
  const parentDir = await picker({ mode: 'readwrite' });
  return parentDir.getDirectoryHandle(sanitizeFileName(folderName) || 'وصولات', {
    create: true
  });
}

export async function writeBlobToDirectory(
  dirHandle: any,
  fileName: string,
  blob: Blob
): Promise<void> {
  const base = sanitizeFileName(fileName).replace(/\.pdf$/i, '') || 'labels';
  const finalName = `${base}.pdf`;
  const fileHandle = await dirHandle.getFileHandle(finalName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}
