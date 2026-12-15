// release-site/script.js
document.addEventListener('DOMContentLoaded', () => {
    // ---------- 1. 拉取最新版本元数据（失败时保持页面内置的静态链接） ----------
    const metaUrls = [
        'https://download.jacobscy.xyz/latest.json',
        'https://download.jacobscy.xyz/screenx/latest.json'
    ];

    const fetchMeta = async () => {
        for (const u of metaUrls) {
            try {
                const res = await fetch(u, { cache: 'no-cache' });
                if (res.ok) return await res.json();
            } catch (e) {
                // 下载站不可用时静默回退到静态链接
            }
        }
        return null;
    };

    fetchMeta()
        .then(data => {
            if (!data || !data.version) return;

            const navBadge = document.getElementById('nav-version-badge');
            if (navBadge) navBadge.textContent = 'v' + data.version;

            const specVersion = document.getElementById('spec-version');
            if (specVersion) specVersion.textContent = data.version + ' (最新正式版)';

            const mainBtn = document.getElementById('main-download-btn');
            if (mainBtn && data.installer) mainBtn.href = data.installer;

            const portableLink = document.getElementById('portable-download-link');
            if (portableLink && data.portable) portableLink.href = data.portable;

            const sourceLink = document.getElementById('source-download-link');
            if (sourceLink && data.source) sourceLink.href = data.source;
        })
        .catch(() => {
            // 使用静态链接
        });

    // ---------- 2. 移动端导航（汉堡菜单） ----------
    const navToggle = document.getElementById('nav-toggle');
    const navMenu = document.getElementById('nav-menu');
    const mobileQuery = window.matchMedia('(max-width: 768px)');

    const setNavOpen = (open) => {
        if (!navToggle || !navMenu) return;
        navMenu.classList.toggle('is-open', open);
        navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        navToggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
    };

    if (navToggle && navMenu) {
        navToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            setNavOpen(!navMenu.classList.contains('is-open'));
        });

        // 点击菜单内链接后收起
        navMenu.addEventListener('click', (e) => {
            if (e.target.closest('a')) setNavOpen(false);
        });

        // 点击菜单外区域收起
        document.addEventListener('click', (e) => {
            if (!navMenu.classList.contains('is-open')) return;
            if (e.target.closest('#nav-menu') || e.target.closest('#nav-toggle')) return;
            setNavOpen(false);
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') setNavOpen(false);
        });

        // 从移动端切回桌面端时复位状态，避免残留 is-open
        const onViewportChange = () => {
            if (!mobileQuery.matches) setNavOpen(false);
        };
        if (mobileQuery.addEventListener) {
            mobileQuery.addEventListener('change', onViewportChange);
        } else if (mobileQuery.addListener) {
            mobileQuery.addListener(onViewportChange);
        }
    }

    // ---------- 3. 锚点滚动 + 地址栏 hash 同步 ----------
    const headerHeight = () => {
        const raw = getComputedStyle(document.documentElement).getPropertyValue('--header-height');
        const parsed = parseInt(raw, 10);
        return Number.isFinite(parsed) ? parsed : 72;
    };

    // 平滑滚动到目标，同时把 hash 写入地址栏（不新增历史记录的重复项）
    const scrollToSection = (id, pushHistory) => {
        const target = document.getElementById(id);
        if (!target) return false;

        const top = target.getBoundingClientRect().top + window.pageYOffset - headerHeight() - 16;
        window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' });

        if (pushHistory) {
            history.pushState({ anchor: id }, '', '#' + id);
        }
        return true;
    };

    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', (e) => {
            const href = anchor.getAttribute('href');
            if (!href || href === '#') return;

            const id = decodeURIComponent(href.slice(1));
            if (!document.getElementById(id)) return;

            e.preventDefault();
            scrollToSection(id, true);
        });
    });

    // 浏览器前进/后退：回到对应章节；无 hash 则回到页面顶部
    window.addEventListener('popstate', () => {
        const id = decodeURIComponent(window.location.hash.slice(1));
        if (id && document.getElementById(id)) {
            scrollToSection(id, false);
        } else {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    });

    // ---------- 4. SHA-256 复制按钮 ----------
    const copyText = async (text) => {
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (e) {
                // 继续走兜底方案
            }
        }
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-1000px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (e) {
            return false;
        }
    };

    document.querySelectorAll('[data-copy-hash]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.preventDefault();
            const hash = btn.getAttribute('data-copy-hash') || '';
            const ok = await copyText(hash.trim());
            const original = btn.dataset.label || btn.textContent;
            btn.dataset.label = original;
            btn.textContent = ok ? '✓ 已复制' : '✗ 复制失败';
            btn.classList.toggle('is-success', ok);
            btn.classList.toggle('is-error', !ok);
            window.clearTimeout(btn._resetTimer);
            btn._resetTimer = window.setTimeout(() => {
                btn.textContent = original;
                btn.classList.remove('is-success', 'is-error');
            }, 1800);
        });
    });
});
