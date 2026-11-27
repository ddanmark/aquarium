/* 临时脚本：用 CDP 在无头 Chrome 里检查首页 / 图鉴是否正常（不入库，用完可删）。
 * 用法: node tools/_cdp_check.js
 */
const http = require('http');

function get(path) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9333, path }, r => {
      let b = '';
      r.on('data', d => b += d);
      r.on('end', () => res(JSON.parse(b)));
    }).on('error', rej);
  });
}

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => t.type === 'page');
  if (!page) throw new Error('no page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pend = new Map();
  const logs = [];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      logs.push(m.params.args.map(a => a.value || a.description || '').join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    }
  });
  const send = (method, params = {}) => new Promise(r => {
    const mid = ++id; pend.set(mid, r); ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await new Promise(r => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await new Promise(r => setTimeout(r, 6000));

  const expr = process.argv[2] || 'document.title';
  const out = await send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true
  });
  console.log('RESULT', JSON.stringify(out.result?.result?.value));
  if (logs.length) console.log('ERRORS', JSON.stringify(logs.slice(0, 8)));
  ws.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
