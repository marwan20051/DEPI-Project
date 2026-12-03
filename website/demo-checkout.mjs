import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const db = new DatabaseSync(fileURLToPath(new URL('./checkout-demo.sqlite', import.meta.url)));
db.exec(`
  CREATE TABLE IF NOT EXISTS purchases(id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL);
  CREATE TABLE IF NOT EXISTS lines(id TEXT PRIMARY KEY, sale TEXT, product TEXT, name TEXT, price REAL, qty INTEGER);
  CREATE INDEX IF NOT EXISTS lines_product ON lines(product);
  CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, request TEXT UNIQUE, line TEXT, qty INTEGER, reason TEXT);
`);
const openingQuantity = 12;
export function demoBalances() {
  return new Map(db.prepare('SELECT product, SUM(qty) AS sold FROM lines GROUP BY product').all()
    .map(row => [row.product, openingQuantity - row.sold]));
}
export function demoQuantity(balances, id) { return balances.get(id) ?? openingQuantity; }
function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function demoBuy(request, items, products) {
  return transaction(() => {
    const existing = db.prepare('SELECT id FROM purchases WHERE request=?').get(request);
    if (existing) return existing.id;
    const balances = demoBalances();
    const catalog = new Map(products.map(p => [p.product_id, p]));
    if (items.some(i => !catalog.has(i.product_id) || catalog.get(i.product_id).selling_price == null ||
        i.quantity > demoQuantity(balances, i.product_id))) return null;
    const id = randomUUID();
    db.prepare('INSERT INTO purchases VALUES (?,?)').run(id, request);
    const insert = db.prepare('INSERT INTO lines VALUES (?,?,?,?,?,?)');
    for (const item of items) {
      const p = catalog.get(item.product_id);
      insert.run(randomUUID(), id, p.product_id, p.name, p.selling_price, item.quantity);
    }
    return id;
  });
}
export function demoItems(sale) {
  if (!db.prepare('SELECT 1 FROM purchases WHERE id=?').get(sale)) return null;
  return db.prepare(`SELECT l.id, l.name, l.qty - coalesce(sum(r.qty),0) AS remaining
    FROM lines l LEFT JOIN requests r ON r.line=l.id WHERE l.sale=? GROUP BY l.id
    HAVING remaining>0`).all(sale);
}
export function demoReturn(sale, input) {
  return transaction(() => {
    const line = demoItems(sale)?.find(x => x.id === input.itemId);
    if (!line || input.quantity > line.remaining) return null;
    const id = randomUUID();
    db.prepare('INSERT INTO requests VALUES (?,?,?,?,?)').run(id,input.requestId,line.id,input.quantity,input.reason);
    return id;
  });
}
