/**
 * Visual test — capture screenshots of each step
 */
const puppeteer = require('puppeteer');
const BASE_URL = 'http://127.0.0.1:3071/hmEditor/demo/index.html';
const SHOTS = '/Users/zhenhuan.li/workspace/hm_editor/test-screenshots';
const fs = require('fs');
if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    const browser = await puppeteer.launch({
        headless: true,
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    console.log('1. Load page');
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(3000);
    await page.screenshot({ path: `${SHOTS}/step1-loaded.png` });

    console.log('2. Click blue list button');
    await page.click('#btnEmrList');
    await sleep(2000);
    await page.screenshot({ path: `${SHOTS}/step2-modal-open.png` });

    // Check modal state
    const modalState = await page.evaluate(() => {
        const m = document.getElementById('emrSavedModal');
        return {
            display: m?.style.display,
            rect: m?.getBoundingClientRect(),
            itemCount: document.querySelectorAll('#emrSavedList .emr-saved-item').length,
            firstItem: document.querySelector('#emrSavedList .emr-saved-item')?.outerHTML?.substring(0, 300)
        };
    });
    console.log('   Modal state:', JSON.stringify(modalState, null, 2));

    console.log('3. Click saved document');
    const clicked = await page.evaluate(() => {
        const item = document.querySelector('#emrSavedList .emr-saved-item');
        if (!item) return false;
        item.click();
        return true;
    });
    console.log('   Clicked:', clicked);
    await sleep(5000);
    await page.screenshot({ path: `${SHOTS}/step3-after-click.png` });

    // Check if new content loaded
    const state = await page.evaluate(async () => {
        const tabs = Object.keys(window.tabManager?.editors || {});
        let contentLen = 0;
        try {
            const editor = await window.tabManager.getCurrentEditor();
            if (editor) {
                const content = await editor.getDocContent('');
                contentLen = content?.reduce((s, c) => s + (c.html || '').length, 0) || 0;
            }
        } catch (e) {}
        return { tabCount: tabs.length, activeTab: window.tabManager?.currentTabId, contentLen };
    });
    console.log('   State after click:', JSON.stringify(state));

    console.log('4. Screenshots saved to', SHOTS);
    await browser.close();
})();
