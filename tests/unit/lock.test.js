/**
 * Testy zámku aplikace (js/core/lexis-lock.js) — scrypt hash + ověření.
 * Bezpečnostně kritické: round-trip, špatné heslo, konstantní formát, keylen.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { hashPassword, verifyPassword, KEYLEN } = require('../../js/core/lexis-lock');

describe('lexis-lock', () => {
    test('hashPassword vrací {salt, hash, keylen} v hex; nikdy heslo v plaintextu', () => {
        const h = hashPassword('Tajne-Heslo-123');
        expect(h.salt).toMatch(/^[0-9a-f]{32}$/);       // 16 B soli
        expect(h.hash).toMatch(/^[0-9a-f]{128}$/);       // 64 B derivát
        expect(h.keylen).toBe(KEYLEN);
        expect(h.hash).not.toContain('Tajne');
    });

    test('round-trip: správné heslo ověří', () => {
        const h = hashPassword('spravne-heslo');
        expect(verifyPassword(h, 'spravne-heslo')).toBe(true);
    });

    test('špatné heslo neověří', () => {
        const h = hashPassword('spravne-heslo');
        expect(verifyPassword(h, 'spatne-heslo')).toBe(false);
        expect(verifyPassword(h, '')).toBe(false);
    });

    test('stejné heslo → jiná sůl → jiný hash (sůl je náhodná)', () => {
        const a = hashPassword('x');
        const b = hashPassword('x');
        expect(a.salt).not.toBe(b.salt);
        expect(a.hash).not.toBe(b.hash);
        // ale obě se ověří proti svému heslu
        expect(verifyPassword(a, 'x')).toBe(true);
        expect(verifyPassword(b, 'x')).toBe(true);
    });

    test('chybějící/poškozený uložený hash → false (bez pádu)', () => {
        expect(verifyPassword(null, 'x')).toBe(false);
        expect(verifyPassword({}, 'x')).toBe(false);
        expect(verifyPassword({ salt: 'aa' }, 'x')).toBe(false);
    });

    test('respektuje uložený keylen (zpětná kompatibilita formátu)', () => {
        const h = hashPassword('heslo');
        expect(h.keylen).toBe(64);
        // ověření čte keylen z uloženého objektu
        expect(verifyPassword({ ...h }, 'heslo')).toBe(true);
    });

    test('pozměněný uložený hash neověří (integrita)', () => {
        const h = hashPassword('heslo');
        const tampered = { ...h, hash: h.hash.slice(0, -2) + (h.hash.endsWith('00') ? '11' : '00') };
        expect(verifyPassword(tampered, 'heslo')).toBe(false);
    });
});

describe('lock-screen DOM a sjednocený tok zamčení', () => {
    const rootDir = path.resolve(__dirname, '..', '..');
    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf-8');
    const uiLockSrc = fs.readFileSync(path.join(rootDir, 'js/ui/lexis-lock.js'), 'utf-8');
    const ui1Src = fs.readFileSync(path.join(rootDir, 'js/ui/lexis-ui-1.js'), 'utf-8');

    test('index.html nemá duplicitní id="lock-screen" ani jiná zámková id', () => {
        const htmlWithoutComments = indexHtml.replace(/<!--[\s\S]*?-->/g, '');
        const ids = [...htmlWithoutComments.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
        expect(ids.filter((id) => id === 'lock-screen')).toHaveLength(1);
        expect(ids.filter((id) => id === 'startup-lock-screen')).toHaveLength(1);

        const lockRelated = ids.filter((id) => /^(lock-|sec-|startup-lock-)/.test(id));
        const seen = new Set();
        const dupes = [];
        for (const id of lockRelated) {
            if (seen.has(id)) dupes.push(id);
            seen.add(id);
        }
        expect(dupes).toEqual([]);
    });

    test('#lock-screen obsahuje prvky heslového a biometrického zámku', () => {
        document.body.innerHTML = indexHtml.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
        const runtimeLock = document.getElementById('lock-screen');
        const startupLock = document.getElementById('startup-lock-screen');

        expect(runtimeLock).not.toBeNull();
        expect(startupLock).not.toBeNull();
        expect(runtimeLock).not.toBe(startupLock);
        expect(runtimeLock.querySelector('#lock-password-input')).not.toBeNull();
        expect(runtimeLock.querySelector('#lock-unlock-btn')).not.toBeNull();
        expect(runtimeLock.querySelector('#lock-touchid-section')).not.toBeNull();
        expect(runtimeLock.querySelector('#lock-error-msg')).not.toBeNull();
        expect(startupLock.querySelector('#unlock-btn')).not.toBeNull();
    });

    test('LexisLock cílí jen na #lock-screen a rychlé znovu-zamčení neruší hide timeout', () => {
        jest.useFakeTimers();
        document.body.innerHTML = `
            <div id="startup-lock-screen" style="display:none"></div>
            <div id="lock-screen" style="display:none">
                <div id="lock-touchid-section" style="display:none"></div>
                <input id="lock-password-input" />
                <div id="lock-error-msg" style="display:none"></div>
            </div>
        `;
        const ctx = {
            window: { addEventListener: () => {} },
            document,
            navigator: { userAgent: 'Mac' },
            setTimeout,
            clearTimeout,
            console,
        };
        vm.runInNewContext(uiLockSrc, ctx);
        const lock = ctx.window.lockScreen;

        lock.showLockScreen();
        expect(document.getElementById('lock-screen').style.display).toBe('flex');
        expect(document.getElementById('startup-lock-screen').style.display).toBe('none');

        lock.hideLockScreen();
        jest.advanceTimersByTime(100);
        lock.showLockScreen();
        jest.advanceTimersByTime(500);

        expect(document.getElementById('lock-screen').style.display).toBe('flex');
        expect(document.getElementById('lock-screen').style.opacity).toBe('');
        jest.useRealTimers();
    });

    test('LexisUI.lockApp deleguje na window.lockScreen.lockNow() s bezpečnými guardy', () => {
        document.body.innerHTML = '<div id="lock-screen" style="display:none"></div>';
        function LexisUI() {}
        const lockNow = jest.fn();
        const ctx = {
            LexisUI,
            window: { lockScreen: { _config: { enabled: false, hasPassword: false }, _unlocked: true, lockNow } },
            document,
            console,
        };
        vm.runInNewContext(ui1Src, ctx);

        const ui = { lockTimeout: 300000 };
        // Neaktivní konfigurace → auto-lock nezamyká
        LexisUI.prototype.lockApp.call(ui);
        expect(lockNow).not.toHaveBeenCalled();

        // Zapnuto bez hesla → auto-lock nezamyká
        ctx.window.lockScreen._config = { enabled: true, hasPassword: false };
        LexisUI.prototype.lockApp.call(ui);
        expect(lockNow).not.toHaveBeenCalled();

        // Zapnuto s heslem, ale timeout 0 → auto-lock nezamyká
        ctx.window.lockScreen._config = { enabled: true, hasPassword: true };
        LexisUI.prototype.lockApp.call({ lockTimeout: 0 });
        expect(lockNow).not.toHaveBeenCalled();

        // Ruční zamčení funguje i při lockTimeout === 0
        LexisUI.prototype.lockApp.call({ lockTimeout: 0 }, { manual: true });
        expect(lockNow).toHaveBeenCalledTimes(1);

        // Už zamčeno → auto-lock nevolá lockNow znovu
        document.getElementById('lock-screen').style.display = 'flex';
        ctx.window.lockScreen._unlocked = false;
        LexisUI.prototype.lockApp.call(ui);
        expect(lockNow).toHaveBeenCalledTimes(1);

        // Odemčeno a aktivní timeout + konfigurace → auto-lock volá lockNow
        document.getElementById('lock-screen').style.display = 'none';
        ctx.window.lockScreen._unlocked = true;
        LexisUI.prototype.lockApp.call(ui);
        expect(lockNow).toHaveBeenCalledTimes(2);
    });
});
