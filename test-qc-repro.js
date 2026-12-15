/**
 * 质控按钮 UI 链路复现：用户报"点击质控无反应"。
 * 流程：打开 demo 页（无 ?ai=1，与用户一致）→ 设 AI 令牌 → 打开 AI 演示病历
 *      → AI 认证 → 点质控提醒 → 确认 → 监听 /cdss/api/outer/wagon/emr/problems 是否发出。
 */
const puppeteer = require('puppeteer');

const BASE_URL = 'http://127.0.0.1:3071/hmEditor/demo/index.html';
const SHOT_DIR = '/Users/zhenhuan.li/workspace/hm_editor/test-screenshots';
const fs = require('fs');
if (!fs.existsSync(SHOT_DIR)) fs.mkdirSync(SHOT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    const browser = await puppeteer.launch({
        headless: true,
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    const netLog = [];
    page.on('request', (r) => {
        if (r.url().includes('/cdss/') || r.url().includes('problems')) {
            netLog.push({ t: Date.now(), method: r.method(), url: r.url() });
        }
    });
    page.on('requestfailed', (r) => {
        if (r.url().includes('/cdss/') || r.url().includes('problems')) {
            netLog.push({ t: Date.now(), method: r.method(), url: r.url(), failed: r.failure() && r.failure().errorText });
        }
    });
    const consoleErrors = [];
    page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
    });
    page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + String(e).slice(0, 200)));

    // 1. 预设 AI 令牌（localStorage 与 3071 同源）
    await page.goto('http://127.0.0.1:3071/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.setItem('HMAccessToken', 'local-mock-token'));

    // 2. 打开 demo 页（不带 ?ai=1，与用户操作一致）
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await sleep(1500);

    const state0 = await page.evaluate(() => ({
        aiServer: window.aiServer,
        isInitHMAuth: window.isInitHMAuth,
        qcDisabled: !!document.querySelector('#btnHmAiQc')?.disabled,
        autherEntity: !!(window.HMEditorLoader && window.HMEditorLoader.autherEntity),
        autherAiServer: (window.HMEditorLoader && window.HMEditorLoader.autherEntity || {}).aiServer,
    }));
    console.log('初始状态:', JSON.stringify(state0));

    // 3. 打开 AI 演示树第一份病历
    const opened = await page.evaluate(() => {
        const node = document.querySelector('#aiDocumentTree .tree-node-content');
        if (node) { node.click(); return node.textContent.trim().slice(0, 30); }
        return null;
    });
    console.log('点击树节点:', opened);
    await sleep(2500);
    await page.screenshot({ path: SHOT_DIR + '/qc-repro-1-doc-open.png' });

    const state1 = await page.evaluate(() => ({
        tabId: window.tabManager && window.tabManager.currentTabId,
        qcDisabled: !!document.querySelector('#btnHmAiQc')?.disabled,
        isInitHMAuth: window.isInitHMAuth,
    }));
    console.log('打开文书后:', JSON.stringify(state1));

    // 4. AI 认证（若未自动认证）
    if (!state1.isInitHMAuth) {
        await page.click('#btnHmAiAuth');
        await sleep(800);
        await page.screenshot({ path: SHOT_DIR + '/qc-repro-2-auth-dialog.png' });
        await page.click('#btnConfirmHmAiAuth');
        await sleep(2500);
        const st = await page.evaluate(() => ({
            isInitHMAuth: window.isInitHMAuth,
            autherAiServer: (window.HMEditorLoader && window.HMEditorLoader.autherEntity || {}).aiServer,
        }));
        console.log('认证后:', JSON.stringify(st));
    }

    // 5. 点质控提醒
    await page.click('#btnHmAiQc');
    await sleep(1000);
    await page.screenshot({ path: SHOT_DIR + '/qc-repro-3-qc-dialog.png' });
    const dlgVisible = await page.evaluate(() => $('.hmAiQcDialog').is(':visible'));
    console.log('质控参数弹窗可见:', dlgVisible);

    // 6. 确认执行
    await page.click('#btnConfirmHmAi');
    await sleep(5000); // 给 POST 发出留时间（质控本身耗时数分钟，不在本脚本等待）
    await page.screenshot({ path: SHOT_DIR + '/qc-repro-4-after-confirm.png' });

    console.log('网络请求(/cdss|problems):', JSON.stringify(netLog, null, 1));
    console.log('控制台错误:', JSON.stringify(consoleErrors.slice(0, 10), null, 1));
    await browser.close();
})().catch((e) => { console.error('TEST FAILED:', e); process.exit(1); });
