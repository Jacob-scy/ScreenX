#!/usr/bin/env node
/**
 * release-site + deploy-site 静态回归检查（零依赖，Node 18+ 即可运行）
 *
 * 用法：
 *   node scripts/check-release-site.mjs
 *   node scripts/check-release-site.mjs --verbose   # 打印每条通过的检查
 *
 * 覆盖：
 *  - 部署配置（compose / web.conf / download.conf）关键指令是否齐全
 *  - 页面内部链接、锚点、资源引用是否可解析到真实文件
 *  - 平台与托管口径（Windows + macOS，无 Cloudflare Pages/R2 宣称）
 *  - 锚点遮挡（scroll-margin）、移动导航（汉堡按钮 + 面板）实现是否存在
 *  - 校验和复制按钮、哈希与 SHA256SUMS.txt 是否一致
 *  - 下载可用性口径（Windows 与 macOS 均已上线并公布哈希）
 *  - sitemap / robots / README 链接可达性
 *
 * 说明：这是静态检查，只验证“结构与口径”；真实布局与交互由
 * scripts/check-release-site-layout.mjs（Electron 渲 染）覆盖。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SITE = path.join(ROOT, 'release-site');
const DEPLOY = path.join(ROOT, 'deploy-site');

const EXPECTED_LASTMOD = '2026-12-15';
// 已公布的 macOS 包校验值（与 build/ScreenX-1.0.0-mac-arm64.zip 实测一致）
const MAC_SHA256 = '5970caff1d057370e3ec91c8c68c61d2f2295af55a7f6dfae2237c7b7562ad7a';
const verbose = process.argv.includes('--verbose');

const results = [];
const check = (ok, name, detail = '') => {
    results.push({ ok, name, detail });
    if (!ok) console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
    else if (verbose) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
};
const warn = (msg) => console.log(`WARN  ${msg}`);

const read = (p) => readFileSync(p, 'utf8');
const readSite = (name) => read(path.join(SITE, name));
const readDeploy = (name) => read(path.join(DEPLOY, name));

// ---------------------------------------------------------------- 部署配置
const deployFiles = ['docker-compose.yml', 'web.conf', 'download.conf', 'README.md'];
for (const f of deployFiles) {
    check(existsSync(path.join(DEPLOY, f)), `deploy-site/${f} 存在`);
}

if (existsSync(path.join(DEPLOY, 'docker-compose.yml'))) {
    const compose = readDeploy('docker-compose.yml');
    check(/screenx-web:/.test(compose), 'compose 定义 screenx-web 服务');
    check(/screenx-download:/.test(compose), 'compose 定义 screenx-download 服务');
    check((compose.match(/image:\s*nginx:alpine/g) || []).length === 2, 'compose 两个服务均使用 nginx:alpine');
    check(
        /127\.0\.0\.1:\$\{SCREENX_WEB_PORT:-8090\}:80/.test(compose),
        'compose web 端口默认 8090 且可通过 SCREENX_WEB_PORT 覆盖'
    );
    check(
        /127\.0\.0\.1:\$\{SCREENX_DOWNLOAD_PORT:-8091\}:80/.test(compose),
        'compose download 端口默认 8091 且可通过 SCREENX_DOWNLOAD_PORT 覆盖'
    );
    check(/\.\.\/release-site:\/usr\/share\/nginx\/html:ro/.test(compose), 'compose 以只读方式挂载 release-site');
    check(/\.\/web\.conf:\/etc\/nginx\/conf\.d\/default\.conf:ro/.test(compose), 'compose 挂载 web.conf');
    check(/\.\/download\.conf:\/etc\/nginx\/conf\.d\/default\.conf:ro/.test(compose), 'compose 挂载 download.conf');
    check(/SCREENX_DOWNLOADS_DIR/.test(compose), 'compose 下载目录可通过 SCREENX_DOWNLOADS_DIR 配置');
    check(!/\/Users\/[^$\s]+/.test(compose), 'compose 未写死个人绝对路径');
    check((compose.match(/healthcheck:/g) || []).length === 2, 'compose 两个服务均配置 healthcheck');
}

if (existsSync(path.join(DEPLOY, 'web.conf'))) {
    const web = readDeploy('web.conf');
    check(/server_tokens\s+off;/.test(web), 'web.conf 关闭 server_tokens（隐藏 nginx 版本）');
    check(/error_page\s+404\s+\/404\.html;/.test(web), 'web.conf 自定义 404 页面');
    check(/location\s*=\s*\/404\.html/.test(web), 'web.conf 为 404.html 定义内部 location');
    check(/location\s*=\s*\/favicon\.ico/.test(web), 'web.conf 显式提供 /favicon.ico');
    check(/try_files\s+\/assets\/favicon\.ico/.test(web), 'web.conf /favicon.ico 指向 assets/favicon.ico');
    check(/location\s*=\s*\/release\s*\{\s*return\s+301\s+\/release\.html;/.test(web), 'web.conf /release 301 到 release.html');
    check(/location\s*=\s*\/privacy\s*\{\s*return\s+301\s+\/privacy\.html;/.test(web), 'web.conf /privacy 301 到 privacy.html');
    check(/\.html\$\s*\{\s*expires\s+-1;/.test(web), 'web.conf HTML 不缓存');
    check(/\.\(css\|js\|png/.test(web) && /expires\s+7d;/.test(web), 'web.conf 静态资源设置缓存有效期');
    check(/X-Content-Type-Options/.test(web), 'web.conf 设置 nosniff');
}

if (existsSync(path.join(DEPLOY, 'download.conf'))) {
    const dl = readDeploy('download.conf');
    check(/root\s+\/usr\/share\/nginx\/files;/.test(dl), 'download.conf 指定下载根目录');
    check(/autoindex\s+off;/.test(dl), 'download.conf 关闭目录列举');
    check(/try_files\s+\$uri\s+=404;/.test(dl), 'download.conf 仅直供已存在文件');
    check(/default_type\s+application\/json;/.test(dl) && /\.json\$/.test(dl), 'download.conf latest.json 使用 JSON Content-Type');
    check(/Access-Control-Allow-Origin\s+"\*"/.test(dl), 'download.conf 为 JSON 开放跨域（供官网读取）');
    check(/max-age=60/.test(dl), 'download.conf latest.json 使用短缓存');
    check(/\.zip\$[\s\S]*?application\/zip/.test(dl), 'download.conf zip 使用 application/zip');
    check(/\.exe\$[\s\S]*?application\/octet-stream/.test(dl), 'download.conf exe 使用 application/octet-stream');
    check(/immutable/.test(dl), 'download.conf 安装包使用长缓存（immutable）');
    check(/error_page\s+404\s+@not_found;/.test(dl), 'download.conf 自定义 404 处理');
}

// ---------------------------------------------------------------- 站点文件
const siteFiles = [
    'index.html',
    'release.html',
    'privacy.html',
    '404.html',
    'styles.css',
    'script.js',
    'sitemap.xml',
    'robots.txt',
    'SHA256SUMS.txt'
];
for (const f of siteFiles) {
    check(existsSync(path.join(SITE, f)), `release-site/${f} 存在`);
}

const pages = ['index.html', 'release.html', 'privacy.html', '404.html'];
const html = Object.fromEntries(pages.map((p) => [p, existsSync(path.join(SITE, p)) ? readSite(p) : '']));

// 内部链接与资源引用可解析
const resolveInternal = (ref) => {
    const clean = ref.split('#')[0].split('?')[0];
    if (!clean) return true; // 纯锚点
    if (/^(https?:)?\/\//.test(clean) || /^(mailto|tel):/.test(clean)) return true;
    const rel = clean.startsWith('/') ? clean.slice(1) : clean;
    const target = path.join(SITE, rel);
    if (existsSync(target)) return true;
    // /release、/privacy 这类无扩展名短链由 nginx 301 处理
    if (/^\/(release|privacy)\/?$/.test(clean) && existsSync(path.join(SITE, `${rel}.html`))) return true;
    return false;
};

for (const p of pages) {
    const refs = [...html[p].matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    const broken = [...new Set(refs.filter((r) => !resolveInternal(r)))];
    check(broken.length === 0, `${p} 内部链接/资源引用均可解析`, broken.join(', '));
}

// 站内锚点目标存在
for (const p of pages) {
    const anchors = [...html[p].matchAll(/href="([^"]*#[^"]+)"/g)]
        .map((m) => m[1])
        .filter((h) => !/^https?:/.test(h));
    const ids = new Set([...html[p].matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    const missing = [...new Set(anchors)]
        .filter((h) => h.startsWith('#'))
        .filter((h) => !ids.has(h.slice(1)));
    check(missing.length === 0, `${p} 站内锚点均有对应 id`, missing.join(', '));
}

// ---------------------------------------------------------------- 平台与口径
const indexHtml = html['index.html'];
const releaseHtml = html['release.html'];
const privacyHtml = html['privacy.html'];

check(/Windows[^<]*macOS|macOS[^<]*Windows/.test(indexHtml.match(/<title>([\s\S]*?)<\/title>/)?.[1] || ''), '首页标题同时体现 Windows 与 macOS');
check(/macOS/.test(indexHtml.match(/<meta name="description" content="([^"]*)"/)?.[1] || ''), '首页 description 提及 macOS');
check(/Cloudflare Pages|Cloudflare R2|全球 CDN|wrangler/i.test(indexHtml + releaseHtml + privacyHtml) === false,
    '页面不再宣称 Cloudflare Pages / R2 / 全球 CDN 托管');
check(/mac-arm64\.zip/.test(indexHtml), '首页提供 macOS (arm64) 下载入口');
check(/download\.jacobscy\.xyz\/screenx\/v1\.0\.0\/ScreenX-1\.0\.0-mac-arm64\.zip/.test(indexHtml), '首页 macOS 入口指向下载站 mac 包路径');
check(/已上线/.test(indexHtml) && /download-status--ok/.test(indexHtml), '首页 macOS 标注为已上线（download-status--ok）');
check(indexHtml.includes(MAC_SHA256), '首页公布 macOS 包 SHA-256');
check(/data-copy-hash="5970caff/.test(indexHtml), '首页 macOS 哈希带复制按钮');
check(/已上线（2026-12-16 重新打包）/.test(indexHtml) && /id="win-download-status"/.test(indexHtml),
    '首页 Windows 安装包下方标注已上线');
check(indexHtml.includes('ce5164a652237f200c93f8b17a226dcec5949254256e7755b8a643e118c7bd1a'), '首页公布 Windows 安装包 SHA-256');
check(!/unavailable-tag">暂不可用<\/span>/.test(indexHtml), '首页不再有暂不可用标记');
check(/id="win-sublink-status"/.test(indexHtml) && /便携版（约 230 MB）与源码包（约 42 MB）已上线/.test(indexHtml), '首页子链接区说明便携版与源码包已上线');
check(!/尚未上传|待上传后公布/.test(indexHtml + releaseHtml), '页面不再出现「尚未上传 / 待上传后公布」旧口径');
check(/Alt<\/kbd>\s*\+\s*<kbd class="key-badge">C/.test(indexHtml), '首页写明 Windows 默认热键 Alt+C');
check(/Control<\/kbd>\s*\+\s*<kbd class="key-badge">Shift/.test(indexHtml), '首页写明 macOS 默认热键 Control+Shift+C');
check(/Windows 10[\s\S]{0,40}Windows 11[\s\S]{0,80}macOS/.test(indexHtml), '系统要求段落同时列出 Windows 与 macOS');
check(/Apple Silicon|arm64/.test(privacyHtml), '隐私页说明 macOS 平台范围');
check(/生效日期/.test(privacyHtml) && EXPECTED_LASTMOD.replace(/-/g, '-') !== '' , '隐私页包含生效日期');
check(privacyHtml.includes(EXPECTED_LASTMOD), `隐私页生效/更新日期为 ${EXPECTED_LASTMOD}`);
check(/自建|本机 nginx/.test(privacyHtml), '隐私页如实说明自建 nginx 分发');

// ---------------------------------------------------------------- 布局与交互实现
const cssRaw = readSite('styles.css');
// 检查声明时先去掉注释，避免注释里提到的术语被误判
const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '');
const js = readSite('script.js');

check(/--header-height:\s*\d+px/.test(css), 'CSS 定义 --header-height 供锚点偏移使用');
check(/\[id\]\s*\{\s*scroll-margin-top:\s*calc\(var\(--header-height\)/.test(css), 'CSS 为锚点目标设置 scroll-margin-top');
check(!/scroll-padding-top/.test(css), '未与 scroll-padding-top 叠加（避免偏移翻倍）');
check(/\.nav-toggle\s*\{[\s\S]*?display:\s*none;/.test(css), '桌面端默认隐藏汉堡按钮');
check(/@media \(max-width: 768px\)[\s\S]*?\.nav-toggle\s*\{\s*display:\s*flex;/.test(css), '≤768px 显示汉堡按钮');
check(/\.nav-menu\.is-open\s*\{\s*display:\s*flex;/.test(css), '≤768px 菜单展开态有样式（非直接隐藏）');
check(/\.download-status\s*\{/.test(css) && /\.download-status--ok\s*\{/.test(css), '不可用 / 已上线两种下载状态均有样式');
check(/\.unavailable-tag\s*\{/.test(css) && /\.hash-tag\s*\{/.test(css), '子链接与校验区的不下载标记有样式');
check(/\.download-hash-row\s*\{/.test(css), '首页 macOS 哈希行有独立样式');

for (const p of ['index.html', 'release.html', 'privacy.html']) {
    check(/id="nav-toggle"/.test(html[p]) && /aria-expanded="false"/.test(html[p]), `${p} 含汉堡按钮且带 aria-expanded`);
    check(/id="nav-menu"/.test(html[p]), `${p} 导航容器带 id=nav-menu`);
    check(/<script src="script.js">/.test(html[p]), `${p} 引入 script.js`);
}

check(/aria-expanded/.test(js) && /is-open/.test(js), 'script.js 实现菜单开合与无障碍状态');
check(/pushState/.test(js), 'script.js 锚点滚动后写入地址栏 hash');
check(/popstate/.test(js), 'script.js 监听 popstate 支持后退回上一章节');
check(/data-copy-hash/.test(js), 'script.js 实现校验和复制');

// ---------------------------------------------------------------- 校验和
const sums = readSite('SHA256SUMS.txt')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(/\s+/));
check(sums.length >= 4, 'SHA256SUMS.txt 至少包含四个产物', `entries=${sums.length}`);
check(sums.some(([h, f]) => h === MAC_SHA256 && f === 'ScreenX-1.0.0-mac-arm64.zip'), 'SHA256SUMS.txt 已补登 macOS 包哈希');

const copyButtons = [...releaseHtml.matchAll(/data-copy-hash="([0-9a-f]{64})"/g)].map((m) => m[1]);
check(copyButtons.length >= 4, 'release 页为每个哈希提供复制按钮', `buttons=${copyButtons.length}`);
const sumHashes = sums.map(([h]) => h);
check(copyButtons.every((h) => sumHashes.includes(h)), 'release 页哈希与 SHA256SUMS.txt 一致');
check(copyButtons.includes(MAC_SHA256), 'release 页为 macOS 包公布可复制的 SHA-256');
check(!/当前不可下载|暂不可用|暂未上线/.test(releaseHtml), 'release 页不再标注 Windows 产物不可用');
check(releaseHtml.includes('ce5164a652237f200c93f8b17a226dcec5949254256e7755b8a643e118c7bd1a') && releaseHtml.includes('bbdf2e6952d19b7068bb6ffb0f2eab492d4f6ae29c2390b719083ea5c9c4efd7') && releaseHtml.includes('3823656b00f01660ec2e31f1a3292c16edffe24da08f022ffc5682a882b9f977'), 'release 页公布 Windows 三项新 SHA-256');
check(!/待上传后公布/.test(releaseHtml) && !/hash-row--pending/.test(releaseHtml), 'release 页已移除 macOS 待公布占位行');
check(/shasum -a 256/.test(releaseHtml), 'release 页给出 macOS 校验命令');

// ---------------------------------------------------------------- sitemap / robots / README
const sitemap = readSite('sitemap.xml');
check((sitemap.match(/<lastmod>2026-12-15<\/lastmod>/g) || []).length >= 3, `sitemap lastmod 更新为 ${EXPECTED_LASTMOD}`);
check(/release\.html/.test(sitemap) && /privacy\.html/.test(sitemap), 'sitemap 列出 release.html 与 privacy.html');

const robots = readSite('robots.txt');
check(/Sitemap:\s*https:\/\/screenx\.jacobscy\.xyz\/sitemap\.xml/.test(robots), 'robots.txt 指向 sitemap');

const readme = read(path.join(ROOT, 'README.md'));
check(!/screenx\.jacobscy\.xyz\/release\)/.test(readme), 'README 不再使用不可达的 /release 短链');
check(!/screenx\.jacobscy\.xyz\/privacy\)/.test(readme), 'README 不再使用不可达的 /privacy 短链');
check(/screenx\.jacobscy\.xyz\/release\.html/.test(readme) && /screenx\.jacobscy\.xyz\/privacy\.html/.test(readme),
    'README 链接指向实际可达的 .html 地址');

// ---------------------------------------------------------------- 发布物现状（只提示，不判定失败）
const downloadsDir = process.env.SCREENX_DOWNLOADS_DIR || path.join(process.env.HOME || '', 'devlab', 'public-downloads');
const v100 = path.join(downloadsDir, 'screenx', 'v1.0.0');
if (existsSync(v100)) {
    const files = readdirSync(v100);
    const missingWin = ['ScreenX-Setup-1.0.0.exe', 'ScreenX-1.0.0-win.zip', 'ScreenX-1.0.0-source.zip'].filter(
        (f) => !files.includes(f)
    );
    if (missingWin.length) {
        check(false, `Windows 发布物齐全（缺失：${missingWin.join(', ')}）`, v100);
    } else {
        const expected = {
            'ScreenX-Setup-1.0.0.exe': 'ce5164a652237f200c93f8b17a226dcec5949254256e7755b8a643e118c7bd1a',
            'ScreenX-1.0.0-win.zip': 'bbdf2e6952d19b7068bb6ffb0f2eab492d4f6ae29c2390b719083ea5c9c4efd7',
            'ScreenX-1.0.0-source.zip': '3823656b00f01660ec2e31f1a3292c16edffe24da08f022ffc5682a882b9f977',
        };
        for (const [f, h] of Object.entries(expected)) {
            const actual = createHash('sha256').update(readFileSync(path.join(v100, f))).digest('hex');
            check(actual === h, `下载目录中的 ${f} SHA-256 与站点公布值一致`, actual);
        }
    }
    const macZip = path.join(v100, 'ScreenX-1.0.0-mac-arm64.zip');
    if (existsSync(macZip)) {
        const actual = createHash('sha256').update(readFileSync(macZip)).digest('hex');
        check(actual === MAC_SHA256, '下载目录中的 macOS 包 SHA-256 与站点公布值一致', actual);
    } else {
        warn('下载目录中尚无 macOS 包：站点已按“已上线”口径公布，需在部署时放入 screenx/v1.0.0/ScreenX-1.0.0-mac-arm64.zip');
    }
} else {
    warn(`未找到下载目录 ${v100}（仅静态检查，跳过发布物存在性核对）`);
}

// ---------------------------------------------------------------- 汇总
const failed = results.filter((r) => !r.ok);
console.log(`\n[static] ${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
    console.log('[static] 失败项：');
    failed.forEach((f) => console.log(`  - ${f.name}${f.detail ? ` (${f.detail})` : ''}`));
    process.exit(1);
}
