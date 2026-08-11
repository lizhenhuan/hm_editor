/**
 * Test: open saved list → click document → verify editor has content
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

    // Capture ALL console messages
    page.on('console', msg => console.log('  [BROWSER]', msg.type(), msg.text()));
    page.on('pageerror', err => console.log('  [PAGE ERROR]', err.message));

    console.log('1. Loading page...');
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(3000);

    console.log('2. Opening saved list modal...');
    await page.click('#btnEmrList');
    await sleep(2000);
    await page.screenshot({ path: `${SCREENSHOT_DIR}/debug-01-modal.png` });

    // Check list items
    const items = await page.evaluate(() => {
        const list = document.querySelectorAll('#emrSavedList .emr-saved-item');
        const results = [];
        list.forEach(el => {
            results.push(el.innerText);
        });
        // Also check innerHTML of the list container
        const container = document.getElementById('emrSavedList');
        return { count: list.length, texts: results, html: container.innerHTML.substring(0, 500) };
    });
    console.log('3. Saved list items:', JSON.stringify(items, null, 2));

    if (items.count > 0) {
        console.log('4. Clicking first document in list...');
        await page.evaluate(() => {
            const firstItem = document.querySelector('#emrSavedList .emr-saved-item');
            if (firstItem) firstItem.click();
        });
        await sleep(5000); // Wait for editor to load

        await page.screenshot({ path: `${SCREENSHOT_DIR}/debug-02-after-click.png` });

        // Check if editor loaded content
        const editorState = await page.evaluate(async () => {
            try {
                const editor = await window.tabManager.getCurrentEditor();
                if (!editor) return { error: 'no current editor' };

                const content = await editor.getDocContent('');
                return {
                    hasEditor: true,
                    contentLength: content ? content.length : 0,
                    firstItem: content && content[0] ? {
                        code: content[0].code,
                        htmlLength: content[0].html ? content[0].html.length : 0,
                        textLength: content[0].text ? content[0].text.length : 0
                    } : null
                };
            } catch (e) {
                return { error: e.message };
            }
        });
        console.log('5. Editor state after click:', JSON.stringify(editorState, null, 2));

        // Also check the editor iframe content directly
        const iframeContent = await page.evaluate(() => {
            const iframes = document.querySelectorAll('iframe');
            const results = [];
            iframes.forEach((iframe, i) => {
                try {
                    const body = iframe.contentDocument.body;
                    results.push({
                        index: i,
                        bodyLength: body.innerHTML.length,
                        preview: body.innerHTML.substring(0, 200)
                    });
                } catch (e) {
                    results.push({ index: i, error: e.message });
                }
            });
            return results;
        });
        console.log('6. Iframe content:', JSON.stringify(iframeContent, null, 2));
    } else {
        console.log('4. No items in saved list — list is empty!');

        // Check API directly
        const apiResult = await page.evaluate(async () => {
            const res = await fetch('http://127.0.0.1:3073/api/emr/list');
            return res.json();
        });
        console.log('API list result:', JSON.stringify(apiResult, null, 2));
    }

    await browser.close();
    console.log('\nDone.');
})();
