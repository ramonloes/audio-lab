// Chat panel: sends the question + current GUI context (+ optional screenshot) to the local server,
// which runs Claude Code headless and saves a study note.
export class Chat {
  constructor(app) {
    this.app = app;
    this.sessionId = sessionStorage.getItem('scope.chatSession') || null;
    this.busy = false;
    this.messages = document.getElementById('messages');
    this.input = document.getElementById('chat-input');
    this.shot = document.getElementById('chat-shot');
    this.sendBtn = document.getElementById('chat-send');
    this.meta = document.getElementById('meta-chat');

    document.getElementById('chat-form').addEventListener('submit', (e) => { e.preventDefault(); this.send(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); }
      e.stopPropagation(); // keep Space etc. from reaching the global shortcuts
    });
    document.getElementById('btn-newchat').addEventListener('click', () => this.reset());
    this.updateMeta();
  }

  reset() {
    this.sessionId = null;
    sessionStorage.removeItem('scope.chatSession');
    this.messages.innerHTML = '<div class="empty-chat">New conversation.</div>';
    this.updateMeta();
  }

  updateMeta() { this.meta.textContent = this.sessionId ? 'continuing' : 'new'; }

  add(cls, html) {
    this.messages.querySelector('.empty-chat')?.remove();
    const el = document.createElement('div');
    el.className = `msg ${cls}`;
    el.innerHTML = html;
    this.messages.appendChild(el);
    this.messages.scrollTop = this.messages.scrollHeight;
    return el;
  }

  async send() {
    const text = this.input.value.trim();
    if (!text || this.busy) return;
    this.busy = true;
    this.sendBtn.disabled = true;
    this.input.value = '';
    this.add('user', escapeHtml(text));
    const pending = this.add('claude pending', 'Thinking…');
    const started = performance.now();
    const tick = setInterval(() => { pending.textContent = `Thinking… ${((performance.now() - started) / 1000).toFixed(0)} s`; }, 1000);
    try {
      const body = { message: text, context: this.app.describeContext(), sessionId: this.sessionId };
      if (this.shot.checked) body.screenshot = this.app.screenshot();
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      this.sessionId = data.sessionId || this.sessionId;
      if (this.sessionId) sessionStorage.setItem('scope.chatSession', this.sessionId);
      pending.className = 'msg claude';
      pending.innerHTML = renderMarkdown(data.answer || '') +
        (data.noteFile ? `<div class="note-saved">📝 Note saved to ${escapeHtml(data.noteFile)}</div>` : '');
    } catch (err) {
      pending.className = 'msg error';
      pending.textContent = `Error: ${err.message}`;
    } finally {
      clearInterval(tick);
      this.busy = false;
      this.sendBtn.disabled = false;
      this.updateMeta();
      this.messages.scrollTop = this.messages.scrollHeight;
    }
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Small, safe markdown subset: headings, lists, code blocks, inline code, bold, italic, paragraphs.
function renderMarkdown(md) {
  const blocks = [];
  md = md.replace(/```[\w-]*\n([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const inline = (s) => escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  for (const line of md.split('\n')) {
    const block = line.match(/^\u0000(\d+)\u0000$/);
    const ul = line.match(/^\s*[-*]\s+(.*)/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (block) { flushPara(); flushList(); out.push(blocks[+block[1]]); }
    else if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push((ul || ol)[1]);
    } else if (h) { flushPara(); flushList(); out.push(`<h4>${inline(h[2])}</h4>`); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line); }
  }
  flushPara(); flushList();
  return out.join('');
}
