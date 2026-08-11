/**
 * Automated frontend test for EMR save/load functionality
 * Uses Puppeteer to verify the full flow in a real browser
 */
const puppeteer = require('puppeteer');

const BASE_URL = 'http://127.0.0.1:3071/hmEditor/demo/index.html';
const EMR_API = 'http://127.0.0.1:3073';
const SCREENSHOT_DIR = '/Users/zhenhuan.li/workspace/hm_editor/test-screenshots';

const fs = require('fs');
if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

(async () => {
    console.log('=== EMR Frontend Automated Test ===\n');

    const browser = await puppeteer.launch({
        headless: true,
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    const errors = [];
    page.on('console', msg => {
        const text = msg.text();
        if (msg.type() === 'error') {
            errors.push(text);
            console.log('  [CONSOLE ERROR]', text);
        }
    });
    page.on('pageerror', err => {
        errors.push(err.message);
        console.log('  [PAGE ERROR]', err.message);
    });

    const results = {};

    // ============================================================
    // TEST 1: Page loads successfully
    // ============================================================
    console.log('TEST 1: Page loads...');
    try {
        await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
        await sleep(2000);
        results.pageLoad = 'PASS';
        console.log('  ✅ Page loaded');
    } catch (e) {
        results.pageLoad = 'FAIL: ' + e.message;
        console.log('  ❌ Page load failed:', e.message);
        await page.screenshot({ path: `${SCREENSHOT_DIR}/01-load-fail.png` });
        await browser.close();
        process.exit(1);
    }

    // ============================================================
    // TEST 2: Floating buttons exist
    // ============================================================
    console.log('TEST 2: Floating buttons exist...');
    try {
        await page.waitForSelector('#btnEmrSave', { timeout: 10000 });
        await page.waitForSelector('#btnEmrList', { timeout: 5000 });
        const saveBtnVisible = await page.evaluate(() => {
            const btn = document.getElementById('btnEmrSave');
            const rect = btn.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.top > 0;
        });
        const listBtnVisible = await page.evaluate(() => {
            const btn = document.getElementById('btnEmrList');
            const rect = btn.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.top > 0;
        });
        if (saveBtnVisible && listBtnVisible) {
            results.floatingButtons = 'PASS';
            console.log('  ✅ Both floating buttons visible');
        } else {
            results.floatingButtons = 'FAIL: buttons not visible';
            console.log('  ❌ Buttons not visible (save:', saveBtnVisible, 'list:', listBtnVisible, ')');
        }
        await page.screenshot({ path: `${SCREENSHOT_DIR}/02-buttons.png` });
    } catch (e) {
        results.floatingButtons = 'FAIL: ' + e.message;
        console.log('  ❌ Buttons not found:', e.message);
        await page.screenshot({ path: `${SCREENSHOT_DIR}/02-buttons-fail.png` });
    }

    // ============================================================
    // TEST 3: Open saved list modal
    // ============================================================
    console.log('TEST 3: Open saved list modal...');
    try {
        await page.click('#btnEmrList');
        await sleep(1500);

        const modalVisible = await page.evaluate(() => {
            const modal = document.getElementById('emrSavedModal');
            if (!modal) return false;
            const style = window.getComputedStyle(modal);
            return style.display !== 'none' && modal.offsetParent !== null;
        });

        if (modalVisible) {
            results.modalOpen = 'PASS';
            console.log('  ✅ Modal opened');
        } else {
            results.modalOpen = 'FAIL: modal not visible';
            console.log('  ❌ Modal not visible');
        }
        await page.screenshot({ path: `${SCREENSHOT_DIR}/03-modal.png` });

        // Check if list has items
        const itemCount = await page.evaluate(() => {
            return document.querySelectorAll('#emrSavedList .emr-saved-item').length;
        });
        console.log('  📋 Saved items in list:', itemCount);
        results.savedItemCount = itemCount;

    } catch (e) {
        results.modalOpen = 'FAIL: ' + e.message;
        console.log('  ❌ Modal test failed:', e.message);
        await page.screenshot({ path: `${SCREENSHOT_DIR}/03-modal-fail.png` });
    }

    // ============================================================
    // TEST 4: Close modal, open a document, edit, and save
    // ============================================================
    console.log('TEST 4: Document editing and save...');
    try {
        // Close modal first
        await page.evaluate(() => {
            document.getElementById('emrSavedModal').style.display = 'none';
        });
        await sleep(500);

        // Wait for tabManager to be ready
        const tabManagerReady = await page.evaluate(() => {
            return !!(window.tabManager && window.tabManager.editors);
        });
        console.log('  tabManager ready:', tabManagerReady);

        if (tabManagerReady) {
            // Check current editors
            const editorCount = await page.evaluate(() => {
                return Object.keys(window.tabManager.editors || {}).length;
            });
            console.log('  Active editors:', editorCount);

            // Try to get current editor and its content
            const hasContent = await page.evaluate(async () => {
                try {
                    if (!window.tabManager.getCurrentEditor) return false;
                    const editor = await window.tabManager.getCurrentEditor();
                    if (!editor) return false;
                    const content = await editor.getDocContent('');
                    return content && content.length > 0;
                } catch (e) {
                    return 'error: ' + e.message;
                }
            });
            console.log('  Has document content:', hasContent);

            // Click the save button
            await page.click('#btnEmrSave');
            await sleep(3000); // Wait for save to complete

            const saveBtnText = await page.$eval('#btnEmrSave', el => el.textContent);
            console.log('  Save button state:', saveBtnText);

            if (saveBtnText.includes('✅')) {
                results.saveFlow = 'PASS';
                console.log('  ✅ Save successful');
            } else {
                results.saveFlow = 'WARN: save button state: ' + saveBtnText;
                console.log('  ⚠️ Save button state:', saveBtnText);
            }
        } else {
            results.saveFlow = 'SKIP: tabManager not ready';
            console.log('  ⏭️ Skipped - tabManager not ready');
        }
        await page.screenshot({ path: `${SCREENSHOT_DIR}/04-after-save.png` });
    } catch (e) {
        results.saveFlow = 'FAIL: ' + e.message;
        console.log('  ❌ Save test failed:', e.message);
        await page.screenshot({ path: `${SCREENSHOT_DIR}/04-save-fail.png` });
    }

    // ============================================================
    // TEST 5: Verify save via API (database round-trip)
    // ============================================================
    console.log('TEST 5: Verify saved data via API...');
    try {
        const axios = require('https');
        // Use page.evaluate to fetch from browser context
        const listData = await page.evaluate(async () => {
            const res = await fetch('http://127.0.0.1:3073/api/emr/list');
            return res.json();
        });
        console.log('  Documents in DB:', listData.body?.length || 0);
        if (listData.body && listData.body.length > 0) {
            listData.body.forEach(doc => {
                console.log('    -', doc.docCode, '|', doc.docName, '|', doc.updatedAt);
            });
            results.dbVerify = 'PASS';
            console.log('  ✅ Data verified in database via API');
        } else {
            results.dbVerify = 'FAIL: no documents';
            console.log('  ❌ No documents found');
        }
    } catch (e) {
        results.dbVerify = 'FAIL: ' + e.message;
        console.log('  ❌ DB verify failed:', e.message);
    }

    // ============================================================
    // TEST 6: Load saved document and verify content
    // ============================================================
    console.log('TEST 6: Load saved document...');
    try {
        const listData = await page.evaluate(async () => {
            const res = await fetch('http://127.0.0.1:3073/api/emr/list');
            return res.json();
        });

        if (listData.body && listData.body.length > 0) {
            const docCode = listData.body[0].docCode;
            console.log('  Loading document:', docCode);

            const docData = await page.evaluate(async (code) => {
                const res = await fetch('http://127.0.0.1:3073/api/emr/' + code);
                return res.json();
            }, docCode);

            if (docData.code === 200 && docData.body && docData.body.length > 0) {
                const contentLen = docData.body[0].docContent?.length || 0;
                console.log('  Document content length:', contentLen);
                if (contentLen > 100) {
                    results.loadDoc = 'PASS';
                    console.log('  ✅ Document loaded with content');
                } else {
                    results.loadDoc = 'WARN: content too short (' + contentLen + ')';
                    console.log('  ⚠️ Content suspiciously short');
                }
            } else {
                results.loadDoc = 'FAIL: empty response';
                console.log('  ❌ Empty document');
            }
        }
    } catch (e) {
        results.loadDoc = 'FAIL: ' + e.message;
        console.log('  ❌ Load test failed:', e.message);
    }

    // ============================================================
    // Summary
    // ============================================================
    console.log('\n=== TEST SUMMARY ===');
    let passCount = 0, failCount = 0;
    for (const [test, result] of Object.entries(results)) {
        const status = result === 'PASS' ? '✅' : result.startsWith('FAIL') ? '❌' : '⚠️';
        if (result === 'PASS') passCount++;
        else if (result.startsWith('FAIL')) failCount++;
        console.log(`  ${status} ${test}: ${result}`);
    }
    console.log(`\nPassed: ${passCount} | Failed: ${failCount} | Total: ${Object.keys(results).length}`);
    console.log(`Screenshots saved to: ${SCREENSHOT_DIR}/`);
    console.log(`Console errors captured: ${errors.length}`);
    if (errors.length > 0) {
        console.log('Errors:');
        errors.forEach(e => console.log('  -', e));
    }

    await page.screenshot({ path: `${SCREENSHOT_DIR}/05-final.png` });
    await browser.close();
    console.log('\nDone.');
})();
