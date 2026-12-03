import { demoBalances, demoQuantity, demoBuy, demoItems, demoReturn } from './demo-checkout.mjs';
import http from 'node:http';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const {
  SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY,
  N8N_CATALOG_URL, N8N_CATALOG_TOKEN, N8N_CUSTOMER_ORDER_URL, N8N_CUSTOMER_ORDER_TOKEN,
  N8N_STAFF_ACCESS_URL, N8N_STAFF_ACCESS_TOKEN,
  N8N_SALES_HISTORY_URL, N8N_RETURNS_HISTORY_URL, N8N_SALE_DETAILS_URL, N8N_NOUR_TOKEN,
  MEDFLOW_DEMO_STAFF_USER_ID, STAFF_DASHBOARD_HTML, PORT = '3102'
} = process.env;
const configured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
const ordersConfigured = Boolean(N8N_CUSTOMER_ORDER_URL && N8N_CUSTOMER_ORDER_TOKEN);
const css = await readFile(new URL('./medflow.css', import.meta.url), 'utf8');
const cookieName = 'medflow_session';
const secureCookie = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
const staffRoles = new Set(['cashier', 'pharmacist', 'manager']);
const money = new Intl.NumberFormat('en-EG', { style: 'currency', currency: 'EGP' });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const pageSize = 12;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function page(title, body, user) {
  const staffLink = user?.staff
    ? '<a class="button" href="/staff/dashboard" target="_blank" rel="noopener noreferrer">Open Staff Dashboard ↗</a>' : '';
  const accountLink = user ? '<form action="/sign-out" method="post"><button class="secondary">Sign out</button></form>'
    : '<a class="button secondary" href="/sign-in">Sign in</a>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escape(title)} | MedFlow</title><style>${css}</style></head>
    <body><header class="top"><a href="/" class="brand"><i class="brand-icon"></i><span>Med<b>Flow</b></span></a>
    <nav class="actions" aria-label="Main navigation"><a href="/">Shop products</a>${staffLink}${accountLink}</nav></header><main>${body}</main></body></html>`;
}

function respond(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  res.end(html);
}


function redirect(res, cookie, location = '/') {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Set-Cookie': cookie });
  res.end();
}

function authApi(path, { token, body } = {}) {
  return fetch(new URL('/auth/v1/' + path, SUPABASE_URL), {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

async function workflow(name, endpoint, secret, { query = {}, body, allowWithoutToken = false, timeout = 8000, expectedError } = {}) {
  if (!endpoint || (!secret && !allowWithoutToken)) throw new Error(name + ' webhook is not configured');
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !url.pathname.includes('/webhook/')) {
    throw new Error(name + ' requires an HTTPS production webhook URL');
  }
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { Accept: 'application/json', ...(secret ? { 'x-medflow-key': secret } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (expectedError && response.status !== expectedError) throw new Error(name + ' unexpected HTTP ' + response.status);
  if (!response.ok && !expectedError) {
    const error = new Error(name + ' webhook returned HTTP ' + response.status);
    error.upstreamStatus = response.status;
    throw error;
  }
  return response.json();
}

async function account(req) {
  const token = req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!configured || !token || !/^[\w.-]+$/.test(token)) return null;
  const user = await authApi('user', { token });
  if ([401, 403].includes(user.status)) return null;
  if (!user.ok) throw new Error('Sign-in verification unavailable');
  const { id } = await user.json();
  if (!uuid.test(id ?? '')) return null;
  if (id === MEDFLOW_DEMO_STAFF_USER_ID) return { staff: true };
  if (!N8N_STAFF_ACCESS_URL || !N8N_STAFF_ACCESS_TOKEN) return { staff: false };
  try {
    const access = await workflow('Staff access', N8N_STAFF_ACCESS_URL, N8N_STAFF_ACCESS_TOKEN,
      { body: { user_id: id } });
    if (typeof access?.active !== 'boolean' || !Array.isArray(access.roles)) {
      throw new Error('Invalid staff access response');
    }
    return { staff: access.active && access.roles.some(role => staffRoles.has(role)) };
  } catch (error) {
    console.warn('Staff access check unavailable:', error.message);
    return { staff: false, staffCheckUnavailable: true };
  }
}

function signIn(message = '') {
  return page('Sign in', `<section class="panel signin"><h1>Sign in</h1>
    ${message ? '<p class="alert" role="alert">' + escape(message) + '</p>' : ''}
    <form action="/sign-in" method="post">
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button>Sign in</button>
    </form></section>`);
}

async function inventoryRows(table, filters) {
  const url = new URL('/rest/v1/' + table, SUPABASE_URL);
  url.search = new URLSearchParams({ ...filters, limit: '250' });
  const rows = [];
  for (;;) {
    url.searchParams.set('offset', rows.length);
    const response = await fetch(url, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
      redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Bright Care inventory unavailable');
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error('Invalid inventory response');
    rows.push(...page);
    if (page.length < 250) return rows;
  }
}

async function brightCareInventory(simulated = false) {
  // The import is mapped to product UUIDs used by the sales and returns workflows.
  const [products, batches] = await Promise.all([
    inventoryRows('products', {
      select: 'product_id,medicine_name,strength,dosage_form,selling_price,stock_units(unit_name)',
      source_name: 'eq.BrightCare CSV', active: 'eq.true', order: 'medicine_name.asc,product_id.asc'
    }),
    simulated ? [] : inventoryRows('batches', {
      select: 'product_id,batch_stock!inner(quantity_on_hand)', status: 'eq.available',
      expiry_date: 'gte.today', 'batch_stock.quantity_on_hand': 'gt.0', order: 'batch_id.asc'
    })
  ]);
  const stock = new Map();
  for (const batch of batches) {
    const quantity = batch.batch_stock?.quantity_on_hand;
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Invalid batch stock');
    stock.set(batch.product_id, (stock.get(batch.product_id) || 0) + quantity);
  }
  const balances = simulated ? demoBalances() : null;
  return products.map(row => {
    const quantity = simulated ? demoQuantity(balances, row.product_id) : stock.get(row.product_id) ?? 0;
    return { product_id: row.product_id, name: row.medicine_name, strength: row.strength,
      dosage_form: row.dosage_form, selling_price: row.selling_price, stock_unit: row.stock_units?.unit_name ?? null,
      available_quantity: quantity, in_stock: quantity > 0 };
  });
}

async function catalog(query, index) {
  const products = await brightCareInventory();
  const matches = products.filter(row => row.name.toLowerCase().includes(query.toLowerCase()));
  return { products: matches.slice(index * pageSize, (index + 1) * pageSize), total: matches.length };
}

function catalogCards(products) {
  return products.map(product => {
    const details = [product.strength, product.dosage_form].filter(Boolean).map(escape).join(' · ');
    const price = product.selling_price != null && Number.isFinite(Number(product.selling_price))
      ? money.format(Number(product.selling_price)) : 'Price unavailable';
    const availability = product.in_stock === true ? 'In stock'
      : product.in_stock === false ? 'Out of stock' : 'Availability unavailable';
    const orderLink = ordersConfigured && product.in_stock === true && uuid.test(product.product_id ?? '')
      ? '<p class="space"><a class="button" href="/order?' + escape(new URLSearchParams({
        product_id: product.product_id, product_name: product.name
      })) + '">Request pickup</a></p>' : '';
    return `<article class="card"><h3>${escape(product.name)}</h3>
      ${details ? '<p class="muted">' + details + '</p>' : ''}<p class="price">${escape(price)}</p>
      <span class="tag ${availability === 'In stock' ? '' : 'off'}">${availability}</span>${orderLink}</article>`;
  }).join('');
}

async function storefront(res, user, url) {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const index = Math.min(10000, Math.max(0, Number.parseInt(url.searchParams.get('page'), 10) - 1 || 0));
  const hero = `<section class="hero"><h1>Find a pharmacy product</h1>
    <p>Browse the MedFlow catalog and check current availability.</p>
    <form class="search" method="get" action="/"><label class="sr-only" for="q">Product name</label>
    <input id="q" name="q" placeholder="Search by product name" maxlength="100" value="${escape(query)}">
    <button class="button">Search</button></form></section>`;
  try {
    const { products, total } = await catalog(query, index);
    const link = (pageNumber, label) => '<a class="button secondary" href="/?' +
      escape(new URLSearchParams({ q: query, page: pageNumber })) + '#catalog">' + label + '</a>';
    const pages = total == null ? null : Math.ceil(total / pageSize);
    const paging = index > 0 || pages > 1 ? `<nav aria-label="Catalog pages" class="pagination">
      ${index > 0 ? link(index, 'Previous') : ''}<span>Page ${index + 1}${pages && index < pages ? ' of ' + pages : ''}</span>
      ${index + 1 < pages ? link(index + 2, 'Next') : ''}</nav>` : '';
    return respond(res, 200, page('Catalog', hero + `<section id="catalog">
      <div class="heading"><h2>${query ? 'Search results' : 'Product catalog'}</h2>
      ${total == null ? '' : '<p class="muted">' + total + ' products</p>'}</div>
      ${ordersConfigured ? '' : '<p class="muted">Online ordering is unavailable.</p>'}
      ${products.length ? '<div class="grid">' + catalogCards(products) + '</div>'
        : '<p class="panel">No products found.</p>'}${paging}</section>`, user));
  } catch (error) {
    console.warn('Catalog read unavailable:', error.message);
    const message = 'Bright Care products are temporarily unavailable.';
    return respond(res, 503, page('Catalog', hero + '<p class="panel" role="status">' + message + '</p>', user));
  }
}

function orderForm(fields, message = '', user) {
  return page('Pickup request', `<section class="panel signin"><h1>Request pickup</h1>
    <p>${escape(fields.product_name || 'Selected product')}</p>
    ${message ? '<p class="alert" role="alert">' + escape(message) + '</p>' : ''}
    <form method="post" action="/order">
      <input type="hidden" name="requestId" value="${escape(fields.requestId)}">
      <input type="hidden" name="product_id" value="${escape(fields.product_id)}">
      <input type="hidden" name="product_name" value="${escape(fields.product_name)}">
      <label>Quantity<input type="number" name="quantity" min="1" max="99" value="${escape(fields.quantity ?? 1)}" required></label>
      <label>Name<input name="name" value="${escape(fields.name)}" autocomplete="name" maxlength="100" required></label>
      <label>Phone number<input type="tel" name="phone" value="${escape(fields.phone)}" autocomplete="tel" maxlength="25" required></label>
      <button>Submit pickup request</button>
    </form><a href="/">Back to products</a></section>`, user);
}

async function submitOrder(res, fields) {
  const quantity = Number(fields.quantity);
  const name = fields.name?.trim();
  const phone = fields.phone?.trim();
  if (!uuid.test(fields.product_id ?? '') || !uuid.test(fields.requestId ?? '') ||
      !name || name.length > 100 || !/^\+?[\d ()-]{7,24}$/.test(phone ?? '') ||
      (phone.match(/\d/g)?.length ?? 0) < 7 || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    return respond(res, 400, orderForm(fields, 'Check the quantity, name, and phone number.'));
  }
  try {
    const result = await workflow('Customer orders', N8N_CUSTOMER_ORDER_URL, N8N_CUSTOMER_ORDER_TOKEN, {
      body: { requestId: fields.requestId, fulfillment: 'pickup', customer: { name, phone },
        items: [{ product_id: fields.product_id, quantity }] }
    });
    if (result?.status !== 'pending' || typeof result.order_id !== 'string' || !result.order_id.trim()) {
      throw new Error('Invalid customer order response');
    }
    return respond(res, 200, page('Pickup request received', `<section class="panel signin"><h1>Request received</h1>
      <p>Reference <strong>${escape(result.order_id)}</strong></p>
      <p>The pharmacy will confirm availability and pickup details.</p><a href="/">Back to products</a></section>`));
  } catch (error) {
    console.warn('Customer order unavailable:', error.message);
    return respond(res, 503, orderForm(fields, 'We could not confirm the request. Try again from this form.'));
  }
}

async function history(name, endpoint, idField, wrapper) {
  const result = await workflow(name, endpoint, N8N_NOUR_TOKEN, { allowWithoutToken: true });
  const list = Array.isArray(result) ? result
    : typeof result?.[idField] === 'string' ? [result] : result?.[wrapper];
  if (!Array.isArray(list) || !list.every(item => typeof item?.[idField] === 'string')) {
    throw new Error('Invalid ' + name + ' webhook response');
  }
  return list.slice(0, 20);
}

function historyPanel(title, result, headings, fields, firstColumnLink) {
  if (result.status === 'rejected') {
    return '<section class="panel space"><h2>' + title + '</h2><p>History is currently unavailable.</p></section>';
  }
  const list = result.value;
  if (!list.length) return '<section class="panel space"><h2>' + title + '</h2><p>No records found.</p></section>';
  const cells = list.map(item => {
    const link = firstColumnLink?.(item);
    const columns = fields.map((field, index) => {
      const value = escape(field(item) ?? '—');
      return '<td>' + (index === 0 && link ? '<a href="' + escape(link) + '">' + value + '</a>' : value) + '</td>';
    });
    return '<tr>' + columns.join('') + '</tr>';
  }).join('');
  return '<section class="panel space"><h2>' + title + '</h2><div class="scroll"><table><thead><tr>' +
    headings.map(label => '<th scope="col">' + label + '</th>').join('') +
    '</tr></thead><tbody>' + cells + '</tbody></table></div></section>';
}

async function staffDashboard() {
  if (STAFF_DASHBOARD_HTML) return readFile(resolve(STAFF_DASHBOARD_HTML), 'utf8');
  const [products, sales, returns] = await Promise.allSettled([
    catalog('', 0),
    history('Sales history', N8N_SALES_HISTORY_URL, 'sale_id', 'sales'),
    history('Returns history', N8N_RETURNS_HISTORY_URL, 'return_id', 'returns')
  ]);
  const salesPanel = historyPanel('Recent completed sales', sales, ['Sale', 'Date', 'Status', 'Total'],
    [row => row.sale_id, row => row.created_at?.slice(0, 10), row => row.status,
      row => row.total_amount != null && Number.isFinite(Number(row.total_amount)) ? money.format(Number(row.total_amount)) : null],
    row => uuid.test(row.sale_id) && N8N_SALE_DETAILS_URL ? '/staff/sale?' + new URLSearchParams({ sale_id: row.sale_id }) : null);
  const returnsPanel = historyPanel('Recent returns', returns, ['Return', 'Date', 'Status'],
    [row => row.return_id, row => row.created_at?.slice(0, 10), row => row.status]);
  return page('Staff Overview', `<section class="hero"><h1>Staff Overview</h1>
    <p>Product catalog, recent sales, and returns.</p></section>
    <article class="card metric"><small>Active products</small><strong>${products.value?.total ?? 'Unavailable'}</strong></article>
    ${salesPanel}${returnsPanel}`);
}

async function saleDetails(res, saleId) {
  const back = '<p><a href="/staff/dashboard">Back to staff dashboard</a></p>';
  if (!uuid.test(saleId ?? '')) {
    return respond(res, 400, page('Invalid sale ID', back + '<h1>Invalid sale ID</h1>'));
  }
  try {
    const result = await workflow('Sale details', N8N_SALE_DETAILS_URL, N8N_NOUR_TOKEN,
      { query: { sale_id: saleId }, allowWithoutToken: true });
    const items = Array.isArray(result) ? result : result?.items;
    if (!Array.isArray(items) || !items.every(item => uuid.test(item?.sale_item_id ?? ''))) {
      throw new Error('Invalid sale details webhook response');
    }
    const table = historyPanel('Sale items', { status: 'fulfilled', value: items },
      ['Item', 'Product', 'Quantity sold'], [item => item.sale_item_id, item => item.product_name,
        item => item.quantity_sold ?? item.quantity]);
    return respond(res, 200, page('Sale details', back + '<h1>Sale details</h1>' + table));
  } catch (error) {
    console.warn('Sale details unavailable:', error.message);
    return respond(res, 503, page('Sale details unavailable', back + '<h1>Sale details are temporarily unavailable</h1>'));
  }
}

const activeReturns = new Set();
function returnCode(saleId) {
  const key = process.env.RETURN_RECEIPT_KEY;
  if (!key) return null;
  return saleId + '.' + createHmac('sha256', key).update('return:' + saleId).digest('base64url');
}

async function returnableItems(saleId) {
  const options = { allowWithoutToken: true };
  const [details, history] = await Promise.all([
    workflow('Sale details', N8N_SALE_DETAILS_URL, N8N_NOUR_TOKEN, { ...options, query: {sale_id: saleId} }),
    workflow('Returns history', N8N_RETURNS_HISTORY_URL, N8N_NOUR_TOKEN, options)
  ]);
  const lines = Array.isArray(details) ? details : details?.items;
  const returns = Array.isArray(history) ? history : history?.returns;
  if (!Array.isArray(lines) || !Array.isArray(returns)) throw new Error('Invalid return data');
  const reserved = new Map();
  for (const record of returns) {
    if (record.sale_id !== saleId || record.status === 'rejected') continue;
    for (const item of record.items) {
      const qty = Number(item.quantity);
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error('Invalid return quantity');
      reserved.set(item.sale_item_id, (reserved.get(item.sale_item_id) || 0) + qty);
    }
  }
  return lines.map(line => ({
    id: line.sale_item_id, name: line.product_name,
    remaining: Number(line.quantity_sold) - (reserved.get(line.sale_item_id) || 0)
  })).filter(line => uuid.test(line.id) && Number.isSafeInteger(line.remaining) && line.remaining > 0);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (req.method === 'GET' && path === '/brand/theme.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      return res.end(css);
    }
    if (req.method === 'GET' && ['/brand/light.jpg','/brand/dark.jpg','/brand/dark-square.jpg','/brand/light-square.jpg'].includes(path)) {
      const image = await readFile(new URL('.' + path, import.meta.url));
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      return res.end(image);
    }
    if (req.method === 'GET' && (path === '/demo' || path === '/')) {
      const html = await readFile(new URL('./interactive-demo.html', import.meta.url), 'utf8');
      const destination = process.env.MEDFLOW_DASHBOARD_URL;
      const button = destination && URL.canParse(destination) && new URL(destination).protocol === 'https:'
        ? '<a class="primary sign" href="' + escape(destination) + '">Dashboard</a>'
        : '<button disabled title="Dashboard link pending">Dashboard</button>';
      return respond(res, 200, html.replace('<!-- dashboard-link -->', () => button));
    }
    if (req.method === 'POST' && ['/demo/chat', '/buy', '/demo/buy', '/returns/items', '/returns/request'].includes(path)) {
      const json = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      };
      if (req.headers.origin !== 'http://' + req.headers.host ||
          req.headers['content-type'] !== 'application/json') return json(403, {});
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 16384) return json(413, {});
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return json(400, {}); }
      if (path.startsWith('/returns/')) {
        const code = typeof input?.code === 'string' ? input.code.trim() : '';
        const saleId = code.split('.')[0];
        const expected = uuid.test(saleId) && returnCode(saleId);
        if (!expected || Buffer.byteLength(code) !== expected.length ||
            !timingSafeEqual(Buffer.from(code), Buffer.from(expected))) {
          return json(400, { message: 'Enter the full return code from your receipt.' });
        }
        const submit = path === '/returns/request';
        if (submit && activeReturns.has(saleId)) return json(409, { message: 'A request for this receipt is in progress.' });
        if (submit) activeReturns.add(saleId);
        try {
          const simulated = demoItems(saleId);
          const items = simulated ?? await returnableItems(saleId);
          if (!submit) return json(200, { items });
          const item = items.find(line => line.id === input.itemId);
          const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
          if (!item || !Number.isSafeInteger(input.quantity) || input.quantity < 1 ||
              input.quantity > item.remaining || !reason || reason.length > 500 || !uuid.test(input.requestId)) {
            return json(409, { message: 'Check the reason and remaining quantity. Use Find items to refresh this receipt.' });
          }
          if (simulated) {
            const returnId = demoReturn(saleId, input);
            return returnId ? json(202, { returnId, demo: true }) : json(409, { message: 'Refresh the eligible items.' });
          }
          const result = await workflow('Return request', process.env.N8N_RETURN_SUBMIT_URL, N8N_NOUR_TOKEN, {
            allowWithoutToken: true, body: { requestId: input.requestId, sale_id: saleId, reason,
              items: [{ sale_item_id: item.id, quantity: input.quantity }] }
          });
          if (result?.success !== true || !uuid.test(result.return_id)) throw new Error('Unconfirmed return');
          return json(202, { returnId: result.return_id });
        } catch {
          return json(503, { message: 'Could not confirm the request. Use Find items to check the receipt again.' });
        } finally {
          if (submit) activeReturns.delete(saleId);
        }
      }
      if (path === '/buy' || path === '/demo/buy') {
        const items = input?.items;
        if (!uuid.test(input?.requestId ?? '') || !Array.isArray(items) || !items.length ||
            !items.every(item => uuid.test(item?.product_id ?? '') && Number.isSafeInteger(item.quantity) && item.quantity > 0) ||
            new Set(items.map(item => item.product_id)).size !== items.length) {
          return json(400, { message: 'The cart contains an invalid product or quantity. Refresh the catalog and try again.' });
        }
        if (!process.env.RETURN_RECEIPT_KEY) return json(503, { message: 'Receipt codes are unavailable. Your order has not been submitted.' });
        try {
          if (path === '/demo/buy') {
            const saleId = demoBuy(input.requestId, items, await brightCareInventory(true));
            return saleId ? json(200, { saleId, returnCode: returnCode(saleId), demo: true })
              : json(409, { message: 'This quantity is no longer available in demo stock.' });
          }
          const result = await workflow('Sale', process.env.N8N_SALE_SUBMIT_URL, N8N_NOUR_TOKEN,
            { allowWithoutToken: true, body: { requestId: input.requestId, items, payment_method: 'CASH', discount_amount: 0 } });
          if (!uuid.test(result?.receipt?.sale_id ?? '')) {
            if (/insufficient.*stock/i.test(result?.message ?? '')) {
              return json(409, { message: 'There are not enough units in available, unexpired batches. Reduce the quantity or remove the item.' });
            }
            if (/invalid sale request or product/i.test(result?.message ?? '')) {
              return json(400, { message: 'The sales workflow rejected a product or its checkout details. Refresh the catalog and review your cart.' });
            }
            return json(502, { message: 'The sales workflow returned no receipt number. Retry with the same cart to check this order.' });
          }
          return json(200, { saleId: result.receipt.sale_id, returnCode: returnCode(result.receipt.sale_id) });
        } catch (error) {
          if ([400, 409].includes(error.upstreamStatus)) {
            return json(error.upstreamStatus, { message: 'The sales workflow rejected this cart. Check the products and quantities.' });
          }
          return json(503, { message: 'The sales workflow did not confirm this order. Retry with the same cart.' });
        }
      }
      const message = typeof input?.message === 'string' ? input.message.trim() : '';
      if (!message || message.length > 2000 || !uuid.test(input?.sessionId ?? '')) return json(400, {});
      try {
        const result = await workflow('Customer assistant', process.env.N8N_CUSTOMER_ASSISTANT_URL,
          process.env.N8N_CUSTOMER_ASSISTANT_TOKEN, {
            body: { sessionId: input.sessionId, message }, allowWithoutToken: true, timeout: 65000
          });
        const reply = result?.reply ?? result?.output;
        if (typeof reply !== 'string' || !reply.trim()) throw new Error('Missing assistant reply');
        return json(200, { reply });
      } catch {
        return json(503, { message: 'The assistant is unavailable. Please try again.' });
      }
    }
    if (req.method === 'GET' && path === '/demo/products') {
      const rows = await brightCareInventory(url.searchParams.get('mode') === 'demo');
      const products = rows.map(row => ({
        id: row.product_id, price: row.selling_price, name: row.name,
        description: [row.strength, row.dosage_form].filter(Boolean).join(' · '),
        quantity: row.available_quantity, unit: row.stock_unit
      }));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(products));
    }
    if (req.method === 'GET' && ['/products/catalog.webp', '/products/live-catalog.webp'].includes(path)) {
      const image = await readFile(new URL('.' + path, import.meta.url));
      res.writeHead(200, { 'Content-Type': 'image/webp' });
      return res.end(image);
    }
    if (req.method === 'POST' && ['/demo/history-status', '/demo/inventory-status'].includes(path)) {
      if (req.headers.host !== '127.0.0.1:' + PORT ||
          req.headers.origin !== 'http://127.0.0.1:' + PORT ||
          req.headers['content-type'] !== 'application/json') {
        return respond(res, 403, 'Local preview only.');
      }
      if (path === '/demo/inventory-status') {
        const [catalogCheck, stockCheck] = await Promise.allSettled([
          catalog('', 0),
          workflow('Available stock', process.env.N8N_AVAILABLE_STOCK_URL, N8N_CATALOG_TOKEN,
            { allowWithoutToken: true })
        ]);
        const stock = stockCheck.value;
        const validStock = Array.isArray(stock) && stock.every(row =>
          typeof row?.product_id === 'string' && Number.isFinite(row.available_quantity));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({
          catalog: catalogCheck.status === 'fulfilled' ? 'Connected' : 'Unavailable',
          stock: validStock ? 'Connected' : 'Unavailable'
        }));
      }
      const sales = history('Sales history', N8N_SALES_HISTORY_URL, 'sale_id', 'sales');
      async function rejectEmpty(name, endpoint) {
        const result = await workflow(name, endpoint, N8N_NOUR_TOKEN, {
          allowWithoutToken: true, body: { items: [] }, expectedError: 400
        });
        if (String(result?.success) !== 'false') throw new Error('Invalid rejection response');
        return 'Empty request rejected (HTTP 400)';
      }
      const checks = await Promise.allSettled([
        sales,
        history('Returns history', N8N_RETURNS_HISTORY_URL, 'return_id', 'returns'),
        sales.then(async rows => {
          const sale = rows.find(row => uuid.test(row.sale_id));
          if (!sale) return 'No sale available to test';
          const result = await workflow('Sale details', N8N_SALE_DETAILS_URL, N8N_NOUR_TOKEN, {
            query: { sale_id: sale.sale_id }, allowWithoutToken: true
          });
          const items = Array.isArray(result) ? result : result?.items;
          if (!Array.isArray(items) || !items.every(row => uuid.test(row?.sale_item_id))) throw new Error('Invalid details');
          return 'Connected';
        }, () => 'Needs a sale from sales history'),
        rejectEmpty('Sale submission', process.env.N8N_SALE_SUBMIT_URL),
        rejectEmpty('Return submission', process.env.N8N_RETURN_SUBMIT_URL)
      ]);
      const statuses = checks.map(check => {
        if (check.status === 'fulfilled') return typeof check.value === 'string' ? check.value : 'Connected';
        const code = /returned HTTP (\d{3})$/.exec(check.reason?.message);
        return code ? 'Unavailable (HTTP ' + code[1] + ')' : 'Unavailable';
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      const keys = ['sales', 'returns', 'details', 'saleSubmission', 'returnSubmission'];
      return res.end(JSON.stringify(Object.fromEntries(keys.map((key, i) => [key, statuses[i]]))));
    }
    if (req.method === 'POST' && ['/sign-in', '/sign-out', '/order'].includes(path)) {
      const originHeader = req.headers.origin;
      const fetchSite = req.headers['sec-fetch-site'];
      let origin;
      try { origin = new URL(originHeader); } catch {}
      const sameOrigin = origin
        ? origin.host === req.headers.host && ['http:', 'https:'].includes(origin.protocol)
        : (originHeader == null || originHeader === 'null') && fetchSite === 'same-origin';
      if (!sameOrigin || fetchSite === 'cross-site') {
        return respond(res, 403, page('Access denied', '<h1>Access denied</h1>'));
      }
      if (path === '/sign-out') return redirect(res,
        cookieName + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secureCookie);
      if (path === '/order' && !ordersConfigured) return respond(res, 503,
        page('Ordering unavailable', '<p>Online ordering is unavailable.</p><a href="/">Back to products</a>'));
      if (path === '/sign-in' && !configured) return respond(res, 503, signIn('Sign-in is unavailable.'));
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return respond(res, 413, page('Request too large', '<h1>Request is too large.</h1>'));
      }
      const form = new URLSearchParams(body);
      if (path === '/order') return submitOrder(res, Object.fromEntries(form));
      const login = await authApi('token?grant_type=password',
        { body: { email: form.get('email'), password: form.get('password') } });
      if (!login.ok) return respond(res, login.status === 429 ? 429 : login.status >= 500 ? 503 : 401,
        signIn('Sign-in failed. Check your details and try again.'));
      const { access_token: token, expires_in: maxAge } = await login.json();
      if (!/^[\w.-]+$/.test(token ?? '') || !Number.isSafeInteger(maxAge) || maxAge < 1) {
        throw new Error('Invalid sign-in response');
      }
      const verified = await account({ headers: { cookie: cookieName + '=' + token } });
      return redirect(res, cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + secureCookie, verified?.staff ? '/staff/dashboard' : '/');
    }
    if (req.method !== 'GET' || !['/', '/sign-in', '/order', '/staff/dashboard', '/staff/sale'].includes(path)) {
      return respond(res, 404, page('Page unavailable', '<h1>Page unavailable</h1>'));
    }
    if (path === '/sign-in') return respond(res, 200, signIn());
    const user = await account(req);
    if (path === '/') return storefront(res, user, url);
    if (path === '/order') {
      if (!ordersConfigured) return respond(res, 503,
        page('Ordering unavailable', '<p>Online ordering is unavailable.</p><a href="/">Back to products</a>', user));
      const productId = url.searchParams.get('product_id');
      if (!uuid.test(productId ?? '')) return respond(res, 400,
        page('Invalid product', '<p>Select a product from the catalog first.</p><a href="/">Back to products</a>', user));
      return respond(res, 200, orderForm({ product_id: productId, requestId: randomUUID(),
        product_name: (url.searchParams.get('product_name') ?? '').slice(0, 100) }, '', user));
    }
    if (path === '/staff/dashboard' && !user) {
      res.writeHead(303, { Location: '/sign-in', 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (user?.staffCheckUnavailable) return respond(res, 503, page('Staff access unavailable',
      '<section class="panel"><h1>Staff access is temporarily unavailable</h1><a href="/">Return to the catalog</a></section>', user));
    if (!user?.staff) return respond(res, user ? 403 : 401, page('Staff access required',
      '<section class="panel"><h1>Staff access required</h1><p>Sign in with an active staff account.</p><a href="/sign-in">Sign in</a></section>', user));
    if (path === '/staff/sale') return saleDetails(res, url.searchParams.get('sale_id'));
    return respond(res, 200, await staffDashboard());
  } catch (error) {
    console.warn('MedFlow request failed:', error.message);
    if (!res.headersSent) respond(res, 503, page('Temporarily unavailable',
      '<section class="panel"><h1>Temporarily unavailable</h1><p>Try again shortly.</p></section>'));
  }
});

server.listen(Number(PORT), '127.0.0.1', () => {
  console.log('MedFlow · http://127.0.0.1:' + server.address().port);
});
