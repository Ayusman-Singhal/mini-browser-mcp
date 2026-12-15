// The test page and its web server, shared by the browser tests (Chromium and Firefox / Zen).
import http from 'node:http';

export const PAGE = `<!doctype html><html><head><title>E2E</title><style>
  #panel { height: 120px; overflow-y: auto; border: 1px solid #999; width: 300px }
  #panel div { height: 40px }
  .item { padding: 8px; margin: 4px; background: #def; width: 200px }
  #drop { width: 220px; height: 60px; background: #fed; margin-top: 8px }
  #far { margin-top: 1600px }
</style></head><body>
<h1>Test page</h1>
<form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'submitted'">
  <label>User <input id="user" name="user"></label>
  <label>Pass <input id="pass" type="password" name="pass"></label>
  <button type="button" id="signin">Sign in</button>
</form>
<button id="ask" onclick="document.getElementById('out').textContent = 'confirm=' + confirm('Really?')">Open dialog</button>
<button id="ping" onclick="alert('hello there')">Ping</button>
<div id="out">-</div>
<button id="gear" onclick="document.getElementById('out').textContent = 'gear'"><img alt="Settings" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></button>
<div id="dbl" ondblclick="this.textContent='double ok'" oncontextmenu="event.preventDefault(); this.dataset.ctx='yes'; this.textContent += ' ctx'">dbl target</div>
<div id="panel">${Array.from({ length: 20 }, (_, i) => `<div>row ${i}</div>`).join('')}</div>
<div class="item" id="card" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','card')">drag card</div>
<div id="drop" ondragover="event.preventDefault()" ondrop="event.preventDefault(); this.textContent='dropped ' + event.dataTransfer.getData('text/plain')">drop here</div>
<input type="file" id="file" onchange="this.dataset.got = [...this.files].map((f) => f.name + ':' + f.size).join()">
<p id="tiny" style="font-size:7px">tiny text 4242</p>
<script>console.log('page loaded'); fetch('/api/data').then(r => r.text()).then(t => console.info('api', t));</script>
<div id="far"><button>Far button</button></div>
</body></html>`;

// CAPTCHA-guard pages: /captcha has a PerimeterX widget, a GeeTest frame and bot-check text;
// /captcha-iframe only the frame (its src contains no "captcha"); /captcha-invisible only an
// invisible widget and a hidden one, which must not trigger the guard.
const captchaPage = (inner) => `<!doctype html><html><head><title>Captcha</title></head><body>
<h1>Guarded page</h1>${inner}
<button id="normal" onclick="document.getElementById('out').textContent = 'clicked normal'">Normal button</button>
<div id="out">-</div></body></html>`;

export const startWeb = (WEB_PORT) => http.createServer((req, res) => {
  if (req.url === '/api/data') { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('nope'); }
  if (req.url === '/captcha') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(captchaPage(`<div id="px-captcha" style="width:200px;height:50px">Press and hold</div>
      <iframe src="https://static.geetest.com/lib/gt4.js" style="width:300px;height:80px"></iframe>
      <p>Please solve the captcha to continue</p>`));
  }
  if (req.url === '/captcha-iframe') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(captchaPage(`<iframe src="https://static.geetest.com/lib/gt4.js" style="width:300px;height:80px"></iframe>`));
  }
  if (req.url === '/captcha-invisible') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(captchaPage(`<div class="h-captcha" data-size="invisible" style="width:200px;height:60px"></div>
      <div id="px-captcha" style="display:none;width:200px;height:50px"></div>`));
  }
  if (req.url === '/csp') {
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "script-src 'self' 'unsafe-inline'" });
    return res.end('<!doctype html><title>CSP</title><p>strict page</p>');
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(PAGE);
}).listen(WEB_PORT, '127.0.0.1');
