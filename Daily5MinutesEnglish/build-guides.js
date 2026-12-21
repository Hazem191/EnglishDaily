const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
  const page = await browser.newPage();
  for (const name of ['teacher', 'student']) {
    const file = 'file://' + path.resolve('/workspace/guides/' + name + '.html');
    await page.goto(file, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    const out = '/downloads/' + (name === 'teacher' ? 'دليل-المعلمة.pdf' : 'دليل-الطالب.pdf');
    await page.pdf({ path: out, format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '15mm', left: '13mm', right: '13mm' } });
    console.log('wrote', out);
  }
  await browser.close();
})();
