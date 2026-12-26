/* global window, document, fetch, localStorage, AbortController, setTimeout, clearTimeout */
/**
 * lexis-research.js — Externí rešerše (volitelný, opt-in).
 * -----------------------------------------------------------------------------
 * Registr poskytovatelů externí právní rešerše přes jejich veřejná rozhraní.
 * Poskytovatel: LawGPT.cz — veřejné REST API (bez účtu, zdarma). Registr je
 * otevřený pro další poskytovatele (přidáním objektu do PROVIDERS/PROVIDER_ORDER).
 *
 * BEZPEČNOST / SOUKROMÍ:
 *   - Vše je CLOUD → napětí s „offline/datová suverenita". Proto:
 *     * výchozí stav = VYPNUTO (feature flag v localStorage, NE credentials),
 *     * první použití vyžaduje explicitní souhlas (opt-in upozornění),
 *     * u každé akce i výsledku je marker „☁ Cloud · <poskytovatel>",
 *     * do rešerše jde jen uživatelem označený text, ne celý spis; před
 *       odesláním se nabídne anonymizace (pokud je k dispozici GDPR Shield).
 *   - Žádné právní obsahy se nevymýšlejí — vrací se jen to, co poskytovatel
 *     skutečně dohledá, s odkazem na zdroj.
 * -----------------------------------------------------------------------------
 */
(function () {
  'use strict';

  var LS_ENABLED = 'lexis_research_enabled';   // '1' | '0'  (výchozí vypnuto)
  var LS_PROVIDER = 'lexis_research_provider';  // id aktivního poskytovatele
  var LS_OPTIN = 'lexis_research_optin_ack';    // '1' po odsouhlasení cloud upozornění

  // ---------------------------------------------------------------------------
  // Pomůcky pro dialogy (využijí LexisDialogs, jinak nativní fallback)
  // ---------------------------------------------------------------------------
  function alertMsg(html) {
    if (typeof window.customAlert === 'function') return window.customAlert(html);
    try { window.alert(String(html).replace(/<[^>]+>/g, '')); } catch (e) { /* noop */ }
    return Promise.resolve();
  }
  function confirmMsg(html) {
    if (typeof window.customConfirm === 'function') return Promise.resolve(window.customConfirm(html));
    try { return Promise.resolve(window.confirm(String(html).replace(/<[^>]+>/g, ''))); } catch (e) { return Promise.resolve(false); }
  }
  function promptMsg(html, def) {
    if (typeof window.customPrompt === 'function') return Promise.resolve(window.customPrompt(html, def));
    try { return Promise.resolve(window.prompt(String(html).replace(/<[^>]+>/g, ''), def || '')); } catch (e) { return Promise.resolve(null); }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }
  function openUrl(url) {
    if (!url) return;
    if (window.electronAPI && typeof window.electronAPI.openExternalUrl === 'function') {
      window.electronAPI.openExternalUrl(url);
    } else {
      try { window.open(url, '_blank', 'noopener'); } catch (e) { /* noop */ }
    }
  }

  // ---------------------------------------------------------------------------
  // Poskytovatel: LawGPT.cz (veřejné REST, CORS, bez autentizace)
  //   Judikatura: GET /api/judgments/search?q=&source=all|court|nalus&limit=
  //   Zákony:     GET /api/esbirka/search?q=&in=titles|content|all&limit=
  // ---------------------------------------------------------------------------
  function lawgptGet(path, params) {
    var qs = Object.keys(params)
      .filter(function (k) { return params[k] != null && params[k] !== ''; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); })
      .join('&');
    var url = 'https://lawgpt.cz' + path + (qs ? '?' + qs : '');
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 20000);
    return fetch(url, { method: 'GET', signal: ctrl.signal, headers: { 'Accept': 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('LawGPT vrátil status ' + r.status);
        return r.json();
      })
      .finally(function () { clearTimeout(timer); });
  }

  var LawGPT = {
    id: 'lawgpt',
    nazev: 'LawGPT.cz',
    typ: 'zdarma',
    auth: 'none',
    cloud: true,
    ready: true,
    popis: 'Veřejná databáze zdarma — eSbírka (zákony) + judikatura soudů a Ústavního soudu. Bez přihlášení.',
    searchJudgments: function (q, limit) {
      return lawgptGet('/api/judgments/search', { q: q, source: 'all', limit: limit || 6 });
    },
    searchLaws: function (q, limit) {
      return lawgptGet('/api/esbirka/search', { q: q, in: 'all', limit: limit || 6 });
    },
    // Judikáty citující konkrétní ustanovení (např. § 580 z. č. 89/2012).
    searchByProvision: function (number, year, paragraph, limit) {
      return lawgptGet('/api/judgments/by-provision', { number: number, year: year, paragraph: paragraph, limit: limit || 6 });
    }
  };

  // (DirectCase scaffold odstraněn — placené předplatné, nepoužíváme. Registr zůstává
  //  otevřený pro další poskytovatele — stačí přidat objekt do PROVIDERS a PROVIDER_ORDER.)

  var PROVIDERS = { lawgpt: LawGPT };
  var PROVIDER_ORDER = ['lawgpt'];

  // ---------------------------------------------------------------------------
  // Stav (feature flag — NE credentials)
  // ---------------------------------------------------------------------------
  function isEnabled() { try { return localStorage.getItem(LS_ENABLED) === '1'; } catch (e) { return false; } }
  // Přepínač „Externí rešerše" řídí i roj agentů na serveru (LexisLocal backend) — advokát
  // má tak JEDEN přepínač bez sahání do .env. Best-effort; řídící stav zůstává lokální.
  function _syncSwarmFlag(enabled) {
    try {
      var conn = (window.lexisUI && typeof window.lexisUI.getLexisLocalConnection === 'function')
        ? window.lexisUI.getLexisLocalConnection() : null;
      if (!conn || !conn.baseUrl) return; // backend nenakonfigurován → jen lokální editor stav
      var headers = Object.assign({ 'Content-Type': 'application/json' }, conn.headers || {});
      fetch(conn.baseUrl + '/api/settings/external-research', {
        method: 'POST', headers: headers, body: JSON.stringify({ enabled: !!enabled })
      }).catch(function () { /* best-effort; UI stav (localStorage) je řídící */ });
    } catch (e) { /* noop */ }
  }
  function setEnabled(v) { try { localStorage.setItem(LS_ENABLED, v ? '1' : '0'); } catch (e) { /* noop */ } _syncSwarmFlag(!!v); syncSettingsUI(); }
  function activeId() {
    var id;
    try { id = localStorage.getItem(LS_PROVIDER); } catch (e) { id = null; }
    return PROVIDERS[id] ? id : 'lawgpt';
  }
  function setActiveProvider(id) { if (PROVIDERS[id]) { try { localStorage.setItem(LS_PROVIDER, id); } catch (e) { /* noop */ } } syncSettingsUI(); }
  function activeProvider() { return PROVIDERS[activeId()]; }
  function optedIn() { try { return localStorage.getItem(LS_OPTIN) === '1'; } catch (e) { return false; } }
  function markOptedIn() { try { localStorage.setItem(LS_OPTIN, '1'); } catch (e) { /* noop */ } }

  // ---------------------------------------------------------------------------
  // Normalizace výsledků — pole odpovědi nejsou v dokumentaci pevně dána,
  // proto defenzivně zkoušíme běžné názvy a nikdy nepadáme.
  // ---------------------------------------------------------------------------
  function pick(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (obj && obj[keys[i]] != null && obj[keys[i]] !== '') return obj[keys[i]];
    }
    return '';
  }
  var KNOWN_FIELDS = ['title', 'nazev', 'name', 'heading', 'label', 'court', 'soud', 'source',
    'spisova_znacka', 'spisovaZnacka', 'sp_zn', 'spzn', 'case_number', 'ecli', 'jednaci_cislo', 'cislo', 'subject', 'decision_date',
    'date', 'datum', 'rozhodnuti', 'decided', 'published', 'url', 'link', 'odkaz', 'href',
    'source_url', 'sourceUrl', 'snippet', 'text', 'excerpt', 'vyrez', 'content', 'summary',
    'preview', 'fragment'];
  function looksLikeResult(o) {
    return o && typeof o === 'object' && KNOWN_FIELDS.some(function (k) { return o[k] != null && o[k] !== ''; });
  }
  function toArray(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    // Obálka { success, data: { results:[...] } } (LawGPT) → rozbal vnitřní data.
    if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
      var innerArr = toArray(data.data);
      if (innerArr.length) return innerArr;
    }
    var cand = data.results || data.items || data.judgments || data.laws || data.hits || data.documents;
    if (Array.isArray(cand)) return cand;
    if (Array.isArray(data.data)) return data.data;
    // jediný objekt zabalíme jen tehdy, když skutečně vypadá jako výsledek
    // (nese aspoň jedno známé pole) — prázdné {} → žádné výsledky.
    return looksLikeResult(data) ? [data] : [];
  }
  function normalizeItem(it) {
    if (it == null) return { title: '', meta: '', snippet: '', url: '' };
    if (typeof it === 'string') return { title: '', meta: '', snippet: it, url: '' };
    // LawGPT zákony vracejí pole zanořená pod it.law; judikatura je má na top-levelu.
    var law = (it && typeof it.law === 'object' && it.law) ? it.law : null;
    var title = pick(it, ['title', 'nazev', 'name', 'heading', 'label']);
    if (!title && law) title = pick(law, ['title', 'nazev', 'name']);
    var court = pick(it, ['court', 'soud', 'source']);
    if (court && typeof court === 'object') court = court.name || court.nazev || court.code || '';
    var spzn = pick(it, ['case_number', 'spisova_znacka', 'spisovaZnacka', 'sp_zn', 'spzn', 'jednaci_cislo', 'cislo', 'ecli']);
    if (!spzn && law) spzn = pick(law, ['code', 'cislo', 'number']);
    var date = pick(it, ['decision_date', 'date', 'datum', 'rozhodnuti', 'decided', 'published']);
    if (!date && law) date = pick(law, ['year', 'ucinnost', 'date']);
    var ecli = pick(it, ['ecli']);
    var url = pick(it, ['url', 'link', 'odkaz', 'href', 'source_url', 'sourceUrl']);
    if (!url && law) url = pick(law, ['url', 'odkaz', 'link']);
    // Bez přímého odkazu poskytovatele → vyhledávací odkaz na ECLI/sp. zn./číslo předpisu.
    if (!url) { var _q = ecli || spzn; if (_q) url = 'https://www.google.com/search?q=' + encodeURIComponent('"' + _q + '"'); }
    var snippet = pick(it, ['snippet', 'text', 'excerpt', 'vyrez', 'content', 'summary', 'preview', 'fragment']);
    if (!snippet && law) snippet = pick(law, ['text', 'excerpt', 'fragment', 'summary', 'anotace']);
    var metaParts = [court, spzn, date].filter(function (x) { return x; });
    if (!title && spzn) title = String(spzn);
    if (!title && court) title = String(court);
    if (!title && snippet) title = String(snippet).slice(0, 80) + (String(snippet).length > 80 ? '…' : '');
    return {
      title: String(title || 'Výsledek'),
      meta: metaParts.join(' · '),
      snippet: String(snippet || ''),
      url: String(url || '')
    };
  }
  function normalizeList(data) { return toArray(data).map(normalizeItem); }

  // ---------------------------------------------------------------------------
  // Veřejné API (programové)
  // ---------------------------------------------------------------------------
  function ensureReady() {
    var p = activeProvider();
    if (!p) throw new Error('Není zvolen poskytovatel rešerše.');
    if (!p.ready) throw new Error(p.note || (p.nazev + ' není připraven.'));
    return p;
  }
  // Pozn.: obalujeme Promise.resolve().then(...), aby se i synchronní chyba z
  // ensureReady() (např. nepřipravený poskytovatel) projevila jako ODMÍTNUTÝ
  // Promise, ne jako synchronní výjimka — jinak by ji .catch() v UI minul.
  function verifyCitation(text) {
    return Promise.resolve().then(function () {
      var p = ensureReady();
      return Promise.resolve(p.searchJudgments(String(text || '').trim(), 6)).then(function (data) {
        return { provider: p.id, providerName: p.nazev, kind: 'citace', query: text, results: normalizeList(data) };
      });
    });
  }
  function findCaseLaw(query) {
    return Promise.resolve().then(function () {
      var p = ensureReady();
      return Promise.resolve(p.searchJudgments(String(query || '').trim(), 8)).then(function (data) {
        return { provider: p.id, providerName: p.nazev, kind: 'judikatura', query: query, results: normalizeList(data) };
      });
    });
  }
  function findLaw(query) {
    return Promise.resolve().then(function () {
      var p = ensureReady();
      return Promise.resolve(p.searchLaws(String(query || '').trim(), 6)).then(function (data) {
        return { provider: p.id, providerName: p.nazev, kind: 'zakon', query: query, results: normalizeList(data) };
      });
    });
  }
  // Judikáty k paragrafu (pro Legal Linker): number/year/paragraph → seznam rozhodnutí.
  function findByProvision(number, year, paragraph) {
    return Promise.resolve().then(function () {
      var p = ensureReady();
      if (typeof p.searchByProvision !== 'function') throw new Error(p.nazev + ' neumí hledání podle ustanovení.');
      var q = '§ ' + (paragraph || '') + ' z. č. ' + (number || '') + '/' + (year || '');
      return Promise.resolve(p.searchByProvision(number, year, paragraph, 6)).then(function (data) {
        return { provider: p.id, providerName: p.nazev, kind: 'ustanoveni', query: q, results: normalizeList(data) };
      });
    });
  }

  // ---------------------------------------------------------------------------
  // UI — společné části
  // ---------------------------------------------------------------------------
  function cloudBadge(providerName) {
    return '<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;'
      + 'color:var(--accent-text,#8a5320);background:var(--surface-2,#faf3e6);border:1px solid var(--border,#e5ddce);'
      + 'border-radius:999px;padding:2px 8px;white-space:nowrap;">'
      + '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M17.5 19a4.5 4.5 0 0 0 .5-8.98A6 6 0 0 0 6.2 9.3 4 4 0 0 0 6.5 19z"/></svg>'
      + 'Cloud · ' + esc(providerName) + '</span>';
  }

  function getSelectionText() {
    try {
      if (window.quill) {
        var range = window.quill.getSelection();
        if (range && range.length > 0) return window.quill.getText(range.index, range.length).trim();
      }
    } catch (e) { /* noop */ }
    return '';
  }

  // Jednorázový opt-in (cloud upozornění). Vrací Promise<boolean>.
  function ensureOptIn() {
    if (isEnabled() && optedIn()) return Promise.resolve(true);
    var p = activeProvider();
    var msg = '☁ <b>Externí rešerše je cloudová služba</b><br><br>'
      + 'Váš dotaz bude odeslán do služby <b>' + esc(p.nazev) + '</b> (servery v EU). '
      + '<b>Nejde o lokální/offline režim.</b> Neodesílejte citlivé osobní údaje klienta bez jeho souhlasu — '
      + 'před odesláním můžete text anonymizovat (GDPR Shield).<br><br>'
      + 'Zapnout externí rešerši a pokračovat?';
    return confirmMsg(msg).then(function (ok) {
      if (ok) { setEnabled(true); markOptedIn(); }
      return !!ok;
    });
  }

  // Nabídne anonymizaci, pokud je k dispozici GDPR Shield. Vrací Promise<string>.
  function maybeAnonymize(text) {
    var fn = (window.lexisUI && typeof window.lexisUI.anonymizeText === 'function')
      ? function (t) { return window.lexisUI.anonymizeText(t); }
      : (typeof window.anonymizeText === 'function' ? window.anonymizeText : null);
    if (!fn) return Promise.resolve(text);
    return confirmMsg('Chcete text před odesláním do cloudu <b>anonymizovat</b> (maskovat jména, rodná čísla, adresy)?')
      .then(function (yes) {
        if (!yes) return text;
        try { var out = fn(text); return (out && typeof out.then === 'function') ? out : Promise.resolve(out || text); }
        catch (e) { return text; }
      });
  }

  // Výsledkový modal
  function showResults(payload) {
    closeResults();
    var overlay = document.createElement('div');
    overlay.id = 'lexis-research-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Výsledky externí rešerše');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:21050;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(3px);';

    var panel = document.createElement('div');
    panel.style.cssText = 'background:var(--surface,#fbf8f2);color:var(--ink,#2b2926);width:min(760px,94vw);max-height:86vh;border:1px solid var(--border,#e5ddce);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,0.3);display:flex;flex-direction:column;overflow:hidden;';

    var head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border,#e5ddce);background:var(--surface-2,#faf8f5);';
    var titleTxt = payload.kind === 'zakon' ? 'Zákony a ustanovení'
      : payload.kind === 'citace' ? 'Ověření citace' : 'Judikatura';
    head.innerHTML = '<span style="font-weight:700;font-size:13px;color:var(--ink)">' + esc(titleTxt) + '</span>' + cloudBadge(payload.providerName);
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Zavřít');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'background:none;border:none;font-size:18px;color:var(--text-muted,#77716a);cursor:pointer;line-height:1;padding:2px 6px;margin-left:6px;';
    head.appendChild(closeBtn);

    var body = document.createElement('div');
    body.style.cssText = 'padding:14px 18px;overflow-y:auto;';

    var html = '<p style="margin:0 0 12px;color:var(--text-muted,#77716a);font-size:12px">'
      + 'Dotaz: <b style="color:var(--text-2,#4a4640)">' + esc(payload.query) + '</b>'
      + ' &nbsp;•&nbsp; Vždy ověřte v primárním zdroji před citací v podání.</p>';

    if (!payload.results.length) {
      html += '<div style="padding:18px;text-align:center;color:var(--text-muted,#77716a);font-size:13px">'
        + 'Poskytovatel nevrátil žádné výsledky. Zkuste jiná klíčová slova nebo spisovou značku.</div>';
    } else {
      payload.results.forEach(function (r) {
        html += '<div style="border:1px solid var(--border,#e5ddce);border-radius:10px;padding:10px 12px;margin:0 0 8px;background:var(--surface-2,#faf8f5)">'
          + '<div style="font-weight:700;font-size:13px;color:var(--ink);line-height:1.35">' + esc(r.title) + '</div>'
          + (r.meta ? '<div style="font-size:11.5px;color:var(--accent-text,#8a5320);margin-top:2px">' + esc(r.meta) + '</div>' : '')
          + (r.snippet ? '<div style="font-size:12.5px;color:var(--text-2,#4a4640);margin-top:5px;line-height:1.5">' + esc(r.snippet) + '</div>' : '')
          + (r.url ? '<div style="margin-top:7px"><a href="#" data-url="' + esc(r.url) + '" class="lexis-research-link" '
              + 'style="font-size:12px;color:var(--accent-text,#8a5320);text-decoration:underline;cursor:pointer">Otevřít zdroj →</a></div>' : '')
          + '</div>';
      });
    }
    body.innerHTML = html;

    panel.appendChild(head);
    panel.appendChild(body);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    body.querySelectorAll('.lexis-research-link').forEach(function (a) {
      a.addEventListener('click', function (ev) { ev.preventDefault(); openUrl(a.getAttribute('data-url')); });
    });
    function onKey(e) { if (e.key === 'Escape') closeResults(); }
    closeBtn.addEventListener('click', closeResults);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeResults(); });
    document.addEventListener('keydown', onKey);
    overlay._onKey = onKey;
    closeBtn.focus();
  }
  function closeResults() {
    var o = document.getElementById('lexis-research-overlay');
    if (o) {
      if (o._onKey) document.removeEventListener('keydown', o._onKey);
      if (o.parentNode) o.parentNode.removeChild(o);
    }
  }
  function showLoading(providerName, what) {
    closeResults();
    var overlay = document.createElement('div');
    overlay.id = 'lexis-research-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:21050;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(3px);';
    overlay.innerHTML = '<div style="background:var(--surface,#fbf8f2);color:var(--ink,#2b2926);border:1px solid var(--border,#e5ddce);'
      + 'border-radius:12px;padding:18px 22px;font-size:13px;box-shadow:0 20px 50px rgba(0,0,0,0.3);text-align:center">'
      + cloudBadge(providerName) + '<div style="margin-top:10px;color:var(--text-2,#4a4640)">Hledám ' + esc(what) + '…</div></div>';
    document.body.appendChild(overlay);
  }

  // Sdílený tok pro akce
  function runAction(kind) {
    var initial = getSelectionText();
    ensureOptIn().then(function (ok) {
      if (!ok) return;
      var promptTxt = kind === 'citace'
        ? 'Zadejte spisovou značku nebo citaci k ověření:'
        : (kind === 'zakon' ? 'Zadejte název zákona nebo klíčová slova:'
          : (kind === 'ustanoveni' ? 'Označte/zadejte ustanovení (např. § 580 z. č. 89/2012 Sb.):' : 'Zadejte právní otázku nebo klíčová slova:'));
      var proceed = initial
        ? Promise.resolve(initial)
        : promptMsg(promptTxt, '');
      proceed.then(function (text) {
        text = (text || '').trim();
        if (!text) return;
        maybeAnonymize(text).then(function (finalText) {
          var p = activeProvider();
          if (!p.ready) { alertMsg('⚠️ ' + esc(p.note || (p.nazev + ' není připraven.'))); return; }
          showLoading(p.nazev, kind === 'zakon' ? 'v zákonech' : 'v judikatuře');
          var call = kind === 'citace' ? verifyCitation(finalText)
            : kind === 'zakon' ? findLaw(finalText)
            : kind === 'ustanoveni' ? findByProvisionFromText(finalText)
            : findCaseLaw(finalText);
          call.then(function (payload) { showResults(payload); })
            .catch(function (err) {
              closeResults();
              alertMsg('⚠️ <b>Rešerše selhala</b><br><br>' + esc((err && err.message) || 'Neznámá chyba spojení.')
                + '<br><br><span style="color:#a09a92;font-size:12px">Poskytovatel: ' + esc(p.nazev) + '</span>');
            });
        });
      });
    });
  }

  // Z výběru naparsuje ustanovení a hledá judikáty k § (jinak fallback na fulltext judikatury).
  function findByProvisionFromText(text) {
    var LL = (typeof window !== 'undefined') ? window.LexisLegalLinker : null;
    var prov = (LL && typeof LL.parseProvision === 'function') ? LL.parseProvision(text) : null;
    if (prov && prov.number && prov.year && prov.paragraph) return findByProvision(prov.number, prov.year, prov.paragraph);
    return findCaseLaw(text);
  }
  function uiVerifyCitation() { runAction('citace'); }
  function uiFindCaseLaw() { runAction('judikatura'); }
  function uiFindLaw() { runAction('zakon'); }
  function uiFindByProvision() { runAction('ustanoveni'); }

  // ---------------------------------------------------------------------------
  // Self-mount: sekce „Externí rešerše" do záložky Nastavení (#tab-settings)
  // ---------------------------------------------------------------------------
  function buildSettingsGroup() {
    var group = document.createElement('div');
    group.className = 'tool-group';
    group.id = 'research-settings-group';

    var icons = document.createElement('div');
    icons.className = 'icons';
    icons.style.gap = '15px';

    // Zapnuto (checkbox)
    var enWrap = document.createElement('div');
    enWrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:11px;align-items:center;justify-content:center;';
    enWrap.innerHTML = '<span>Zapnuto (cloud):</span>';
    var en = document.createElement('input');
    en.type = 'checkbox';
    en.id = 'research-enabled';
    en.style.cssText = 'width:16px;height:16px;cursor:pointer;';
    en.checked = isEnabled();
    en.addEventListener('change', function () {
      if (en.checked && !optedIn()) {
        ensureOptIn().then(function (ok) { en.checked = !!ok; });
      } else {
        setEnabled(en.checked);
      }
    });
    enWrap.appendChild(en);

    // Poskytovatel (select)
    var provWrap = document.createElement('div');
    provWrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:11px;';
    provWrap.innerHTML = '<span>Poskytovatel:</span>';
    var sel = document.createElement('select');
    sel.id = 'research-provider';
    sel.className = 'combo-box';
    PROVIDER_ORDER.forEach(function (id) {
      var p = PROVIDERS[id];
      var opt = document.createElement('option');
      opt.value = id;
      opt.textContent = p.nazev + (p.typ === 'zdarma' ? ' (zdarma)' : ' (účet)');
      sel.appendChild(opt);
    });
    sel.value = activeId();
    sel.addEventListener('change', function () { setActiveProvider(sel.value); });
    provWrap.appendChild(sel);

    // Stav / popis
    var stWrap = document.createElement('div');
    stWrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:11px;max-width:240px;';
    stWrap.innerHTML = '<span>Stav:</span><span id="research-status" style="color:var(--text-muted,#77716a);line-height:1.4;font-size:10.5px"></span>';

    icons.appendChild(enWrap);
    icons.appendChild(provWrap);
    icons.appendChild(stWrap);
    group.appendChild(icons);

    var label = document.createElement('div');
    label.className = 'group-label';
    label.textContent = 'Externí rešerše';
    group.appendChild(label);

    return group;
  }

  function syncSettingsUI() {
    var en = document.getElementById('research-enabled');
    if (en) en.checked = isEnabled();
    var sel = document.getElementById('research-provider');
    if (sel) sel.value = activeId();
    var st = document.getElementById('research-status');
    if (st) {
      var p = activeProvider();
      var txt = p.popis + (p.ready ? '' : ' — ' + (p.note || 'nepřipraveno'));
      st.textContent = (isEnabled() ? '☁ Zapnuto. ' : 'Vypnuto. ') + txt;
    }
  }

  function mountSettings() {
    var host = document.getElementById('tab-settings');
    if (!host || document.getElementById('research-settings-group')) return;
    try {
      host.appendChild(buildSettingsGroup());
      syncSettingsUI();
    } catch (e) { /* self-mount je best-effort, nikdy nesmí shodit aplikaci */ }
  }

  function init() {
    mountSettings();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // ---------------------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------------------
  // Programové (externí) API MUSÍ projít souhlasem + nabídkou anonymizace — na rozdíl od UI
  // runAction, kde se to řeší dřív. Brání cloud egressu bez souhlasu (viz audit 2026-09, nález 1).
  function _consent() {
    return ensureOptIn().then(function (ok) {
      if (!ok) throw new Error('Externí rešerše vyžaduje souhlas s odesláním dotazu do cloudu.');
      return true;
    });
  }
  function safeVerifyCitation(text) { return _consent().then(function () { return maybeAnonymize(String(text || '')); }).then(function (t) { return verifyCitation(t); }); }
  function safeFindCaseLaw(query) { return _consent().then(function () { return maybeAnonymize(String(query || '')); }).then(function (t) { return findCaseLaw(t); }); }
  function safeFindLaw(query) { return _consent().then(function () { return maybeAnonymize(String(query || '')); }).then(function (t) { return findLaw(t); }); }
  function safeFindByProvision(number, year, paragraph) { return _consent().then(function () { return findByProvision(number, year, paragraph); }); }

  // ── Znění § k datu (oficiální e-Sbírka přes backend LexisLocal) ────────────
  // Na rozdíl od rešerše (LawGPT, mlčenlivost): VEŘEJNÝ úřední text a dotaz nese
  // jen odkaz na předpis (č./rok/§/datum) — žádná klientská data, tedy bez opt-in.
  function _llConn() {
    try {
      return (window.lexisUI && typeof window.lexisUI.getLexisLocalConnection === 'function')
        ? window.lexisUI.getLexisLocalConnection() : null;
    } catch (e) { return null; }
  }
  function _isoToday() { try { return new Date().toISOString().slice(0, 10); } catch (e) { return ''; } }

  function fetchZneniKDatu(law, paragraph, datum) {
    var conn = _llConn();
    if (!conn || !conn.baseUrl) {
      return Promise.reject(new Error('Není spárováno s LexisLocal — připoj server v Nastavení.'));
    }
    var headers = Object.assign({ Accept: 'application/json' }, conn.headers || {});
    var qs = 'law=' + encodeURIComponent(law) + '&paragraph=' + encodeURIComponent(paragraph)
      + (datum ? '&datum=' + encodeURIComponent(datum) : '');
    return fetch(conn.baseUrl + '/api/esbirka/provision?' + qs, { headers: headers }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || !body || body.success === false) {
          throw new Error((body && body.error) || ('e-Sbírka: HTTP ' + (res && res.status)));
        }
        return body;
      });
    });
  }

  function showZneni(z) {
    closeResults();
    var overlay = document.createElement('div');
    overlay.id = 'lexis-research-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Znění paragrafu k datu');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:21050;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(3px);';

    var panel = document.createElement('div');
    panel.style.cssText = 'background:var(--surface,#fbf8f2);color:var(--ink,#2b2926);width:min(760px,94vw);max-height:86vh;border:1px solid var(--border,#e5ddce);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,0.3);display:flex;flex-direction:column;overflow:hidden;';

    var head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border,#e5ddce);background:var(--surface-2,#faf8f5);';
    head.innerHTML = '<span style="font-weight:700;font-size:13px;color:var(--ink)">Znění paragrafu k datu</span>' + cloudBadge('e-Sbírka');
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Zavřít');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'background:none;border:none;font-size:18px;color:var(--text-muted,#77716a);cursor:pointer;line-height:1;padding:2px 6px;margin-left:6px;';
    head.appendChild(closeBtn);

    var body = document.createElement('div');
    body.style.cssText = 'padding:14px 18px;overflow-y:auto;';

    var okno = esc(z.zneniOd || '') + (z.zneniDo ? ' – ' + esc(z.zneniDo) : '');
    var nadpis = z.nadpis ? ' — ' + esc(z.nadpis) : '';
    var textHtml = esc(z.text || '').replace(/\n/g, '<br>');
    var novely = (z.novely && z.novely.length)
      ? '<div style="margin-top:12px;font-size:12px;color:var(--accent-text,#8a5320)">Toto znění ovlivnily novely: <b>' + z.novely.map(esc).join('</b>, <b>') + '</b></div>'
      : '';

    var html = ''
      + '<div style="font-weight:700;font-size:14px;color:var(--ink);line-height:1.4">§ ' + esc(z.paragraph || '') + nadpis + '</div>'
      + '<div style="font-size:12px;color:var(--text-muted,#77716a);margin-top:2px">' + esc(z.citace || '') + '</div>'
      + (z.struktura ? '<div style="font-size:11.5px;color:var(--text-muted,#77716a);margin-top:4px">' + esc(z.struktura) + '</div>' : '')
      + '<div style="font-size:12px;color:var(--text-2,#4a4640);margin-top:8px;padding:6px 10px;background:var(--surface-2,#faf8f5);border:1px solid var(--border,#e5ddce);border-radius:8px">'
      + 'Znění účinné: <b>' + okno + '</b> &nbsp;•&nbsp; dotaz ke dni <b>' + esc(z.datum || '') + '</b></div>'
      + '<div style="font-size:13.5px;color:var(--ink);margin-top:12px;line-height:1.6;white-space:normal">' + textHtml + '</div>'
      + novely
      + (z.odkaz ? '<div style="margin-top:14px"><a href="#" data-url="' + esc(z.odkaz) + '" class="lexis-zneni-link" '
          + 'style="font-size:12.5px;color:var(--accent-text,#8a5320);text-decoration:underline;cursor:pointer">Otevřít v e-Sbírce (oficiální zdroj) →</a></div>' : '')
      + '<p style="margin:14px 0 0;color:var(--text-muted,#77716a);font-size:11.5px">Úřední text e-Sbírky. Před citací v podání vždy ověřte v primárním zdroji.</p>';
    body.innerHTML = html;

    panel.appendChild(head);
    panel.appendChild(body);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    body.querySelectorAll('.lexis-zneni-link').forEach(function (a) {
      a.addEventListener('click', function (ev) { ev.preventDefault(); openUrl(a.getAttribute('data-url')); });
    });
    function onKey(e) { if (e.key === 'Escape') closeResults(); }
    closeBtn.addEventListener('click', closeResults);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeResults(); });
    document.addEventListener('keydown', onKey);
    overlay._onKey = onKey;
    closeBtn.focus();
  }

  // Z výběru rozpozná ustanovení, doptá se na datum a zobrazí znění § z e-Sbírky.
  function uiZneniKDatu() {
    var LL = (typeof window !== 'undefined') ? window.LexisLegalLinker : null;
    var sel = getSelectionText();
    function parse(t) { return (LL && typeof LL.parseProvision === 'function' && t) ? LL.parseProvision(t) : null; }
    function proceed(prov) {
      if (!prov || !prov.number || !prov.year || !prov.paragraph) {
        alertMsg('Nepodařilo se rozpoznat ustanovení. Zadej ho ve tvaru <b>§ 580 z. č. 89/2012 Sb.</b>');
        return;
      }
      var law = prov.number + '/' + prov.year;
      promptMsg('Znění § ' + esc(prov.paragraph) + ' z. č. ' + esc(law) + ' Sb. ke dni (RRRR-MM-DD):', _isoToday()).then(function (datum) {
        datum = (datum || '').trim();
        if (!datum) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(datum)) { alertMsg('Datum musí být ve tvaru RRRR-MM-DD.'); return; }
        showLoading('e-Sbírka', 'znění § ' + prov.paragraph + ' k datu');
        fetchZneniKDatu(law, prov.paragraph, datum)
          .then(function (z) { showZneni(z); })
          .catch(function (err) {
            closeResults();
            alertMsg('⚠️ <b>Znění se nepodařilo získat</b><br><br>' + esc((err && err.message) || 'Neznámá chyba.'));
          });
      });
    }
    var prov = parse(sel);
    if (prov && prov.number && prov.year && prov.paragraph) { proceed(prov); return; }
    // Výběr nestačil → necháme uživatele zadat ustanovení ručně a znovu naparsujeme.
    promptMsg('Označ/zadej ustanovení (např. § 580 z. č. 89/2012 Sb.):', sel || '').then(function (t) {
      t = (t || '').trim();
      if (!t) return;
      proceed(parse(t));
    });
  }

  window.LexisResearch = {
    PROVIDERS: PROVIDERS,
    PROVIDER_ORDER: PROVIDER_ORDER,
    isEnabled: isEnabled,
    setEnabled: setEnabled,
    activeId: activeId,
    setActiveProvider: setActiveProvider,
    activeProvider: activeProvider,
    // programové API
    verifyCitation: safeVerifyCitation,
    findCaseLaw: safeFindCaseLaw,
    findLaw: safeFindLaw,
    findByProvision: safeFindByProvision,
    // UI akce
    uiVerifyCitation: uiVerifyCitation,
    uiFindCaseLaw: uiFindCaseLaw,
    uiFindLaw: uiFindLaw,
    uiFindByProvision: uiFindByProvision,
    uiZneniKDatu: uiZneniKDatu,
    zneniKDatu: fetchZneniKDatu,
    // pomocné
    mountSettings: mountSettings,
    _syncSettingsUI: syncSettingsUI
  };
  // Globální aliasy pro onclick v HTML
  window.researchVerifyCitation = uiVerifyCitation;
  window.researchFindCaseLaw = uiFindCaseLaw;
  window.researchFindLaw = uiFindLaw;
  window.researchFindByProvision = uiFindByProvision;
  window.researchZneniKDatu = uiZneniKDatu;
})();
