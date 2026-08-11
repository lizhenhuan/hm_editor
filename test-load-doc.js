/**
 * Focused test: click saved document and verify editor loads content
 */
const puppeteer = require('puppeteer');

const BASE_URL = 'http://127.0.0.1:3071/hmEditor/demo/index.html';

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
    console.log('=== Click Saved Document Test ===\n');

    const browser = await puppeteer.launch({
        headless: true,
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Capture ALL console messages
    page.on('console', msg => {
        console.log(`  [CONSOLE ${msg.type()}]`, msg.text());
    });
    page.on('pageerror', err => {
        console.log('  [PAGE ERROR]', err.message);
    });

    // Step 1: Load page
    console.log('Step 1: Loading page...');
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(3000);

    // Step 2: Check buttons exist
    console.log('\nStep 2: Check floating buttons...');
    const btnInfo = await page.evaluate(() => {
        const save = document.getElementById('btnEmrSave');
        const list = document.getElementById('btnEmrList');
        return {
            saveExists: !!save,
            listExists: !!list,
            saveDisplay: save ? save.style.display : 'N/A',
            listDisplay: list ? list.style.display : 'N/A',
            saveParent: save ? save.parentElement.style.cssText : 'N/A',
        };
    });
    console.log('  Buttons:', JSON.stringify(btnInfo, null, 2));

    // Step 3: Click list button and check modal
    console.log('\nStep 3: Click list button...');
    await page.click('#btnEmrList');
    await sleep(2000);

    const modalInfo = await page.evaluate(() => {
        const modal = document.getElementById('emrSavedModal');
        if (!modal) return { exists: false };
        return {
            exists: true,
            display: modal.style.display,
            computedDisplay: window.getComputedStyle(modal).display,
            offsetParent: !!modal.offsetParent,
            childCount: modal.querySelectorAll('.emr-saved-item').length,
            innerHTML_length: modal.innerHTML.length
        };
    });
    console.log('  Modal:', JSON.stringify(modalInfo, null, 2));

    // Step 4: If modal is visible, click first saved document
    if (modalInfo.exists && modalInfo.display !== 'none') {
        console.log('\nStep 4: Click first saved document...');

        // Get current tab count
        const tabsBefore = await page.evaluate(() => {
            return Object.keys(window.tabManager?.editors || {}).length;
        });
        console.log('  Tabs before:', tabsBefore);

        // Click the first saved item
        const clickResult = await page.evaluate(() => {
            const item = document.querySelector('#emrSavedList .emr-saved-item');
            if (!item) return { found: false };
            const docName = item.querySelector('span')?.textContent || 'unknown';
            item.click();
            return { found: true, docName };
        });
        console.log('  Click result:', JSON.stringify(clickResult));

        await sleep(5000); // Wait for editor to load

        const tabsAfter = await page.evaluate(() => {
            return Object.keys(window.tabManager?.editors || {}).length;
        });
        console.log('  Tabs after:', tabsAfter);

        // Check if editor has content
        const editorContent = await page.evaluate(async () => {
            try {
                const editor = await window.tabManager.getCurrentEditor();
                if (!editor) return { error: 'no editor' };
                const content = await editor.getDocContent('');
                return {
                    contentLength: content ? content.reduce((s, c) => s + (c.html || '').length, 0) : 0,
                    docCodes: content ? content.map(c => c.code) : []
                };
            } catch (e) {
                return { error: e.message };
            }
        });
        console.log('  Editor content:', JSON.stringify(editorContent, null, 2));

        await page.screenshot({ path: '/Users/zhenhuan.li/workspace/hm_editor/test-screenshots/click-doc-result.png' });
    } else {
        console.log('\nStep 4: SKIPPED — modal not visible');

        // Debug: try to show modal manually
        console.log('\nStep 4b: Manual modal show test...');
        await page.evaluate(() => {
            const m = document.getElementById('emrSavedModal');
            if (m) m.style.display = 'flex';
        });
        await sleep(500);
        const manualCheck = await page.evaluate(() => {
            const m = document.getElementById('emrSavedModal');
            return { display: m?.style.display, computed: m ? getComputedStyle(m).display : 'N/A' };
        });
        console.log('  Manual set result:', JSON.stringify(manualCheck));
    }

    await page.screenshot({ path: '/Users/zhenhuan.li/workspace/hm_editor/test-screenshots/final-state.png' });
    await browser.close();
    console.log('\nDone.');
})();
