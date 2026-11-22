const fs = require('fs');
const path = require('path');

const svgPath = 'C:/Users/Hasan/.gemini/antigravity/brain/45cb97b4-077f-4385-a9ea-4532af70ed7f/app-qr-code.svg';
const outPath = 'C:/Users/Hasan/.gemini/antigravity/brain/45cb97b4-077f-4385-a9ea-4532af70ed7f/qr_code_widget.html';

const svg = fs.readFileSync(svgPath, 'utf8');

const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>باركود تطبيق منصة منسا</title>
  <script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
</head>
<body class="bg-[var(--card)] text-[var(--foreground)] p-4 flex flex-col items-center justify-center min-h-[420px]">
  <div class="max-w-sm w-full bg-[var(--background)] border border-[var(--border)] rounded-2xl p-6 shadow-xl text-center flex flex-col items-center space-y-4">
    
    <div class="flex items-center gap-2">
      <div class="w-3 h-3 rounded-full bg-emerald-500 animate-pulse"></div>
      <h2 class="text-base font-bold text-[var(--foreground)]">تطبيق منصة منسا (Android)</h2>
    </div>

    <p class="text-xs text-[var(--muted-foreground)] leading-relaxed">
      امسح الباركود بكاميرا موبايلك لتحميل وتثبيت التطبيق مباشرة بدون أي دوخة:
    </p>

    <!-- QR Code in high contrast white container -->
    <div class="p-3 bg-white rounded-xl shadow-md border border-slate-200 inline-flex items-center justify-center">
      ${svg}
    </div>

    <div class="w-full flex flex-col gap-2 pt-2">
      <a href="https://expo.dev/artifacts/eas/LDUDlaQmWjaLXDwy-Ukhxdh6IYjIfTciq3efA4Kl18E.apk" 
         target="_blank" 
         class="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shadow transition-all duration-150 flex items-center justify-center gap-2 text-center">
        <span>تحميل ملف APK المباشر (109.5 MB)</span>
      </a>

      <div class="text-xs text-[var(--muted-foreground)] flex items-center justify-between px-1">
        <span>الإصدار: v1.0.1</span>
        <span>APK جاهز للتثبيت</span>
      </div>
    </div>
  </div>
</body>
</html>`;

fs.writeFileSync(outPath, html, 'utf8');
console.log('SUCCESS_WIDGET_WRITTEN');
