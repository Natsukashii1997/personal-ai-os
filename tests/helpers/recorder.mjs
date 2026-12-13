// 页面和工作台之间隔一层临时 HTTP 服务，记下页面真正发出的每个写请求：被后端 400/403 拒掉的也算发过。
import http from 'node:http';

// 转发到工作台的临时 HTTP 服务：每个非 GET 请求记下路径、项目、正文和工作台回的状态、错误
export async function recorder(t, target) {
  const up = new URL(target), posts = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const fwd = http.request({ host: up.hostname, port: up.port, method: req.method, path: req.url, headers: req.headers }, r => {
        const out = [];
        r.on('data', c => out.push(c));
        r.on('end', () => {
          const reply = Buffer.concat(out);
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const json = b => { try { return JSON.parse(b.toString('utf8')); } catch { return null; } };
            const sent = json(body), got = json(reply);
            posts.push({ path: req.url, project: sent?.project ?? null, task: sent?.task ?? null, status: r.statusCode, error: got?.error?.message ?? null });
          }
          res.writeHead(r.statusCode, r.headers);
          res.end(reply);
        });
      });
      fwd.on('error', err => { res.writeHead(502); res.end(String(err)); });
      fwd.end(body);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  return { url: `http://127.0.0.1:${server.address().port}/`, posts };
}
