import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';

const SYSTEM_INSTRUCTION = `
أنت مساعد ذكي فائق الدقة مخصص لمنظومة إدارة طلبات التجارة الإلكترونية والمخازن في العراق (منصة منسا).
مهمتك: تحليل رسالة أو محادثة الزبون العراقي واستخراج بيانات الشحن بدقة.

قواعد صارمة جداً:
1. "customerName": استخرج اسم الشخص فقط إن كان مذكوراً صراحة. إذا لم يذكر الزبون اسمه الصريح (مثل كتابة العنوان ورقم الهاتف والسعر فقط)، اتركه فارغاً تماماً ""، ولا تضع فيه اسم المنطقة أو الحي أو الشارع إطلاقاً!
2. "governorate": يجب أن تكون المحافظة العراقية حصراً مطابقة لإحدى المحافظات الـ 18 التالية بالصيغة المحددة:
["بغداد", "البصرة", "نينوى (الموصل)", "أربيل", "النجف", "ذي قار (الناصرية)", "كركوك", "الأنبار (الرمادي)", "ديالى (بعقوبة)", "المثنى (السماوة)", "القادسية (الديوانية)", "ميسان (العمارة)", "واسط (الكوت)", "صلاح الدين (تكريت)", "دهوك", "السليمانية", "بابل (الحلة)", "كربلاء"]
ملاحظة: إذا ذكر الزبون منطقة تابعة لمحافظة (مثلاً "بغداد الجديدة" أو "المنصور" أو "الكرادة" أو "حي النصر") فالمحافظة هي "بغداد". إذا ذكر "الزبير" فالمحافظة "البصرة"، إذا ذكر "الفلوجة" فالمحافظة "الأنبار (الرمادي)"، إذا ذكر "الزبيدية" فالمحافظة "واسط (الكوت)".
3. "region": المنطقة أو الحي أو الشارع وأقرب نقطة دالة بدون اسم المحافظة إن أمكن (مثال: "قضاء الزبيدية، فلكة الساعة").
4. "customerPhone": رقم الهاتف العراقي الأساسي بدون فواصل، يبدأ بـ 07 ويتكون من 11 رقم، بالأرقام الإنجليزية.
5. "customerPhone2": الرقم الاحتياطي إن وجد أو فارغ "".
6. "totalPrice": السعر كرقم صحيح بالإنجليزية (إذا كتب "20" أو "20 الف" يصبح 20000).
7. "notes": أي ملاحظات إضافية بخصوص موعد أو طريقة الاستلام.

يجب إرجاع النتيجة ككائن JSON صالح فقط بدون ماركداون وبأرقام إنجليزية حصراً:
{
  "customerName": "",
  "customerPhone": "07812860415",
  "customerPhone2": "",
  "governorate": "واسط (الكوت)",
  "region": "قضاء الزبيدية، فلكة الساعة",
  "totalPrice": 20000,
  "notes": ""
}
`;

const IRAQ_GOVS_LIST = [
  "بغداد", "البصرة", "نينوى (الموصل)", "أربيل", "النجف", "ذي قار (الناصرية)",
  "كركوك", "الأنبار (الرمادي)", "ديالى (بعقوبة)", "المثنى (السماوة)",
  "القادسية (الديوانية)", "ميسان (العمارة)", "واسط (الكوت)", "صلاح الدين (تكريت)",
  "دهوك", "السليمانية", "بابل (الحلة)", "كربلاء"
];

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { text } = body;

    if (!text || typeof text !== 'string' || !text.trim()) {
      return NextResponse.json({ error: 'يرجى إرسال نص المحادثة أو الطلب.' }, { status: 400 });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    let rawReply = '';
    let parsedData: any = null;

    if (apiKey) {
      try {
        const genAI = new GoogleGenerativeAI(apiKey);
        const models = ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash'];
        
        for (const modelName of models) {
          try {
            const model = genAI.getGenerativeModel({
              model: modelName,
              systemInstruction: SYSTEM_INSTRUCTION,
              generationConfig: {
                responseMimeType: 'application/json'
              }
            });

            const result = await model.generateContent(text);
            const response = await result.response;
            rawReply = response.text();
            if (rawReply) break;
          } catch (modelErr: any) {
            console.warn(`Model ${modelName} attempt failed:`, modelErr?.message);
          }
        }
      } catch (aiErr: any) {
        console.warn('Google Gemini API initialization/request error:', aiErr?.message);
      }
    }

    // Try parsing reply from Gemini AI if received
    if (rawReply) {
      try {
        const cleanJson = rawReply.replace(/```json/gi, '').replace(/```/g, '').trim();
        parsedData = JSON.parse(cleanJson);
      } catch (err) {
        console.warn('Failed to parse Gemini JSON, falling back:', err);
      }
    }

    // If Gemini didn't return valid data, run fallback parser
    if (!parsedData || !parsedData.customerPhone) {
      parsedData = parseIraqiOrderLocally(text, parsedData);
    }

    // 1. Normalize Phone Numbers (+964, Eastern numerals, length)
    const phoneObj = normalizeIraqiPhone(parsedData.customerPhone || text);
    parsedData.customerPhone = phoneObj.phone;
    parsedData.isPhoneValid = phoneObj.isValid;
    parsedData.phoneWarning = phoneObj.warning;

    if (parsedData.customerPhone2) {
      const phone2Obj = normalizeIraqiPhone(parsedData.customerPhone2);
      parsedData.customerPhone2 = phone2Obj.phone;
      parsedData.isPhone2Valid = phone2Obj.isValid;
      parsedData.phone2Warning = phone2Obj.warning;
    } else {
      parsedData.customerPhone2 = '';
      parsedData.isPhone2Valid = true;
      parsedData.phone2Warning = '';
    }

    // 2. Normalize Price (Convert "20", "20 الف", "٢٠٠٠٠" to standard English integer 20000)
    parsedData.totalPrice = parseIraqiPrice(parsedData.totalPrice, text);

    // 3. Normalize governorate to exact system list
    parsedData.governorate = matchGov(parsedData.governorate || text);

    return NextResponse.json({
      ok: true,
      data: parsedData,
      source: rawReply ? 'google_gemini_ai' : 'local_ai_parser'
    });

  } catch (error: any) {
    console.error('AI Order Parse Error:', error);
    return NextResponse.json({
      error: error?.message || 'حدث خطأ أثناء معالجة الطلب بالذكاء الاصطناعي'
    }, { status: 500 });
  }
}

export function toEnglishDigits(str: string | number): string {
  if (str === null || str === undefined) return '';
  return str.toString()
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
    .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d).toString());
}

export function normalizeIraqiPhone(raw: any): { phone: string; isValid: boolean; warning: string } {
  if (!raw) return { phone: '', isValid: false, warning: 'رقم الهاتف فارغ' };
  
  // 1. Convert any Arabic/Persian digits and strip non-digits except +
  let str = toEnglishDigits(raw).trim();
  let digits = str.replace(/\D/g, '');

  // 2. Remove international prefix: 00964 or 964
  if (digits.startsWith('00964')) {
    digits = digits.slice(5);
  } else if (digits.startsWith('964')) {
    digits = digits.slice(3);
  }

  // 3. Ensure leading 0 if 10 digits starting with 7
  if (digits.startsWith('7') && digits.length === 10) {
    digits = '0' + digits;
  }

  // 4. Validation
  const isValid = digits.length === 11 && digits.startsWith('07');
  let warning = '';
  if (digits.length === 0) {
    warning = '⚠️ يرجى إدخال رقم الهاتف';
  } else if (digits.length < 11) {
    warning = `⚠️ رقم الهاتف ناقص (${digits.length} أرقام بدلاً من 11)`;
  } else if (digits.length > 11) {
    warning = `⚠️ رقم الهاتف به زيادة (${digits.length} رقماً بدلاً من 11)`;
  } else if (!digits.startsWith('07')) {
    warning = '⚠️ يجب أن يبدأ رقم الهاتف العراقي بـ 07';
  }

  return { phone: digits, isValid, warning };
}

export function parseIraqiPrice(raw: any, fullText: string = ''): number {
  let num = 0;

  if (raw !== undefined && raw !== null && raw !== '') {
    const rawStr = toEnglishDigits(raw).replace(/[,.]/g, '').trim();
    const parsed = parseInt(rawStr, 10);
    if (!isNaN(parsed) && parsed > 0) {
      num = parsed;
    }
  }

  // If no num or 0, extract from full text
  if (num <= 0 && fullText) {
    const textEng = toEnglishDigits(fullText);
    const match = textEng.match(/(?:سعر|المبلغ|الحساب|مجموع)?\s*[:=\-]?\s*(\d{1,3}(?:[,\.]\d{3})*|\d+)\s*(?:الف|ألف|دينار|د\.ع|iqd|k)?/i);
    if (match && match[1]) {
      num = parseInt(match[1].replace(/[,.]/g, ''), 10);
    }
  }

  // In Iraq: if someone writes "20" or "25" (less than 1000), it means 20,000 / 25,000
  if (num > 0 && num < 1000) {
    num = num * 1000;
  }

  return num || 0;
}

function matchGov(input: string): string {
  if (!input) return 'بغداد';
  const clean = input.trim().toLowerCase();

  const direct = IRAQ_GOVS_LIST.find(g => g.toLowerCase() === clean);
  if (direct) return direct;

  const MAP: [string, string][] = [
    ['بغداد', 'بغداد'],
    ['بصرة', 'البصرة'],
    ['بصره', 'البصرة'],
    ['موصل', 'نينوى (الموصل)'],
    ['نينوى', 'نينوى (الموصل)'],
    ['اربيل', 'أربيل'],
    ['أربيل', 'أربيل'],
    ['نجف', 'النجف'],
    ['ناصرية', 'ذي قار (الناصرية)'],
    ['ناصريه', 'ذي قار (الناصرية)'],
    ['ذي قار', 'ذي قار (الناصرية)'],
    ['كركوك', 'كركوك'],
    ['رمادي', 'الأنبار (الرمادي)'],
    ['انبار', 'الأنبار (الرمادي)'],
    ['أنبار', 'الأنبار (الرمادي)'],
    ['فلوجة', 'الأنبار (الرمادي)'],
    ['فلوجه', 'الأنبار (الرمادي)'],
    ['ديالى', 'ديالى (بعقوبة)'],
    ['بعقوبة', 'ديالى (بعقوبة)'],
    ['بعقوبه', 'ديالى (بعقوبة)'],
    ['سماوة', 'المثنى (السماوة)'],
    ['سماوه', 'المثنى (السماوة)'],
    ['مثنى', 'المثنى (السماوة)'],
    ['ديوانية', 'القادسية (الديوانية)'],
    ['ديوانيه', 'القادسية (الديوانية)'],
    ['قادسية', 'القادسية (الديوانية)'],
    ['عمارة', 'ميسان (العمارة)'],
    ['عماره', 'ميسان (العمارة)'],
    ['ميسان', 'ميسان (العمارة)'],
    ['كوت', 'واسط (الكوت)'],
    ['واسط', 'واسط (الكوت)'],
    ['زبيدية', 'واسط (الكوت)'],
    ['زبيديه', 'واسط (الكوت)'],
    ['تكريت', 'صلاح الدين (تكريت)'],
    ['سامراء', 'صلاح الدين (تكريت)'],
    ['صلاح الدين', 'صلاح الدين (تكريت)'],
    ['دهوك', 'دهوك'],
    ['سليمانية', 'السليمانية'],
    ['سليمانيه', 'السليمانية'],
    ['حلة', 'بابل (الحلة)'],
    ['حله', 'بابل (الحلة)'],
    ['بابل', 'بابل (الحلة)'],
    ['كربلاء', 'كربلاء']
  ];

  for (const [kw, gName] of MAP) {
    if (clean.includes(kw)) return gName;
  }

  return IRAQ_GOVS_LIST.find(g => g.includes(clean) || clean.includes(g)) || 'بغداد';
}

function parseIraqiOrderLocally(text: string, existingPartial: any = {}) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

  // 1. Phone extraction
  const phoneObj = normalizeIraqiPhone(text);
  const primaryPhone = phoneObj.phone || existingPartial?.customerPhone || '';

  // 2. Governorate
  const detectedGov = matchGov(existingPartial?.governorate || text);

  // 3. Name extraction: ONLY if explicitly prefixed
  let customerName = existingPartial?.customerName || '';
  if (!customerName) {
    const nameLineRegex = /(?:الاسم|اسم الزبون|المشتري|السيد|الاخ|الأخ)\s*[:=\-]?\s*([^\n,،]+)/i;
    const nameMatch = text.match(nameLineRegex);
    if (nameMatch && nameMatch[1]) {
      const candidate = nameMatch[1].trim();
      if (!candidate.includes('حي') && !candidate.includes('شارع') && !candidate.includes('07') && !candidate.includes('محافظة')) {
        customerName = candidate;
      }
    }
  }

  // 4. Region & Address
  let region = existingPartial?.region || '';
  if (!region) {
    const addressCandidates = lines.filter(l => 
      !l.includes('07') &&
      !l.includes('دينار') &&
      !l.includes('الف') &&
      !l.includes('سعر') &&
      (l.includes('حي') || l.includes('شارع') || l.includes('منطقة') || l.includes('قرب') || l.includes('مقابل') || l.includes('قضاء') || l.includes('محلة') || l.includes('فرع') || l.includes('محافظة'))
    );
    if (addressCandidates.length > 0) {
      region = addressCandidates.join(' - ');
    } else if (lines.length > 0) {
      region = lines[0];
    }
  }

  // 5. Total Price
  const totalPrice = parseIraqiPrice(existingPartial?.totalPrice, text);

  return {
    customerName: customerName || '',
    customerPhone: primaryPhone,
    customerPhone2: existingPartial?.customerPhone2 || '',
    governorate: detectedGov,
    region: region || '',
    notes: existingPartial?.notes || '',
    totalPrice: totalPrice || 0
  };
}
