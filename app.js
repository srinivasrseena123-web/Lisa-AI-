(() => {
const raw = window.__API_BASE__ || '';
const local = ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
const API = raw.startsWith('__PORT_') ? (local ? 'http://localhost:8000' : '') : raw;
const $ = s => document.querySelector(s);
const root = document.documentElement;
const msgsEl = $('#msgs'), input = $('#input'), form = $('#form'), sendBtn = $('#sendBtn'),
      welcome = $('#welcome'), scroller = $('#scroll'), liveBadge = $('.live');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------------- API ---------------- */
async function api(path, opts = {}) {
  if (!API) throw new Error('The AI service is not connected.');
  const res = await fetch(API + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers||{}) },
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
  if (!res.ok) { let m = 'Error ' + res.status; try { const j = await res.json(); m = j.detail || m; } catch {} throw new Error(m); }
  return res.json();
}

/* ---------------- Settings state ---------------- */
const ACCENTS = { Terracotta:'#c4552d', Blue:'#2f6fdb', Green:'#2f8f5b', Purple:'#7a4fd6', Pink:'#d43f7f', Teal:'#13868a', Amber:'#c98a12' };
const DEFAULTS = { theme:'system', accent:'Terracotta', fontSize:17, language:'Auto', length:'normal', enterSend:true,
  notifySound:true, notifyToast:true, notifyImage:true, autoRead:false, voiceRate:1, safe:true, code:false,
  saveHistory:true, pinHash:'', adsPersonal:false };
let S = { ...DEFAULTS };
let saveTimer;
function saveSettings(){ clearTimeout(saveTimer); saveTimer = setTimeout(() => api('/api/settings', {method:'PUT', body:S}).catch(()=>{}), 400); }
function set(k, v){ S[k] = v; applySettings(); saveSettings(); }
const sysDark = matchMedia('(prefers-color-scheme: dark)');
function applySettings(){
  root.dataset.theme = S.theme === 'system' ? (sysDark.matches ? 'dark' : 'light') : S.theme;
  root.style.setProperty('--accent', ACCENTS[S.accent] || ACCENTS.Terracotta);
  root.style.setProperty('--fs', S.fontSize + 'px');
}
sysDark.addEventListener?.('change', applySettings);
const hash = s => { let h = 2166136261; for (const c of 'lisa:' + s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };

/* ---------------- Toast / sound ---------------- */
let toastT;
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(()=>t.classList.remove('show'), 2400); }
function ding(){
  try { const ac = new (window.AudioContext||window.webkitAudioContext)(); const o = ac.createOscillator(), g = ac.createGain();
    o.type='sine'; o.frequency.setValueAtTime(880, ac.currentTime); o.frequency.setValueAtTime(1320, ac.currentTime + .09);
    g.gain.setValueAtTime(.0001, ac.currentTime); g.gain.exponentialRampToValueAtTime(.15, ac.currentTime+.02); g.gain.exponentialRampToValueAtTime(.0001, ac.currentTime+.35);
    o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime+.4); } catch {}
}
function notify(kind, msg){
  if (kind === 'image' && !S.notifyImage) return;
  if (S.notifySound) ding();
  if (S.notifyToast && (kind === 'image' || document.hidden || !$('#settings').hidden)) toast(msg);
}

/* ---------------- Markdown ---------------- */
function mdInline(src){
  const lines = src.split('\n'); let html = '', list = null, sub = false, n = 0;
  const inline = t => t.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+)`/g,'<code>$1</code>').replace(/(^|[^*])\*([^*]+)\*/g,'$1$2');
  const closeSub = () => { if (sub){ html += '</ul></li>'; sub = false; } };
  const close = () => { closeSub(); if (list){ html += `</${list}>`; list = null; } };
  for (const l of lines){
    let m;
    if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))){ closeSub(); if(list!=='ol'){close(); html+=`<ol start="${n+1}">`; list='ol';} n++; html+=`<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^(\s*)[-*•]\s+(.*)/))){
      if (list==='ol'){ if(!sub){ html = html.replace(/<\/li>$/, ''); html+='<ul>'; sub=true; } html+=`<li>${inline(m[2])}</li>`; }
      else { if(list!=='ul'){close();html+='<ul>';list='ul';} html+=`<li>${inline(m[2])}</li>`; }
    }
    else if ((m = l.match(/^#{1,6}\s+(.*)/))){ close(); n=0; html+=`<h4>${inline(m[1])}</h4>`; }
    else if (l.trim()===''){ if (list!=='ol') close(); }
    else { close(); if(!/^\s/.test(l)) n=0; html+=`<p>${inline(l)}</p>`; }
  }
  close(); return html;
}
function md(src){
  const parts = esc(src).split(/```/); let html = '';
  parts.forEach((p, i) => {
    if (i % 2 === 0) html += mdInline(p);
    else { const nl = p.indexOf('\n'); const lang = nl > -1 ? p.slice(0, nl).trim() : ''; const code = nl > -1 ? p.slice(nl+1) : p;
      html += `<pre><span class="cl">${lang || 'code'}</span><button class="cp" type="button">Copy</button><code>${code.replace(/\n$/,'')}</code></pre>`; }
  });
  return html;
}
msgsEl.addEventListener('click', async e => {
  const b = e.target.closest('.cp'); if (!b) return;
  const code = b.parentElement.querySelector('code').textContent;
  try { await navigator.clipboard.writeText(code); b.textContent = 'Copied'; } catch { const r = document.createRange(); r.selectNodeContents(b.parentElement.querySelector('code')); getSelection().removeAllRanges(); getSelection().addRange(r); b.textContent = 'Selected'; }
  setTimeout(() => b.textContent = 'Copy', 1600);
});

/* ---------------- Chat ---------------- */
let history = [], chatId = null, projectId = null, projectName = '', busy = false;
const down = () => { scroller.scrollTop = scroller.scrollHeight; };
function addUser(text){ const d = document.createElement('div'); d.className = 'msg user'; d.textContent = text; msgsEl.append(d); }
function addAI(content){
  const d = document.createElement('div'); d.className = 'msg ai';
  d.innerHTML = '<div class="body">' + (content ? md(content) : '<span class="typing"><i></i><i></i><i></i></span>') + '</div>';
  msgsEl.append(d); if (content) addActions(d, content); return d;
}
function addActions(wrap, text){
  const a = document.createElement('div'); a.className = 'acts';
  a.innerHTML = '<button data-a="speak">Read aloud</button><button data-a="copy">Copy</button>';
  a.querySelector('[data-a=speak]').onclick = e => speak(text, e.currentTarget);
  a.querySelector('[data-a=copy]').onclick = async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(text); b.textContent='Copied'; }
    catch { const r=document.createRange(); r.selectNodeContents(wrap.querySelector('.body')); getSelection().removeAllRanges(); getSelection().addRange(r); b.textContent='Selected'; }
    setTimeout(()=>b.textContent='Copy',1800);
  };
  wrap.append(a);
}
function speechLang(text){
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN'; if (/[\u0C80-\u0CFF]/.test(text)) return 'kn-IN';
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta-IN'; if (/[\u0C00-\u0C7F]/.test(text)) return 'te-IN';
  if (/[\u0D00-\u0D7F]/.test(text)) return 'ml-IN'; if (/[\u0980-\u09FF]/.test(text)) return 'bn-IN'; return 'en-IN';
}
function speak(text, btn){
  if (!('speechSynthesis' in window)) { if (btn) btn.textContent='Not supported'; return; }
  if (speechSynthesis.speaking){ speechSynthesis.cancel(); if (btn) btn.textContent='Read aloud'; return; }
  const u = new SpeechSynthesisUtterance(text.replace(/```[\s\S]*?```/g,' ').replace(/[*#`]/g,''));
  u.lang = speechLang(text); u.rate = S.voiceRate; u.onend = () => { if (btn) btn.textContent='Read aloud'; };
  speechSynthesis.speak(u); if (btn) btn.textContent='Stop';
}
function resetChat(){ history=[]; chatId=null; msgsEl.innerHTML=''; welcome.style.display=''; setTimeout(loadRecent, 0); window.speechSynthesis?.cancel(); }
function setProject(id, name){ projectId = id; projectName = name || ''; const c = $('#projChip'); c.hidden = !id; c.querySelector('span').textContent = id ? 'Project: ' + name : ''; }
$('#projChip button').onclick = () => { setProject(null); resetChat(); toast('Left the project'); };

async function persistChat(){
  if (!S.saveHistory || !history.length) return;
  try { const r = await api('/api/chats', {method:'POST', body:{ id: chatId, title: history[0].content.slice(0, 70), messages: history, project_id: projectId }}); chatId = r.id; } catch {}
}
async function openChat(id){
  try { const c = await api('/api/chats/' + id); resetChat(); chatId = c.id; history = c.messages;
    if (c.project_id) { const ps = await api('/api/projects'); const p = ps.find(x => x.id === c.project_id); setProject(p ? p.id : null, p?.name); } else setProject(null);
    welcome.style.display = 'none';
    for (const m of history) m.role === 'user' ? addUser(m.content) : addAI(m.content);
    closeSettings(); setTimeout(down, 50);
  } catch (e) { toast('Could not open chat'); }
}

async function send(text){
  text = text.trim(); if (!text || busy) return;
  busy = true; sendBtn.disabled = true; welcome.style.display = 'none';
  addUser(text); history.push({role:'user', content:text});
  input.value=''; grow();
  const wrap = addAI(), body = wrap.querySelector('.body'); down();
  let out = '';
  try {
    if (!API) throw new Error('The AI service is not connected.');
    const res = await fetch(API + '/api/chat', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({messages:history, project_id: projectId, settings:{language:S.language, length:S.length, safe:S.safe, code:S.code}})});
    if (!res.ok || !res.body) throw new Error('Server error ' + res.status);
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    body.classList.add('cursor');
    while (true){
      const {value, done} = await reader.read(); if (done) break;
      buf += dec.decode(value, {stream:true});
      const parts = buf.split('\n\n'); buf = parts.pop();
      for (const p of parts){
        const line = p.replace(/^data: ?/, '');
        if (line === '[DONE]') continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.error) throw new Error(j.error);
        if (j.t){ out += j.t; body.innerHTML = md(out); }
      }
      down();
    }
    body.classList.remove('cursor');
    if (!out) throw new Error('No answer received.');
    history.push({role:'assistant', content:out});
    addActions(wrap, out); liveBadge.classList.remove('off');
    notify('reply', 'Lisa replied');
    if (S.autoRead) speak(out, wrap.querySelector('[data-a=speak]'));
    persistChat();
  } catch (e){
    body.classList.remove('cursor');
    body.innerHTML = (out ? md(out) : '') + `<p class="err">Sorry, something went wrong. Please try again. (${esc(e.message||'error')})</p>`;
    history.pop();
  }
  busy = false; sendBtn.disabled = false; down(); input.focus();
}
function grow(){ input.style.height='auto'; input.style.height=Math.min(input.scrollHeight,160)+'px'; }
input.addEventListener('input', grow);
input.addEventListener('keydown', e => { if (e.key==='Enter' && !e.shiftKey && S.enterSend){ e.preventDefault(); send(input.value); } });
form.addEventListener('submit', e => { e.preventDefault(); send(input.value); });
$('#newBtn').onclick = () => { resetChat(); input.focus(); };
$('#seeAll').onclick = () => openSettings('history');
async function loadRecent(){
  const box = $('#recent');
  if (!API) return;
  try {
    const chats = (await api('/api/chats')).slice(0, 4);
    box.hidden = !chats.length;
    $('#recentList').innerHTML = chats.map(c => `<div class="listrow" role="button" tabindex="0" data-id="${c.id}"><span class="ic">${ICON.history}</span><div class="t"><b>${esc(c.title)}</b><small>${fmtDate(c.updated)}</small></div></div>`).join('');
    $('#recentList').querySelectorAll('.listrow').forEach(r => { r.onclick = () => openChat(r.dataset.id); r.onkeydown = e => { if (e.key === 'Enter') openChat(r.dataset.id); }; });
  } catch {}
}

/* Voice input */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition, mic = $('#micBtn');
const LANG_CODES = { English:'en-IN', Hindi:'hi-IN', Kannada:'kn-IN', Tamil:'ta-IN', Telugu:'te-IN', Malayalam:'ml-IN', Marathi:'mr-IN', Bengali:'bn-IN' };
if (!SR) mic.style.display='none';
else {
  let rec = null;
  mic.onclick = () => {
    if (rec){ rec.stop(); return; }
    try {
      rec = new SR(); rec.lang = LANG_CODES[S.language] || 'en-IN'; rec.interimResults = true;
      rec.onresult = e => { input.value = Array.from(e.results).map(r=>r[0].transcript).join(''); grow(); };
      rec.onend = () => { mic.classList.remove('on'); rec=null; if (input.value.trim()) send(input.value); };
      rec.onerror = () => { mic.classList.remove('on'); rec=null; toast('Voice input is not available here'); };
      rec.start(); mic.classList.add('on');
    } catch { mic.style.display='none'; }
  };
}

/* ---------------- Settings UI ---------------- */
const I = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
const ICON = {
  image: I('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>'),
  library: I('<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16 5 3.8-1 2.2 15.5-3.8 1z"/>'),
  projects: I('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  palette: I('<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.5-.8 1.5-1.5 0-1-.8-1.4-.8-2.3 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
  general: I('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9 7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>'),
  bell: I('<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>'),
  voice: I('<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>'),
  safety: I('<path d="M12 3 4 6v6c0 5 3.4 8.3 8 9 4.6-.7 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>'),
  security: I('<path d="M12 3 4 6v6c0 5 3.4 8.3 8 9 4.6-.7 8-4 8-9V6z"/><circle cx="12" cy="10" r="2.5"/><path d="M8 16.5c.8-1.6 2.3-2.5 4-2.5s3.2.9 4 2.5"/>'),
  code: I('<path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><path d="m8 10 2 2-2 2M13 14h3"/>'),
  storage: I('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 12h18M7 9h.01"/>'),
  privacy: I('<path d="M12 3 4 6v6c0 5 3.4 8.3 8 9 4.6-.7 8-4 8-9V6z"/><rect x="9" y="10" width="6" height="5" rx="1"/><path d="M10 10V9a2 2 0 0 1 4 0v1"/>'),
  history: I('<ellipse cx="10" cy="5" rx="7" ry="2.5"/><path d="M3 5v6c0 1.4 3.1 2.5 7 2.5M3 11v6c0 1.4 3.1 2.5 7 2.5M17 5v4"/><circle cx="17.5" cy="16.5" r="3.5"/><path d="M17.5 15v1.5l1 1"/>'),
  ads: I('<path d="M3 10v4a1 1 0 0 0 1 1h3l6 4V5L7 9H4a1 1 0 0 0-1 1z"/><path d="M17 9a4 4 0 0 1 0 6"/>'),
  bug: I('<rect x="7" y="8" width="10" height="12" rx="5"/><path d="M9 8V6a3 3 0 0 1 6 0v2M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2M12 11v9"/>'),
  about: I('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>'),
  logout: I('<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M3 12h11M7 8l-4 4 4 4"/>'),
  trash: I('<path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3"/>'),
};
const chev = '<svg class="chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m9 6 6 6-6 6"/></svg>';
const row = (id, icon, label, opts = {}) => `<button class="row ${opts.cls||''}" data-go="${id}" data-k="${esc((label + ' ' + (opts.k||'')).toLowerCase())}"><span class="ic">${ICON[icon]}</span><span class="lbl">${label}${opts.sub?`<small>${opts.sub}</small>`:''}</span>${opts.val?`<span class="val">${opts.val}</span>`:''}${opts.noChev?'':chev}</button>`;
const toggle = (key, label, sub, disabled) => `<label class="row"><span class="lbl">${label}${sub?`<small>${sub}</small>`:''}</span><span class="toggle"><input type="checkbox" data-set="${key}" ${S[key]?'checked':''} ${disabled?'disabled':''}><span></span></span></label>`;
const seg = (key, label, opts) => `<div class="sub"><div class="lbl" style="margin-bottom:8px">${label}</div><div class="seg" data-seg="${key}">${opts.map(([v,t])=>`<button type="button" data-v="${v}" class="${String(S[key])===String(v)?'on':''}">${t}</button>`).join('')}</div></div>`;

const sheet = $('#settings'), body = $('#setBody'), titleEl = $('#setTitle'), searchBox = $('#setSearch'), query = $('#setQuery');
let stack = [];
function openSettings(page = 'main'){ sheet.hidden = false; stack = []; go(page); }
function closeSettings(){ sheet.hidden = true; stack = []; }
function go(page, arg){ stack.push([page, arg]); render(); }
function back(){ stack.pop(); if (!stack.length) closeSettings(); else render(); }
$('#settingsBtn').onclick = () => openSettings();
$('#setBack').onclick = back;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#viewer').hidden) $('#viewer').hidden = true; else if (!sheet.hidden) back(); } });

function render(){
  const [page, arg] = stack[stack.length - 1];
  const P = PAGES[page];
  titleEl.textContent = typeof P.title === 'function' ? P.title(arg) : P.title;
  searchBox.hidden = page !== 'main';
  body.innerHTML = `<div class="page">${P.html(arg)}</div>`;
  body.scrollTop = 0;
  bindCommon();
  P.init && P.init(arg);
}
function bindCommon(){
  body.querySelectorAll('[data-go]').forEach(b => b.onclick = () => b.dataset.go === 'logout' ? logout() : go(b.dataset.go));
  body.querySelectorAll('[data-set]').forEach(c => c.onchange = () => { set(c.dataset.set, c.checked); if (c.dataset.set==='code') toast(c.checked ? 'Code mode on' : 'Code mode off'); });
  body.querySelectorAll('[data-seg]').forEach(g => g.querySelectorAll('button').forEach(b => b.onclick = () => {
    const k = g.dataset.seg; let v = b.dataset.v; if (typeof DEFAULTS[k] === 'number') v = Number(v);
    set(k, v); g.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  }));
}
query.addEventListener('input', () => {
  const q = query.value.trim().toLowerCase();
  body.querySelectorAll('.group').forEach(g => {
    let any = false;
    g.querySelectorAll('[data-k]').forEach(r => { const hit = !q || r.dataset.k.includes(q); r.hidden = !hit; any ||= hit; });
    g.hidden = !any;
  });
  const none = [...body.querySelectorAll('.group')].every(g => g.hidden);
  let e = body.querySelector('.nores'); if (none && !e){ e = document.createElement('p'); e.className='empty nores'; e.textContent='No settings match your search.'; body.firstChild.append(e);} else if (!none && e) e.remove();
});

const fmtBytes = b => b < 1024 ? b + ' B' : b < 1048576 ? (b/1024).toFixed(1) + ' KB' : (b/1048576).toFixed(1) + ' MB';
const fmtDate = t => new Date(t*1000).toLocaleDateString(undefined, {day:'numeric', month:'short'}) + ', ' + new Date(t*1000).toLocaleTimeString(undefined, {hour:'numeric', minute:'2-digit'});
const imgURL = id => API + '/api/images/' + id + '.png';
function showImage(id){ const v = $('#viewer'); v.querySelector('img').src = imgURL(id); v.querySelector('a').href = imgURL(id) + '?download=1'; v.hidden = false; }
$('#viewer button').onclick = () => $('#viewer').hidden = true;
$('#viewer').onclick = e => { if (e.target.id === 'viewer') $('#viewer').hidden = true; };

const PAGES = {
  main: { title: 'Settings', html: () => `
    <div class="group">
      ${row('imagegen','image','Image generator',{sub:'Create pictures from words', k:'picture create art draw'})}
      ${row('library','library','Library',{sub:'Your saved images', k:'images gallery saved'})}
      ${row('projects','projects','Projects',{sub:'Group chats with custom instructions', k:'folder workspace'})}
      ${row('history','history','History',{sub:'See and search your past chats', k:'search history chats past export delete data'})}
    </div>
    <div class="group">
      <div class="sub" data-k="appearance theme dark mode light mode night"><div class="row" style="padding:0 0 10px;min-height:0"><span class="ic">${ICON.general}</span><span class="lbl">Appearance</span></div>
        <div class="seg" data-seg="theme">${[['system','System'],['light','Light mode'],['dark','Dark mode']].map(([v,t])=>`<button type="button" data-v="${v}" class="${S.theme===v?'on':''}">${t}</button>`).join('')}</div></div>
      <button class="row" data-go="accent" data-k="accent color colour theme"><span class="ic">${ICON.palette}</span><span class="lbl">Accent color</span><span class="val"><i class="swatch" style="background:var(--accent)"></i>${S.accent}</span>${chev}</button>
    </div>
    <div class="group">
      ${row('general','general','General',{k:'theme dark light text size language length enter'})}
      ${row('notifications','bell','Notifications',{k:'sound alert pop-up'})}
      ${row('voice','voice','Voice',{k:'read aloud speech speed microphone'})}
      ${row('safety','safety','Safety',{k:'safe mode family children'})}
      ${row('security','security','Security and login',{k:'pin lock password'})}
      ${row('codex','code','Codex',{sub:'Code mode for programming help', k:'code programming developer'})}
      ${row('storage','storage','Storage',{k:'space usage clear'})}
      ${row('privacy','privacy','Privacy center',{k:'data delete history save'})}
      ${row('ads','ads','Ads controls',{k:'advertising personalised'})}
      ${row('bug','bug','Report bug',{cls:'accent', noChev:true, k:'problem feedback issue'})}
      ${row('about','about','About',{k:'version info model'})}
    </div>
    <div class="group">${row('logout','logout','Log out',{cls:'danger', noChev:true, k:'sign out exit'})}</div>`,
    init(){ query.value = ''; }
  },

  imagegen: { title: 'Image generator', html: () => `
    <div class="stack">
      <textarea id="igPrompt" class="field" rows="3" placeholder="Describe the picture you want, e.g. A peacock dancing in the rain, bright colours"></textarea>
      <div class="glabel">Shape</div>
      <div class="seg" id="igAspect"><button data-v="1:1" class="on">Square</button><button data-v="3:4">Portrait</button><button data-v="16:9">Wide</button><button data-v="9:16">Tall</button></div>
      <div class="glabel">Style</div>
      <div class="chips" id="igStyle">${['None','Photo','Illustration','Cartoon','Anime','3D render','Watercolor','Pixel art','Indian folk art'].map((s,i)=>`<button data-v="${s}" class="${i?'':'on'}">${s}</button>`).join('')}</div>
      <button id="igGo" class="btn" style="margin-top:6px">Generate image</button>
      <div id="igOut"></div>
      <p class="info">Each image uses AI credits and can take up to a minute. ${S.safe ? 'Safe mode is on, so images stay family-friendly.' : ''}</p>
    </div>`,
    init(){
      let aspect = '1:1', style = 'None';
      const pick = (sel, cb) => $(sel).querySelectorAll('button').forEach(b => b.onclick = () => { $(sel).querySelectorAll('button').forEach(x=>x.classList.toggle('on', x===b)); cb(b.dataset.v); });
      pick('#igAspect', v => aspect = v); pick('#igStyle', v => style = v);
      const pre = sessionPrompt; sessionPrompt = ''; if (pre) $('#igPrompt').value = pre;
      $('#igGo').onclick = async () => {
        const prompt = $('#igPrompt').value.trim(); if (!prompt) { $('#igPrompt').focus(); toast('Describe your picture first'); return; }
        const btn = $('#igGo'), out = $('#igOut'); btn.disabled = true; btn.textContent = 'Creating your image…';
        out.innerHTML = `<div class="gen-out" style="aspect-ratio:${aspect.replace(':','/')}"><div class="shimmer"></div><div class="gen-wait">Lisa is painting your picture…</div></div>`;
        try {
          const r = await api('/api/images', {method:'POST', body:{prompt, aspect, style, safe:S.safe}});
          out.innerHTML = `<div class="gen-out"><img src="${imgURL(r.id)}" alt="${esc(prompt)}"></div>
            <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><a class="btn sm" href="${imgURL(r.id)}?download=1" target="_blank" rel="noopener noreferrer">Download</a><button class="btn sm ghostbtn" id="igLib">Open library</button><button class="btn sm ghostbtn" id="igAgain">Make another</button></div>`;
          $('#igLib').onclick = () => go('library'); $('#igAgain').onclick = () => $('#igGo').click();
          notify('image', 'Your image is ready and saved to Library');
        } catch (e) { out.innerHTML = `<p class="err small">Could not create the image. ${esc(e.message)}</p>`; }
        btn.disabled = false; btn.textContent = 'Generate image';
      };
    }
  },

  library: { title: 'Library', html: () => `<div id="libBody"><div class="empty">Loading…</div></div>`,
    async init(){
      const el = $('#libBody');
      try {
        const imgs = await api('/api/images');
        if (!imgs.length) { el.innerHTML = `<div class="empty"><b>No images yet</b>Images you create are saved here.</div><button class="btn" style="width:100%" id="libNew">Create an image</button>`; $('#libNew').onclick = () => go('imagegen'); return; }
        el.innerHTML = `<p class="info" style="margin-bottom:10px">${imgs.length} image${imgs.length>1?'s':''}</p><div class="grid">${imgs.map(i => `
          <div class="tile" data-id="${i.id}"><button class="img" aria-label="View image"><img loading="lazy" src="${imgURL(i.id)}" alt="${esc(i.prompt)}"></button>
          <div class="cap" title="${esc(i.prompt)}">${esc(i.prompt)}</div>
          <div class="ta"><a href="${imgURL(i.id)}?download=1" target="_blank" rel="noopener noreferrer">Save</a><button data-a="re">Reuse</button><button data-a="del">Delete</button></div></div>`).join('')}</div>`;
        el.querySelectorAll('.tile').forEach(t => {
          const id = t.dataset.id, im = imgs.find(x => x.id === id);
          t.querySelector('.img').onclick = () => showImage(id);
          t.querySelector('[data-a=re]').onclick = () => { sessionPrompt = im.prompt; go('imagegen'); };
          t.querySelector('[data-a=del]').onclick = async () => { if (!confirm('Delete this image?')) return; await api('/api/images/' + id, {method:'DELETE'}); t.remove(); toast('Image deleted'); };
        });
      } catch (e) { el.innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
    }
  },

  projects: { title: 'Projects', html: () => `
    <div class="group sub stack">
      <input id="pjName" class="field" placeholder="Project name, e.g. My shop, Exam prep" maxlength="60">
      <textarea id="pjInst" class="field" rows="3" placeholder="Instructions for Lisa in this project (optional), e.g. I run a small grocery shop in Bengaluru. Keep answers practical."></textarea>
      <button id="pjAdd" class="btn">Create project</button>
    </div>
    <div class="glabel">Your projects</div>
    <div id="pjList"><div class="empty">Loading…</div></div>`,
    async init(){
      const load = async () => {
        const el = $('#pjList');
        try {
          const ps = await api('/api/projects');
          if (!ps.length) { el.innerHTML = `<div class="empty"><b>No projects yet</b>Create one to keep related chats together.</div>`; return; }
          el.innerHTML = `<div class="group">${ps.map(p => `<div class="listrow"><button class="t" data-id="${p.id}"><b>${esc(p.name)}</b><small>${p.n} chat${p.n==1?'':'s'}${p.instructions?' · has instructions':''}</small></button><button class="iconbtn" data-del="${p.id}" aria-label="Delete project">${ICON.trash}</button></div>`).join('')}</div>`;
          el.querySelectorAll('.t').forEach(b => b.onclick = () => go('project', ps.find(p => p.id === b.dataset.id)));
          el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { if (!confirm('Delete this project? Its chats will be kept in History.')) return; await api('/api/projects/' + b.dataset.del, {method:'DELETE'}); if (projectId === b.dataset.del) setProject(null); load(); toast('Project deleted'); });
        } catch (e) { el.innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
      };
      $('#pjAdd').onclick = async () => {
        const name = $('#pjName').value.trim(); if (!name) { $('#pjName').focus(); toast('Give your project a name'); return; }
        await api('/api/projects', {method:'POST', body:{name, instructions:$('#pjInst').value.trim()}});
        $('#pjName').value = ''; $('#pjInst').value = ''; toast('Project created'); load();
      };
      load();
    }
  },
  project: { title: p => p.name, html: p => `
    <div class="group sub stack">
      <label class="lbl">Project name</label><input id="ppName" class="field" value="${esc(p.name)}" maxlength="60">
      <label class="lbl">Instructions for Lisa</label><textarea id="ppInst" class="field" rows="4">${esc(p.instructions||'')}</textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="ppSave" class="btn ghostbtn">Save changes</button><button id="ppChat" class="btn">New chat in this project</button></div>
    </div>
    <div class="glabel">Chats in this project</div><div id="ppChats"><div class="empty">Loading…</div></div>`,
    async init(p){
      $('#ppSave').onclick = async () => { p.name = $('#ppName').value.trim() || p.name; p.instructions = $('#ppInst').value.trim(); await api('/api/projects', {method:'POST', body:p}); titleEl.textContent = p.name; if (projectId===p.id) setProject(p.id, p.name); toast('Saved'); };
      $('#ppChat').onclick = () => { resetChat(); setProject(p.id, p.name); closeSettings(); input.focus(); toast('Chatting in ' + p.name); };
      const chats = (await api('/api/chats')).filter(c => c.project_id === p.id);
      $('#ppChats').innerHTML = chats.length ? `<div class="group">${chats.map(c => `<div class="listrow"><button class="t" data-id="${c.id}"><b>${esc(c.title)}</b><small>${fmtDate(c.updated)}</small></button></div>`).join('')}</div>` : `<div class="empty">No chats yet.</div>`;
      $('#ppChats').querySelectorAll('.t').forEach(b => b.onclick = () => openChat(b.dataset.id));
    }
  },

  accent: { title: 'Accent color', html: () => `
    <div class="group sub"><div class="swatches">${Object.entries(ACCENTS).map(([n,c])=>`<button data-c="${n}" class="${S.accent===n?'on':''}" style="background:${c}" aria-label="${n}" title="${n}"></button>`).join('')}</div>
    <p class="info" style="margin-top:12px;padding:0" id="acName">${S.accent}</p></div>
    <p class="info">Changes buttons, highlights and your chat bubbles.</p>`,
    init(){ body.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { set('accent', b.dataset.c); body.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x===b)); $('#acName').textContent = b.dataset.c; }); }
  },

  general: { title: 'General', html: () => `
    <div class="group">
      ${seg('theme','Appearance',[['system','System'],['light','Light'],['dark','Dark']])}
      ${seg('fontSize','Text size',[[15,'Small'],[17,'Medium'],[19,'Large'],[22,'Extra large']])}
      <div class="sub"><div class="lbl" style="margin-bottom:8px">Reply language</div>
        <select id="gLang" class="field">${['Auto','English','Hindi','Kannada','Tamil','Telugu','Malayalam','Marathi','Bengali'].map(l=>`<option value="${l}" ${S.language===l?'selected':''}>${l==='Auto'?'Same as my message':l}</option>`).join('')}</select></div>
      ${seg('length','Answer length',[['short','Short'],['normal','Normal'],['detailed','Detailed']])}
      ${toggle('enterSend','Enter key sends message','Turn off to use Enter for a new line')}
    </div>`,
    init(){ $('#gLang').onchange = e => set('language', e.target.value); }
  },
  notifications: { title: 'Notifications', html: () => `
    <div class="group">
      ${toggle('notifySound','Sound when Lisa replies','A soft chime when an answer is ready')}
      ${toggle('notifyToast','Pop-up message','Show a small message when an answer or image is ready')}
      ${toggle('notifyImage','Image ready alerts','Tell me when a new image is finished')}
    </div><button id="nTest" class="btn ghostbtn" style="width:100%">Test notification</button>`,
    init(){ $('#nTest').onclick = () => { ding(); toast('This is how notifications look'); }; }
  },
  voice: { title: 'Voice', html: () => `
    <div class="group">
      ${toggle('autoRead','Read answers aloud automatically','Lisa speaks every new answer')}
      ${seg('voiceRate','Speaking speed',[[0.75,'Slow'],[1,'Normal'],[1.25,'Fast'],[1.5,'Faster']])}
    </div>
    <p class="info">Voice input (the mic button) listens in your reply language from General settings. ${SR ? '' : 'Your browser does not support voice input.'}</p>
    <button id="vTest" class="btn ghostbtn" style="width:100%;margin-top:12px">Test voice</button>`,
    init(){ $('#vTest').onclick = () => speak('Namaste, I am Lisa. This is how I sound.'); }
  },
  safety: { title: 'Safety', html: () => `
    <div class="group">${toggle('safe','Safe mode','Keeps answers and images family-friendly and suitable for children')}</div>
    <p class="info">For health, legal or money questions, Lisa gives general guidance and suggests a qualified professional for serious issues. In an emergency, call 112.</p>`
  },
  security: { title: 'Security and login', html: () => `
    <div class="group">
      <div class="listrow"><span class="ic">${ICON.security}</span><div class="t"><b>Guest on this device</b><small>Your data is linked to this browser. No account needed.</small></div></div>
    </div>
    <div class="glabel">App lock</div>
    <div class="group sub stack">
      <p class="small muted">${S.pinHash ? 'A PIN lock is on. Lisa asks for it when you log out or lock the app.' : 'Set a PIN so others using this device cannot open your chats.'}</p>
      <input id="pin1" class="field" type="password" inputmode="numeric" maxlength="8" placeholder="${S.pinHash?'New PIN':'Choose a PIN (4 to 8 digits)'}">
      <input id="pin2" class="field" type="password" inputmode="numeric" maxlength="8" placeholder="Type the PIN again">
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="pinSet" class="btn">${S.pinHash?'Change PIN':'Turn on PIN lock'}</button>${S.pinHash?'<button id="pinOff" class="btn dangerbtn">Remove PIN</button><button id="pinLock" class="btn ghostbtn">Lock now</button>':''}</div>
    </div>`,
    init(){
      $('#pinSet').onclick = () => { const a = $('#pin1').value, b = $('#pin2').value;
        if (!/^\d{4,8}$/.test(a)) { toast('PIN must be 4 to 8 digits'); return; } if (a !== b) { toast('The PINs do not match'); return; }
        set('pinHash', hash(a)); toast('PIN lock is on'); render(); };
      $('#pinOff') && ($('#pinOff').onclick = () => { if (!confirm('Remove the PIN lock?')) return; set('pinHash', ''); toast('PIN removed'); render(); });
      $('#pinLock') && ($('#pinLock').onclick = () => { closeSettings(); showLock('locked'); });
    }
  },
  codex: { title: 'Codex', html: () => `
    <div class="group">${toggle('code','Code mode','Lisa answers programming questions with ready-to-use code blocks and a copy button')}</div>
    <p class="info">Try asking: "Write a Python program to add two numbers" or "Explain this JavaScript error".</p>
    <button id="cTry" class="btn ghostbtn" style="width:100%;margin-top:12px">Try a coding question</button>`,
    init(){ $('#cTry').onclick = () => { if (!S.code) set('code', true); closeSettings(); resetChat(); send('Write a simple Python program that asks for two numbers and prints their sum.'); }; }
  },
  storage: { title: 'Storage', html: () => `<div id="stBody"><div class="empty">Loading…</div></div>`,
    async init(){
      const el = $('#stBody');
      try {
        const s = await api('/api/storage'); const total = s.chat_bytes + s.image_bytes || 1;
        el.innerHTML = `<div class="group sub"><div style="display:flex;justify-content:space-between;margin-bottom:10px"><b>${fmtBytes(s.chat_bytes + s.image_bytes)} used</b><span class="muted small">${s.projects} project${s.projects==1?'':'s'}</span></div>
          <div class="bar"><i style="width:${s.chat_bytes/total*100}%;background:var(--accent)"></i><i style="width:${s.image_bytes/total*100}%;background:color-mix(in srgb,var(--accent) 45%,var(--surface-2))"></i></div>
          <div class="legend"><span><i class="swatch" style="background:var(--accent)"></i>Chats: ${s.chats} (${fmtBytes(s.chat_bytes)})</span><span><i class="swatch" style="background:color-mix(in srgb,var(--accent) 45%,var(--surface-2))"></i>Images: ${s.images} (${fmtBytes(s.image_bytes)})</span></div></div>
          <div class="stack"><button id="stImg" class="btn dangerbtn">Clear all images</button><button id="stChat" class="btn dangerbtn">Clear all chats</button></div>`;
        $('#stImg').onclick = async () => { if (!confirm('Delete all images? This cannot be undone.')) return; await api('/api/images', {method:'DELETE'}); toast('Images cleared'); render(); };
        $('#stChat').onclick = async () => { if (!confirm('Delete all chats? This cannot be undone.')) return; await api('/api/chats', {method:'DELETE'}); resetChat(); toast('Chats cleared'); render(); };
      } catch (e) { el.innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
    }
  },
  privacy: { title: 'Privacy center', html: () => `
    <div class="group">${toggle('saveHistory','Save chat history','When off, new chats are not saved after you leave')}</div>
    <div class="group sub"><b>What Lisa stores</b><ul class="small muted" style="padding-left:1.2em;margin-top:6px">
      <li>Your chats (if history is on), projects and images</li><li>Your settings, like theme and language</li><li>Bug reports you send</li></ul>
      <p class="small muted" style="margin-top:8px">Your data is linked to this browser only, never sold, and never used for ads.</p></div>
    <button id="pvDel" class="btn dangerbtn" style="width:100%">Delete all my data</button>`,
    init(){ $('#pvDel').onclick = async () => {
      if (!confirm('Delete all your chats, images and projects and reset settings? This cannot be undone.')) return;
      await api('/api/chats', {method:'DELETE'}); await api('/api/images', {method:'DELETE'});
      for (const p of await api('/api/projects')) await api('/api/projects/' + p.id, {method:'DELETE'});
      S = { ...DEFAULTS }; applySettings(); saveSettings(); resetChat(); setProject(null); toast('All your data was deleted'); render(); }; }
  },
  history: { title: 'History', html: () => `
    <input id="hQ" class="field" type="search" placeholder="Search your chats" style="margin-bottom:12px">
    <div id="hList"><div class="empty">Loading…</div></div>
    <div class="stack" style="margin-top:6px"><button id="hExp" class="btn ghostbtn">Export my data</button><button id="hDel" class="btn dangerbtn">Delete all history</button></div>`,
    async init(){
      let chats = [];
      const draw = () => { const q = $('#hQ').value.toLowerCase(); const list = chats.filter(c => c.title.toLowerCase().includes(q));
        $('#hList').innerHTML = list.length ? `<div class="group">${list.map(c => `<div class="listrow"><button class="t" data-id="${c.id}"><b>${esc(c.title)}</b><small>${fmtDate(c.updated)} · ${c.count} messages</small></button><button class="iconbtn" data-del="${c.id}" aria-label="Delete chat">${ICON.trash}</button></div>`).join('')}</div>`
          : `<div class="empty"><b>${chats.length ? 'No matching chats' : 'No saved chats yet'}</b>${chats.length ? '' : (S.saveHistory ? 'Your conversations will appear here.' : 'Chat history is turned off in Privacy center.')}</div>`;
        $('#hList').querySelectorAll('.t').forEach(b => b.onclick = () => openChat(b.dataset.id));
        $('#hList').querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { await api('/api/chats/' + b.dataset.del, {method:'DELETE'}); if (chatId === b.dataset.del) chatId = null; chats = chats.filter(c => c.id !== b.dataset.del); draw(); toast('Chat deleted'); });
      };
      $('#hQ').oninput = draw;
      try { chats = await api('/api/chats'); draw(); } catch (e) { $('#hList').innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
      $('#hExp').onclick = async () => { const d = await api('/api/export'); const blob = new Blob([JSON.stringify(d, null, 2)], {type:'application/json'});
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'lisa-my-data.json'; document.body.append(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href), 2000); toast('Export started'); };
      $('#hDel').onclick = async () => { if (!confirm('Delete all chat history?')) return; await api('/api/chats', {method:'DELETE'}); chats = []; resetChat(); draw(); toast('History deleted'); };
    }
  },
  ads: { title: 'Ads controls', html: () => `
    <div class="group sub"><b>Lisa has no ads</b><p class="small muted" style="margin-top:4px">There are no ads in Lisa, and your chats are never shared with advertisers.</p></div>
    <div class="group">${toggle('adsPersonal','Personalized ads','Not used. Lisa never shows ads.', true)}</div>`
  },
  bug: { title: 'Report bug', html: () => `
    <div class="stack"><p class="info">Tell us what went wrong. Include what you tapped and what you expected.</p>
    <textarea id="bText" class="field" rows="6" placeholder="Describe the problem…"></textarea>
    <button id="bSend" class="btn">Send report</button></div>`,
    init(){ $('#bSend').onclick = async () => { const t = $('#bText').value.trim(); if (!t) { toast('Please describe the problem'); return; }
      try { await api('/api/bugs', {method:'POST', body:{text: t + `\n\n[${navigator.userAgent}]`}}); toast('Thanks, your report was sent'); back(); } catch (e) { toast('Could not send: ' + e.message); } }; }
  },
  about: { title: 'About', html: () => `
    <div class="group sub" style="text-align:center;padding:24px 16px"><span class="dot big" style="display:inline-block"></span>
      <h3 style="font-family:var(--font-display);font-size:22px;margin-top:14px">Lisa</h3><p class="muted small">AI helper for everyone · Version 1.2</p></div>
    <div class="group">
      <div class="listrow"><div class="t"><b>Chat model</b><small>GPT-5.1, live streaming</small></div></div>
      <div class="listrow"><div class="t"><b>Image model</b><small>GPT Image</small></div></div>
      <div class="listrow"><div class="t"><b>Languages</b><small>English, Hindi, Kannada, Tamil, Telugu, Malayalam, Marathi, Bengali and more</small></div></div>
      <div class="listrow"><div class="t"><b>Built with</b><small>Perplexity Computer</small></div></div>
    </div>`
  },
};
let sessionPrompt = '';

/* ---------------- Lock / Log out ---------------- */
function showLock(mode){
  const L = $('#lock'); L.hidden = false; $('#lockErr').textContent = ''; $('#lockPin').value = '';
  const hasPin = !!S.pinHash;
  $('#lockTitle').textContent = mode === 'logout' ? 'You are logged out' : 'Lisa is locked';
  $('#lockText').textContent = hasPin ? 'Enter your PIN to continue.' : 'Your chats are saved. Tap below to start again.';
  $('#lockPin').hidden = !hasPin; $('#lockGo').textContent = hasPin ? 'Unlock' : 'Log back in';
  if (hasPin) setTimeout(() => $('#lockPin').focus(), 50);
}
$('#lockGo').onclick = () => {
  if (S.pinHash && hash($('#lockPin').value) !== S.pinHash) { $('#lockErr').textContent = 'Wrong PIN. Try again.'; $('#lockPin').value=''; return; }
  $('#lock').hidden = true; input.focus();
};
$('#lockPin').addEventListener('keydown', e => { if (e.key === 'Enter') $('#lockGo').click(); });
function logout(){ if (!confirm('Log out of Lisa on this device?')) return; closeSettings(); resetChat(); setProject(null); showLock('logout'); }

/* ---------------- Boot ---------------- */
(async () => {
  applySettings();
  if (!API) { liveBadge.classList.add('off'); return; }
  try { const saved = await api('/api/settings'); S = { ...DEFAULTS, ...saved }; applySettings(); liveBadge.classList.remove('off'); if (S.pinHash) showLock('locked'); loadRecent(); }
  catch { liveBadge.classList.add('off'); }
})();
})();
