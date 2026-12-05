export interface IraqiPhoneValidation {
  phone: string;
  isValid: boolean;
  length: number;
  error: string;
}

export function toEnglishPhoneDigits(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  return raw
    .toString()
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
    .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d).toString());
}

/**
 * Normalizes and strictly validates Iraqi mobile numbers:
 * - Converts Arabic/Persian digits to English
 * - Strips non-digits and Iraq country code (00964 / 964)
 * - Prepends leading 0 when number starts with 7 after 964 or is 10 digits starting with 7
 * - Strictly requires starting with 07 and length === 11
 */
export function normalizeAndValidateIraqiPhone(raw: string | number | null | undefined): IraqiPhoneValidation {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return {
      phone: '',
      isValid: false,
      length: 0,
      error: '⚠️ يرجى إدخال رقم الهاتف (11 رقماً يبدأ بـ 07)',
    };
  }

  let digits = toEnglishPhoneDigits(raw).replace(/\D/g, '');
  let hadCountryCode = false;

  if (digits.startsWith('00964') && digits.length >= 6) {
    digits = digits.slice(5);
    hadCountryCode = true;
  } else if (digits.startsWith('964') && digits.length >= 5) {
    digits = digits.slice(3);
    hadCountryCode = true;
  }

  // If country code was stripped and remainder starts with 7 (e.g. 964770360517 -> 770360517), add leading 0 -> 0770360517
  // Or if user entered 10 digits starting with 7 (e.g. 7703605178 -> 07703605178)
  if ((hadCountryCode && digits.startsWith('7')) || (digits.startsWith('7') && digits.length === 10)) {
    digits = '0' + digits;
  }

  const len = digits.length;
  const startsWith07 = digits.startsWith('07');

  if (len === 0) {
    return {
      phone: '',
      isValid: false,
      length: 0,
      error: '⚠️ يرجى إدخال رقم الهاتف (11 رقماً يبدأ بـ 07)',
    };
  }

  if (!startsWith07) {
    if (len < 11) {
      return {
        phone: digits,
        isValid: false,
        length: len,
        error: `⚠️ يجب أن يبدأ رقم الهاتف بـ 07 ويتكون من 11 رقماً (حالياً ${len} أرقام)`,
      };
    }
    if (len > 11) {
      return {
        phone: digits,
        isValid: false,
        length: len,
        error: `⚠️ يجب أن يبدأ رقم الهاتف بـ 07 ويتكون من 11 رقماً فقط (حالياً ${len} رقماً)`,
      };
    }
    return {
      phone: digits,
      isValid: false,
      length: len,
      error: '⚠️ خطأ في رقم الهاتف: يجب أن يبدأ بـ 07 ويتكون من 11 رقماً',
    };
  }

  if (len < 11) {
    const missing = 11 - len;
    return {
      phone: digits,
      isValid: false,
      length: len,
      error: `⚠️ نقص برقم الهاتف: ${len} أرقام فقط (ناقص ${missing} ${missing === 1 ? 'رقم' : 'أرقام'} — المطلوب 11 رقماً)`,
    };
  }

  if (len > 11) {
    const extra = len - 11;
    return {
      phone: digits,
      isValid: false,
      length: len,
      error: `⚠️ زيادة برقم الهاتف: ${len} رقماً (زائد ${extra} ${extra === 1 ? 'رقم' : 'أرقام'} — المطلوب 11 رقماً فقط)`,
    };
  }

  return {
    phone: digits,
    isValid: true,
    length: 11,
    error: '',
  };
}
