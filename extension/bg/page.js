// ---------- Runs inside the page ----------
// Must be self-contained: it is serialized and injected by chrome.scripting.

function pageAction(action, opts) {
  try {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // Every match in document order, including inside open shadow roots (web components,
    // date pickers, YouTube, Reddit...), which document.querySelectorAll cannot see.
    const deepAll = (sel) => {
      const out = [];
      const walk = (root) => {
        const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let n = tw.nextNode(); n; n = tw.nextNode()) {
          if (n.matches(sel)) out.push(n);
          if (n.shadowRoot) walk(n.shadowRoot);
        }
      };
      if (document.documentElement) walk(document.documentElement);
      return out;
    };
    const deepOne = (sel) => document.querySelector(sel) || deepAll(sel)[0] || null;
    // The focused element, looking through shadow roots.
    const activeEl = () => {
      let a = document.activeElement;
      while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      return a;
    };

    const byIds = (el, attr) => clean((el.getAttribute(attr) || '').split(/\s+/).filter(Boolean).map((id) => {
      const root = el.getRootNode();
      const t = (root.getElementById && root.getElementById(id)) || document.getElementById(id);
      return t ? t.innerText || t.textContent : '';
    }).join(' '));
    const FORM_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];
    // Form fields are named by their label, not their current value; other elements by their text.
    const labelOf = (el) => {
      let s;
      if (FORM_TAGS.includes(el.tagName)) {
        const t = (el.type || '').toLowerCase();
        s = (['button', 'submit', 'reset'].includes(t) && el.value) || el.getAttribute('aria-label') ||
          byIds(el, 'aria-labelledby') || [...(el.labels || [])].map((l) => l.innerText).join(' ') ||
          el.getAttribute('placeholder') || el.getAttribute('title') || el.name || (t === 'image' && el.alt) || '';
      } else {
        s = el.innerText || el.getAttribute('aria-label') || byIds(el, 'aria-labelledby') || el.getAttribute('title') ||
          el.getAttribute('alt') || el.getAttribute('placeholder') || el.getAttribute('aria-placeholder') ||
          el.querySelector?.('img[alt]')?.getAttribute('alt') || el.value || '';
      }
      return clean(s).slice(0, 80);
    };
    const describe = (el) => `${el.tagName.toLowerCase()} "${labelOf(el)}"`;
    const SECRET = /password|one-time-code|cc-number|cc-csc/i;
    const isSecret = (el) => el.type === 'password' || SECRET.test(el.autocomplete || '');
    const stateOf = (el) => {
      const bits = [];
      const t = (el.type || '').toLowerCase();
      if (el.tagName === 'SELECT') {
        const o = el.selectedOptions && el.selectedOptions[0];
        if (o) bits.push(`= "${clean(o.text).slice(0, 60)}"`);
      } else if ((el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && el.value && !isSecret(el) &&
        !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'hidden'].includes(t)) {
        bits.push(`= "${clean(el.value).slice(0, 60)}"`);
      }
      if (t === 'checkbox' || t === 'radio') bits.push(el.checked ? '[checked]' : '[unchecked]');
      const ac = el.getAttribute('aria-checked');
      if (ac) bits.push(ac === 'true' ? '[checked]' : ac === 'mixed' ? '[mixed]' : '[unchecked]');
      if (el.getAttribute('aria-selected') === 'true') bits.push('[selected]');
      const ex = el.getAttribute('aria-expanded');
      if (ex) bits.push(ex === 'true' ? '[expanded]' : '[collapsed]');
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') bits.push('[disabled]');
      return bits.length ? ' ' + bits.join(' ') : '';
    };
    const lineOf = (el) => {
      const tag = el.tagName.toLowerCase();
      let kind = el.getAttribute('type') || el.getAttribute('role') || '';
      if (kind === tag) kind = ''; // "button", not "button button"
      const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 100) : '';
      const r = el.getBoundingClientRect();
      const off = r.bottom < 0 || r.top > innerHeight ? ' (offscreen)' : '';
      return `${tag}${kind ? ' ' + kind : ''} "${labelOf(el)}"${stateOf(el)}${href ? ' -> ' + href : ''}${off}`;
    };
    const INTERACTIVE = 'a[href],button,input:not([type=hidden]),textarea,select,summary,' +
      '[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[role=radio],[role=switch],' +
      '[role=combobox],[role=textbox],[role=searchbox],[role=slider],' +
      '[contenteditable=""],[contenteditable=true],[onclick]';

    // Providers: reCAPTCHA, hCaptcha, Cloudflare Turnstile/challenge, Arkose/FunCaptcha, GeeTest,
    // PerimeterX/HUMAN, DataDome, Kasada, Imperva/Incapsula. Only visible widgets/frames count,
    // and invisible ones (data-size="invisible", size=invisible frames) never trigger: sites run
    // those in the background on legitimate pages, and blocking on them was pure false positives.
    const detectCaptcha = () => {
      const frame = [...document.querySelectorAll('iframe')].find((f) =>
        /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha|geetest|px-cloud|perimeterx|datadome|kasada|incapsula|imperva|captcha/i.test(f.src || '') &&
        !/size=invisible/i.test(f.src || '') && visible(f));
      if (frame) {
        try { return `captcha frame from ${new URL(frame.src).hostname}`; } catch { return 'captcha frame'; }
      }
      const widget = [...document.querySelectorAll('.g-recaptcha,.h-captcha,.cf-turnstile,#cf-turnstile,#challenge-form,#cf-challenge-running,#px-captcha,.geetest_panel,.geetest_qr')]
        .find((e) => visible(e) && e.getAttribute('data-size') !== 'invisible');
      if (widget) return 'captcha widget on page';
      const head = `${document.title} ${(document.body?.innerText || '').slice(0, 3000)}`.toLowerCase();
      const m = head.match(/verify you are human|verify you're human|verify you are not a robot|confirm you are human|i'?m not a robot|checking your browser|just a moment\.\.\.|press and hold|are you a robot|unusual traffic|complete the security check|solve the captcha|complete the captcha|slide to verify|drag the slider/);
      return m ? `page says "${m[0]}"` : null;
    };

    const captcha = detectCaptcha();
    if (action === 'captcha') return { captcha };
    if (captcha && ['click', 'type', 'scroll', 'set', 'hover', 'point', 'keys', 'upload'].includes(action)) {
      return { error: `BLOCKED: CAPTCHA or bot check detected (${captcha}). Ask the user to solve it, then continue.` };
    }

    // Text matches, best first: exact label, then label starting with the text, then containing it.
    const textHits = () => {
      const t = opts.text.toLowerCase().trim();
      const sel = 'a,button,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],summary,label,' +
        'input[type=submit],input[type=button],[role=radio],[role=checkbox],[role=switch],input[type=radio],input[type=checkbox]';
      return deepAll(sel)
        .filter((e) => visible(e))
        .map((el) => {
          const l = labelOf(el).toLowerCase();
          const score = l === t ? 0 : l.startsWith(t) ? 1 : l.includes(t) ? 2 : -1;
          return { el, score, len: l.length };
        })
        .filter((h) => h.score >= 0)
        .sort((a, b) => a.score - b.score || a.len - b.len);
    };

    const find = () => {
      if (opts.index != null) {
        const el = deepOne(`[data-mbm="${Number(opts.index)}"]`);
        if (!el) throw new Error(`No element [${opts.index}]. Run page_elements again.`);
        return el;
      }
      if (opts.selector) {
        const el = deepOne(opts.selector);
        if (!el) throw new Error(`No element matches ${opts.selector}`);
        return el;
      }
      if (opts.text) {
        const hits = textHits();
        if (!hits.length) throw new Error(`No button or link with text "${opts.text}"`);
        return hits[0].el;
      }
      throw new Error('Give index, selector or text');
    };

    const risky = (s) => new RegExp(opts.riskyWords, 'i').test(s);
    const blocked = (what) => ({
      error: `BLOCKED: ${what} looks like a submit or irreversible action. Ask the user in chat; only after they say yes, repeat the call with confirm: true.`,
    });
    const fireValue = (el) => {
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    // Mouse events at a point, as a real pointer would send them (Firefox / Zen fallback and hover).
    const mouse = (el, types, x, y, extra = {}) => {
      for (const type of types) {
        const init = {
          bubbles: !/enter|leave/.test(type), cancelable: true, composed: true, clientX: x, clientY: y,
          button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...extra,
        };
        el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, init) : new MouseEvent(type, init));
      }
    };
    const HOVER_EVENTS = ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove'];
    // Text input the way the browser does it, so frameworks see real input events.
    const isPassword = (el) => !!el && (el.type === 'password' || /password/i.test(el.autocomplete || ''));
    const PASSWORD_BLOCKED = 'BLOCKED: the focused field is a password field. The user must type passwords themselves.';
    const insertText = (el, s) => {
      if (isPassword(el)) throw new Error(PASSWORD_BLOCKED);
      if (document.execCommand('insertText', false, s)) return;
      try {
        el.setRangeText(s, el.selectionStart, el.selectionEnd, 'end');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: s }));
      } catch {
        throw new Error(`Cannot type into ${describe(el)}.`);
      }
    };
    const isTextField = (el) => !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color']
        .includes((el.type || '').toLowerCase())));

    // The element under a screenshot point (device pixels), looking through open shadow roots.
    const elementAt = (px, py) => {
      const dpr = window.devicePixelRatio || 1;
      const x = px / dpr;
      const y = py / dpr;
      let el = document.elementFromPoint(x, y);
      while (el && el.shadowRoot) {
        const inner = el.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
      }
      if (!el) return { error: `Nothing at (${px}, ${py}). Coordinates are in screenshot pixels.` };
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        return { error: `(${px}, ${py}) is inside an embedded frame, which this browser cannot reach by position. Use find or page_elements, then click.` };
      }
      return { el, x, y };
    };
    // Moves the activity cursor (drawn by overlayCtl in the top frame) onto the element being used.
    const pointAt = (el) => {
      try {
        const o = globalThis.__mbmOverlay;
        if (!o || window.top !== window) return;
        const r = el.getBoundingClientRect();
        o.moveCss(r.left + Math.min(r.width / 2, 24), r.top + r.height / 2);
      } catch {}
    };
    // Nearest clickable ancestor within 6 levels; otherwise the element itself (not a far ancestor).
    const clickableOf = (el) => {
      const sel = 'a,button,[role=button],[role=link],[role=menuitem],[role=tab],[role=radio],[role=checkbox],[role=option],input,label,summary';
      for (let t = el, i = 0; i < 6 && t; i++) {
        if (t.matches && t.matches(sel)) return t;
        t = t.parentElement || (t.getRootNode && t.getRootNode().host) || null;
      }
      return el;
    };

    switch (action) {
      case 'has':
        if (opts.text) {
          const hits = textHits();
          return hits.length ? { found: true, score: hits[0].score } : { found: false };
        }
        try { find(); return { found: true, score: 0 }; } catch { return { found: false }; }

      case 'probe': {
        if (opts.selector) {
          let el;
          try { el = deepOne(opts.selector); } catch (e) { return { invalid: String(e?.message || e) }; }
          return { found: !!(el && visible(el)) };
        }
        return { found: (document.body?.innerText || '').toLowerCase().includes(String(opts.text || '').toLowerCase()) };
      }

      case 'text':
        return { title: document.title, url: location.href, captcha, text: document.body?.innerText || '' };

      case 'elements': {
        deepAll('[data-mbm]').forEach((e) => e.removeAttribute('data-mbm'));
        const max = opts.maxItems || 200;
        const entries = [];
        let n = 0;
        const add = (el, depth = 0, score = 0) => {
          n++;
          el.setAttribute('data-mbm', String(n));
          entries.push({ i: n, text: lineOf(el), depth, score });
        };

        if (opts.query) {
          // Word search over what a person would call the element: label, kind, placeholder, name, id, link.
          const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'for', 'on', 'in', 'and', 'or', 'with', 'at', 'is', 'my', 'this', 'that']);
          const words = clean(opts.query).toLowerCase().split(' ').filter((w) => w && !STOP.has(w));
          if (!words.length) return { error: 'query has no words to search for.' };
          // Other words people and sites use for the same thing. A synonym scores lower than the word itself.
          const SYN = {
            search: ['find', 'query', 'q', 'lookup'], find: ['search'], login: ['log in', 'sign in', 'signin'],
            signin: ['sign in', 'log in', 'login'], logout: ['log out', 'sign out'], signup: ['sign up', 'register', 'create account', 'join'],
            register: ['sign up', 'create account'], cart: ['basket', 'bag', 'trolley'], basket: ['cart', 'bag'],
            email: ['e-mail', 'mail'], password: ['passcode', 'pass'], username: ['user name', 'user', 'login', 'email'],
            next: ['continue', 'forward', 'more', '›', '»'], previous: ['prev', 'back', '‹', '«'], back: ['previous', 'prev'],
            close: ['dismiss', 'cancel', '×', '✕'], menu: ['navigation', 'nav', 'hamburger', 'more options'],
            submit: ['send', 'go', 'ok', 'done'], send: ['submit', 'post'], phone: ['tel', 'mobile', 'telephone'],
            settings: ['preferences', 'options', 'gear'], profile: ['account', 'avatar'], account: ['profile'],
            delete: ['remove', 'trash', 'bin'], remove: ['delete', 'trash'], add: ['new', 'create', '+'], new: ['add', 'create'],
            buy: ['purchase', 'checkout', 'order'], checkout: ['buy', 'pay'], dropdown: ['select', 'combobox', 'menu'],
            date: ['day', 'calendar'], upload: ['attach', 'choose file', 'browse'], download: ['save', 'export'],
            like: ['upvote', 'favorite', 'favourite', 'heart'], share: ['send to'], accept: ['agree', 'allow', 'ok'],
          };
          // Short words must start a word ('q' must not match every 'quote'); longer ones may sit inside an id like addToCart.
          const has = (hay, w) => (w.length < 4 && /^[a-z0-9]+$/.test(w) ? new RegExp('(^|[^a-z0-9])' + w).test(hay) : hay.includes(w));
          const kindWords = (el) => {
            const t = (el.type || '').toLowerCase();
            const role = el.getAttribute('role') || '';
            if (el.tagName === 'SELECT' || role === 'combobox') return 'dropdown select menu combobox';
            if (t === 'checkbox' || role === 'checkbox' || role === 'switch') return 'checkbox toggle switch';
            if (t === 'radio' || role === 'radio') return 'radio option';
            if (isTextField(el) || role === 'textbox' || role === 'searchbox') return 'input field box textbox text';
            if (el.tagName === 'A' || role === 'link') return 'link';
            return 'button';
          };
          const hits = [];
          for (const el of deepAll(INTERACTIVE)) {
            if (!visible(el)) continue;
            const label = labelOf(el).toLowerCase();
            const hay = [label, kindWords(el), el.tagName, el.getAttribute('type'), el.getAttribute('role'),
              el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('title'), el.name, el.id,
              (el.getAttribute('href') || '').slice(0, 200)].filter(Boolean).join(' ').toLowerCase();
            let score = 0;
            for (const w of words) {
              if (has(hay, w)) score += has(label, w) ? 2 : 1;
              else if ((SYN[w] || []).some((alt) => has(hay, alt))) score += 1;
            }
            if (!score) continue;
            if (label === words.join(' ')) score += 3;
            hits.push({ el, score });
          }
          hits.sort((a, b) => b.score - a.score); // stable: ties stay in page order
          hits.slice(0, max).forEach((h) => add(h.el, 0, h.score));
        } else if (opts.outline) {
          // The page's skeleton (landmarks and headings) with the interactive elements inside it.
          const LANDMARK = 'header,nav,main,aside,footer,form,dialog,[role=banner],[role=navigation],[role=main],' +
            '[role=complementary],[role=contentinfo],[role=form],[role=search],[role=dialog],[role=alertdialog],' +
            '[role=region][aria-label],[role=region][aria-labelledby],section[aria-label],section[aria-labelledby]';
          const HEADING = 'h1,h2,h3,h4,h5,h6,[role=heading]';
          let structs = 0;
          const walk = (root, depth) => {
            for (const el of root.children) {
              if (n >= max) return;
              let d = depth;
              if (el.matches(INTERACTIVE)) {
                if (visible(el)) add(el, depth);
              } else if (el.matches(HEADING)) {
                const t = clean(el.innerText).slice(0, 120);
                if (t && structs < 400 && visible(el)) {
                  const level = el.getAttribute('aria-level') || el.tagName.slice(1);
                  entries.push({ text: `${/^\d$/.test(level) ? 'h' + level : 'heading'} "${t}"`, depth });
                  structs++;
                }
              } else if (el.matches(LANDMARK)) {
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                if (structs < 400) {
                  const role = el.getAttribute('role') || el.tagName.toLowerCase();
                  const name = clean(el.getAttribute('aria-label') || byIds(el, 'aria-labelledby')).slice(0, 60);
                  entries.push({ text: `${role}${name ? ` "${name}"` : ''}`, depth });
                  structs++;
                  d = depth + 1;
                }
              }
              if (el.shadowRoot) walk(el.shadowRoot, d);
              walk(el, d);
            }
          };
          if (document.body) walk(document.body, 0);
        } else {
          for (const el of deepAll(INTERACTIVE)) {
            if (!visible(el)) continue;
            add(el);
            if (n >= max) break;
          }
        }
        return { title: document.title, url: location.href, captcha, entries };
      }

      case 'click': {
        const el = find();
        // Check the full text, not the 80-char label, so a card ending in "Submit clip" is caught.
        const fullText = `${el.innerText || ''} ${el.value || ''} ${el.getAttribute('aria-label') || ''}`;
        const isSubmit = (el.type === 'submit' && el.form) || risky(fullText);
        if (isSubmit && opts.confirm !== true) return blocked(describe(el));
        const what = describe(el); // before the click, which may change the text or remove the element
        el.scrollIntoView({ block: 'center' });
        pointAt(el);
        // A real click focuses fields, so press_keys can type into a field right after clicking it.
        if (isTextField(el) || el.tagName === 'SELECT') el.focus();
        el.click();
        return `clicked ${what}`;
      }

      case 'type': {
        const el = find();
        if (el.type === 'password' || /password/i.test(el.autocomplete || '')) {
          return { error: 'BLOCKED: password field. The user must type passwords themselves.' };
        }
        if (opts.submit && opts.confirm !== true) return blocked(`typing into ${describe(el)} with submit`);
        el.scrollIntoView({ block: 'center' });
        pointAt(el);
        el.focus();
        if (el.isContentEditable) {
          if (opts.clear) document.execCommand('selectAll');
          document.execCommand('insertText', false, opts.text);
        } else {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
            : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
            : HTMLInputElement.prototype;
          // Native setter so React and similar frameworks see the change.
          const setValue = Object.getOwnPropertyDescriptor(proto, 'value').set;
          setValue.call(el, (opts.clear ? '' : el.value) + opts.text);
          fireValue(el);
        }
        if (opts.submit) {
          if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
          else for (const type of ['keydown', 'keypress', 'keyup']) {
            el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          }
        }
        return `typed into ${describe(el)}${opts.submit ? ' and submitted' : ''}`;
      }

      // form_input: pick a dropdown option, tick a checkbox / radio / switch, or set any field's value.
      case 'set': {
        const el = find();
        el.scrollIntoView({ block: 'nearest' });
        pointAt(el);
        const v = opts.value;
        const t = (el.type || '').toLowerCase();
        const role = el.getAttribute('role') || '';
        if (t === 'password' || /password/i.test(el.autocomplete || '')) {
          return { error: 'BLOCKED: password field. The user must type passwords themselves.' };
        }
        const on = v === true || /^(true|on|yes|1|checked)$/i.test(String(v));
        if (el.tagName === 'SELECT') {
          const want = clean(v).toLowerCase();
          const options = [...el.options];
          const o = options.find((x) => x.value.toLowerCase() === want || clean(x.text).toLowerCase() === want) ||
            options.find((x) => clean(x.text).toLowerCase().includes(want));
          if (!o) {
            return { error: `No option "${v}" in ${describe(el)}. Options: ${options.slice(0, 40).map((x) => clean(x.text)).join(' | ')}` };
          }
          if (risky(o.text) && opts.confirm !== true) return blocked(`option "${clean(o.text)}"`);
          el.focus();
          el.value = o.value;
          fireValue(el);
          return `selected "${clean(o.text)}" in ${describe(el)}`;
        }
        if (t === 'checkbox' || t === 'radio' || /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role)) {
          const now = t === 'checkbox' || t === 'radio' ? el.checked : el.getAttribute('aria-checked') === 'true';
          if (now === on) return `${describe(el)} is already ${on ? 'checked' : 'unchecked'}`;
          if ((t === 'radio' || role === 'radio') && !on) return { error: 'A radio button cannot be unchecked; check another option instead.' };
          // Ticking "I agree to the terms" is consent, so it gets the submit guard.
          if (risky(labelOf(el)) && opts.confirm !== true) return blocked(describe(el));
          el.scrollIntoView({ block: 'center' });
          el.click(); // a click, not .checked = ..., so the page's own handlers run
          return `${on ? 'checked' : 'unchecked'} ${describe(el)}`;
        }
        if (t === 'file') return { error: 'Use upload_file for file inputs.' };
        if (el.isContentEditable) {
          el.focus();
          document.execCommand('selectAll');
          document.execCommand('insertText', false, String(v));
          return `set ${describe(el)} to "${String(v).slice(0, 60)}"`;
        }
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          el.focus();
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(v));
          fireValue(el);
          if (String(v) !== '' && el.value === '') return { error: `${describe(el)} did not accept "${v}" (wrong format for a ${t} field?).` };
          return `set ${describe(el)} to "${el.value.slice(0, 60)}"`;
        }
        return { error: `${describe(el)} is not a form field. Use click or type instead.` };
      }

      case 'hover': {
        const el = find();
        el.scrollIntoView({ block: 'center' });
        pointAt(el);
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        mouse(el, HOVER_EVENTS, x, y, { buttons: 0 });
        return { text: `hovered ${describe(el)}`, x, y };
      }

      // click_at / hover / drag at a screenshot point without the DevTools protocol (Firefox / Zen).
      case 'point': return (async () => {
        try {
          const at = elementAt(opts.x, opts.y);
          if (at.error) return at;
          const { el, x, y } = at;
          const target = clickableOf(el);
          const text = clean(target.innerText || target.value || target.getAttribute('aria-label') || '').slice(0, 200);
          const label = `${target.tagName.toLowerCase()} "${text.slice(0, 80)}"`;
          if (opts.mode === 'hover') {
            mouse(el, HOVER_EVENTS, x, y, { buttons: 0 });
            return `hovered ${label} at (${opts.x}, ${opts.y})`;
          }
          const button = opts.button || 'left';
          const clicks = opts.clicks || 1;
          const code = { left: 0, middle: 1, right: 2 }[button];
          const held = { left: 1, middle: 4, right: 2 }[button];
          const m = opts.modifiers || 0;
          const mods = { altKey: !!(m & 1), ctrlKey: !!(m & 2), metaKey: !!(m & 4), shiftKey: !!(m & 8) };
          // A right click opens a context menu and activates nothing, so it skips the submit guard.
          if (button !== 'right' && ((target.type === 'submit' && target.form) || risky(text)) && opts.confirm !== true) {
            return blocked(label);
          }
          mouse(el, HOVER_EVENTS, x, y, { buttons: 0, ...mods });
          for (let n = 1; n <= clicks; n++) {
            mouse(el, ['pointerdown', 'mousedown'], x, y, { button: code, buttons: held, detail: n, ...mods });
            if (n === 1) {
              // A real mousedown moves focus to the nearest focusable element.
              let f = el;
              while (f && !(f.tabIndex >= 0 || f.isContentEditable)) f = f.parentElement || (f.getRootNode && f.getRootNode().host) || null;
              if (f && f.focus) f.focus();
            }
            if (opts.holdMs > 0 && clicks === 1) await sleep(opts.holdMs);
            mouse(el, ['pointerup', 'mouseup'], x, y, { button: code, buttons: 0, detail: n, ...mods });
            if (button === 'left') mouse(el, ['click'], x, y, { button: 0, buttons: 0, detail: n, ...mods });
            else if (button === 'middle') mouse(el, ['auxclick'], x, y, { button: 1, buttons: 0, detail: n, ...mods });
            else mouse(el, ['contextmenu'], x, y, { button: 2, buttons: 0, detail: n, ...mods });
          }
          if (button === 'left' && clicks >= 2) {
            mouse(el, ['dblclick'], x, y, { button: 0, buttons: 0, detail: 2, ...mods });
            // What a double / triple click selects: a field's text, or the word / paragraph under the point.
            const field = activeEl();
            if (field && isTextField(field) && !field.isContentEditable && typeof field.select === 'function' && clicks === 3) {
              field.select();
            } else if (!isTextField(el) || el.isContentEditable) {
              const sel = getSelection();
              if (clicks === 3) {
                let block = el;
                while (block && block.parentElement && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
                sel.selectAllChildren(block);
              } else if (document.caretPositionFromPoint || document.caretRangeFromPoint) {
                const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
                const node = pos ? pos.offsetNode : document.caretRangeFromPoint(x, y)?.startContainer;
                const off = pos ? pos.offset : document.caretRangeFromPoint(x, y)?.startOffset;
                if (node && node.nodeType === 3) {
                  const s = node.data;
                  let a = off;
                  let b = off;
                  while (a > 0 && /\w/.test(s[a - 1])) a--;
                  while (b < s.length && /\w/.test(s[b])) b++;
                  if (b > a) {
                    const r = document.createRange();
                    r.setStart(node, a);
                    r.setEnd(node, b);
                    sel.removeAllRanges();
                    sel.addRange(r);
                  }
                }
              }
            }
          }
          const word = opts.holdMs > 0 && clicks === 1 ? `held ${opts.holdMs} ms on`
            : `${['', '', 'double-', 'triple-'][clicks] || ''}${button === 'left' ? '' : button + '-'}clicked`;
          return `${word} ${label} at (${opts.x}, ${opts.y})`;
        } catch (e) {
          return { error: String(e?.message || e) };
        }
      })();

      // drag without the DevTools protocol (Firefox / Zen): pointer and mouse moves for sliders and
      // sortable lists, plus HTML5 drag events when the source is draggable.
      case 'drag': return (async () => {
        try {
          const from = elementAt(opts.from[0], opts.from[1]);
          if (from.error) return from;
          const to = elementAt(opts.to[0], opts.to[1]);
          if (to.error) return to;
          const src = clickableOf(from.el);
          const label = `${src.tagName.toLowerCase()} "${clean(src.innerText || src.getAttribute('aria-label') || '').slice(0, 80)}"`;
          if (risky(clean(src.innerText || src.getAttribute('aria-label') || '')) && opts.confirm !== true) return blocked(`dragging ${label}`);
          mouse(from.el, HOVER_EVENTS, from.x, from.y, { buttons: 0 });
          mouse(from.el, ['pointerdown', 'mousedown'], from.x, from.y, { buttons: 1, detail: 1 });
          const draggable = from.el.closest ? from.el.closest('[draggable=true],a[href],img') : null;
          const dt = draggable ? new DataTransfer() : null;
          if (dt) draggable.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: from.x, clientY: from.y }));
          let over = from.el;
          for (let i = 1; i <= opts.steps; i++) {
            const x = from.x + ((to.x - from.x) * i) / opts.steps;
            const y = from.y + ((to.y - from.y) * i) / opts.steps;
            const here = elementAt(x * (window.devicePixelRatio || 1), y * (window.devicePixelRatio || 1)).el || over;
            // Pointer capture: the element that got pointerdown keeps receiving the moves.
            mouse(from.el, ['pointermove', 'mousemove'], x, y, { buttons: 1 });
            if (here !== from.el) mouse(here, ['pointermove', 'mousemove'], x, y, { buttons: 1 });
            if (dt) {
              if (here !== over) here.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: x, clientY: y }));
              here.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: x, clientY: y }));
            }
            over = here;
            await sleep(16);
          }
          if (dt) {
            to.el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: to.x, clientY: to.y }));
            draggable.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: to.x, clientY: to.y }));
          }
          mouse(from.el, ['pointerup'], to.x, to.y, { buttons: 0 });
          mouse(to.el, ['mouseup'], to.x, to.y, { buttons: 0 });
          return `dragged ${label} from (${opts.from.join(', ')}) to (${opts.to.join(', ')})${dt ? ' (drag and drop)' : ''}`;
        } catch (e) {
          return { error: String(e?.message || e) };
        }
      })();

      case 'scrollTo': {
        const el = find();
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        pointAt(el);
        const r = el.getBoundingClientRect();
        return `scrolled ${describe(el)} into view (now at y ${Math.round(r.top)} of ${innerHeight} CSS px)`;
      }

      case 'focusInfo': {
        const a = activeEl();
        return {
          focus: document.hasFocus(),
          tag: a ? a.tagName : null,
          password: isPassword(a),
        };
      }

      // press_keys without the DevTools protocol (Firefox / Zen): keyboard events go to the focused
      // element, and when the page does not cancel them the browser's default action is applied here.
      case 'keys': return (async () => {
        const done = [];
        try {
          if (opts.text) {
            const el = activeEl();
            if (!isTextField(el)) {
              return { error: 'No text field is focused. Click the field first (click, click_at or type), then press_keys.' };
            }
            insertText(el, opts.text);
            done.push(`typed ${opts.text.length} characters`);
          }
          const moveFocus = (dir) => {
            const list = deepAll('a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex],' +
              '[contenteditable=""],[contenteditable=true]').filter((e) => e.tabIndex >= 0 && !e.disabled && visible(e));
            if (!list.length) return;
            const i = list.indexOf(activeEl());
            const next = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
            list[next].focus();
          };
          const caret = (el, name) => {
            const len = el.value.length;
            const s = el.selectionStart;
            const e = el.selectionEnd;
            const pos = name === 'Home' ? 0 : name === 'End' ? len
              : name === 'ArrowLeft' ? Math.max(0, (s === e ? s - 1 : s)) : Math.min(len, (s === e ? e + 1 : e));
            el.setSelectionRange(pos, pos);
          };
          opts.keys.forEach((k, idx) => {
            const el = activeEl() || document.body;
            // Checked at every key: an earlier key (Tab, a shortcut...) may have moved focus to a password field.
            if ((k.key === 'Backspace' || k.key === 'Delete' || (k.text && k.key !== 'Enter')) && isPassword(el)) {
              throw new Error(PASSWORD_BLOCKED);
            }
            const mods = { altKey: !!(k.modifiers & 1), ctrlKey: !!(k.modifiers & 2), metaKey: !!(k.modifiers & 4), shiftKey: !!(k.modifiers & 8) };
            const init = { key: k.key, code: k.code || '', keyCode: k.vk, which: k.vk, bubbles: true, cancelable: true, composed: true, ...mods };
            const go = el.dispatchEvent(new KeyboardEvent('keydown', init));
            if (go) {
              const ctrl = mods.ctrlKey || mods.metaKey;
              const name = k.key;
              const role = el.getAttribute ? el.getAttribute('role') || '' : '';
              if (ctrl && name.toLowerCase() === 'a') {
                if (typeof el.select === 'function') el.select(); else document.execCommand('selectAll');
              } else if (name === 'Enter') {
                if (el.tagName === 'TEXTAREA') insertText(el, '\n');
                else if (el.isContentEditable) document.execCommand('insertParagraph');
                else if (/^(BUTTON|A|SUMMARY)$/.test(el.tagName) || /button|link|menuitem|option|tab/.test(role)) el.click();
                else if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
              } else if (name === 'Tab') {
                moveFocus(mods.shiftKey ? -1 : 1);
              } else if (name === 'Backspace') {
                document.execCommand('delete');
              } else if (name === 'Delete') {
                document.execCommand('forwardDelete');
              } else if (name === ' ' && !isTextField(el)) {
                if (/^(BUTTON|SUMMARY)$/.test(el.tagName) || /^(checkbox|radio)$/.test(el.type || '') ||
                  /button|checkbox|switch|radio|tab|menuitem|option/.test(role)) el.click();
              } else if (el.tagName === 'SELECT' && /^Arrow(Up|Down)$/.test(name)) {
                const i = el.selectedIndex + (name === 'ArrowDown' ? 1 : -1);
                if (i >= 0 && i < el.options.length) { el.selectedIndex = i; fireValue(el); }
              } else if (/^(ArrowLeft|ArrowRight|Home|End)$/.test(name) && isTextField(el) && !el.isContentEditable) {
                try { caret(el, name); } catch {} // email / number fields have no caret API
              } else if (k.text && !ctrl && !mods.altKey && isTextField(el)) {
                insertText(el, k.text);
              }
            }
            (activeEl() || document.body).dispatchEvent(new KeyboardEvent('keyup', init));
            done.push(opts.names[idx]);
          });
          await sleep(50);
          return done.length ? `pressed: ${done.join(', ')}` : 'nothing to press';
        } catch (e) {
          const msg = String(e?.message || e);
          return { error: done.length ? `${msg} Stopped after: ${done.join(', ')}.` : msg };
        }
      })();

      // upload_file without the DevTools protocol (Firefox / Zen): File objects built from bytes the server sent.
      case 'upload': {
        const sel = opts.selector || 'input[type=file]';
        const el = deepOne(sel);
        if (!el) return { error: `No element matches ${sel} in the top frame` };
        if (el.tagName !== 'INPUT' || el.type !== 'file') return { error: `${sel} is ${el.tagName.toLowerCase()}, not a file input` };
        const dt = new DataTransfer();
        for (const f of opts.files) {
          const bin = atob(f.data);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream' }));
        }
        el.files = dt.files;
        fireValue(el);
        return `attached ${opts.files.length} file(s) to ${sel}: ${opts.files.map((f) => f.name).join(', ')}`;
      }

      case 'scroll': {
        // Scroll the page, or the biggest scrollable panel when the page itself does not scroll.
        // With x, y: the nearest scrollable panel under that screenshot point.
        let box = document.scrollingElement || document.documentElement;
        if (opts.x != null && opts.y != null) {
          const at = elementAt(opts.x, opts.y);
          if (at.error) return at;
          let t = at.el;
          while (t && t !== document.documentElement) {
            if (t.scrollHeight - t.clientHeight > 1 && /(auto|scroll|overlay)/.test(getComputedStyle(t).overflowY)) break;
            t = t.parentElement || (t.getRootNode && t.getRootNode().host) || null;
          }
          if (t && t !== document.documentElement && t !== document.body) box = t;
        } else if (box.scrollHeight - box.clientHeight < 10) {
          let best = null;
          let room = 10;
          for (const el of document.querySelectorAll('body *')) {
            const extra = el.scrollHeight - el.clientHeight;
            if (extra > room && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && visible(el)) {
              best = el;
              room = extra;
            }
          }
          if (!best) return 'nothing to scroll';
          box = best;
        }
        const step = box.clientHeight * 0.8 * (opts.pages || 1);
        if (opts.direction === 'top') box.scrollTop = 0;
        else if (opts.direction === 'bottom') box.scrollTop = box.scrollHeight;
        else box.scrollTop += opts.direction === 'up' ? -step : step;
        return `${location.hostname}: scrolled to ${Math.round(box.scrollTop)} of ${box.scrollHeight - box.clientHeight}`;
      }
    }
    return { error: `Unknown page action: ${action}` };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}
