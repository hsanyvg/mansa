import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';

const SYSTEM_INSTRUCTION = `
أنت مساعد ذكي مخصص لمنظومة إدارة طلبات التجارة الإلكترونية والمخازن في العراق (منصة منسا).
مهمتك: تحليل رسالة أو محادثة الزبون العراقي واستخراج بيانات الشحن بدقة متناهية.
يجب أن ترجع النتيجة ككائن JSON صالح فقط بدون أي كود ماركداون وبدون أي شروحات، بالصيغة التالية تماماً:
{
  "customerName": "اسم الزبون",
  "customerPhone": "رقم الهاتف الأساسي يبدأ بـ 07 ويتكون من 11 رقم",
  "customerPhone2": "الرقم الاحتياطي إن وجد أو فارغ",
  "governorate": "المحافظة العراقية (بغداد، البصرة، أربيل، النجف، كربلاء، ذي قار، الأنبار، بابل، ديالى، كركوك، ميسان، المثنى، نينوى، القادسية، صلاح الدين، السليمانية، واسط، دهوك)",
  "region": "المنطقة والحي وأقرب نقطة دالة",
  "notes": "أي ملاحظات إضافية حول وقت التوصيل أو المنتج أو طريقة الاستلام",
  "totalPrice": 25000,
  "items": [
    {
      "productName": "اسم المادة أو المنتج والموديل واللون والقياس",
      "quantity": 1
    }
  ]
}
`;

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

    // If Gemini didn't return valid data, run fast smart Iraqi-order regex/NLP parser
    if (!parsedData || !parsedData.customerName) {
      parsedData = parseIraqiOrderLocally(text, parsedData);
    }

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

function parseIraqiOrderLocally(text: string, existingPartial: any = {}) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

  // 1. Phone extraction (07xxxxxxxxx)
  const phoneMatches = text.match(/07\d{8,9}/g) || [];
  const primaryPhone = phoneMatches[0] || existingPartial?.customerPhone || '';
  const secondaryPhone = phoneMatches[1] || existingPartial?.customerPhone2 || '';

  // 2. Iraqi Governorates matching
  const IRAQI_GOVS = [
    'بغداد', 'البصرة', 'أربيل', 'اربيل', 'النجف', 'كربلاء', 'ذي قار', 'الناصرية',
    'الأنبار', 'الانبار', 'بابل', 'الحلة', 'ديالى', 'بعقوبة', 'كركوك', 'ميسان', 'العمارة',
    'المثنى', 'السماوة', 'نينوى', 'الموصل', 'القادسية', 'الديوانية', 'صلاح الدين', 'تكريت',
    'السليمانية', 'واسط', 'الكوت', 'دهوك'
  ];

  let detectedGov = existingPartial?.governorate || '';
  if (!detectedGov) {
    for (const gov of IRAQI_GOVS) {
      if (text.includes(gov)) {
        if (gov === 'الناصرية') detectedGov = 'ذي قار';
        else if (gov === 'الحلة') detectedGov = 'بابل';
        else if (gov === 'بعقوبة') detectedGov = 'ديالى';
        else if (gov === 'العمارة') detectedGov = 'ميسان';
        else if (gov === 'السماوة') detectedGov = 'المثنى';
        else if (gov === 'الموصل') detectedGov = 'نينوى';
        else if (gov === 'الديوانية') detectedGov = 'القادسية';
        else if (gov === 'تكريت') detectedGov = 'صلاح الدين';
        else if (gov === 'الكوت') detectedGov = 'واسط';
        else if (gov === 'اربيل') detectedGov = 'أربيل';
        else if (gov === 'الانبار') detectedGov = 'الأنبار';
        else detectedGov = gov;
        break;
      }
    }
  }

  // 3. Name extraction heuristic
  let customerName = existingPartial?.customerName || '';
  if (!customerName) {
    const nameLineRegex = /(?:الاسم|اسم|زبون|مشتري|السيد|الاخ|الأخ)\s*[:=\-]?\s*([^\n,،]+)/i;
    const nameMatch = text.match(nameLineRegex);
    if (nameMatch && nameMatch[1]) {
      customerName = nameMatch[1].trim();
    } else {
      for (const line of lines) {
        if (
          !line.includes('07') &&
          !line.includes('العنوان') &&
          !line.includes('محافظة') &&
          !line.includes('دينار') &&
          !line.includes('الف') &&
          !line.includes('سعر') &&
          line.split(' ').length >= 2 &&
          line.split(' ').length <= 4
        ) {
          customerName = line;
          break;
        }
      }
    }
  }

  // 4. Region & Address heuristic
  let region = existingPartial?.region || '';
  if (!region) {
    const addrLineRegex = /(?:العنوان|عنوان|المنطقة|منطقة|الموقع|الشارع)\s*[:=\-]?\s*([^\n]+)/i;
    const addrMatch = text.match(addrLineRegex);
    if (addrMatch && addrMatch[1]) {
      region = addrMatch[1].trim();
    } else {
      const addressCandidates = lines.filter(l => 
        (l.includes('شارع') || l.includes('قرب') || l.includes('مقابل') || l.includes('حي') || l.includes('فرع') || l.includes('محلة')) &&
        !l.includes('07')
      );
      if (addressCandidates.length > 0) {
        region = addressCandidates.join(' - ');
      }
    }
  }

  // 5. Total Price extraction
  let totalPrice = existingPartial?.totalPrice || 0;
  if (!totalPrice) {
    const priceMatch = text.match(/(\d{1,3}(?:[,\.]\d{3})*|\d+)\s*(?:الف|ألف|دينار|د\.ع|iqd)/i);
    if (priceMatch) {
      let num = parseInt(priceMatch[1].replace(/[,.]/g, ''), 10);
      if (priceMatch[0].includes('الف') || priceMatch[0].includes('ألف')) {
        if (num < 1000) num *= 1000;
      }
      totalPrice = num;
    }
  }

  return {
    customerName: customerName || 'زبون جديد',
    customerPhone: primaryPhone,
    customerPhone2: secondaryPhone,
    governorate: detectedGov || 'بغداد',
    region: region || '',
    notes: existingPartial?.notes || '',
    totalPrice: totalPrice || 0,
    items: existingPartial?.items && existingPartial.items.length > 0 ? existingPartial.items : [{ productName: 'طلب محادثة', quantity: 1 }]
  };
}
