import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';

const SYSTEM_INSTRUCTION = `
أنت مساعد ذكي فائق الدقة مخصص لمنظومة إدارة طلبات التجارة الإلكترونية والمخازن في العراق (منصة منسا).
مهمتك: تحليل رسالة أو محادثة الزبون العراقي واستخراج بيانات الشحن بدقة 100% بدون إهمال أي معلومة.

قواعد صارمة جداً:
1. "customerName": استخرج اسم الزبون دائماً وبأقصى دقة مهما كان شكله في الرسالة:
   - اسم كامل/ثنائي/ثلاثي: مثل "عباس العبيدي"، "علي جاسم"، "نور الهدى محمد".
   - اسم مفرد واحد: مثل "أحمد"، "فاطمة"، "ميمي"، "علاوي"، "حيدر"، "سارة"، "نور"، "مصطفى".
   - كنية أو لقب عراقي: مثل "أم علي"، "ام سجاد"، "أبو حسين"، "ابو فهد"، "حجي كريم"، "ست مريم"، "الأخ كرار".
   - اسم بالإنجليزية أو اسم صفحة/حساب شخصي: مثل "Ali"، "Mimi"، "Zainab Ahmed".
   - سواء جاء في سطر لوحده، أو بعد كلمة ("الاسم:"، "باسم"، "الزبون:")، أو مدمجاً بنفس سطر العنوان/الهاتف (مثال: "ام علي النجف حي النداء 07712345678 25" => "customerName": "ام علي").
   - لا تضع اسم الشخص في "region" أو "notes" أبداً، ولا تحذفه!
   - اتركه فارغاً "" فقط إذا لم يُذكر أي اسم أو كنية لشخص في الرسالة نهائياً. لا تضع فيه كلمات التحية أو التأكيد ("تمام"، "اوكي"، "حجز"، "اريد"، "السلام عليكم"، "مشكور") ولا أسماء المحافظات أو الأحياء أو المنتجات.
2. "governorate": يجب أن تكون المحافظة العراقية حصراً مطابقة لإحدى المحافظات الـ 18 التالية بالصيغة المحددة:
["بغداد", "البصرة", "نينوى (الموصل)", "أربيل", "النجف", "ذي قار (الناصرية)", "كركوك", "الأنبار (الرمادي)", "ديالى (بعقوبة)", "المثنى (السماوة)", "القادسية (الديوانية)", "ميسان (العمارة)", "واسط (الكوت)", "صلاح الدين (تكريت)", "دهوك", "السليمانية", "بابل (الحلة)", "كربلاء"]
ملاحظة: إذا ذكر الزبون منطقة تابعة لمحافظة (مثل "المشخاب" فالنجف، "الفلوجة" فالأنبار، "قرية الحويش" أو "الخالص" فديالى، "الزبير" فالبصرة، "المنصور" فبغداد).
3. "region": المنطقة أو الحي أو القرية أو الشارع وأقرب نقطة دالة بدون اسم المحافظة وبدون اسم الزبون (مثال: "قرية الحويش" أو "حي المنصور، قرب مول بابلون").
4. "customerPhone": رقم الهاتف العراقي الأساسي بدون فواصل، يبدأ بـ 07 ويتكون من 11 رقم، بالأرقام الإنجليزية. لا تدمج السعر مع رقم الهاتف أبداً!
5. "customerPhone2": الرقم الاحتياطي إن وجد أو فارغ "".
6. "totalPrice": السعر كرقم صحيح بالإنجليزية (إذا كتب "25" أو "25 الف" يصبح 25000).
7. "notes": أي ملاحظات إضافية بخصوص موعد أو طريقة الاستلام أو التوصيل أو المنتج.

أمثلة سريعة للدقة:
- الإدخال: "ام سجاد\nبغداد المنصور شارع 14 رمضان\n07712345678\n25 الف"
  النتيجة: {"customerName":"ام سجاد","customerPhone":"07712345678","customerPhone2":"","governorate":"بغداد","region":"المنصور شارع 14 رمضان","totalPrice":25000,"notes":""}
- الإدخال: "حيدر 07801112233 البصرة الزبير قرب الجامع 30 مع التوصيل"
  النتيجة: {"customerName":"حيدر","customerPhone":"07801112233","customerPhone2":"","governorate":"البصرة","region":"الزبير قرب الجامع","totalPrice":30000,"notes":"مع التوصيل"}
- الإدخال: "تمام\t964 7760241988\tالنجف حي النداء\t24الف مع توصيل"
  النتيجة: {"customerName":"","customerPhone":"07760241988","customerPhone2":"","governorate":"النجف","region":"حي النداء","totalPrice":24000,"notes":"مع توصيل"}

يجب إرجاع النتيجة ككائن JSON صالح فقط بدون ماركداون وبأرقام إنجليزية حصراً.
`;

export const IRAQ_GOVS_LIST = [
  "بغداد", "البصرة", "نينوى (الموصل)", "أربيل", "النجف", "ذي قار (الناصرية)",
  "كركوك", "الأنبار (الرمادي)", "ديالى (بعقوبة)", "المثنى (السماوة)",
  "القادسية (الديوانية)", "ميسان (العمارة)", "واسط (الكوت)", "صلاح الدين (تكريت)",
  "دهوك", "السليمانية", "بابل (الحلة)", "كربلاء"
];

const GOV_KEYWORDS: { gov: string; kws: string[] }[] = [
  { gov: 'بغداد', kws: ['بغداد', 'الرصافة', 'الكرخ', 'المنصور', 'الكرادة', 'الاعظمية', 'الأعظمية', 'الدورة', 'الشعب', 'مدينة الصدر', 'زيونة', 'الغزالية', 'السيدية', 'البياع', 'الشعلة', 'الحارثية', 'اليرموك', 'حي الجامعة', 'العامرية', 'الزعفرانية', 'بغداد الجديدة'] },
  { gov: 'البصرة', kws: ['البصرة', 'البصره', 'بصرة', 'بصره', 'الزبير', 'القرنة', 'شط العرب', 'ابو الخصيب', 'العشار', 'الجبيلة', 'المعقل', 'حي الحسين', 'التنومة', 'ام قصر', 'هارثة'] },
  { gov: 'نينوى (الموصل)', kws: ['نينوى', 'الموصل', 'موصل', 'تلعفر', 'الحمدانية', 'سنجار', 'برطلة', 'القيارة'] },
  { gov: 'أربيل', kws: ['اربيل', 'أربيل', 'عنكاوا', 'شقلاوة', 'سوران', 'راوندوز', 'كويسنجق'] },
  { gov: 'النجف', kws: ['النجف', 'نجف', 'الكوفة', 'كوفة', 'المشخاب', 'الحيدرية', 'المناذرة', 'العباسية', 'الحنانة'] },
  { gov: 'ذي قار (الناصرية)', kws: ['ذي قار', 'الناصرية', 'ناصرية', 'الناصريه', 'ناصريه', 'الشطرة', 'الرفاعي', 'سوق الشيوخ', 'الغراف', 'الجبايش'] },
  { gov: 'كركوك', kws: ['كركوك', 'الحويجة', 'دبس', 'داقوق', 'تازة'] },
  { gov: 'الأنبار (الرمادي)', kws: ['الانبار', 'الأنبار', 'انبار', 'أنبار', 'الرمادي', 'رمادي', 'الفلوجة', 'فلوجة', 'فلوجه', 'هيت', 'حديثة', 'القائم', 'عنة', 'راوة', 'الكرمة'] },
  { gov: 'ديالى (بعقوبة)', kws: ['ديالى', 'ديالي', 'بعقوبة', 'بعقوبه', 'الخالص', 'المقدادية', 'مقدادية', 'خانقين', 'بلدروز', 'مندلي', 'جلولاء', 'الحويش', 'بهرز'] },
  { gov: 'المثنى (السماوة)', kws: ['المثنى', 'مثنى', 'السماوة', 'سماوة', 'السماوه', 'سماوه', 'الرميثة', 'رميثة', 'الخضر', 'الوركاء'] },
  { gov: 'القادسية (الديوانية)', kws: ['القادسية', 'قادسية', 'الديوانية', 'ديوانية', 'الديوانيه', 'ديوانيه', 'الشامية', 'عفك', 'حمزة', 'المهناوية'] },
  { gov: 'ميسان (العمارة)', kws: ['ميسان', 'العمارة', 'عمارة', 'العماره', 'عماره', 'علي الغربي', 'الميمونة', 'الكحلاء', 'قلعة صالح'] },
  { gov: 'واسط (الكوت)', kws: ['واسط', 'الكوت', 'كوت', 'الحي', 'الصويرة', 'النعمانية', 'الزبيدية', 'زبيدية', 'زبيديه', 'بدرة', 'العزيزية'] },
  { gov: 'صلاح الدين (تكريت)', kws: ['صلاح الدين', 'تكريت', 'سامراء', 'بلد', 'الدجيل', 'طوزخورماتو', 'بيجي', 'الشرقاط', 'الضلوعية'] },
  { gov: 'دهوك', kws: ['دهوك', 'زاخو', 'سميل', 'العمادية', 'عقرة'] },
  { gov: 'السليمانية', kws: ['السليمانية', 'سليمانية', 'السليمانيه', 'سليمانيه', 'حلبجة', 'رانية', 'كلار', 'دوكان'] },
  { gov: 'بابل (الحلة)', kws: ['بابل', 'الحلة', 'حلة', 'الحله', 'حله', 'المسيب', 'المحاويل', 'الهاشمية', 'القاسم', 'الكفل', 'الإسكندرية'] },
  { gov: 'كربلاء', kws: ['كربلاء', 'كربلا', 'طويريج', 'الهندية', 'عين التمر', 'الحر'] }
];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { text } = body;

    if (!text || typeof text !== 'string' || !text.trim()) {
      return NextResponse.json({ error: 'يرجى إرسال نص المحادثة أو الطلب.' }, { status: 400, headers: CORS_HEADERS });
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
    let rawReply = '';
    let parsedData: any = null;
    let usedModel = '';
    let lastAiError = '';

    if (!apiKey) {
      lastAiError = 'مفتاح GEMINI_API_KEY غير معرف في إعدادات السيرفر';
    } else {
      try {
        const genAI = new GoogleGenerativeAI(apiKey);
        const models = [
          'gemini-3.5-flash-lite',
          'gemini-flash-lite-latest',
          'gemini-2.5-flash-lite',
          'gemini-3.8-flash',
          'gemini-flash-latest'
        ];
        
        for (const modelName of models) {
          try {
            const model = genAI.getGenerativeModel({
              model: modelName,
              systemInstruction: SYSTEM_INSTRUCTION,
              generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.1
              }
            });

            const result = await model.generateContent(text);
            const response = await result.response;
            rawReply = response.text();
            if (rawReply) {
              usedModel = modelName;
              break;
            }
          } catch (modelErr: any) {
            const msg = modelErr?.message || String(modelErr);
            lastAiError = msg;
            console.warn(`Model ${modelName} attempt failed:`, msg);
            // If 402 Payment Required or 401/403 Invalid Key, no need to spam remaining models
            if (msg.includes('402') || msg.includes('prepayment credits') || msg.includes('API_KEY_INVALID')) {
              break;
            }
          }
        }
      } catch (aiErr: any) {
        lastAiError = aiErr?.message || String(aiErr);
        console.warn('Google Gemini API initialization/request error:', lastAiError);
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

    // If Gemini didn't return valid data or lacked phone, run the advanced local parser
    if (!parsedData || !parsedData.customerPhone) {
      parsedData = parseIraqiOrderLocally(text, parsedData);
    }

    // 0. Normalize customerName cleanly
    const rawCustName = String(
      parsedData.customerName || parsedData.name || parsedData.customer_name || ''
    )
      .replace(/^(?:الاسم|اسم الزبون|الزبون|باسم|المشتري)\s*[:=\-]?\s*/i, '')
      .trim();
    parsedData.customerName = rawCustName;

    // 1. Normalize Phone Numbers (+964, Eastern numerals, length)
    const phoneObj = normalizeIraqiPhone(parsedData.customerPhone || '');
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

    // 2. Ensure price is clean number
    if (typeof parsedData.totalPrice !== 'number' || isNaN(parsedData.totalPrice)) {
      parsedData.totalPrice = parseIraqiPrice(parsedData.totalPrice, text);
    }

    // 3. Normalize governorate to exact system list
    parsedData.governorate = matchGov(parsedData.governorate || text);

    let aiWarning = '';
    if (!rawReply) {
      const keyHint = apiKey ? ` (${apiKey.slice(0, 6)}... | ${apiKey.length} حرف)` : '';
      if (lastAiError.includes('402') || lastAiError.includes('prepayment credits')) {
        aiWarning = 'ذكاء Google Gemini متوقف حالياً لأن رصيد المشروع المسبق منتهي (خطأ 402). يرجى إنشاء مفتاح جديد في مشروع مجاني أو شحن الرصيد في Google AI Studio.';
      } else if (lastAiError.includes('429') || lastAiError.includes('quota')) {
        aiWarning = 'تم الوصول للحد الأقصى المؤقت لطلبات Google Gemini (خطأ 429).';
      } else if (lastAiError.includes('API_KEY_INVALID') || lastAiError.includes('400') || lastAiError.includes('403')) {
        aiWarning = `مفتاح Google Gemini API غير صالح أو مرفوض من جوجل${keyHint}: ${lastAiError.replace(/https?:\/\/\S+/g, '').slice(0, 140)}`;
      } else if (lastAiError) {
        aiWarning = `تعذر الاتصال بـ Google Gemini${keyHint}: ${lastAiError.replace(/https?:\/\/\S+/g, '').slice(0, 140)}`;
      }
    }

    return NextResponse.json({
      ok: true,
      data: parsedData,
      source: rawReply ? 'google_gemini_ai' : 'local_ai_parser',
      model: usedModel || undefined,
      aiWarning: aiWarning || undefined
    }, { headers: CORS_HEADERS });

  } catch (error: any) {
    console.error('AI Order Parse Error:', error);
    return NextResponse.json({
      error: error?.message || 'حدث خطأ أثناء معالجة الطلب بالذكاء الاصطناعي'
    }, { status: 500, headers: CORS_HEADERS });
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

  // If no num or 0, extract from full text safely
  if (num <= 0 && fullText) {
    const textEng = toEnglishDigits(fullText);
    const match = textEng.match(/(?:السعر|المبلغ|الحساب|مجموع|الواصل|المطلوب|سعر)\s*[:=\-]?\s*(\d[\d,.]*)\s*(?:الف|ألف|دينار|د\.ع|iqd|k)?/i);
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

export function matchGov(input: string): string {
  if (!input) return 'بغداد';
  const clean = input.trim().toLowerCase();

  const direct = IRAQ_GOVS_LIST.find(g => g.toLowerCase() === clean);
  if (direct) return direct;

  for (const item of GOV_KEYWORDS) {
    for (const kw of item.kws) {
      if (clean.includes(kw.toLowerCase())) {
        return item.gov;
      }
    }
  }

  return IRAQ_GOVS_LIST.find(g => g.includes(clean) || clean.includes(g)) || 'بغداد';
}

export function parseIraqiOrderLocally(text: string, existingPartial: any = {}) {
  if (!text) return existingPartial || {};
  const rawClean = toEnglishDigits(text);

  // Split into lines or comma chunks
  let lines = rawClean
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (lines.length === 1 && (lines[0].includes('،') || lines[0].includes(',') || lines[0].includes('|'))) {
    lines = lines[0].split(/[،,|\n]+/).map(l => l.trim()).filter(Boolean);
  }

  let customerPhone = existingPartial?.customerPhone || '';
  let customerPhone2 = existingPartial?.customerPhone2 || '';
  let totalPrice = existingPartial?.totalPrice || 0;
  let detectedGov = existingPartial?.governorate || '';
  let region = existingPartial?.region || '';
  let customerName = existingPartial?.customerName || '';
  let notes = existingPartial?.notes || '';

  // 1. Extract Iraqi Phone Numbers
  // Matches 07XXXXXXXXX or 7XXXXXXXXX (with optional +964 or 00964)
  const phoneRegex = /(?:(?:\+|00)?964|0)?\s*(7[3-9]\d{8})\b/g;
  const foundPhones: string[] = [];
  let pMatch: RegExpExecArray | null;
  while ((pMatch = phoneRegex.exec(rawClean)) !== null) {
    const p = '0' + pMatch[1];
    if (!foundPhones.includes(p)) {
      foundPhones.push(p);
    }
  }

  if (!customerPhone && foundPhones.length > 0) customerPhone = foundPhones[0];
  if (!customerPhone2 && foundPhones.length > 1) customerPhone2 = foundPhones[1];

  // 2. Remove phones and phone labels from remaining lines
  const linesWithoutPhones = lines.map(line => {
    let l = line;
    for (const p of foundPhones) {
      l = l.replace(p, '').replace(p.slice(1), '');
    }
    l = l.replace(/(?:رقم(?:\s*الهاتف|\s*الموبايل|\s*التلفون)?|هاتف|تلفون|موبايل)\s*[:=\-]?/gi, '');
    return l.trim();
  }).filter(Boolean);

  // 3. Extract Price
  if (!totalPrice) {
    // Case A: Labeled price: (سعر / المبلغ / مجموع / الحساب) : 25 / 25 الف
    for (let i = 0; i < linesWithoutPhones.length; i++) {
      const line = linesWithoutPhones[i];
      const labeledMatch = line.match(/(?:السعر|المبلغ|الحساب|مجموع|الواصل|المطلوب|سعر|سعر القطعة|سعر التوصيل)\s*[:=\-]?\s*(\d[\d,.]*)\s*(?:الف|ألف|دينار|د\.ع|iqd|k)?/i);
      if (labeledMatch && labeledMatch[1]) {
        let num = parseInt(labeledMatch[1].replace(/[,.]/g, ''), 10);
        if (num > 0 && num < 1000) num = num * 1000;
        totalPrice = num;
        linesWithoutPhones.splice(i, 1);
        break;
      }
    }

    // Case B: Standalone number on a line (e.g. "25" or "25 الف" or "25000")
    if (!totalPrice) {
      for (let i = linesWithoutPhones.length - 1; i >= 0; i--) {
        const line = linesWithoutPhones[i];
        const standaloneMatch = line.match(/^(\d[\d,.]*)\s*(?:الف|ألف|دينار|د\.ع|k)?$/i);
        if (standaloneMatch && standaloneMatch[1]) {
          let num = parseInt(standaloneMatch[1].replace(/[,.]/g, ''), 10);
          if (num > 0 && num < 1000) num = num * 1000;
          totalPrice = num;
          linesWithoutPhones.splice(i, 1);
          break;
        }
      }
    }
  }

  // 4. Extract Governorate & Address/Region
  if (!detectedGov) {
    let addressLineIndex = -1;
    for (let i = 0; i < linesWithoutPhones.length; i++) {
      const line = linesWithoutPhones[i].toLowerCase();
      
      for (const item of GOV_KEYWORDS) {
        for (const kw of item.kws) {
          if (line.includes(kw.toLowerCase())) {
            detectedGov = item.gov;
            addressLineIndex = i;
            break;
          }
        }
        if (detectedGov) break;
      }
      if (detectedGov) break;
    }

    // If no gov detected, check address indicator words
    if (addressLineIndex === -1) {
      for (let i = 0; i < linesWithoutPhones.length; i++) {
        const line = linesWithoutPhones[i];
        if (/حي|شارع|منطقة|منطقه|قرية|قريه|قضاء|محلة|محله|قرب|مقابل|مجاور|فرع|محافظة|محافظه/.test(line)) {
          addressLineIndex = i;
          break;
        }
      }
    }

    if (addressLineIndex !== -1) {
      const fullAddressLine = linesWithoutPhones[addressLineIndex];
      linesWithoutPhones.splice(addressLineIndex, 1);

      let cleanRegion = fullAddressLine
        .replace(/(?:محافظة|محافظه|مدينة|مدينه)\s*[\w\u0600-\u06FF]+/gi, '')
        .replace(/(?:العنوان|عنوان|المنطقة|منطقة|الموقع)\s*[:=\-]?/gi, '')
        .trim();

      if (detectedGov) {
        const baseGov = detectedGov.split(' ')[0];
        cleanRegion = cleanRegion.replace(new RegExp(baseGov, 'gi'), '').trim();
      }

      cleanRegion = cleanRegion.replace(/^[\s\-:,،]+|[\s\-:,،]+$/g, '').trim();
      region = cleanRegion || fullAddressLine;
    }
  }

  if (!detectedGov) {
    detectedGov = matchGov(text);
  }

  // 5. Extract Notes
  if (!notes) {
    for (let i = linesWithoutPhones.length - 1; i >= 0; i--) {
      const line = linesWithoutPhones[i];
      if (/(?:ملاحظة|ملاحظه|ملاحظات|الاتصال|توصيل|وقت|قبل التوصيل|الاستلام)\s*[:=\-]?/i.test(line)) {
        notes = line.replace(/(?:ملاحظة|ملاحظه|ملاحظات)\s*[:=\-]?/i, '').trim();
        linesWithoutPhones.splice(i, 1);
        break;
      }
    }
  }

  // 6. Extract Customer Name
  if (!customerName) {
    // Explicit label
    for (let i = 0; i < linesWithoutPhones.length; i++) {
      const line = linesWithoutPhones[i];
      const nameMatch = line.match(/(?:الاسم|اسم الزبون|المشتري|السيد|الاخ|الأخ)\s*[:=\-]?\s*([^\n,،]+)/i);
      if (nameMatch && nameMatch[1]) {
        customerName = nameMatch[1].trim();
        linesWithoutPhones.splice(i, 1);
        break;
      }
    }

    // Heuristic: Arabic person name (2 to 5 words, only Arabic letters)
    if (!customerName && linesWithoutPhones.length > 0) {
      for (let i = 0; i < linesWithoutPhones.length; i++) {
        const candidate = linesWithoutPhones[i].trim();
        const words = candidate.split(/\s+/);
        const isArabicOnly = /^[\u0600-\u06FF\s]+$/.test(candidate);
        if (words.length >= 2 && words.length <= 5 && isArabicOnly) {
          customerName = candidate;
          linesWithoutPhones.splice(i, 1);
          break;
        }
      }
    }

    if (!customerName && linesWithoutPhones.length > 0) {
      customerName = linesWithoutPhones[0].trim();
    }
  }

  return {
    customerName: customerName || '',
    customerPhone: customerPhone,
    customerPhone2: customerPhone2,
    governorate: detectedGov || 'بغداد',
    region: region || '',
    notes: notes || '',
    totalPrice: totalPrice || 0
  };
}
