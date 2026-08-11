/**
 * Test: built-in toolbar save button → backend save + remove list button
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

    const emrLogs = [];
    page.on('console', msg => {
        const text = msg.text();
        if (text.includes('[EMR]')) {
            emrLogs.push(text);
            console.log('  [EMR]', text);
        }
        if (msg.type() === 'error') console.log('  [ERROR]', text);
    });

    console.log('1. Loading page...');
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(6000);

    // Check that list button is gone
    const listBtnExists = await page.evaluate(() => !!document.getElementById('btnEmrList'));
    const saveBtnExists = await page.evaluate(() => !!document.getElementById('btnEmrSave'));
    console.log('2. Button check — list button exists:', listBtnExists, '(should be false)');
    console.log('   Save button exists:', saveBtnExists, '(should be true)');

    // Test toolbar save button
    console.log('3. Testing toolbar save button...');
    const toolbarSaveResult = await page.evaluate(async () => {
        try {
            // Get current editor and trigger save via onToolbarCommandComplete
            const editor = await window.tabManager.getCurrentEditor();
            if (!editor) return { error: 'no editor' };

            // Simulate toolbar save command
            if (editor.onToolbarCommandComplete) {
                editor.onToolbarCommandComplete('save', '保存', { name: '保存病历', from: '工具栏保存' });
                return { triggered: true };
            }
            return { error: 'onToolbarCommandComplete not set' };
        } catch (e) { return { error: e.message }; }
    });
    console.log('   Toolbar save trigger:', JSON.stringify(toolbarSaveResult));

    await sleep(3000); // Wait for save to complete

    // Check if save button shows ✅
    const saveBtnText = await page.$eval('#btnEmrSave', el => el.textContent);
    console.log('4. Save button state:', saveBtnText);

    // Check EMR logs for save confirmation
    const saveLogged = emrLogs.some(l => l.includes('保存成功'));
    const toolbarCmdLogged = emrLogs.some(l => l.includes('Toolbar command: save'));

    console.log('\n=== RESULT ===');
    console.log('List button removed:', !listBtnExists ? '✅' : '❌');
    console.log('Toolbar save hooked:', toolbarCmdLogged ? '✅' : '❌');
    console.log('Backend save success:', saveLogged ? '✅' : '❌');

    await page.screenshot({ path: `${SCREENSHOT_DIR}/toolbar-save-test.png` });
    await browser.close();
    console.log('Done.');
})();
