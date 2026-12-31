import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('未找到 Chrome 或 Edge');
}

export class CdpSession {
  constructor(ws, child, userDataDir) {
    this.ws = ws;
    this.child = child;
    this.userDataDir = userDataDir;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
      } else {
        for (const fn of this.listeners) fn(msg);
      }
    });
  }

  on(fn) {
    this.listeners.add(fn);
  }

  send(method, params = {}, timeoutMs = 45000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true
    });
    if (res.exceptionDetails) {
      const text = res.exceptionDetails.exception?.description || res.exceptionDetails.text || JSON.stringify(res.exceptionDetails);
      throw new Error(`页面脚本异常: ${text}`);
    }
    return res.result?.value;
  }

  async sleep(ms) {
    await sleep(ms);
  }

  async setViewport(width, height, dpr = 1) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: width <= 600
    });
    await sleep(120);
  }

  async screenshot(filePath) {
    const res = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
  }

  async clickPoint(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(28);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(40);
  }

  async realClick(selector) {
    await this.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing ${selector}'); el.scrollIntoView({ block: 'center', behavior: 'instant' }); return true; })()`);
    await sleep(60);
    const pt = await this.evaluate(`(() => {
      const sel = ${JSON.stringify(selector)};
      const el = document.querySelector(sel);
      if (!el) return { error: 'missing' };
      const r = el.getBoundingClientRect();
      const points = [];
      for (const fx of [0.5, 0.3, 0.7]) for (const fy of [0.5, 0.3, 0.7]) points.push([r.left + r.width * fx, r.top + r.height * fy]);
      for (const [x, y] of points) {
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === el || el.contains(hit))) return { x, y };
      }
      return { error: 'blocked', rect: { x: r.left, y: r.top, w: r.width, h: r.height }, hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.outerHTML?.slice(0, 120) };
    })()`);
    if (!pt || pt.error) throw new Error(`真实点击被阻挡 ${selector}: ${JSON.stringify(pt)}`);
    await this.clickPoint(pt.x, pt.y);
  }

  async dragPoints(points, stepDelay = 18) {
    if (points.length < 2) throw new Error('dragPoints 至少需要两个点');
    const [start] = points;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(30);
    for (let i = 1; i < points.length; i++) {
      const p = points[i];
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 });
      await sleep(stepDelay);
    }
    const last = points[points.length - 1];
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(40);
  }

  async close() {
    try { this.ws.close(); } catch { /* ignore */ }
    try { this.child.kill(); } catch { /* ignore */ }
    await sleep(900);
    try {
      fs.rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
    } catch { /* Windows file lock */ }
  }
}

export async function launchBrowser({ width = 1440, height = 900 } = {}) {
  const exe = findChrome();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gear-lab-chrome-'));
  const child = spawn(exe, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
    'about:blank'
  ], { stdio: 'ignore' });

  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  let port = null;
  for (let i = 0; i < 300; i++) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      if (lines[0] && Number(lines[0])) {
        port = Number(lines[0]);
        break;
      }
    }
    await sleep(60);
  }
  if (!port) {
    child.kill();
    throw new Error('Chrome DevTools 端口未就绪');
  }

  let wsUrl = null;
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch { /* retry */ }
    await sleep(80);
  }
  if (!wsUrl) {
    child.kill();
    throw new Error('无法获取页面 WebSocket 地址');
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const session = new CdpSession(ws, child, userDataDir);
  await session.send('Page.enable');
  await session.send('Runtime.enable');
  await session.send('Network.enable');
  await session.send('Log.enable');
  await session.setViewport(width, height, 1);
  return session;
}
