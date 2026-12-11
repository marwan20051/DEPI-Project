/* GitHub Pages hosts a practice shop. Its ledger belongs to this browser only. */
(() => {
  const storageKey = 'medflow:DEPI-Project:practice:v1';
  const webhook = 'https://tasneem717.app.n8n.cloud/webhook/cust-bot';
  let catalog;
  const fail = (message, status = 400) => Response.json({ message }, { status });

  async function products() {
    if (!catalog) {
      const response = await fetch('./products.json');
      if (!response.ok) throw new Error('Products unavailable');
      catalog = await response.json();
    }
    return catalog;
  }

  function receipts() {
    return JSON.parse(localStorage.getItem(storageKey) || '{"sales":[],"returns":[]}');
  }

  function balance(ledger, id) {
    return 12 - ledger.sales.flatMap(sale => sale.lines)
      .filter(line => line.product === id).reduce((sum, line) => sum + line.quantity, 0);
  }

  function remaining(ledger, line) {
    return line.quantity - ledger.returns.filter(row => row.item === line.id)
      .reduce((sum, row) => sum + row.quantity, 0);
  }

  window.medflowPagesRequest = async function (route, options = {}) {
    const data = options.body ? JSON.parse(options.body) : {};
    if (route === '/demo/chat') {
      const response = await fetch(webhook, { method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({sessionId:data.sessionId, message:data.message}), signal:AbortSignal.timeout(65000) });
      if (!response.ok) return fail('The assistant is temporarily unavailable.', 503);
      const json = await response.json();
      const reply = json.reply ?? json.output;
      return typeof reply === 'string' && reply.trim() ? Response.json({reply}) : fail('No reply received.', 502);
    }
    const rows = await products();
    if (route.startsWith('/demo/products')) {
      const ledger = receipts();
      return Response.json(rows.map(row => ({...row, quantity:balance(ledger,row.id)})));
    }
    return navigator.locks.request(storageKey, () => {
      const ledger = receipts();
      if (route === '/demo/buy') {
        let sale = ledger.sales.find(row => row.request === data.requestId);
        if (!sale) {
          if (!Array.isArray(data.items) || !data.items.length ||
              new Set(data.items.map(i => i.product_id)).size !== data.items.length) return fail('Check your cart.');
          const lines = [];
          for (const item of data.items) {
            const product = rows.find(row => row.id === item.product_id);
            if (!product || product.price == null || !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
                balance(ledger, product.id) < item.quantity) return fail('The available quantity has changed.', 409);
            lines.push({id:crypto.randomUUID(), product:product.id, name:product.name, price:product.price, quantity:item.quantity});
          }
          sale = {id:crypto.randomUUID(), code:crypto.randomUUID(), request:data.requestId, lines};
          ledger.sales.push(sale);
          localStorage.setItem(storageKey, JSON.stringify(ledger));
        }
        return Response.json({saleId:sale.id, returnCode:sale.code, demo:true});
      }
      const sale = ledger.sales.find(row => row.code === data.code?.trim());
      if (!sale) return fail('Enter a return code from a purchase made in this browser.');
      if (route === '/returns/items') {
        return Response.json({items:sale.lines.map(line => ({id:line.id,name:line.name,remaining:remaining(ledger,line)}))
          .filter(line => line.remaining > 0)});
      }
      if (route !== '/returns/request') return fail('Unknown request.', 404);
      const previous = ledger.returns.find(row => row.request === data.requestId && row.sale === sale.id);
      if (previous) return Response.json({returnId:previous.id,demo:true});
      const line = sale.lines.find(row => row.id === data.itemId);
      if (!line || !Number.isSafeInteger(data.quantity) || data.quantity < 1 ||
          data.quantity > remaining(ledger,line) || !data.reason?.trim()) return fail('Check the reason and remaining quantity.',409);
      const request = {id:crypto.randomUUID(),sale:sale.id,item:line.id,quantity:data.quantity,request:data.requestId};
      ledger.returns.push(request);
      localStorage.setItem(storageKey, JSON.stringify(ledger));
      return Response.json({returnId:request.id,demo:true},{status:202});
    });
  };
})();
