// What a link to the system looks like when it is shared (WhatsApp, Slack, iMessage).
//
// A crawler has no session and runs no JavaScript: it reads the <head> of whatever the server returns. The app
// shell is public (the login is a screen inside it), so each page below gets its own copy of the shell that
// differs ONLY in these tags — built by build-runtime.cjs into runtime/shell/<key>.html, picked by path in
// nginx.conf (map $soulia_shell ⚠ keep the paths in step — checked by test/unit/share-links.spec.ts) and server.js.
// ⚠ Fixed words only. Never an order, customer or amount — anyone with the link reads this without signing in.
const ORIGIN = 'https://admin.soulia.store';

// First match wins.
const SHARE_PAGES = [
  { key: 'after-sales', path: '/after-sales', match: '^/after-sales(/|$)',
    title: 'Soulia - After-sales', description: 'Returns and exchanges board' },
  { key: 'follow-up', path: '/followups', match: '^/(followups|follow-up-board|complaints/fu|shopify-orders/follow-up)(/|$)',
    title: 'Soulia - Follow-up', description: 'Customer and order follow-up board' },
  { key: 'orders', path: '/shopify-orders', match: '^/(shopify-orders|transactions|pickup-orders)(/|$)',
    title: 'Soulia - Orders', description: 'Order confirmation and shipping board' },
];

function shellFor(pathname) {
  const page = SHARE_PAGES.find(p => new RegExp(p.match).test(pathname));
  return page ? `shell/${page.key}.html` : 'index.html';
}

function applyShareTags(html, page) {
  const values = { 'og:title': page.title, 'og:description': page.description, 'og:url': ORIGIN + page.path };
  for (const [property, value] of Object.entries(values)) {
    const tag = new RegExp(`<meta property="${property}" content="[^"]*" ?/?>`, 'g');
    if ((html.match(tag) || []).length !== 1) throw new Error(`Expected one ${property} tag`);
    html = html.replace(tag, () => `<meta property="${property}" content="${value}" />`);
  }
  return html;
}

module.exports = { ORIGIN, SHARE_PAGES, shellFor, applyShareTags };
