import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = new URL('./samples-rendered/', import.meta.url);
await mkdir(out, { recursive: true });

const browser = await chromium.launch();
const jobs = [
  ['cover.html', '00_Описание.pdf'],
  ['form1.html', '01_Ведомость_инструмента_у_механиков.pdf'],
  ['form2.html', '02_Ведомость_инвентаризации.pdf'],
  ['form3.html', '03_Акт_расхождений.pdf']
];
for (const [source, target] of jobs) {
  const page = await browser.newPage();
  await page.goto(new URL(source, import.meta.url).href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({
    path: fileURLToPath(new URL(target, out)),
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true
  });
  await page.close();
  console.log('Готово:', target);
}
await browser.close();
