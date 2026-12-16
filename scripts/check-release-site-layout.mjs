#!/usr/bin/env node
/**
 * release-site 运行时布局回归检查（Electron 渲染，真实布局引擎）
 *
 * 用法（需本机已安装 electron，例如仓库依赖 pnpm install 后）：
 *   pnpm exec electron scripts/check-release-site-layout.mjs
 *   或指定可执行文件：
 *   ./node_modules/.bin/electron scripts/check-release-site-layout.mjs
 *
 * 检查项：
 *  - 390px 视口无横向溢出；桌面 1280px 视口导航正常
 *  - 移动端汉堡菜单可开合、链接可点、菜单外部点击与 Esc 可关闭
 *  - 点击「立即下载」后主下载按钮完整可见（不被 sticky 导航遮挡），地址栏 hash 同步
 *  - 锚点连续点击后 history.back() 回到上一章节
 *  - release.html / index.html 的 SHA-256 复制按钮可用（写入剪贴板并有成功反馈）
 *  - 首页 Windows 不可用提示、macOS 已上线状态与哈希行在 390px 下可见且不溢出
 */
import { app, BrowserWindow } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const siteDir = path.resolve(__dirname, '..', 'release-site');

const results = [];
const record = (ok, name, detail = '') => {
    results.push({ ok, name, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitForScrollSettle = async (win) => {
    await win.webContents.executeJavaScript(`
        new Promise((resolve) => {
            let last = window.pageYOffset;
            let stable = 0;
            const tick = () => {
                const now = window.pageYOffset;
                stable = Math.abs(now - last) < 0.5 ? stable + 1 : 0;
                last = now;
                if (stable >= 6) return resolve(true);
                requestAnimationFrame(tick);
            };
            tick();
        })
    `);
};

const run = async () => {
    const win = new BrowserWindow({
        width: 390,
        height: 844,
        show: false,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            offscreen: false
        }
    });

    const load = async (page) => {
        await win.loadFile(path.join(siteDir, page));
        await sleep(250);
    };

    // ---------- 移动端 390px ----------
    await load('index.html');

    const overflow = await win.webContents.executeJavaScript(`(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
    }))()`);
    record(
        overflow.scrollWidth <= overflow.innerWidth + 1,
        '390px 无横向溢出',
        `scrollWidth=${overflow.scrollWidth} innerWidth=${overflow.innerWidth}`
    );

    const menuState = await win.webContents.executeJavaScript(`(() => {
        const toggle = document.getElementById('nav-toggle');
        const menu = document.getElementById('nav-menu');
        const cs = toggle ? getComputedStyle(toggle) : null;
        return {
            hasToggle: !!toggle,
            toggleVisible: !!toggle && cs.display !== 'none' && toggle.getBoundingClientRect().width > 0,
            menuDisplay: menu ? getComputedStyle(menu).display : 'missing',
            expanded: toggle ? toggle.getAttribute('aria-expanded') : null
        };
    })()`);
    record(menuState.hasToggle && menuState.toggleVisible, '≤768px 存在可见汉堡按钮', JSON.stringify(menuState));
    record(menuState.menuDisplay === 'none', '移动端菜单默认收起', `display=${menuState.menuDisplay}`);

    // 打开菜单
    const opened = await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('nav-toggle').click();
        await new Promise(r => setTimeout(r, 120));
        const menu = document.getElementById('nav-menu');
        const toggle = document.getElementById('nav-toggle');
        const rect = menu.getBoundingClientRect();
        const links = [...menu.querySelectorAll('a')];
        const first = links[0].getBoundingClientRect();
        return {
            display: getComputedStyle(menu).display,
            height: rect.height,
            expanded: toggle.getAttribute('aria-expanded'),
            linkCount: links.length,
            menuWidth: Math.round(rect.width),
            viewportWidth: window.innerWidth,
            firstLinkClickable: first.width > 0 && first.height >= 30,
            linksInViewport: links.every(a => {
                const r = a.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1;
            })
        };
    })()`);
    record(
        opened.display === 'flex' && opened.height > 100 && opened.expanded === 'true',
        '点击汉堡按钮可展开菜单',
        JSON.stringify(opened)
    );
    record(opened.linkCount > 0 && opened.firstLinkClickable, '展开后菜单链接可点（尺寸有效）', `links=${opened.linkCount}`);
    record(
        opened.menuWidth >= opened.viewportWidth * 0.9,
        '展开后菜单横向铺满视口（不与页面内容错位）',
        `${opened.menuWidth}/${opened.viewportWidth}`
    );

    // 点击菜单内链接后收起
    const closedByLink = await win.webContents.executeJavaScript(`(async () => {
        const menu = document.getElementById('nav-menu');
        menu.querySelector('a').click();
        await new Promise(r => setTimeout(r, 150));
        return {
            display: getComputedStyle(menu).display,
            expanded: document.getElementById('nav-toggle').getAttribute('aria-expanded'),
            hash: location.hash
        };
    })()`);
    record(
        closedByLink.display === 'none' && closedByLink.expanded === 'false',
        '点击菜单链接后菜单收起',
        JSON.stringify(closedByLink)
    );

    // 点击「立即下载」→ 主下载按钮完整可见 + hash 更新
    await win.webContents.executeJavaScript(`window.scrollTo(0, 0)`);
    await sleep(150);
    const downloadScroll = await win.webContents.executeJavaScript(`(async () => {
        const navBtn = [...document.querySelectorAll('.nav-actions a')][0];
        navBtn.click();
        await new Promise(r => setTimeout(r, 900));
        const btn = document.getElementById('main-download-btn');
        const header = document.querySelector('.site-header');
        const r = btn.getBoundingClientRect();
        const h = header.getBoundingClientRect();
        return {
            btnTop: Math.round(r.top),
            btnBottom: Math.round(r.bottom),
            headerBottom: Math.round(h.bottom),
            viewport: window.innerHeight,
            hash: location.hash,
            fullyVisible: r.top >= h.bottom - 1 && r.bottom <= window.innerHeight + 1
        };
    })()`);
    record(downloadScroll.fullyVisible, '点击「立即下载」后主按钮完整可见', JSON.stringify(downloadScroll));
    record(downloadScroll.hash === '#download', '点击「立即下载」后 hash 更新为 #download', `hash=${downloadScroll.hash}`);

    // 锚点历史：先 #features，再 #download，后退应回到 #features
    const historyCheck = await win.webContents.executeJavaScript(`(async () => {
        const featureLink = document.querySelector('.nav-menu a[href="#features"]');
        featureLink.click();
        await new Promise(r => setTimeout(r, 900));
        const first = location.hash;
        [...document.querySelectorAll('.nav-actions a')][0].click();
        await new Promise(r => setTimeout(r, 900));
        const second = location.hash;
        history.back();
        await new Promise(r => setTimeout(r, 900));
        return { first, second, afterBack: location.hash, scrollY: Math.round(window.scrollY) };
    })()`);
    record(
        historyCheck.first === '#features' && historyCheck.second === '#download' && historyCheck.afterBack === '#features',
        '后退可回到上一章节',
        JSON.stringify(historyCheck)
    );

    // Esc 关闭菜单
    const escClose = await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('nav-toggle').click();
        await new Promise(r => setTimeout(r, 120));
        const opened = document.getElementById('nav-menu').classList.contains('is-open');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
        return { opened, afterEsc: document.getElementById('nav-menu').classList.contains('is-open') };
    })()`);
    record(escClose.opened && !escClose.afterEsc, 'Esc 可关闭移动菜单', JSON.stringify(escClose));

    // 深链直达：直接带 hash 加载应滚动到对应章节
    await win.loadFile(path.join(siteDir, 'index.html'), { hash: 'faq' });
    await sleep(300);
    await waitForScrollSettle(win);
    const deepLink = await win.webContents.executeJavaScript(`(() => {
        const target = document.getElementById('faq');
        const r = target.getBoundingClientRect();
        const header = document.querySelector('.site-header').getBoundingClientRect();
        return { scrollY: Math.round(window.scrollY), top: Math.round(r.top), headerBottom: Math.round(header.bottom) };
    })()`);
    record(
        deepLink.scrollY > 200 &&
            deepLink.top >= deepLink.headerBottom - 2 &&
            deepLink.top <= deepLink.headerBottom + 60,
        '带 hash 深链直达且不被导航遮挡',
        JSON.stringify(deepLink)
    );

    // ---------- 桌面端 1280px ----------
    win.setSize(1280, 900);
    await load('index.html');
    await sleep(200);
    const desktop = await win.webContents.executeJavaScript(`(() => {
        const toggle = getComputedStyle(document.getElementById('nav-toggle')).display;
        const menu = getComputedStyle(document.getElementById('nav-menu')).display;
        return {
            toggle,
            menu,
            overflow: document.documentElement.scrollWidth <= window.innerWidth + 1
        };
    })()`);
    record(desktop.toggle === 'none' && desktop.menu === 'flex', '桌面端导航保持横向且隐藏汉堡按钮', JSON.stringify(desktop));
    record(desktop.overflow, '桌面端无横向溢出');

    // ---------- release.html 复制按钮 ----------
    win.setSize(390, 844);
    await load('release.html');
    await sleep(200);

    const copyBtn = await win.webContents.executeJavaScript(`(() => {
        const btn = document.querySelector('.hash-copy:not([disabled])');
        const r = btn.getBoundingClientRect();
        return { exists: !!btn, width: Math.round(r.width), height: Math.round(r.height) };
    })()`);
    record(copyBtn.exists && copyBtn.width > 20 && copyBtn.height >= 24, 'release 页存在可见的复制按钮', JSON.stringify(copyBtn));

    // 剪贴板写入要求文档处于焦点：隐藏窗口会抛 NotAllowedError，
    // 因此本节先把窗口显示并聚焦，结束后再隐藏。
    win.show();
    win.focus();
    await sleep(300);

    // 真实用户点击会产生 user gesture；合成 click 不属于手势上下文，
    // 因此这里用 userGesture=true 复现真实点击
    const copyResult = await win.webContents.executeJavaScript(`(async () => {
        const row = [...document.querySelectorAll('.hash-row')].find(r => r.textContent.includes('mac-arm64'));
        const btn = row.querySelector('.hash-copy');
        btn.click();
        await new Promise(r => setTimeout(r, 500));
        const out = {
            text: btn.textContent.trim(),
            success: btn.classList.contains('is-success'),
            hasFocus: document.hasFocus()
        };
        try {
            out.readBack = await navigator.clipboard.readText();
        } catch (e) {
            out.readBack = null; // 读取权限被拒时不做内容断言
        }
        return out;
    })()`, true);
    const expectedHash = '5970caff1d057370e3ec91c8c68c61d2f2295af55a7f6dfae2237c7b7562ad7a';
    record(copyResult.success, 'release 页 macOS 行复制按钮给出成功反馈', copyResult.text);
    if (copyResult.readBack === null) {
        console.log(`SKIP  复制内容比对 — 渲染进程无剪贴板读取权限（已确认写入成功反馈）`);
    } else {
        record(copyResult.readBack === expectedHash, 'release 页复制内容为 macOS 包完整 SHA-256',
            copyResult.readBack ? copyResult.readBack.slice(0, 16) + '…' : '(空)');
    }
    win.hide();

    // ---------- 首页 macOS 哈希复制（与 release 页同一交互） ----------
    win.setSize(390, 844);
    await load('index.html');

    const indexStatus = await win.webContents.executeJavaScript(`(() => {
        const winStatus = document.getElementById('win-download-status');
        const subStatus = document.getElementById('win-sublink-status');
        const macStatus = document.getElementById('mac-download-status');
        const tags = [...document.querySelectorAll('.unavailable-tag')];
        const row = document.querySelector('.download-hash-row .hash-copy[data-copy-hash^="5970caff"]')?.closest('.download-hash-row');
        const val = row && row.querySelector('.hash-val');
        const btn = row && row.querySelector('.hash-copy');
        const r = btn && btn.getBoundingClientRect();
        return {
            winStatusText: winStatus ? winStatus.textContent.trim().slice(0, 12) : null,
            winStatusVisible: !!winStatus && winStatus.getBoundingClientRect().height > 0,
            subStatusVisible: !!subStatus && subStatus.getBoundingClientRect().height > 0,
            macStatusOk: !!macStatus && macStatus.classList.contains('download-status--ok'),
            tagCount: tags.filter(t => t.getBoundingClientRect().width > 0).length,
            hash: val ? val.textContent.trim() : null,
            btn: r ? { width: Math.round(r.width), height: Math.round(r.height) } : null,
            overflow: document.documentElement.scrollWidth <= window.innerWidth + 1
        };
    })()`);
    record(indexStatus.winStatusVisible && /已上线/.test(indexStatus.winStatusText || ''), '首页 Windows 下载区显示已上线提示', indexStatus.winStatusText || '(缺失)');
    record(indexStatus.subStatusVisible, '首页子链接区显示已上线说明');
    record(indexStatus.macStatusOk, '首页 macOS 状态为已上线样式（--ok）');
    record(indexStatus.tagCount === 0, '首页便携版 / 源码包无暂不可用标记', `tags=${indexStatus.tagCount}`);
    record(indexStatus.hash === '5970caff1d057370e3ec91c8c68c61d2f2295af55a7f6dfae2237c7b7562ad7a' &&
        indexStatus.btn && indexStatus.btn.width > 20 && indexStatus.btn.height >= 22,
        '首页公布 macOS 完整 SHA-256 且有可点复制按钮', JSON.stringify(indexStatus.btn));
    record(indexStatus.overflow, '390px 首页在新增状态块后仍无横向溢出');

    win.show();
    win.focus();
    await sleep(300);
    const indexCopy = await win.webContents.executeJavaScript(`(async () => {
        const btn = document.querySelector('.download-hash-row .hash-copy');
        btn.click();
        await new Promise(r => setTimeout(r, 500));
        const out = { text: btn.textContent.trim(), success: btn.classList.contains('is-success'), readBack: null };
        try { out.readBack = await navigator.clipboard.readText(); } catch (e) {}
        return out;
    })()`, true);
    record(indexCopy.success, '首页复制按钮给出成功反馈', indexCopy.text);
    if (indexCopy.readBack === null) {
        console.log('SKIP  首页复制内容比对 — 渲染进程无剪贴板读取权限（已确认写入成功反馈）');
    } else {
        record(indexCopy.readBack === '5970caff1d057370e3ec91c8c68c61d2f2295af55a7f6dfae2237c7b7562ad7a',
            '首页复制内容为完整 macOS SHA-256', indexCopy.readBack ? indexCopy.readBack.slice(0, 16) + '…' : '(空)');
    }
    win.hide();

    // 移动端 release/privacy 无横向溢出
    for (const page of ['release.html', 'privacy.html']) {
        await load(page);
        const o = await win.webContents.executeJavaScript(
            `({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`
        );
        record(o.sw <= o.iw + 1, `${page} 在 390px 无横向溢出`, `scrollWidth=${o.sw}`);
    }

    win.destroy();

    const failed = results.filter((r) => !r.ok);
    console.log(`\n[layout] ${results.length - failed.length}/${results.length} 通过`);
    if (failed.length) {
        console.log('[layout] 失败项：');
        failed.forEach((f) => console.log(`  - ${f.name} (${f.detail})`));
    }
    app.exit(failed.length ? 1 : 0);
};

app.whenReady().then(run).catch((err) => {
    console.error('[layout] 运行异常:', err);
    app.exit(2);
});
