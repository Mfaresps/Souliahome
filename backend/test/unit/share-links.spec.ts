import { readFileSync } from 'fs';
import { resolve } from 'path';
import { runInNewContext } from 'vm';

/**
 * Links to the system (Dec 6, 2026): real addresses (/after-sales, not /#after-sales) and the preview a
 * crawler without a session gets. ⚠ The preview is public: fixed words only.
 */
const frontend = resolve(__dirname, '../../../frontend');
const read = (file: string) => readFileSync(resolve(frontend, file), 'utf8');
const html = read('public/index.html');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SHARE_PAGES, shellFor, applyShareTags } = require('../../../frontend/scripts/share-pages.cjs');

/** route-path.js in a page at `href`; `go` moves the fake address bar, `fire` sends it a browser event. */
function routeAt(href: string) {
  const listeners: Record<string, any[]> = {};
  const location: any = {};
  const go = (value: string) => {
    const url = new URL(value, location.href || href);
    Object.assign(location, { href: url.href, protocol: url.protocol, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash });
  };
  go(href);
  const write = (_s: unknown, _t: unknown, url?: string) => { if (url != null) go(String(url)); };
  const history: any = { state: null, pushState: write, replaceState: write };
  const context: any = { URL, URLSearchParams, Set, String, location, history,
    addEventListener: (type: string, fn: any) => (listeners[type] ||= []).push(fn) };
  context.window = context;
  runInNewContext(read('public/route-path.js'), context);
  return { location, history, go, route: context.SouliaRoute, bar: () => location.pathname + location.search + location.hash,
    fire: (type: string, event: any = {}) => (listeners[type] || []).forEach(fn => fn(event)) };
}
const site = 'https://admin.soulia.store';

describe('Page addresses', () => {
  it.each([
    ['/#after-sales', '/after-sales'],
    ['/#after-sales/case/64aa00000000000000000001', '/after-sales/case/64aa00000000000000000001'],
    ['/#transactions/orders/view/sales-2254', '/transactions/orders/view/sales-2254'],
    ['/?sale=2254#movements', '/movements?sale=2254'],
    ['/inventory#vault', '/vault'],
    ['/#shopify-orders/deposits/log?period=all', '/shopify-orders/deposits/log?period=all'],
    ['/after-sales#', '/after-sales'],
    ['/#some-anchor', '/#some-anchor'],
    ['/', '/'],
  ])('%s opens at %s', (from, to) => {
    expect(routeAt(site + from).bar()).toBe(to);
  });

  it("writes the app's '#route' as a path and reads it back", () => {
    const page = routeAt(site + '/dashboard');
    page.history.pushState(null, '', '#clients/profile/' + encodeURIComponent('منة-الديب') + '~AB12');
    expect(page.location.pathname).toBe('/clients/profile/' + encodeURIComponent('منة-الديب') + '~AB12');
    expect(page.route.hash).toBe('#clients/profile/' + encodeURIComponent('منة-الديب') + '~AB12');
    page.history.replaceState(null, '', '#shopify-orders/deposits/log?period=all&page=2');
    expect(page.route.hash).toBe('#shopify-orders/deposits/log?period=all&page=2');
    page.history.pushState(null, '', '#inventory');           // that screen's filters stay with it
    expect(page.bar()).toBe('/inventory');
    expect(page.route.href('#complaints/fu/view/FU-1')).toBe('/complaints/fu/view/FU-1');
  });

  it('takes over a hash link used while the app is open, once', () => {
    const page = routeAt(site + '/after-sales'), stop = jest.fn();
    page.go('#vault');
    page.fire('popstate');
    expect(page.bar()).toBe('/vault');
    page.fire('hashchange', { newURL: site + '/after-sales#vault', stopImmediatePropagation: stop });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('never rewrites an address of another site, and leaves a file on disk alone', () => {
    const page = routeAt(site + '/');
    expect(page.route.clean('https://example.com/#vault')).toBe('https://example.com/#vault');
    expect(routeAt('file:///C:/x/index.html').route).toBeUndefined();
  });

  it('knows every page of the app', () => {
    const nav = html.slice(html.indexOf('const NAV_ITEMS = ['), html.indexOf('\n];', html.indexOf('const NAV_ITEMS = [')));
    const ids = [...nav.matchAll(/\bid:\s*'([^']+)'/g)].map(m => m[1]).filter(id => !id.startsWith('sep-'));
    expect(ids.length).toBeGreaterThan(20);
    const slugs = [...html.match(/const _PAGE_URL_SLUG = \{([^}]+)\}/)![1].matchAll(/:\s*'([^']+)'/g)].map(m => m[1]);
    const page = routeAt(site + '/');
    for (const slug of [...ids, ...slugs, 'userhub', 'supplier-profile', 'collection-profile', 'category-profile', 'followups', 'product'])
      expect([slug, page.route.hashOf(site + '/' + slug)]).toEqual([slug, '#' + slug]);
  });

  it('is loaded before any other script', () => {
    expect(html.match(/<script[^>]*src="([^"?]+)/)![1]).toBe('/route-path.js');
  });
});

describe('Link preview', () => {
  const tag = (page: string, name: string) => (page.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`)) || [])[1];

  it('is in the app shell, near the top where crawlers look', () => {
    expect(tag(html, 'og:title')).toBe('Soulia - Orders');
    expect(tag(html, 'og:image')).toBe(site + '/og.png');
    expect(tag(html, 'twitter:card')).toBe('summary_large_image');
    expect(html.indexOf('twitter:card')).toBeLessThan(4000);
  });

  it.each([
    ['/after-sales', 'shell/after-sales.html'], ['/after-sales/case/1', 'shell/after-sales.html'],
    ['/after-sales-x', 'index.html'], ['/followups', 'shell/follow-up.html'], ['/complaints/fu/view/FU-1', 'shell/follow-up.html'],
    ['/shopify-orders/follow-up', 'shell/follow-up.html'], ['/shopify-orders', 'shell/orders.html'], ['/vault', 'index.html'], ['/', 'index.html'],
  ])('%s is served %s', (path, file) => { expect(shellFor(path)).toBe(file); });

  it('changes nothing in the shell but the three tags, and names no record', () => {
    for (const page of SHARE_PAGES) {
      const out: string = applyShareTags(html, page);
      const before = html.split('\n'), after = out.split('\n');
      expect(after.length).toBe(before.length);
      expect(after.filter((line, i) => line !== before[i]).every(line => /og:(title|description|url)/.test(line))).toBe(true);
      expect(tag(out, 'og:title')).toBe(page.title);
      expect(tag(out, 'og:url')).toBe(site + page.path);
      expect(page.title + page.description).not.toMatch(/\d/);
    }
  });

  it('is picked by the same paths in nginx, in the same order', () => {
    const map = read('nginx.conf').match(/map \$uri \$soulia_shell \{([\s\S]*?)\n\}/)![1];
    expect([...map.matchAll(/"~([^"]+)"\s+\/shell\/([\w-]+)\.html;/g)].map(m => [m[1], m[2]]))
      .toEqual(SHARE_PAGES.map((p: any) => [p.match, p.key]));
    expect(read('nginx.conf')).toContain('try_files $uri $uri/ $soulia_shell;');
    expect(read('Dockerfile')).toContain('scripts/share-pages.cjs');
  });

  it('has a 1200x630 PNG', () => {
    const png = readFileSync(resolve(frontend, 'public/og.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(png.length).toBeLessThan(300 * 1024);
  });
});
