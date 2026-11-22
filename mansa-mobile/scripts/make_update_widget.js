const fs = require('fs');

const svgPath = 'C:/Users/Hasan/.gemini/antigravity/brain/45cb97b4-077f-4385-a9ea-4532af70ed7f/playstore-qr.svg';
const outPath = 'C:/Users/Hasan/.gemini/antigravity/brain/45cb97b4-077f-4385-a9ea-4532af70ed7f/update_expo_go_widget.html';

const svg = fs.readFileSync(svgPath, 'utf8');

const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>تحديث تطبيق Expo Go</title>
  <script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
</head>
<body class="bg-[var(--card)] text-[var(--foreground)] p-4 flex flex-col items-center justify-center min-h-[440px]">
  <div class="max-w-sm w-full bg-[var(--background)] border border-[var(--border)] rounded-2xl p-6 shadow-xl text-center flex flex-col items-center space-y-4">
    
    <div class="inline-flex items-center gap-2 px-3 py-1 bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 rounded-full text-xs font-semibold">
      <span>تحديث تطبيق Expo Go مطلوب</span>
    </div>

    <div>
      <h2 class="text-base font-bold text-[var(--foreground)]">باركود تحديث Expo Go من متجر Play</h2>
      <p class="text-xs text-[var(--muted-foreground)] mt-1">
        امسح هذا الباركود بموبايلك واضغط على زر <strong>تحديث (Update)</strong>
      </p>
    </div>

    <!-- QR Code Container -->
    <div class="p-3 bg-white rounded-xl shadow-md border border-slate-200 inline-flex items-center justify-center">
      ${svg}
    </div>

    <div class="w-full flex flex-col gap-2 pt-1">
      <a href="https://play.google.com/store/apps/details?id=host.exp.exponent" 
         target="_blank" 
         class="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow transition-all duration-150 flex items-center justify-center gap-2 text-center">
        <span>فتح صفحة التطبيق في Google Play</span>
      </a>

      <p class="text-[11px] text-[var(--muted-foreground)] text-center">
        بمجرد ما يتحدث التطبيق، ارجع امسح باركود المشروع وراح يشتغل مباشرة!
      </p>
    </div>

  </div>
</body>
</html>`;

fs.writeFileSync(outPath, html, 'utf8');
console.log('UPDATE_WIDGET_WRITTEN');
