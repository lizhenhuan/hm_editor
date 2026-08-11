/**
 * Test: verify auto-load hook fires on DocumentTreeManager
 */
const puppeteer = require('puppeteer');
const BASE_URL = 'http://127.0.0.1:3071/hmEditor/demo/index.html';
const SCREENSHOT_DIR = '/Users/zhenhuan.li/workspace/hm_editor/test-screenshots';

const fs = require('fs');
if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    const browser = await puppeteer.launch({
        headless: true,
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: ['--no-sandbox']
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Capture ALL console messages with [EMR]
    const emrLogs = [];
    page.on('console', msg => {
        const text = msg.text();
        if (text.includes('[EMR]')) {
            emrLogs.push(text);
            console.log('  [EMR]', text);
        }
        if (msg.type() === 'error') {
            console.log('  [ERROR]', text);
        }
    });
    page.on('pageerror', err => console.log('  [PAGE ERROR]', err.message));

    console.log('1. Loading page...');
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(8000); // Wait longer for auto-open + hook + backend check

    // Check editor state
    const state1 = await page.evaluate(async () => {
        try {
            const editor = await window.tabManager.getCurrentEditor();
            if (!editor) return { error: 'no editor' };
            const content = await editor.getDocContent('');
            return {
                contentLength: content.length,
                htmlLength: content[0]?.html?.length || 0,
                textLength: content[0]?.text?.length || 0,
                code: content[0]?.code,
                textPreview: content[0]?.text?.substring(0, 100)
            };
        } catch (e) { return { error: e.message }; }
    });
    console.log('2. Editor state after auto-open:', JSON.stringify(state1, null, 2));

    // Check EMR logs
    console.log('3. EMR console logs captured:');
    emrLogs.forEach(l => console.log('   -', l));

    const hookInstalled = emrLogs.some(l => l.includes('hooks installed'));
    const autoLoaded = emrLogs.some(l => l.includes('Auto-loaded saved version'));

    console.log('\n=== RESULT ===');
    console.log('Hook installed:', hookInstalled ? '✅' : '❌');
    console.log('Auto-loaded saved version:', autoLoaded ? '✅' : '❌');

    // If hook not installed, check what objects exist
    if (!hookInstalled) {
        const debug = await page.evaluate(() => {
            return {
                tabManagerExists: !!window.tabManager,
                tabManagerHasOnDocumentLoaded: typeof window.tabManager?.onDocumentLoaded,
                documentTreeExists: !!window.documentTree,
                documentTreeHasOnDocumentLoaded: typeof window.documentTree?.onDocumentLoaded,
                aiDocumentTreeExists: !!window.aiDocumentTree,
                aiDocumentTreeHasOnDocumentLoaded: typeof window.aiDocumentTree?.onDocumentLoaded,
            };
        });
        console.log('Debug info:', JSON.stringify(debug, null, 2));
    }

    await page.screenshot({ path: `${SCREENSHOT_DIR}/autoload-debug.png` });
    await browser.close();
    console.log('Done.');
})();
