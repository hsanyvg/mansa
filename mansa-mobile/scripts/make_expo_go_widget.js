const fs = require('fs');

const svgPath = 'C:/Users/Hasan/.gemini/antigravity/brain/45cb97b4-077f-4385-a9ea-4532af70ed7f/expo-go-qr.svg';
const outPath = 'C:/Users/Hasan/.gemini/antigravity/brain/45cb97b4-077f-4385-a9ea-4532af70ed7f/expo_go_widget.html';

const svg = fs.readFileSync(svgPath, 'utf8');

const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>باركود Expo Go التجريبي</title>
  <script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
</head>
<body class="bg-[var(--card)] text-[var(--foreground)] p-4 flex flex-col items-center justify-center min-h-[460px]">
  <div class="max-w-sm w-full bg-[var(--background)] border border-[var(--border)] rounded-2xl p-6 shadow-xl text-center flex flex-col items-center space-y-4">
    
    <div class="inline-flex items-center gap-2 px-3 py-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 rounded-full text-xs font-medium">
      <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
      <span>سيرفر التطوير التجريبي شغال الآن (Live)</span>
    </div>

    <div>
      <h2 class="text-base font-bold text-[var(--foreground)]">فتح المشروع عبر تطبيق Expo Go</h2>
      <p class="text-xs text-[var(--muted-foreground)] mt-1">
        امسح الباركود من داخل تطبيق <strong>Expo Go</strong> على موبايلك
      </p>
    </div>

    <!-- QR Code Container -->
    <div class="p-3 bg-white rounded-xl shadow-md border border-slate-200 inline-flex items-center justify-center">
      ${svg}
    </div>

    <!-- URL Box -->
    <div class="w-full bg-[var(--card)] border border-[var(--border)] rounded-xl p-2.5 text-center">
      <span class="text-[11px] text-[var(--muted-foreground)] block mb-1">الرابط المباشر للتجربة:</span>
      <code class="text-xs font-mono font-bold text-indigo-500 select-all direction-ltr inline-block">exp://192.168.0.125:8081</code>
    </div>

    <div class="text-[11px] text-[var(--muted-foreground)] bg-amber-500/10 text-amber-700 dark:text-amber-300 p-2.5 rounded-xl border border-amber-500/20 text-right w-full">
      ⚠️ <strong>ملاحظة:</strong> تأكد أن الموبايل واللابتوب متصلين على نفس شبكة الـ Wi-Fi حتى يفتح التطبيق مباشرة.
    </div>

  </div>
</body>
</html>`;

fs.writeFileSync(outPath, html, 'utf8');
console.log('EXPO_GO_WIDGET_WRITTEN');
