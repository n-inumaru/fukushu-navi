// icons/icon.svg から、インストール用の PNG（192・512・マスカブル512）を Chrome で書き出す（完済ナビと同じやり方）。
// 実行：node tools/make-icons.mjs（インストール済みの Chrome を使う。CHROME_PATH で場所を変えられる）
// マスカブル：Android が丸や角丸に切り抜くので、絵を 80% に縮めて、まわりを同じ色で埋める
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = new URL('../icons/', import.meta.url);
const svg = readFileSync(new URL('icon.svg', dir), 'utf8');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BG = '#1d2b4a'; // icons/icon.svg の背景と同じ

const browser = await chromium.launch({ executablePath: CHROME });
const page = await browser.newPage();
const shoot = async (size, file, { maskable = false } = {}) => {
  await page.setViewportSize({ width: size, height: size });
  const inner = maskable ? svg.replace(/<rect[^>]*\/>/, '') : svg;
  const scale = maskable ? 0.8 : 1;
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:${maskable ? BG : 'transparent'}">
    <div style="width:${size}px;height:${size}px;display:grid;place-items:center">
      <div style="width:${size * scale}px;height:${size * scale}px">${inner.replace('<svg ', `<svg width="${size * scale}" height="${size * scale}" `)}</div>
    </div></body></html>`);
  await page.screenshot({ path: fileURLToPath(new URL(file, dir)), omitBackground: !maskable });
  console.log(`icons/${file}`);
};
await shoot(192, 'icon-192.png');
await shoot(512, 'icon-512.png');
await shoot(512, 'icon-maskable-512.png', { maskable: true });
await browser.close();
