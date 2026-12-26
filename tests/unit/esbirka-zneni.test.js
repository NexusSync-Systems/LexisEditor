// tests/unit/esbirka-zneni.test.js
// -----------------------------------------------------------------------------
// Znění § k datu (e-Sbírka přes backend LexisLocal) — programové API
// LexisResearch.zneniKDatu(law, paragraph, datum). Ověřuje sestavení URL na
// backend /api/esbirka/provision, předání hlaviček spojení, parsování úspěchu
// a chyb a chování bez spárovaného serveru. Běží v jsdom (viz jest.config).
// -----------------------------------------------------------------------------

let lastUrl = null, lastOpts = null, nextRes = null;
beforeAll(() => {
  global.fetch = jest.fn((url, opts) => {
    lastUrl = url; lastOpts = opts;
    return Promise.resolve(nextRes || { ok: true, json: () => Promise.resolve({ success: true }) });
  });
  require('../../js/providers/lexis-research.js');
});

beforeEach(() => {
  lastUrl = null; lastOpts = null; nextRes = null;
  global.fetch.mockClear();
  window.lexisUI = { getLexisLocalConnection: () => ({ baseUrl: 'http://127.0.0.1:4000', headers: { Authorization: 'Bearer T' } }) };
});
afterEach(() => { delete window.lexisUI; });

const R = () => window.LexisResearch;

describe('Znění § k datu — zneniKDatu', () => {
  test('je vystaveno jako funkce', () => {
    expect(typeof R().zneniKDatu).toBe('function');
  });

  test('sestaví URL na backend /api/esbirka/provision s enkódovanými parametry a předá hlavičky', async () => {
    nextRes = { ok: true, json: () => Promise.resolve({ success: true, paragraph: '1', citace: 'Zákon č. 89/2012 Sb.', text: 'x', odkaz: 'https://www.e-sbirka.cz/sb/2012/89/2026-01-01#par_1' }) };
    const out = await R().zneniKDatu('89/2012', '1', '2026-06-01');
    expect(lastUrl).toBe('http://127.0.0.1:4000/api/esbirka/provision?law=89%2F2012&paragraph=1&datum=2026-06-01');
    expect(lastOpts.headers.Authorization).toBe('Bearer T');
    expect(lastOpts.headers.Accept).toBe('application/json');
    expect(out.paragraph).toBe('1');
    expect(out.odkaz).toContain('#par_1');
  });

  test('bez data vynechá parametr datum', async () => {
    await R().zneniKDatu('99/1963', '142');
    expect(lastUrl).toBe('http://127.0.0.1:4000/api/esbirka/provision?law=99%2F1963&paragraph=142');
  });

  test('HTTP chyba / success:false → odmítnutí s chybovou hláškou', async () => {
    nextRes = { ok: false, status: 404, json: () => Promise.resolve({ success: false, error: '§ 9999 nebyl nalezen.', code: 'PARAGRAF_NENALEZEN' }) };
    await expect(R().zneniKDatu('89/2012', '9999', '2026-06-01')).rejects.toThrow(/9999/);
  });

  test('bez spárovaného serveru → odmítnutí (žádné volání fetch)', async () => {
    window.lexisUI = { getLexisLocalConnection: () => null };
    await expect(R().zneniKDatu('89/2012', '1', '2026-06-01')).rejects.toThrow(/LexisLocal/);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
