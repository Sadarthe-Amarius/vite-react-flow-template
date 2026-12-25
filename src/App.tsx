// @ts-nocheck
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
// BranchLab v1.12
import { flushSync } from 'react-dom';
import { ReactFlow, Background, Controls, Handle, Position } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const OLD_KEY = 'branchlab-notion-v2'; // single-page storage of earlier versions (never touched, so it stays as a backup)
// Every Notion page can have its own map: the link ends with ?m=<anything unique> (for example the Notion page id).
// Without ?m the default map is used, exactly as before, so nothing already saved is touched.
const MAP = (() => { try { return (new URLSearchParams(window.location.search).get('m') || '').replace(/[^\w-]/g, '').slice(0, 64); } catch { return ''; } })();
const KEY = MAP ? 'branchlab-pages-v1:' + MAP : 'branchlab-pages-v1';
const VERSION = '1.12';
const FOLD_KEY = 'branchlab-fold';
// ---------- Maps and sync (v1.4) ----------
// Every map is one localStorage entry. With a sync code every map is also kept online (api/sync.mjs, Upstash Redis) so every computer sees them.
const PFX = 'branchlab-pages-v1';
const SYNC_KEY = 'branchlab-sync-code';
const keyFor = m => (m ? PFX + ':' + m : PFX);
const delKeyFor = m => 'branchlab-del-v1:' + (m || '_default'); // this computer deleted that map at that time (sent to the server, then forgotten)
const localTombs = () => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('branchlab-del-v1:')) { const n = k.slice(17); out.push(n === '_default' ? '' : n); } } } catch {} return out; };
const tsKeyFor = m => 'branchlab-ts-v1' + (m ? ':' + m : ''); // when this map was last changed on this computer (or last received)
const getCode = () => { try { return localStorage.getItem(SYNC_KEY) || ''; } catch { return ''; } };
const readStore = m => { try { const v = JSON.parse(localStorage.getItem(keyFor(m))); return v && Array.isArray(v.pages) ? v : null; } catch { return null; } };
const localMaps = () => {
  const out = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k === PFX) out.push(''); else if (k && k.startsWith(PFX + ':')) out.push(k.slice(PFX.length + 1)); } } catch {}
  return out;
};
// A map nobody changed yet (the start boxes): it never overwrites anything online
const isDefaultStore = st => { try { return st.pages.length === 1 && JSON.stringify(st.pages[0].items) === JSON.stringify(makeStart()); } catch { return false; } };
const mapTitle = (st, m) => {
  if (st && typeof st.title === 'string' && st.title.trim()) return st.title.trim();
  try {
    const root = st.pages[0].items.find(i => i.id === 'root');
    const r = parseRows(root.text).find(x => x.t.trim());
    if (r) return r.t.trim().slice(0, 40);
  } catch {}
  return m ? 'Map ' + m.slice(0, 6) : 'Main map';
};
const cleanStore = st => {
  try {
    if (!st || !Array.isArray(st.pages)) return null;
    const pages = normPages(st.pages.filter(p => p && p.id && validItems(p.items)));
    if (!pages.length) return null;
    return { pages, current: pages.some(p => p.id === st.current) ? st.current : pages[0].id, title: typeof st.title === 'string' ? st.title : '', ...(typeof st.rank === 'number' ? { rank: st.rank } : {}) };
  } catch { return null; }
};
const callApi = async (body, keepalive) => {
  const r = await fetch('/api/sync', { method: 'POST', keepalive: !!keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: getCode(), ...body }) });
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(j.error || 'http ' + r.status); e.status = r.status; throw e; }
  return j;
};
const CLIP_KEY = 'branchlab-clip-v1'; // shared by every map and page of this browser, so copy / paste works between pages
const makeStart = () => [
  { id: 'root', parent: null, side: 'bottom', text: 'My main decision' },
  { id: 'a', parent: 'root', side: 'left', text: 'Possibility A' },
  { id: 'b', parent: 'root', side: 'right', text: 'Possibility B' },
];
// Layout made for a narrow panel: the tree goes down and every level is shifted a little to the right
const INDENT = 34;
const GAP = 24;
const PAD = 14;
const MAXH = 84; // what a folded box shows: the title block and about two lines of the list
const TYPES = { branch: Branch };

const validItems = list => Array.isArray(list) && list.some(i => i && i.id === 'root');
// A page only keeps a name when you renamed it; otherwise its label is its position (1, 2, 3...), so numbering is always continuous
const normPages = list => list.map(p => ({ ...p, name: /^\d+$/.test(String(p.name || '').trim()) ? '' : String(p.name || '') }));
const labelOf = (p, i) => p.name || String(i + 1);
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    const pages = raw && Array.isArray(raw.pages) ? normPages(raw.pages.filter(p => p && p.id && validItems(p.items))) : [];
    if (pages.length) return { pages, current: pages.some(p => p.id === raw.current) ? raw.current : pages[0].id, title: typeof raw.title === 'string' ? raw.title : '', ...(typeof raw.rank === 'number' ? { rank: raw.rank } : {}) };
  } catch {}
  try { // first launch of the multi-page version: the old single map becomes page 1 (default map only)
    if (MAP) throw 0;
    const old = JSON.parse(localStorage.getItem(OLD_KEY));
    if (validItems(old)) return { pages: [{ id: 'p1', name: '', items: old }], current: 'p1' };
  } catch {}
  return { pages: [{ id: 'p1', name: '', items: makeStart() }], current: 'p1' };
}

// A box and all of its descendants
function descendants(items, id) {
  const gone = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const i of items) if (!gone.has(i.id) && gone.has(i.parent)) { gone.add(i.id); changed = true; }
  }
  return gone;
}

// ---------- Lines inside a box ----------
// The text of a box is stored as plain lines. A line starting with "• " is a bullet point (so old maps keep working as they are).
const BUL = '• ';
// A line can also carry a format (whole line): a prefix like "¦bu¦" before the bullet. b bold, i italic, u underline, s strike,
// and one colour: r red, o orange, g green, l blue. Old maps have no prefix, so they are read exactly as before.
const FMT_ORDER = 'biusrogl';
const COLORS = 'rogl';
const FMT_RE = /^¦([>biusrogl]+)¦/; // each > in the prefix is one indent level of a bullet (v1.8)
const fmtStr = set => FMT_ORDER.split('').filter(c => set.has(c)).join('');
const parseRows = text => String(text == null ? '' : text).split('\n').map(l0 => {
  const m = FMT_RE.exec(l0), tag = m ? m[1] : '', f = tag.replace(/>/g, ''), lv = Math.min(3, (tag.match(/>/g) || []).length), l = m ? l0.slice(m[0].length) : l0;
  return l.startsWith(BUL) ? { b: true, t: l.slice(BUL.length), f, lv } : l === '•' ? { b: true, t: '', f, lv } : { b: false, t: l, f, lv: 0 };
});
const joinRows = rows => rows.map(r => { const tag = (r.b ? '>'.repeat(Math.min(3, r.lv || 0)) : '') + (r.f || ''); return (tag ? '¦' + tag + '¦' : '') + (r.b ? BUL : '') + r.t; }).join('\n');
const rowsText = rows => rows.map(r => (r.b ? '  '.repeat(r.lv || 0) + BUL : '') + r.t).join('\n'); // plain text for the clipboard: indent with spaces, no format
// Real indent level of every line: a bullet can only sit one level deeper than the bullet above it (the first bullet under the title: level 0)
const effLevels = rows => {
  const out = [];
  rows.forEach((r, i) => {
    if (i === 0 || !r.b) { out.push(0); return; }
    const cap = i > 1 && rows[i - 1].b ? out[i - 1] + 1 : 0;
    out.push(Math.min(3, r.lv || 0, cap));
  });
  return out;
};
// Indents (+1) or outdents (-1) the given lines only (their sub-lines keep their own level and follow by the rule above)
const shiftLevels = (rows, idxs, d) => {
  const nr = rows.map(r => ({ ...r }));
  for (const i of idxs.slice().sort((a, b) => a - b)) {
    if (i === 0 || !nr[i] || !nr[i].b) continue;
    const e = effLevels(nr);
    nr[i].lv = d > 0 ? Math.min(3, e[i] + 1, i > 1 && nr[i - 1].b ? e[i - 1] + 1 : 0) : Math.max(0, e[i] - 1);
  }
  return { rows: nr, changed: joinRows(nr) !== joinRows(rows) };
};
const isHr = (r, i) => i > 0 && !r.b && r.t === '---'; // a line made of three dashes is a divider line (v1.8)
const keyOf = (box, i) => box + '|' + i;
const splitKey = k => { const p = k.lastIndexOf('|'); return { box: k.slice(0, p), i: +k.slice(p + 1) }; };

// Where the text cursor is on the screen (the textarea itself cannot tell us), so the view can follow what you type
function caretRect(ta) {
  const cs = getComputedStyle(ta);
  const div = document.createElement('div');
  ['boxSizing', 'width', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'wordSpacing',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'wordBreak', 'overflowWrap']
    .forEach(p => { div.style[p] = cs[p]; });
  div.style.position = 'absolute'; div.style.visibility = 'hidden'; div.style.left = '-9999px'; div.style.top = '0';
  div.style.whiteSpace = 'pre-wrap'; div.style.wordWrap = 'break-word'; div.style.height = 'auto'; div.style.overflow = 'hidden';
  div.textContent = ta.value.slice(0, ta.selectionEnd);
  const span = document.createElement('span');
  span.textContent = ta.value.slice(ta.selectionEnd) || '.';
  div.appendChild(span);
  document.body.appendChild(div);
  const top = span.offsetTop;
  document.body.removeChild(div);
  const lh = parseFloat(cs.lineHeight) || 21;
  const tr = ta.getBoundingClientRect();
  const scale = ta.offsetHeight ? tr.height / ta.offsetHeight : 1; // the map can be zoomed
  return { top: tr.top + (top - ta.scrollTop) * scale, bottom: tr.top + (top - ta.scrollTop + lh) * scale };
}

// A text field that grows with its text (no inner scrolling) and can be told to take the cursor
function Area({ value, reqSeq, reqPos, onFocusDone, ...rest }) {
  const ref = useRef(null);
  const fit = () => {
    const a = ref.current;
    if (!a) return;
    a.style.height = 'auto';
    a.style.height = a.scrollHeight + 'px';
    for (let p = a; p; p = p.parentElement) { if (p.scrollTop) p.scrollTop = 0; if (p.scrollLeft) p.scrollLeft = 0; }
  };
  useLayoutEffect(() => { fit(); }, [value, rest.className]);
  useEffect(() => {
    if (!reqSeq) return;
    const a = ref.current;
    if (!a) return;
    a.focus({ preventScroll: true });
    if (reqPos === 'all') a.select();
    else { const p = reqPos === 'end' || reqPos == null ? a.value.length : Math.min(reqPos, a.value.length); a.setSelectionRange(p, p); }
    onFocusDone && onFocusDone(a, reqSeq);
  }, [reqSeq]);
  return <textarea ref={ref} value={value} rows={1} {...rest} />;
}

function Branch({ id, data }) {
  const box = useRef(null);
  const inner = useRef(null);
  const measureRef = useRef(null);
  const guard = useRef(0);
  const last = useRef({ el: null, caret: null });
  const [clipped, setClipped] = useState(false);
  const [editing, setEditing] = useState(false);
  const [textSel, setTextSel] = useState(null); // row index while some text is highlighted inside this box (shows the format bar)
  const [curRow, setCurRow] = useState(null); // line that has the text cursor (used to show which formats are on)
  const rows = useMemo(() => parseRows(data.text), [data.text]);
  const folded = !!data.fold && !editing; // clicking into a box always shows all of it while you write
  const selSet = new Set(data.selRows || []);

  // Is there more text than the folded box shows? (then three dots tell you so)
  const measureClip = () => { const nat = inner.current ? inner.current.offsetHeight : 0; setClipped(folded && nat > MAXH + 2); };
  measureRef.current = measureClip;
  useLayoutEffect(() => { measureClip(); });
  useEffect(() => {
    const el = inner.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureRef.current && measureRef.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // A box left unfolded because the whole embed lost the focus folds again at the next click / return inside the embed, unless you are back in this box
  useEffect(() => {
    if (!editing) return;
    const chk = () => setTimeout(() => {
      if (!document.hasFocus() || (box.current && box.current.contains(document.activeElement))) return;
      setEditing(false); setCurRow(null); data.endEdit();
    }, 80);
    window.addEventListener('pointerdown', chk, true);
    window.addEventListener('focus', chk);
    return () => { window.removeEventListener('pointerdown', chk, true); window.removeEventListener('focus', chk); };
  }, [editing]);
  // Measures the real height of the box so boxes never overlap
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    data.measure(id, el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => data.measure(id, el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [id]);

  // Focus guard: for a moment after each keystroke, if the text cursor disappears without the user clicking
  // somewhere else, it is put back at the same place (frame by frame, so it also works if the box is briefly hidden)
  const stopWatch = () => { guard.current = 0; };
  const watch = ta => {
    last.current = { el: ta, caret: [ta.selectionStart, ta.selectionEnd] };
    const started = Date.now();
    guard.current = started;
    const tick = () => {
      const a = last.current.el;
      if (!a || !a.isConnected || guard.current !== started || Date.now() - started > 900 || data.lastIntent() >= started) return;
      if (document.hasFocus() && document.activeElement !== a) {
        a.focus({ preventScroll: true });
        const c = last.current.caret;
        if (c) { try { a.setSelectionRange(c[0], c[1]); } catch {} }
        data.report('cursor restored ' + (Date.now() - started) + ' ms after a keystroke');
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const follow = ta => requestAnimationFrame(() => data.followCaret(ta));

  // Puts the text cursor in a line of this box right now (no waiting for the next screen update, so fast typing never lands in the wrong line)
  const focusRowNow = (row, pos) => {
    const ta = box.current && box.current.querySelectorAll('.row textarea')[row];
    if (!ta) return false;
    ta.focus({ preventScroll: true });
    const p = Math.min(pos, ta.value.length);
    ta.setSelectionRange(p, p);
    last.current = { el: ta, caret: [p, p] };
    follow(ta);
    return true;
  };
  const edit = (nr, row, pos) => {
    stopWatch();
    flushSync(() => data.edit(id, nr, { structural: true }));
    if (!focusRowNow(row, pos)) data.focusRow(id, row, pos);
  };
  const onChange = (e, i) => {
    const ta = e.target, cur = rows[i];
    const v = ta.value.replace(/\r?\n/g, ' ');
    if (i > 0 && !cur.b && /^[-*] /.test(v) && !/^[-*] /.test(cur.t)) { // (the title line never becomes a bullet) // typing "- " or "* " starts a bullet, like in Notion
      const nr = rows.slice(); nr[i] = { b: true, t: v.slice(2), f: cur.f, lv: 0 }; edit(nr, i, 0); return;
    }
    if (i > 0 && !cur.b && v === '---' && cur.t !== '---') { // three dashes become a divider line, the cursor moves to a new line under it (like Notion)
      const nr = rows.slice(); nr[i] = { b: false, t: '---', f: '', lv: 0 };
      nr.splice(i + 1, 0, { b: false, t: '', f: '', lv: 0 });
      edit(nr, i + 1, 0); return;
    }
    const nr = rows.slice(); nr[i] = { ...cur, t: v };
    watch(ta);
    data.edit(id, nr, { structural: false });
    follow(ta);
  };
  const onKey = (e, i) => {
    if (e.nativeEvent.isComposing) return;
    const ta = e.currentTarget, cur = rows[i], s = ta.selectionStart, en = ta.selectionEnd, k = e.key;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (k === 'Tab' && plain && i > 0 && cur.b) { // Tab / Shift+Tab on a bullet line: indent / outdent it (smaller bullet), like Notion
      e.preventDefault(); e.stopPropagation();
      const r = shiftLevels(rows, [i], e.shiftKey ? -1 : 1);
      if (r.changed) edit(r.rows, i, s);
      return;
    }
    if (isHr(cur, i)) { // the divider line itself: Backspace / Delete remove it, Enter adds a line under it
      if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); const nr = rows.slice(); nr.splice(i, 1); const j = Math.min(i - 1, nr.length - 1); edit(nr, j, nr[j].t.length); return; }
      if (k === 'Enter' && plain) { e.preventDefault(); const nr = rows.slice(); nr.splice(i + 1, 0, { b: false, t: '', f: '', lv: 0 }); edit(nr, i + 1, 0); return; }
    }
    if (k === 'Enter' && plain) { // Enter = new bullet point, like in Notion (Shift+Enter = new line without bullet)
      e.preventDefault();
      if (cur.b && cur.t === '') { // empty bullet + Enter: first one level out, then out of the list
        const nr = lvs[i] > 0 ? shiftLevels(rows, [i], -1).rows : rows.map((r, j) => (j === i ? { b: false, t: '', f: cur.f, lv: 0 } : r));
        edit(nr, i, 0); return;
      }
      const nr = rows.slice();
      nr[i] = { ...cur, t: ta.value.slice(0, s) };
      nr.splice(i + 1, 0, { b: cur.b && !e.shiftKey, t: ta.value.slice(en), f: cur.f, lv: cur.b && !e.shiftKey ? lvs[i] : 0 }); // a new line only gets a bullet when the line you press Enter on has one
      edit(nr, i + 1, 0);
    } else if (k === 'Backspace' && s === 0 && en === 0 && plain) {
      if (cur.b) { e.preventDefault(); const nr = lvs[i] > 0 ? shiftLevels(rows, [i], -1).rows : rows.map((r, j) => (j === i ? { ...cur, b: false, lv: 0 } : r)); edit(nr, i, 0); } // first outdent, then drop the bullet
      else if (i > 1 && isHr(rows[i - 1], i - 1) && cur.t === '') { e.preventDefault(); const nr = rows.slice(); nr.splice(i, 1); edit(nr, i - 1, rows[i - 1].t.length); } // empty line under a divider: only the empty line goes, the divider stays
      else if (i > 1 && isHr(rows[i - 1], i - 1)) { e.preventDefault(); const nr = rows.slice(); nr.splice(i - 1, 1); edit(nr, i - 1, 0); } // a line with text: the divider above goes first
      else if (i > 0) { e.preventDefault(); const nr = rows.slice(); const p = rows[i - 1]; nr[i - 1] = { ...p, t: p.t + cur.t }; nr.splice(i, 1); edit(nr, i - 1, p.t.length); }
    } else if (k === 'Delete' && s === ta.value.length && en === s && i < rows.length - 1 && plain && isHr(rows[i + 1], i + 1)) {
      e.preventDefault(); const nr = rows.slice(); nr.splice(i + 1, 1); edit(nr, i, s); // the divider below is removed, not merged into the text
    } else if (k === 'Delete' && s === ta.value.length && en === s && i < rows.length - 1 && plain) {
      e.preventDefault(); const nr = rows.slice(); nr[i] = { ...cur, t: cur.t + rows[i + 1].t }; nr.splice(i + 1, 1); edit(nr, i, cur.t.length);
    } else if ((k === 'ArrowUp' || k === 'ArrowDown') && !e.shiftKey && plain) {
      const lh = parseFloat(getComputedStyle(ta).lineHeight) || 21.75;
      const multi = ta.scrollHeight > lh * 1.6; // a wrapped row: the arrows first move inside it
      if (k === 'ArrowUp') {
        if (i === 0 || (multi && s > 0)) return;
        e.preventDefault(); stopWatch(); focusRowNow(i - 1, Math.min(s, rows[i - 1].t.length));
      } else {
        if (i === rows.length - 1 || (multi && s < ta.value.length)) return;
        e.preventDefault(); stopWatch(); focusRowNow(i + 1, Math.min(s, rows[i + 1].t.length));
      }
    }
  };
  const onPaste = (e, i) => { // pasting several lines makes several bullet points
    const txt = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (!/\n/.test(txt)) return;
    e.preventDefault();
    const ta = e.currentTarget, cur = rows[i];
    const lines = txt.replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, '')).map(l => ({ b: /^\s*[•\-*]\s/.test(l), t: l.replace(/^\s*[•\-*]\s+/, ''), f: cur.f, lv: /^\s*[•\-*]\s/.test(l) ? Math.min(3, Math.floor(l.match(/^\s*/)[0].replace(/\t/g, '  ').length / 2)) : 0 }));
    const before = ta.value.slice(0, ta.selectionStart), after = ta.value.slice(ta.selectionEnd);
    const nr = rows.slice();
    nr[i] = { ...cur, t: before + lines[0].t };
    const tail = lines.slice(1).map(l => ({ b: true, t: l.t, f: cur.f, lv: l.lv }));
    const endLen = tail[tail.length - 1].t.length;
    tail[tail.length - 1].t += after;
    nr.splice(i + 1, 0, ...tail);
    edit(nr, i + tail.length, endLen);
  };

  const lvs = effLevels(rows);
  const dropCls = i => data.drop && data.drop.idx === i ? (data.drop.after ? ' drop-after' : ' drop-before') : '';
  const cls = 'branch' + (data.top ? ' root' : '') + (data.selected ? ' selected' : '') + (data.dim ? ' dim' : '') + (data.linkTo ? ' linkto' : '') + (data.bdrop ? ' dropto' : '');
  // Which formats are on for the lines a format button would change (selected lines, else the line you write in, else the whole box)
  const targetIdx = selSet.size ? Array.from(selSet) : (editing && curRow != null && curRow < rows.length) ? [curRow] : rows.map((_, i) => i);
  const fmtOn = flag => targetIdx.length > 0 && targetIdx.every(i => rows[i] && (rows[i].f || '').includes(flag));
  const fmtBtn = (flag, label, title, extra) => <button key={flag} className={'fm' + (fmtOn(flag) ? ' on' : '') + (extra ? ' ' + extra : '')} title={title}
    onClick={e => { e.stopPropagation(); data.format(flag); }}>{label}</button>;
  return <div ref={box} className={cls}
    onClick={e => { if (!e.nativeEvent.__g) data.clearRows(); data.pick(id); }}
    onFocusCapture={() => setEditing(true)}
    onBlurCapture={e => { if (e.relatedTarget && box.current && box.current.contains(e.relatedTarget)) return;
      // If the focus left the whole embed (Notion, another tab) the box stays unfolded, so the view does not jump. The check waits a moment because
      // the browser only reports the lost focus slightly after the blur.
      setTimeout(() => {
        if (!document.hasFocus()) return;
        if (box.current && box.current.contains(document.activeElement)) return;
        setEditing(false); setCurRow(null); data.endEdit();
      }, 80); }}
    onDragOver={e => { if (data.branchOver(id)) { e.preventDefault(); e.stopPropagation(); return; } if (!data.dragging()) return; e.preventDefault(); data.setDrop(id, rows.length - 1, true); }}
    onDrop={e => { if (data.branchOver(id)) { e.preventDefault(); e.stopPropagation(); data.branchDrop(id); return; } if (!data.dragging()) return; e.preventDefault(); data.rowDrop(id, rows.length - 1, true); }}>
    <Handle type="target" position={Position.Left} style={{ opacity: 0, top: 24 }} />
    <div className={'clamp' + (clipped ? ' clipped' : '')} style={folded ? { maxHeight: MAXH, overflow: 'hidden' } : undefined}>
      <div ref={inner} className="rows">
        {rows.map((r, i) => {
          const fr = data.focusReq;
          const mine = fr && (fr.row === 'last' ? i === rows.length - 1 : fr.row === i);
          return <div key={i} className={'row' + (i === 0 ? ' title' + (rows.length > 1 ? ' hasbody' : '') : r.b ? ' b lv' + lvs[i] : isHr(r, i) ? ' hr' : '') + (selSet.has(i) ? ' sel' : '') + dropCls(i)} style={r.b && i > 0 ? { '--lv': lvs[i] } : undefined}
            onPointerEnter={() => data.rowEnter(id, i)}
            onDragOver={e => { if (!data.dragging()) return; e.preventDefault(); e.stopPropagation(); const b = e.currentTarget.getBoundingClientRect(); data.setDrop(id, i, e.clientY > b.top + b.height / 2); }}
            onDrop={e => { if (!data.dragging()) return; e.preventDefault(); e.stopPropagation(); const b = e.currentTarget.getBoundingClientRect(); data.rowDrop(id, i, e.clientY > b.top + b.height / 2); }}>
            <span className="g nodrag nopan" draggable title={selSet.has(i) ? 'Drag to move the selected lines' : 'Click to select this line, drag to move it (Shift / Ctrl+click for several)'}
              onPointerDown={e => { if (e.button !== 0) return; e.nativeEvent.__g = true; data.rowDown(id, i, e); }}
              onClick={e => { e.nativeEvent.__g = true; data.rowClick(id, i, e); }}
              onDragStart={e => { data.rowDragStart(id, i, e, e.currentTarget.closest('.row')); }}
              onDragEnd={() => data.dragEnd()} />
            <Area className={'nodrag nopan' + (r.f ? ' ' + r.f.split('').map(c => 'f' + c).join(' ') : '')} value={r.t} spellCheck={false} readOnly={isHr(r, i)} aria-label={i === 0 ? 'Title' : isHr(r, i) ? 'Divider' : 'Branch text'} placeholder={i === 0 ? 'Untitled' : ''}
              reqSeq={mine ? fr.seq : 0} reqPos={mine ? fr.pos : null}
              onFocusDone={(a, seq) => { data.focusDone(seq); last.current = { el: a, caret: [a.selectionStart, a.selectionEnd] }; follow(a); }}
              onChange={e => onChange(e, i)} onKeyDown={e => onKey(e, i)} onPaste={e => onPaste(e, i)}
              onDragStart={e => e.preventDefault()} // highlighted text is never dragged away: pressing on it must still start a normal selection or a line sweep
              onPointerDown={e => {
                const ta = e.currentTarget;
                if (document.activeElement !== ta) { try { ta.setSelectionRange(ta.selectionEnd, ta.selectionEnd); } catch {} } // old highlighted text would start a text drag instead of a sweep
                if (e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey) data.textDown(id, i);
              }}
              onSelect={e => { last.current.caret = [e.target.selectionStart, e.target.selectionEnd]; const on = e.target.selectionStart !== e.target.selectionEnd; setTextSel(t => (on ? (t === i ? t : i) : (t === null ? t : null))); }}
              onBlur={e => { if (!(e.relatedTarget && box.current && box.current.contains(e.relatedTarget))) setTextSel(null); }}
              onFocus={() => { data.select(id); setCurRow(i); }} />
          </div>;
        })}
      </div>
      {clipped && <span className="dots" title="Folded: click the box to see everything">…</span>}
    </div>
    {data.selected && !data.moving && textSel === null && !selSet.size && <div className="tools nodrag nopan">
      <button className="sq" title="Move up among its siblings (Shift+↑)" disabled={!data.canUp} onClick={e => { e.stopPropagation(); data.reorder(id, -1); }}>↑</button>
      <button className="sq" title="Move down among its siblings (Shift+↓)" disabled={!data.canDown} onClick={e => { e.stopPropagation(); data.reorder(id, 1); }}>↓</button>
      <button className="sq" title="Fold / unfold only this box (Shift+W)" onClick={e => { e.stopPropagation(); data.toggleBoxFold(id); }}>
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M1.5 3h9M1.5 6h9M1.5 9h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
      {id !== 'root' && <span className="grip" draggable title="Drag this onto another box to move the whole branch there"
        onDragStart={e => { e.stopPropagation(); data.branchDragStart(id, e, box.current); }} onDragEnd={() => data.branchDragEnd()} onClick={e => e.stopPropagation()}>⠿</span>}
      {id !== 'root' && <button title="Change the parent of this branch (M)" onClick={e => { e.stopPropagation(); data.startMove(id); }}>Move</button>}
      {id !== 'root' && <button className={'sq' + (data.nLinks ? ' on' : '')} title={'Connect this box to one more parent (L)' + (data.nLinks ? ' - ' + data.nLinks + ' extra connection(s)' : '')}
        onClick={e => { e.stopPropagation(); data.startLink(id); }}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M5 7a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 7 1.5l-.6.6M7 5a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 5 10.5l.6-.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
      </button>}
      <button title="Add a box at the same level (S)" onClick={e => { e.stopPropagation(); data.addSibling(id); }}>+ Sibling</button>
      {data.canPaste && <button title="Paste here what you copied (Ctrl+V)" onClick={e => { e.stopPropagation(); data.paste(id); }}>Paste</button>}
      {id !== 'root' && <button className="del" title="Delete this box: its sub-branches move up to its parent (Shift+click: delete them too)"
        onClick={e => { e.stopPropagation(); data.remove(id, e.shiftKey); }}>✕</button>}
    </div>}
    {data.selected && !data.moving && (textSel !== null || selSet.size > 0) && (() => {
      const ri = textSel !== null ? textSel : Math.min(...Array.from(selSet));
      let top = -32;
      try { const rowEl = box.current && box.current.querySelectorAll('.row')[ri]; if (rowEl) { const br = box.current.getBoundingClientRect(), rr = rowEl.getBoundingClientRect(); const sc = br.width / (box.current.offsetWidth || br.width) || 1; top = (rr.top - br.top) / sc - 32; } } catch {}
      return <div className="fmt nodrag nopan" style={{ top }} onMouseDown={e => e.preventDefault()}>
        {fmtBtn('b', 'B', 'Bold (Ctrl+B)', 'fb')}
        {fmtBtn('i', 'I', 'Italic (Ctrl+I)', 'fi')}
        {fmtBtn('u', 'U', 'Underline (Ctrl+U)', 'fu')}
        {fmtBtn('s', 'S', 'Strikethrough (Ctrl+Shift+X)', 'fs')}
        <span className="sep" />
        <button className="fm clr" title="Remove all formatting from this line" onClick={e => { e.stopPropagation(); data.format('clear'); }}>Clear</button>
      </div>;
    })()}
    <button className="plus nodrag nopan" title="Add a sub-branch (A)"
      onClick={e => { e.stopPropagation(); data.add(id, 'bottom'); }}>+</button>
    <Handle type="source" position={Position.Bottom} style={{ opacity: 0, left: 22 }} />
  </div>;
}

// Children of every box in display order (older maps: the left/bottom/right order is kept)
function groupItems(items) {
  const groups = new Map();
  for (const item of items) groups.set(item.parent, [...(groups.get(item.parent) || []), item]);
  const rank = { left: 0, bottom: 1, right: 2 };
  for (const group of groups.values()) group.sort((a, b) => rank[a.side] - rank[b.side]);
  return groups;
}

// Makes the display order of some sibling boxes explicit: they all become 'bottom' and the order of the list decides
function setSiblingOrder(list, orderIds) {
  const ids = new Set(orderIds);
  const slots = [];
  list.forEach((it, k) => { if (ids.has(it.id)) slots.push(k); });
  if (slots.length !== orderIds.length) return list;
  const by = new Map(list.map(it => [it.id, it]));
  const out = list.slice();
  slots.forEach((k, n) => { out[k] = { ...by.get(orderIds[n]), side: 'bottom' }; });
  return out;
}

// The whole page as a plain text tree (no instructions: the structure alone tells the story)
function toOutline(items) {
  const groups = groupItems(items);
  const titleOf = it => { const r = parseRows(it.text).find(x => x.t.trim()); return r ? r.t.trim() : '(empty)'; };
  const byId = new Map(items.map(i => [i.id, i]));
  const lines = [];
  const seen = new Set();
  const walk = (item, prefix, last, top) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    const rows = parseRows(item.text).filter((r, i) => i === 0 || r.t.trim());
    const title = (rows[0] && rows[0].t.trim()) || '(empty)';
    const also = (item.links || []).map(l => byId.get(l)).filter(Boolean).map(titleOf);
    lines.push((top ? title : prefix + (last ? '└─ ' : '├─ ') + title) + (also.length ? '  (also under: ' + also.join(' / ') + ')' : ''));
    const kids = groups.get(item.id) || [];
    const next = top ? '' : prefix + (last ? '   ' : '│  ');
    for (const r of rows.slice(1)) lines.push(next + '   ' + (r.b ? '• ' : '') + r.t.trim());
    kids.forEach((child, i) => walk(child, next, i === kids.length - 1, false));
  };
  (groups.get(null) || []).forEach((top, i) => { if (i) lines.push(''); walk(top, '', true, true); });
  return lines.join('\n');
}

// Removes extra connections that point to deleted boxes (they move up to the deleted box's own parent, like its sub-branches do)
const dropLinks = (gone, upTo) => i => {
  if (!i.links || !i.links.some(l => gone.has(l))) return i;
  const keep = i.links.filter(l => !gone.has(l));
  if (upTo && i.parent !== upTo && !keep.includes(upTo)) keep.push(upTo);
  const { links: _l, ...rest } = i;
  return keep.length ? { ...rest, links: keep } : rest;
};

const copyText = async text => {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try { // fallback for frames where the clipboard API is blocked
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
};

// What you copied or cut inside BranchLab (a whole branch, or some lines). It is kept in the browser so it survives changing page.
const readClip = () => {
  try {
    const c = JSON.parse(localStorage.getItem(CLIP_KEY));
    if (c && c.kind === 'branch' && Array.isArray(c.items) && c.items.length) return c;
    if (c && c.kind === 'rows' && Array.isArray(c.rows) && c.rows.length) return c;
  } catch {}
  return null;
};
const saveClip = c => { try { localStorage.setItem(CLIP_KEY, JSON.stringify(c)); } catch {} };

function layout(items, heights) {
  const groups = groupItems(items);
  const positions = {};
  let y = PAD;
  function place(id, depth) {
    if (positions[id]) return;
    positions[id] = { x: PAD + depth * INDENT, y };
    y += (heights[id] || 70) + GAP;
    for (const child of groups.get(id) || []) place(child.id, depth + 1);
  }
  // Several top-level boxes are possible (parent = null)
  for (const top of groups.get(null) || []) place(top.id, 0);
  return positions;
}

export default function App() {
  const [store, setStore] = useState(load); // { pages: [{ id, name, items }], current }
  const storeRef = useRef(store); storeRef.current = store;
  const { pages, current } = store;
  const page = pages.find(p => p.id === current) || pages[0];
  const items = page.items;
  const [selected, setSelected] = useState(null); // no box is selected until you click one
  const [away, setAway] = useState(false); // mouse outside the embed: the little bars around the box hide
  const [focusId, setFocusId] = useState(null);
  const [focusReq, setFocusReq] = useState(null); // asks one line to take the text cursor { box, row, pos, seq }
  const focusSeq = useRef(0);
  const [heights, setHeights] = useState({});
  const [moving, setMoving] = useState(null); // box being moved
  const [linking, setLinking] = useState(null); // box that is being connected to extra parents
  const [rowSel, setRowSel] = useState([]); // selected lines: ["boxId|index", ...]
  const [dropAt, setDropAt] = useState(null); // where dragged lines would land { box, idx, after }
  const [clip, setClip] = useState(readClip);
  const clipRef = useRef(clip); clipRef.current = clip;
  const [help, setHelp] = useState(false);
  const [pageMenu, setPageMenu] = useState(false); // popup with every page, opened from the page label
  const [fold, setFold] = useState(() => { try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; } }); // long boxes show only their first lines
  const [dbg, setDbg] = useState('none so far');
  const [shareText, setShareText] = useState(null); // shown only if the clipboard is blocked
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [closedPage, setClosedPage] = useState(null); // safety net after closing a page: shows an Undo chip for a few seconds
  const menuTimer = useRef(null);
  const [draft, setDraft] = useState('');
  // The map only catches the mouse wheel after a click on it (otherwise the Notion page scrolls normally)
  const [active, setActive] = useState(() => typeof document !== 'undefined' && document.hasFocus());
  const rf = useRef(null);
  const intent = useRef(0); // last moment a loss of focus was wanted (click, Tab, Esc)
  const anchor = useRef(null); // last clicked line (for Shift+click ranges)
  const sweep = useRef(null); // line selection: press in a line's text, hold, and move over other lines of the same box
  const [sweeping, setSweeping] = useState(false);
  const dragging = useRef(false);
  const bdrag = useRef(null); // branch being dragged by its grip
  const [bdropId, setBdropId] = useState(null);

  useEffect(() => {
    const el = document.documentElement;
    const out = () => setAway(true), inn = () => setAway(false);
    el.addEventListener('mouseleave', out); el.addEventListener('mouseenter', inn); el.addEventListener('mousemove', inn);
    return () => { el.removeEventListener('mouseleave', out); el.removeEventListener('mouseenter', inn); el.removeEventListener('mousemove', inn); };
  }, []);
  useEffect(() => {
    const on = () => setActive(true);
    const off = () => setActive(false);
    const mark = () => { intent.current = Date.now(); };
    const up = () => {
      const sw = sweep.current; sweep.current = null;
      if (sw && sw.active) { setSweeping(false); const a = document.activeElement; if (a && a.blur) a.blur(); } // the lines stay selected, the keyboard now acts on them
    };
    const store_ = e => { if (e.key === CLIP_KEY) setClip(readClip()); };
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    window.addEventListener('pointerdown', on, true);
    window.addEventListener('pointerdown', mark, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('storage', store_);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
      window.removeEventListener('pointerdown', on, true);
      window.removeEventListener('pointerdown', mark, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('storage', store_);
    };
  }, []);

  const setItems = next => setStore(s => ({ ...s, pages: s.pages.map(p => p.id === s.current
    ? { ...p, items: typeof next === 'function' ? next(p.items) : next } : p) }));
  const measure = (id, h) => setHeights(old => Math.abs((old[id] || 0) - h) < 1 ? old : { ...old, [id]: h });

  // Scrolls the view just enough to keep a box fully visible
  const keepVisible = (id, typingMode) => {
    const inst = rf.current;
    if (!inst) return;
    const el = document.querySelector('.react-flow__node[data-id="' + id + '"]');
    const wrap = document.querySelector('.canvas');
    if (!el || !wrap) return;
    const a = el.getBoundingClientRect(), b = wrap.getBoundingClientRect();
    const m = 40, mt = 56; // m: room under a box for its format bar; mt: extra room at the top for the toolbar Notion shows over the embed
    let dx = 0, dy = 0;
    if (a.bottom > b.bottom - m) dy = (b.bottom - m) - a.bottom;
    if (a.top + dy < b.top + mt) dy = (b.top + mt) - a.top;
    if (!typingMode) { // while typing the view only follows vertically, never sideways
      if (a.right > b.right - m) dx = (b.right - m) - a.right;
      if (a.left + dx < b.left + m) dx = (b.left + m) - a.left;
    }
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    const v = inst.getViewport();
    inst.setViewport({ x: v.x + dx, y: v.y + dy, zoom: v.zoom }, typingMode ? undefined : { duration: 120 });
  };
  // While you write, the view follows the text cursor itself (not the top of the box), so you always see what you type
  const followCaret = ta => {
    const inst = rf.current;
    const wrap = document.querySelector('.canvas');
    if (!inst || !wrap || !ta || !ta.isConnected) return;
    const r = caretRect(ta), b = wrap.getBoundingClientRect();
    const mt = 56, mb = 24;
    let dy = 0;
    if (r.bottom > b.bottom - mb) dy = (b.bottom - mb) - r.bottom;
    else if (r.top < b.top + mt) dy = (b.top + mt) - r.top;
    if (Math.abs(dy) < 1) return;
    const v = inst.getViewport();
    inst.setViewport({ x: v.x, y: v.y + dy, zoom: v.zoom });
  };

  // History: no confirmations anywhere, Ctrl+Z brings anything back (it covers all pages)
  const past = useRef([]);
  const future = useRef([]);
  const typing = useRef(null); // box being typed in (one typing session = one history step)
  const [, bump] = useState(0);
  const commit = () => {
    past.current.push(storeRef.current);
    if (past.current.length > 100) past.current.shift();
    future.current = [];
    bump(n => n + 1);
  };
  const resetView = () => { setHeights({}); setSelected(null); setFocusId(null); setFocusReq(null); setMoving(null); setLinking(null); setRowSel([]); setDropAt(null); typing.current = null; };
  const restore = snap => {
    if (snap.current !== storeRef.current.current) resetView();
    storeRef.current = snap; setStore(snap); typing.current = null; setFocusId(null); setFocusReq(null); setMoving(null); setLinking(null); setRowSel([]);
    const snapItems = (snap.pages.find(p => p.id === snap.current) || { items: [] }).items;
    setSelected(s => snapItems.some(i => i.id === s) ? s : null); bump(n => n + 1);
  };
  const undo = () => {
    if (!past.current.length) return;
    future.current.push(storeRef.current); restore(past.current.pop());
  };
  const redo = () => {
    if (!future.current.length) return;
    past.current.push(storeRef.current); restore(future.current.pop());
  };

  // ---------- Save, and keep every computer in step ----------
  const lastJson = useRef(null); if (lastJson.current === null) lastJson.current = JSON.stringify(store);
  const pushTimer = useRef(null), dirty = useRef(false), ready = useRef(false), syncing = useRef(false), lastPull = useRef(0), remoteMaps = useRef([]);
  const [syncState, setSyncState] = useState(getCode() ? 'busy' : 'off'); // off | busy | ok | nosrv | err
  const [maps, setMaps] = useState([]);
  const [syncOpen, setSyncOpen] = useState(false);
  const [codeDraft, setCodeDraft] = useState('');
  const [renamingMap, setRenamingMap] = useState(false);
  const [draftMap, setDraftMap] = useState('');
  const errState = e => (e && e.status === 501 ? 'nosrv' : 'err');

  const refreshMaps = remote => {
    if (remote) remoteMaps.current = remote;
    const by = new Map();
    for (const x of remoteMaps.current) if (!x.deleted) by.set(x.m, { m: x.m, title: x.title || (x.m ? 'Map ' + x.m.slice(0, 6) : 'Main map'), rank: typeof x.rank === 'number' ? x.rank : undefined });
    for (const m of localMaps()) {
      const st = readStore(m);
      if (!st) continue;
      if (m !== MAP && isDefaultStore(st) && !(+localStorage.getItem(tsKeyFor(m)))) { if (!by.has(m)) continue; }
      else by.set(m, { m, title: mapTitle(st, m), rank: typeof st.rank === 'number' ? st.rank : undefined });
    }
    by.set(MAP, { m: MAP, title: mapTitle(storeRef.current, MAP), rank: typeof storeRef.current.rank === 'number' ? storeRef.current.rank : undefined });
    setMaps(Array.from(by.values()).sort((a, b) => ((a.rank ?? 1e9) - (b.rank ?? 1e9)) || a.title.localeCompare(b.title)));
  };
  // Replaces what is on screen by a store that came from the server
  const applyRemote = st => {
    past.current = []; future.current = []; resetView();
    lastJson.current = JSON.stringify(st); storeRef.current = st; setStore(st); bump(n => n + 1);
  };
  const push = async keepalive => {
    if (!getCode()) return;
    clearTimeout(pushTimer.current);
    if (!dirty.current) return;
    if (!ready.current) { pushTimer.current = setTimeout(() => push(), 1500); return; }
    dirty.current = false;
    const st = storeRef.current, ts = +localStorage.getItem(tsKeyFor(MAP)) || Date.now();
    setSyncState('busy');
    try {
      const r = await callApi({ action: 'put', map: MAP, store: st, ts, title: mapTitle(st, MAP) }, keepalive);
      if (r.stale) { const c = cleanStore(r.remote && r.remote.store); if (c) { try { localStorage.setItem(tsKeyFor(MAP), String(r.remote.ts)); } catch {} applyRemote(c); } }
      setSyncState('ok'); refreshMaps();
    } catch (e) { dirty.current = true; setSyncState(errState(e)); }
  };
  // Compares one map here and online: the newest wins (the replaced copy is kept in branchlab-bak-v1:<map>)
  const reconcile = async m => {
    const key = keyFor(m), tkey = tsKeyFor(m);
    const local = readStore(m), lts = +localStorage.getItem(tkey) || 0;
    const untouched = (!local || isDefaultStore(local)) && lts === 0;
    const dts = +localStorage.getItem(delKeyFor(m)) || 0;
    const r = await callApi({ action: 'get', map: m });
    if (dts) { // this computer deleted the map: tell the server, unless it was edited somewhere else after that
      if (!r.found || r.deleted || r.ts <= dts) { await callApi({ action: 'delete', map: m, ts: dts }); try { localStorage.removeItem(delKeyFor(m)); } catch {} return 'deleted'; }
      try { localStorage.removeItem(delKeyFor(m)); } catch {}
    }
    const sendLocal = async () => {
      const ts = lts || Date.now();
      try { localStorage.setItem(tkey, String(ts)); } catch {}
      await callApi({ action: 'put', map: m, store: local, ts, title: mapTitle(local, m) });
    };
    if (!r.found && r.deleted) { // deleted on another computer
      if (m === MAP || (!untouched && lts > r.ts)) { if (untouched) return 'same'; try { localStorage.setItem(tkey, String(Date.now())); } catch {} await sendLocal(); return 'pushed'; } // never remove the map you are looking at; a map edited after the deletion stays
      if (local) { try { localStorage.setItem('branchlab-bak-v1:' + (m || '_default'), JSON.stringify(local)); } catch {} }
      try { localStorage.removeItem(key); localStorage.removeItem(tkey); } catch {}
      return 'deleted';
    }
    if (!r.found) { if (untouched) return 'same'; await sendLocal(); return 'pushed'; }
    if (untouched || r.ts > lts) {
      const st = cleanStore(r.store);
      if (!st) return 'same';
      if (local && !untouched) { try { localStorage.setItem('branchlab-bak-v1:' + (m || '_default'), JSON.stringify(local)); } catch {} }
      try { localStorage.setItem(tkey, String(r.ts)); } catch {}
      if (m === MAP) applyRemote(st); else { try { localStorage.setItem(key, JSON.stringify(st)); } catch {} }
      return 'pulled';
    }
    if (lts > r.ts) { await sendLocal(); return 'pushed'; }
    return 'same';
  };
  const syncAll = async () => {
    if (!getCode() || syncing.current) return;
    syncing.current = true; setSyncState('busy');
    try {
      const rl = await callApi({ action: 'list' });
      const names = [MAP, ...Array.from(new Set([...localMaps(), ...localTombs(), ...(rl.maps || []).filter(x => !x.deleted || localStorage.getItem(keyFor(x.m))).map(x => x.m)])).filter(x => x !== MAP)];
      for (const m of names) { try { await reconcile(m); } catch (e) { if (m === MAP) throw e; } }
      const rl2 = await callApi({ action: 'list' });
      setSyncState('ok'); refreshMaps(rl2.maps || []);
    } catch (e) { setSyncState(errState(e)); }
    finally { ready.current = true; syncing.current = false; }
  };
  const pullCurrent = async () => {
    const act = document.activeElement;
    if (!getCode() || dirty.current || !ready.current || syncing.current || Date.now() - lastPull.current < 4000) return;
    if (act && act.matches && act.matches('.row textarea')) return; // never replace the page under your cursor
    lastPull.current = Date.now();
    try { await reconcile(MAP); setSyncState('ok'); } catch (e) { setSyncState(errState(e)); }
  };
  const saveCode = () => {
    const c = codeDraft.trim();
    if (c.length < 6) return;
    try { localStorage.setItem(SYNC_KEY, c); } catch {}
    setCodeDraft(''); ready.current = false; syncing.current = false; syncAll();
  };
  const turnOff = () => { try { localStorage.removeItem(SYNC_KEY); } catch {} setSyncState('off'); };
  const goMap = async m => {
    await Promise.race([push(), new Promise(r => setTimeout(r, 1500))]);
    const u = new URL(window.location.href);
    if (m) u.searchParams.set('m', m); else u.searchParams.delete('m');
    window.location.href = u.toString();
  };
  const newMap = () => goMap('m' + Math.random().toString(36).slice(2, 10));
  const [confirmDel, setConfirmDel] = useState(null); // map waiting for the "Delete" confirmation
  const [notice, setNotice] = useState('');
  const dnd = useRef(null);
  const [dropKey, setDropKey] = useState(null);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(t); }, [notice]);
  // Changes another map that is stored on this computer (rank, pages) and sends it online
  const patchMapLocal = (m, fn) => {
    const st = readStore(m);
    if (!st) return false;
    const next = fn(st), ts = Date.now();
    try { localStorage.setItem(keyFor(m), JSON.stringify(next)); localStorage.setItem(tsKeyFor(m), String(ts)); } catch {}
    if (getCode()) callApi({ action: 'put', map: m, store: next, ts, title: mapTitle(next, m) }).catch(() => {}); // if it fails, the next sync sends the newer copy
    return true;
  };
  const askDeleteMap = m => {
    const st = m === MAP ? storeRef.current : readStore(m);
    const mp = maps.find(x => x.m === m);
    setConfirmDel({ m, title: mp ? mp.title : mapTitle(st, m), count: st ? st.pages.length : 0 });
    setPageMenu(false); setSyncOpen(false);
  };
  const doDeleteMap = async () => {
    const m = confirmDel.m;
    const st = m === MAP ? storeRef.current : readStore(m), ts = Date.now();
    if (st) { try { localStorage.setItem('branchlab-bak-v1:' + (m || '_default'), JSON.stringify(st)); } catch {} } // last safety copy, never shown in the app
    if (m === MAP) { dirty.current = false; clearTimeout(pushTimer.current); }
    try { localStorage.removeItem(keyFor(m)); localStorage.removeItem(tsKeyFor(m)); localStorage.setItem(delKeyFor(m), String(ts)); } catch {}
    setConfirmDel(null);
    if (getCode()) { try { await callApi({ action: 'delete', map: m, ts }); localStorage.removeItem(delKeyFor(m)); } catch {} }
    remoteMaps.current = remoteMaps.current.filter(x => x.m !== m);
    if (m === MAP) {
      const next = maps.find(x => x.m !== m);
      if (next) goMap(next.m); else if (m === '') window.location.reload(); else goMap('');
    } else { refreshMaps(); setNotice('Map deleted.'); }
  };
  // Pages: put one before another, or into another map
  const reorderPage = (id, toId) => {
    if (id === toId) return;
    commit();
    setStore(s => {
      const arr = s.pages.slice(), a = arr.findIndex(p => p.id === id), b = arr.findIndex(p => p.id === toId);
      if (a < 0 || b < 0) return s;
      const [x] = arr.splice(a, 1); arr.splice(b, 0, x);
      return { ...s, pages: arr };
    });
  };
  const movePageToMap = (pageId, tm) => {
    if (tm === MAP) return;
    if (pages.length <= 1) { setNotice('A map keeps at least one page.'); return; }
    const pg = pages.find(p => p.id === pageId);
    if (!pg) return;
    const ok = patchMapLocal(tm, s => ({ ...s, pages: [...s.pages, { ...pg, id: s.pages.some(p => p.id === pg.id) ? crypto.randomUUID() : pg.id }] }));
    if (!ok) { setNotice('Open that map once first: it is not on this computer yet.'); return; }
    commit();
    const idx = pages.findIndex(p => p.id === pageId), rest = pages.filter(p => p.id !== pageId);
    const nextCurrent = pageId === current ? rest[Math.max(0, idx - 1)].id : current;
    if (nextCurrent !== current) resetView();
    setStore(s => ({ ...s, pages: rest, current: nextCurrent }));
    const mp = maps.find(x => x.m === tm);
    setNotice('Page moved to “' + (mp ? mp.title : 'the map') + '”.');
  };
  // Maps: the order is saved as a rank inside each map (so it is the same on every computer)
  const reorderMaps = (from, to) => {
    const list = maps.map(x => x.m), a = list.indexOf(from), b = list.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    list.splice(a, 1); list.splice(b, 0, from);
    const ranked = list.map((m, i) => ({ ...maps.find(x => x.m === m), rank: i }));
    for (const x of ranked) {
      const before = maps.find(y => y.m === x.m);
      if (before.rank === x.rank) continue;
      if (x.m === MAP) setStore(s => ({ ...s, rank: x.rank })); else patchMapLocal(x.m, s => ({ ...s, rank: x.rank }));
    }
    setMaps(ranked);
  };
  const finishMapRename = () => { const t = draftMap.trim().slice(0, 40); setStore(s => ({ ...s, title: t })); setRenamingMap(false); };
  const exportAll = async () => {
    const list = localMaps().map(m => ({ m, ts: +localStorage.getItem(tsKeyFor(m)) || 0, store: readStore(m) })).filter(x => x.store && (x.m === MAP || !isDefaultStore(x.store)));
    const text = JSON.stringify({ app: 'BranchLab', version: VERSION, exported: new Date().toISOString(), maps: list }, null, 1);
    // Notion's frame often blocks downloads, so the text is also shown (and copied) here: paste it in a file, or straight into Import on the other computer
    setJsonText(text); setImportOpen(false); setSyncMsg((await copyText(text)) ? 'Copied to the clipboard.' : 'Click the text, Ctrl+A, Ctrl+C.');
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'branchlab-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const importFile = async file => { try { await importText(await file.text()); } catch { setSyncMsg('This file could not be read.'); } };
  const importText = async text => {
    try {
      const data = JSON.parse(text);
      const list = (data && Array.isArray(data.maps) ? data.maps : []).map(x => ({ m: String(x.m || '').replace(/[^\w-]/g, '').slice(0, 64), st: cleanStore(x.store) })).filter(x => x.st);
      if (!list.length) { setSyncMsg('This file has no map.'); return; }
      for (const x of list) {
        const old = readStore(x.m);
        if (old && !isDefaultStore(old)) { try { localStorage.setItem('branchlab-bak-v1:' + (x.m || '_default'), JSON.stringify(old)); } catch {} }
        localStorage.setItem(keyFor(x.m), JSON.stringify(x.st)); localStorage.setItem(tsKeyFor(x.m), String(Date.now()));
      }
      window.location.reload();
    } catch { setSyncMsg('This text could not be read. Paste everything the export gave.'); }
  };
  const [syncMsg, setSyncMsg] = useState('');
  const [jsonText, setJsonText] = useState(null); // export text shown in the Sync box
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');

  useEffect(() => {
    const j = JSON.stringify(store);
    try { localStorage.setItem(KEY, j); } catch {}
    if (j === lastJson.current) return; // nothing changed by you (first start, or a copy that just came from another computer)
    lastJson.current = j;
    const ts = Date.now();
    try { localStorage.setItem(tsKeyFor(MAP), String(ts)); } catch {}
    dirty.current = true;
    if (getCode()) { clearTimeout(pushTimer.current); pushTimer.current = setTimeout(() => push(), 1200); }
  }, [store]);
  useEffect(() => {
    syncAll();
    const onFocus = () => pullCurrent();
    const onBlur = () => push();
    const onHide = () => push(true);
    window.addEventListener('focus', onFocus); window.addEventListener('blur', onBlur); window.addEventListener('pagehide', onHide);
    refreshMaps();
    return () => { window.removeEventListener('focus', onFocus); window.removeEventListener('blur', onBlur); window.removeEventListener('pagehide', onHide); };
  }, []);
  useEffect(() => { if (pageMenu) { setSyncOpen(false); refreshMaps(); pullCurrent(); } }, [pageMenu]);

  // After adding a box, the view follows it if it is not already visible
  useEffect(() => {
    if (!focusId) return;
    const t = setTimeout(() => keepVisible(focusId), 140);
    return () => clearTimeout(t);
  }, [focusId]);

  // Stops the browser from shifting the content when the text cursor gets close to an edge
  const stopScroll = e => {
    const t = e.target;
    if (t && (t.scrollTop || t.scrollLeft)) { t.scrollTop = 0; t.scrollLeft = 0; }
  };

  const fr = (box, row, pos) => setFocusReq({ box, row, pos, seq: ++focusSeq.current });
  const focusDone = seq => setFocusReq(f => (f && f.seq === seq ? null : f));
  const swept = useRef(0); // a sweep ends with a click on the box itself: it must not clear what was just selected
  const clearRows = () => { if (Date.now() - swept.current < 400) return; setRowSel(s => (s.length ? [] : s)); };
  // Writes new lines into a box. structural = Enter / merge / paste (own undo step); otherwise normal typing (one undo step per typing session)
  const editRows = (id, nextRows, opts = {}) => {
    const text = joinRows(nextRows);
    if (opts.structural) { commit(); typing.current = null; }
    else if (typing.current !== id) { commit(); typing.current = id; }
    clearRows();
    setItems(old => old.map(i => (i.id === id ? { ...i, text } : i)));
    if (opts.focus) fr(id, opts.focus.row, opts.focus.pos);
  };
  const endEdit = () => { typing.current = null; };
  const add = (parent, side) => { const id = crypto.randomUUID();
    commit(); typing.current = null; clearRows();
    // a new sub-branch becomes the FIRST one among its siblings (right under its parent)
    setItems(old => {
      const merged = [...old, { id, parent, side, text: 'New possibility' }];
      const kids = (groupItems(merged).get(parent) || []).map(x => x.id).filter(x => x !== id);
      return setSiblingOrder(merged, [id, ...kids]);
    });
    setSelected(id); setFocusId(id); fr(id, 0, 'all'); };
  // Same level as the chosen box, placed right after it (also works for the initial box)
  const addSibling = id => {
    const cur = items.find(i => i.id === id);
    if (!cur) return;
    const nid = crypto.randomUUID();
    commit(); typing.current = null; clearRows();
    setItems(old => {
      const idx = old.findIndex(i => i.id === id);
      const copy = old.slice();
      copy.splice(idx + 1, 0, { id: nid, parent: cur.parent, side: cur.side, text: cur.parent === null ? 'New decision' : 'New possibility' });
      return copy;
    });
    setSelected(nid); setFocusId(nid); fr(nid, 0, 'all');
  };
  // Deleting a box: its sub-branches are NOT lost, they move up and join its parent, at the place the box had.
  // withSub = true (Shift) deletes the box together with everything below it.
  const remove = (target = selected, withSub = false) => {
    if (target === 'root') return;
    const cur = items.find(i => i.id === target);
    if (!cur) return;
    commit(); typing.current = null; clearRows();
    if (withSub) {
      const gone = descendants(items, target);
      setItems(old => old.filter(i => !gone.has(i.id)).map(dropLinks(gone)));
      setSelected(cur.parent || 'root'); setFocusId(null);
      return;
    }
    const kids = (groupItems(items).get(target) || []).map(k => k.id);
    const sib = (groupItems(items).get(cur.parent) || []).map(x => x.id);
    const order = [];
    for (const x of sib) { if (x === target) kids.forEach(k => order.push(k)); else order.push(x); }
    setItems(old => setSiblingOrder(old.filter(i => i.id !== target).map(i => (i.parent === target ? { ...i, parent: cur.parent } : i)).map(dropLinks(new Set([target]), cur.parent)), order));
    setSelected(kids[0] || cur.parent || 'root'); setFocusId(null);
  };
  // Clears the current page only (other pages are untouched)
  const reset = () => { commit(); resetView(); setItems(makeStart()); };
  // Changes the parent of a branch (with all its descendants) without deleting anything
  const reparent = (id, newParent) => {
    if (id === newParent) return;
    commit(); typing.current = null;
    setItems(old => {
      const moved = old.find(i => i.id === id);
      if (!moved) return old;
      let list = old, order = null;
      if (newParent && descendants(old, id).has(newParent)) {
        // The target sits inside the moved branch: it takes the place of the moved box (same parent, same position), then the moved box goes under it.
        order = (groupItems(old).get(moved.parent) || []).map(x => (x.id === id ? newParent : x.id));
        list = old.map(i => {
          if (i.id !== newParent) return i;
          const { links: tl, ...tr } = i;
          const tk = (tl || []).filter(l => l !== moved.parent);
          return { ...tr, ...(tk.length ? { links: tk } : {}), parent: moved.parent, side: 'bottom' };
        });
      }
      const m2 = list.find(i => i.id === id);
      const { links: ls, ...rest } = m2;
      const keep = (ls || []).filter(l => l !== newParent);
      const out = [...list.filter(i => i.id !== id), { ...rest, ...(keep.length ? { links: keep } : {}), parent: newParent, side: 'bottom' }];
      return order ? setSiblingOrder(out, order) : out;
    });
    setMoving(null); setSelected(id);
    intent.current = Date.now();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    setTimeout(() => keepVisible(id), 140);
  };
  const startMove = id => { if (id !== 'root') setMoving(id); };
  const anyOverride = () => storeRef.current.pages.some(p => p.items.some(i => i.fold !== undefined));
  // All boxes: fold long text or not (this also resets the choice made on single boxes)
  const toggleFold = () => {
    const n = !fold;
    if (anyOverride()) {
      commit();
      setStore(s => ({ ...s, pages: s.pages.map(p => ({ ...p, items: p.items.map(i => { if (i.fold === undefined) return i; const { fold: _f, ...r } = i; return r; }) })) }));
    }
    setFold(n);
    try { localStorage.setItem(FOLD_KEY, n ? '1' : '0'); } catch {}
  };
  // Only the chosen box: fold or unfold it, whatever the general setting is
  const toggleBoxFold = id => {
    const it = items.find(i => i.id === id);
    if (!it) return;
    const eff = it.fold === undefined ? fold : it.fold;
    commit();
    setItems(old => old.map(i => (i.id === id ? { ...i, fold: !eff } : i)));
  };
  // Reorders a box among the boxes that share its parent (its sub-branches follow it). Ctrl+Z undoes it.
  const reorder = (id, d) => {
    const cur = items.find(i => i.id === id);
    if (!cur) return;
    const order = (groupItems(items).get(cur.parent) || []).map(x => x.id);
    const i = order.indexOf(id), j = i + d;
    if (i < 0) return;
    if (j < 0 || j >= order.length) { // at the end of its siblings: it leaves its parent and lands just before / after it
      const P = items.find(x => x.id === cur.parent);
      if (!P || P.parent === null) return;
      commit(); typing.current = null;
      setItems(old => {
        const { links: ls, ...rest } = old.find(x => x.id === id);
        const keep = (ls || []).filter(l => l !== P.parent);
        const list = old.map(x => (x.id === id ? { ...rest, ...(keep.length ? { links: keep } : {}), parent: P.parent, side: 'bottom' } : x));
        const ord = (groupItems(list).get(P.parent) || []).map(x => x.id).filter(x => x !== id);
        const k = ord.indexOf(P.id);
        ord.splice(d > 0 ? k + 1 : k, 0, id);
        return setSiblingOrder(list, ord);
      });
      setTimeout(() => keepVisible(id), 140);
      return;
    }
    [order[i], order[j]] = [order[j], order[i]];
    commit(); typing.current = null;
    setItems(old => setSiblingOrder(old, order));
    setTimeout(() => keepVisible(id), 140);
  };

  // ---------- Lines: selection, move, copy ----------
  const selInfo = () => {
    const ord = new Map(items.map((it, k) => [it.id, k]));
    const byBox = new Map(items.map(it => [it.id, parseRows(it.text)]));
    const sel = rowSel.map(splitKey).filter(s => byBox.has(s.box) && s.i >= 0 && s.i < byBox.get(s.box).length)
      .sort((a, b) => (ord.get(a.box) - ord.get(b.box)) || a.i - b.i);
    return { byBox, sel };
  };
  const writeBoxes = map => setItems(old => old.map(it => {
    if (!map.has(it.id)) return it;
    const rs = map.get(it.id);
    return { ...it, text: joinRows(rs.length ? rs : [{ b: false, t: '' }]) };
  }));
  const textDown = (box, i) => { if (!moving && !linking) sweep.current = { box, anchor: i, active: false }; };
  const rowDown = (box, i, e) => {
    if (moving) return;
    setSelected(box);
    intent.current = Date.now();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // so the keyboard shortcuts act on the lines, not on a text field
    const key = keyOf(box, i), mod = e.ctrlKey || e.metaKey;
    if (e.shiftKey && anchor.current && anchor.current.box === box) { // Shift+click: everything between the last clicked line and this one
      const lo = Math.min(anchor.current.i, i), hi = Math.max(anchor.current.i, i);
      const range = []; for (let n = lo; n <= hi; n++) range.push(keyOf(box, n));
      setRowSel(s => (mod ? Array.from(new Set([...s, ...range])) : range));
      e.preventDefault(); return;
    }
    if (mod) { // Ctrl+click: add or remove one line (also from another box)
      setRowSel(s => (s.includes(key) ? s.filter(k => k !== key) : [...s, key]));
      anchor.current = { box, i }; e.preventDefault(); return;
    }
    if (rowSel.includes(key)) return; // already selected: a drag from here moves all the selected lines
    setRowSel([key]); anchor.current = { box, i }; // a drag from this dot moves just this line
  };
  const rowClick = (box, i, e) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey || moving) return;
    setRowSel([keyOf(box, i)]); anchor.current = { box, i };
  };
  const rowEnter = (box, i) => { // holding the mouse down and sweeping over lines selects them
    const s = sweep.current;
    if (!s || s.box !== box) return;
    if (!s.active) {
      if (i === s.anchor) return; // still inside the line where you pressed: that is a normal text selection
      s.active = true; setSweeping(true); anchor.current = { box, i: s.anchor };
      try { window.getSelection().removeAllRanges(); const a = document.activeElement; if (a && a.setSelectionRange) a.setSelectionRange(a.selectionEnd, a.selectionEnd); } catch {}
    }
    const lo = Math.min(s.anchor, i), hi = Math.max(s.anchor, i);
    const range = []; for (let n = lo; n <= hi; n++) range.push(keyOf(box, n));
    if (range.length > 1) swept.current = Date.now();
    setRowSel(range);
  };
  const rowDragStart = (box, i, e, rowEl) => {
    sweep.current = null;
    dragging.current = true;
    let { byBox, sel } = selInfo();
    if (!sel.some(s => s.box === box && s.i === i)) { // dragging a line that is not selected: it moves alone
      sel = [{ box, i }]; setRowSel([keyOf(box, i)]);
    }
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', sel.map(s => rowsText([byBox.get(s.box)[s.i]])).join('\n'));
      if (sel.length > 1) { // a small label tells how many lines travel together
        const g = document.createElement('div');
        g.textContent = sel.length + ' lines';
        g.style.cssText = 'position:fixed;left:-200px;top:0;padding:5px 10px;font:600 12px ui-sans-serif,system-ui,sans-serif;color:#fff;background:#2383e2;border-radius:8px';
        document.body.appendChild(g);
        e.dataTransfer.setDragImage(g, 10, 12);
        setTimeout(() => g.remove(), 0);
      } else if (rowEl) e.dataTransfer.setDragImage(rowEl, 12, 10);
    } catch {}
  };
  const branchDragStart = (id, e, el) => { bdrag.current = id; setSelected(id); try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'branch'); if (el) e.dataTransfer.setDragImage(el, 12, 12); } catch {} };
  const branchDragEnd = () => { bdrag.current = null; setBdropId(null); };
  const branchOver = id => { if (!bdrag.current || bdrag.current === id) return false; setBdropId(b => (b === id ? b : id)); return true; };
  const branchDrop = id => { const d = bdrag.current; bdrag.current = null; setBdropId(null); if (d && d !== id) reparent(d, id); };
  const dragEnd = () => { dragging.current = false; setDropAt(null); };
  const setDrop = (box, idx, after) => setDropAt(d => (d && d.box === box && d.idx === idx && d.after === after ? d : { box, idx, after }));
  // Moves the selected lines (they can come from several boxes) before / after one line of any box
  const moveRows = (tBox, tIdx, after) => {
    const { byBox, sel } = selInfo();
    if (!sel.length || !byBox.has(tBox)) return;
    if (sel.some(s => s.box === tBox && s.i === tIdx)) return;
    const moved = sel.map(s => ({ ...byBox.get(s.box)[s.i] }));
    const insertAt = tIdx + (after ? 1 : 0);
    const removedBefore = sel.filter(s => s.box === tBox && s.i < insertAt).length;
    const gone = new Set(sel.map(s => keyOf(s.box, s.i)));
    const next = new Map();
    for (const [b, rs] of byBox) next.set(b, rs.filter((_, i) => !gone.has(keyOf(b, i))));
    const at = insertAt - removedBefore;
    next.get(tBox).splice(at, 0, ...moved);
    const touched = new Set([...sel.map(s => s.box), tBox]);
    commit(); typing.current = null;
    writeBoxes(new Map([...touched].map(b => [b, next.get(b)])));
    setRowSel(moved.map((_, n) => keyOf(tBox, at + n)));
    setSelected(tBox);
  };
  const rowDrop = (box, idx, after) => { dragging.current = false; setDropAt(null); moveRows(box, idx, after); };
  // Alt+↑ / Alt+↓: moves the selected lines (or the line you are writing in) up / down inside their box
  const shiftRows = d => {
    let keys = rowSel, refocus = null;
    const act = document.activeElement;
    if (!keys.length && act && act.matches && act.matches('.row textarea')) {
      const row = act.closest('.row'), node = act.closest('.react-flow__node');
      if (row && node) { const idx = Array.prototype.indexOf.call(row.parentElement.children, row); keys = [keyOf(node.dataset.id, idx)]; refocus = { box: node.dataset.id, pos: act.selectionStart }; }
    }
    if (!keys.length) return;
    const byBox = new Map(items.map(it => [it.id, parseRows(it.text)]));
    const perBox = new Map();
    for (const k of keys) { const s = splitKey(k); if (byBox.has(s.box)) perBox.set(s.box, [...(perBox.get(s.box) || []), s.i]); }
    const changed = new Map(), newSel = [];
    for (const [b, idxs] of perBox) {
      const rs = byBox.get(b).slice(), n = rs.length;
      const flags = rs.map((_, i) => idxs.includes(i));
      if (d < 0) { for (let i = 1; i < n; i++) if (flags[i] && !flags[i - 1]) { [rs[i - 1], rs[i]] = [rs[i], rs[i - 1]]; [flags[i - 1], flags[i]] = [flags[i], flags[i - 1]]; } }
      else { for (let i = n - 2; i >= 0; i--) if (flags[i] && !flags[i + 1]) { [rs[i + 1], rs[i]] = [rs[i], rs[i + 1]]; [flags[i + 1], flags[i]] = [flags[i], flags[i + 1]]; } }
      flags.forEach((f, i) => { if (f) newSel.push(keyOf(b, i)); });
      if (joinRows(rs) !== joinRows(byBox.get(b))) changed.set(b, rs);
    }
    if (!changed.size) return;
    commit(); typing.current = null;
    writeBoxes(changed);
    if (refocus) { const s = splitKey(newSel.find(k => splitKey(k).box === refocus.box)); fr(refocus.box, s.i, refocus.pos); }
    else setRowSel(newSel);
  };
  const indentRows = d => {
    const { byBox, sel } = selInfo();
    if (!sel.length) return;
    const map = new Map(); let any = false;
    for (const b of new Set(sel.map(x => x.box))) {
      const r = shiftLevels(byBox.get(b), sel.filter(x => x.box === b).map(x => x.i), d);
      if (r.changed) { map.set(b, r.rows); any = true; }
    }
    if (!any) return;
    commit(); typing.current = null;
    writeBoxes(map);
  };
  const deleteRows = () => {
    const { byBox, sel } = selInfo();
    if (!sel.length) return;
    const gone = new Set(sel.map(s => keyOf(s.box, s.i)));
    const map = new Map();
    for (const b of new Set(sel.map(s => s.box))) map.set(b, byBox.get(b).filter((_, i) => !gone.has(keyOf(b, i))));
    commit(); typing.current = null;
    writeBoxes(map); setRowSel([]);
  };
  const putClip = c => { saveClip(c); setClip(c); clipRef.current = c; };
  const copyRows = cut => {
    const { byBox, sel } = selInfo();
    if (!sel.length) return;
    const rows = sel.map(s => ({ ...byBox.get(s.box)[s.i] }));
    putClip({ kind: 'rows', rows });
    copyText(rowsText(rows));
    if (cut) deleteRows();
  };
  const pasteRows = boxId => {
    const c = clipRef.current || readClip();
    if (!c || c.kind !== 'rows') return;
    let box = boxId, idx = null;
    const { sel } = selInfo();
    if (sel.length) { const l = sel[sel.length - 1]; box = l.box; idx = l.i + 1; }
    const it = items.find(i => i.id === box);
    if (!it) return;
    const rs = parseRows(it.text);
    const only = rs.length === 1 && !rs[0].t;
    const at = only ? 0 : idx == null ? rs.length : idx;
    if (only) rs.splice(0, 1);
    rs.splice(at, 0, ...c.rows.map(r => ({ ...r })));
    commit(); typing.current = null;
    writeBoxes(new Map([[box, rs]]));
    setRowSel(c.rows.map((_, n) => keyOf(box, at + n))); setSelected(box);
  };

  // ---------- Branches: copy / cut / paste, also from one page to another ----------
  const copyBranch = (id, cut) => {
    const sub = descendants(items, id);
    const list = items.filter(i => sub.has(i.id)).map(i => ({ ...i }));
    putClip({ kind: 'branch', rootId: id, items: list });
    copyText(toOutline(list.map(i => (i.id === id ? { ...i, parent: null } : i))));
    if (cut && id !== 'root') remove(id, true);
  };
  // The pasted branch keeps all its own connections and joins the box you choose as a new last sub-branch
  const pasteBranch = parentId => {
    const c = clipRef.current || readClip();
    if (!c || c.kind !== 'branch' || !items.some(i => i.id === parentId)) return;
    const map = new Map(c.items.map(i => [i.id, crypto.randomUUID()]));
    const newRoot = map.get(c.rootId);
    if (!newRoot) return;
    const fresh = c.items.map(i => ({
      ...i, id: map.get(i.id),
      parent: i.id === c.rootId ? parentId : (map.has(i.parent) ? map.get(i.parent) : parentId),
      side: i.id === c.rootId ? 'bottom' : i.side,
      links: (i.links || []).filter(l => map.has(l)).map(l => map.get(l)),
    })).map(i => (i.links.length ? i : (({ links: _l, ...r }) => r)(i)));
    commit(); typing.current = null; clearRows();
    setItems(old => {
      const merged = [...old, ...fresh];
      const kids = (groupItems(merged).get(parentId) || []).map(x => x.id).filter(x => x !== newRoot);
      return setSiblingOrder(merged, [...kids, newRoot]);
    });
    setSelected(newRoot); setFocusId(newRoot);
  };
  const paste = boxId => {
    const c = clipRef.current || readClip();
    if (!c) return;
    if (c.kind === 'branch') pasteBranch(boxId); else pasteRows(boxId);
  };

  // ---------- Extra connections: a box can hang under its main parent AND be connected to more boxes ----------
  const startLink = id => { if (id !== 'root') { setLinking(id); setSelected(id); } };
  const toggleLink = target => {
    const me = items.find(i => i.id === linking);
    if (!me || target === linking || target === me.parent || !items.some(i => i.id === target)) return;
    commit(); typing.current = null;
    setItems(old => old.map(i => {
      if (i.id !== linking) return i;
      const ls = i.links || [];
      const next = ls.includes(target) ? ls.filter(l => l !== target) : [...ls, target];
      const { links: _l, ...rest } = i;
      return next.length ? { ...rest, links: next } : rest;
    }));
  };

  // ---------- Text format (whole lines): the selected lines, else the line you write in, else every line of the selected box ----------
  const applyFormat = flag => {
    let targets = [];
    if (rowSel.length) targets = selInfo().sel.map(s => [s.box, s.i]);
    else {
      const act = document.activeElement;
      const node = act && act.closest && act.closest('.react-flow__node');
      if (act && act.matches && act.matches('.row textarea') && node) {
        const row = act.closest('.row');
        targets = [[node.dataset.id, Array.prototype.indexOf.call(row.parentElement.children, row)]];
      } else {
        const it = items.find(i => i.id === selected);
        if (it) targets = parseRows(it.text).map((_, i) => [it.id, i]);
      }
    }
    if (!targets.length) return;
    const byBox = new Map(items.map(it => [it.id, parseRows(it.text)]));
    targets = targets.filter(([b, i]) => byBox.has(b) && byBox.get(b)[i]);
    if (!targets.length) return;
    const has = ([b, i]) => (byBox.get(b)[i].f || '').includes(flag);
    const allOn = flag !== 'clear' && targets.every(has);
    const changed = new Map();
    for (const [b, i] of targets) {
      const rs = changed.get(b) || byBox.get(b).map(r => ({ ...r }));
      const set = new Set((rs[i].f || '').split('').filter(Boolean));
      if (flag === 'clear') set.clear();
      else if (allOn) set.delete(flag);
      else { if (COLORS.includes(flag)) COLORS.split('').forEach(c => set.delete(c)); set.add(flag); }
      rs[i].f = fmtStr(set);
      changed.set(b, rs);
    }
    commit(); typing.current = null;
    writeBoxes(changed);
  };

  const pick = id => {
    if (linking) { toggleLink(id); return; }
    if (moving) { if (id === moving) setMoving(null); else reparent(moving, id); return; } // any box, any level (even one inside the moved branch)
    setSelected(id);
  };

  // Pages
  const switchPage = id => {
    if (id === current || !pages.some(p => p.id === id)) return;
    resetView();
    setStore(s => ({ ...s, current: id }));
  };
  const stepPage = d => { const i = pages.findIndex(p => p.id === current); switchPage(pages[(i + d + pages.length) % pages.length].id); };
  useEffect(() => {
    if (!pageMenu) return;
    const h = e => { if (!(e.target && e.target.closest && e.target.closest('.pagemenu, .pagelabel'))) setPageMenu(false); };
    window.addEventListener('pointerdown', h, true);
    return () => window.removeEventListener('pointerdown', h, true);
  }, [pageMenu]);
  const newPage = () => {
    commit(); resetView();
    const id = crypto.randomUUID();
    setStore(s => ({ ...s, pages: [...s.pages, { id, name: '', items: makeStart() }], current: id }));
  };
  const deletePage = id => {
    if (pages.length <= 1) return;
    commit();
    const idx = pages.findIndex(p => p.id === id);
    const rest = pages.filter(p => p.id !== id);
    const nextCurrent = id === current ? rest[Math.max(0, idx - 1)].id : current;
    if (nextCurrent !== current) resetView();
    setStore(s => ({ ...s, pages: rest, current: nextCurrent }));
    setPageMenu(false);
    setClosedPage({ name: labelOf(pages[idx], idx), at: Date.now() });
  };
  useEffect(() => {
    if (!closedPage) return;
    const t = setTimeout(() => setClosedPage(null), 8000);
    return () => clearTimeout(t);
  }, [closedPage]);
  const undoClose = () => { setClosedPage(null); undo(); };
  const finishRename = id => {
    // an empty or purely numeric name goes back to the automatic number
    const typed = draft.trim();
    const name = typed && !/^\d+$/.test(typed) ? typed : '';
    setStore(s => ({ ...s, pages: s.pages.map(p => p.id === id ? { ...p, name } : p) }));
    setRenaming(null);
  };
  const share = async () => {
    const text = toOutline(items);
    if (await copyText(text)) { setShareText(null); setCopied(true); setTimeout(() => setCopied(false), 1600); }
    else setShareText(text);
  };

  const positions = useMemo(() => layout(items, heights), [items, heights]);
  const order = useMemo(() => items.filter(i => positions[i.id]).sort((a, b) => positions[a.id].y - positions[b.id].y).map(i => i.id), [items, positions]);

  const choose = id => { setSelected(id); setTimeout(() => keepVisible(id), 30); };
  const go = (d, wrap) => {
    if (!order.length) return;
    let i = order.indexOf(selected);
    if (i < 0) { choose(order[d < 0 ? order.length - 1 : 0]); return; } // nothing selected yet: start from the first (or last) box
    i += d;
    i = wrap ? (i + order.length) % order.length : Math.max(0, Math.min(order.length - 1, i));
    choose(order[i]);
  };
  const focusBox = id => fr(id, 'last', 'end'); // start writing at the end of the box

  // Keyboard shortcuts (the handler is replaced on every render so it always sees the latest state)
  const keyRef = useRef(null);
  keyRef.current = e => {
    const t = e.target;
    const typingNow = !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT');
    const k = e.key;
    const curSel = items.find(i => i.id === selected);
    if (e.ctrlKey || e.metaKey) {
      const kk = k.toLowerCase();
      if (kk === 'a') { // select all: only the text, never the interface around it
        if (t && t.tagName === 'INPUT') return;
        e.preventDefault();
        if (typingNow && t.matches && t.matches('.row textarea')) {
          if (t.value.length && t.selectionStart === 0 && t.selectionEnd === t.value.length) { // second Ctrl+A: select every line of the box
            const node = t.closest('.react-flow__node');
            const n = parseRows((items.find(i => i.id === node.dataset.id) || { text: '' }).text).length;
            intent.current = Date.now(); t.blur();
            setRowSel(Array.from({ length: n }, (_, i) => keyOf(node.dataset.id, i)));
          } else t.select();
        } else {
          const it = items.find(i => i.id === selected);
          if (it) setRowSel(parseRows(it.text).map((_, i) => keyOf(it.id, i)));
        }
        return;
      }
      if (!(t && t.tagName === 'INPUT') && (kk === 'b' || kk === 'i' || kk === 'u' || (e.shiftKey && (kk === 'x' || kk === 'h')))) { // text format
        e.preventDefault(); applyFormat(kk === 'x' ? 's' : kk === 'h' ? 'r' : kk); return;
      }
      if (kk === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (kk === 'y' || (kk === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (!typingNow && kk === 'c') { e.preventDefault(); if (rowSel.length) copyRows(false); else if (curSel) copyBranch(selected, false); }
      else if (!typingNow && kk === 'x') { e.preventDefault(); if (rowSel.length) copyRows(true); else if (curSel) copyBranch(selected, true); }
      else if (!typingNow && kk === 'v') { e.preventDefault(); if (curSel) paste(selected); }
      return;
    }
    if (e.altKey) {
      if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); shiftRows(k === 'ArrowUp' ? -1 : 1); }
      return;
    }
    if (k === 'Escape') {
      if (confirmDel) setConfirmDel(null);
      else if (syncOpen) setSyncOpen(false);
      else if (linking) setLinking(null);
      else if (moving) setMoving(null);
      else if (pageMenu) setPageMenu(false);
      else if (rowSel.length && !typingNow) setRowSel([]);
      else if (typingNow) { intent.current = Date.now(); t.blur(); }
      else if (help) setHelp(false);
      else setSelected(null);
      return;
    }
    if (k === 'Tab' && rowSel.length && !typingNow) { e.preventDefault(); indentRows(e.shiftKey ? -1 : 1); return; } // selected lines: indent / outdent them
    if (k === 'Tab') { e.preventDefault(); if (typingNow) { intent.current = Date.now(); t.blur(); } go(e.shiftKey ? -1 : 1, true); return; }
    if (typingNow) return;
    if (rowSel.length && (k === 'Delete' || k === 'Backspace')) { e.preventDefault(); deleteRows(); return; }
    const cur = curSel;
    if (!cur && ['Enter', 'F2', 'e', 'E', 'a', 'A', '+', '=', 's', 'S', 'Delete', 'Backspace', 'm', 'M', 'l', 'L'].includes(k)) return; // these need a selected box
    if (!cur && k === 'W' && e.shiftKey) return;
    if (!cur && k.startsWith('Arrow')) { e.preventDefault(); if (order.length) choose(order[k === 'ArrowUp' ? order.length - 1 : 0]); return; }
    if (k === 'ArrowDown') { e.preventDefault(); if (e.shiftKey) reorder(selected, 1); else go(1); }
    else if (k === 'ArrowUp') { e.preventDefault(); if (e.shiftKey) reorder(selected, -1); else go(-1); }
    else if (k === 'ArrowLeft') { e.preventDefault(); if (cur && cur.parent) choose(cur.parent); }
    else if (k === 'ArrowRight') { e.preventDefault(); const kid = order.find(id => (items.find(i => i.id === id) || {}).parent === selected); if (kid) choose(kid); }
    else if ((moving || linking) && k === 'Enter') { e.preventDefault(); pick(selected); }
    else if (k === 'Enter' || k === 'F2' || k === 'e' || k === 'E') { e.preventDefault(); focusBox(selected); }
    else if (k === 'a' || k === 'A' || k === '+' || k === '=') { e.preventDefault(); add(selected, 'bottom'); }
    else if (k === 's' || k === 'S') { e.preventDefault(); addSibling(selected); }
    else if (k === 'c' || k === 'C') { e.preventDefault(); share(); }
    else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); remove(selected, e.shiftKey); }
    else if (k === 'm' || k === 'M') { e.preventDefault(); startMove(selected); }
    else if (k === 'l' || k === 'L') { e.preventDefault(); startLink(selected); }
    else if (k === 'w' || k === 'W') { e.preventDefault(); if (e.shiftKey) toggleBoxFold(selected); else toggleFold(); }
    else if (k === '[' || k === ']') {
      e.preventDefault();
      const i = pages.findIndex(p => p.id === current);
      switchPage(pages[(i + (k === ']' ? 1 : -1) + pages.length) % pages.length].id);
    }
    else if (k === '?') { e.preventDefault(); setHelp(h => !h); }
  };
  useEffect(() => {
    const h = e => keyRef.current && keyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // While lines are dragged near the top or bottom edge, the map scrolls by itself
  const onCanvasDragOver = e => {
    if (!dragging.current || !rf.current) return;
    const b = e.currentTarget.getBoundingClientRect();
    let dy = 0;
    if (e.clientY < b.top + 50) dy = 18; else if (e.clientY > b.bottom - 50) dy = -18;
    if (!dy) return;
    const v = rf.current.getViewport();
    rf.current.setViewport({ x: v.x, y: v.y + dy, zoom: v.zoom });
  };

  // Callbacks given to the boxes keep the same identity forever, and a box object is only rebuilt when
  // something about it really changed: this keeps React Flow from re-reading every box on every keystroke
  const api = useRef({});
  api.current = { startLink, format: applyFormat, edit: editRows, endEdit, add, addSibling, remove, startMove, reorder, pick, measure, followCaret, focusDone,
    focusRow: fr, toggleBoxFold, paste, clearRows, textDown, rowDown, rowClick, rowEnter, rowDragStart, dragEnd, setDrop, rowDrop, branchDragStart, branchDragEnd, branchOver, branchDrop,
    dragging: () => dragging.current, lastIntent: () => intent.current, report: setDbg };
  const stable = useMemo(() => {
    const w = name => (...args) => api.current[name](...args);
    const out = { select: setSelected };
    ['startLink', 'format', 'edit', 'endEdit', 'add', 'addSibling', 'remove', 'startMove', 'reorder', 'pick', 'measure', 'followCaret', 'focusDone', 'focusRow',
      'toggleBoxFold', 'paste', 'clearRows', 'textDown', 'rowDown', 'rowClick', 'rowEnter', 'rowDragStart', 'dragEnd', 'setDrop', 'rowDrop', 'branchDragStart', 'branchDragEnd', 'branchOver', 'branchDrop',
      'dragging', 'lastIntent', 'report'].forEach(n => { out[n] = w(n); });
    return out;
  }, []);
  const sibs = useMemo(() => groupItems(items), [items]);
  const linkingItem = linking ? items.find(i => i.id === linking) : null;
  const nodeCache = useRef(new Map());
  const canHop = i => { const P = i.parent && items.find(x => x.id === i.parent); return !!P && P.parent !== null; }; // a box can leave its parent when it is at the end of its siblings
  const nodes = items.filter(i => positions[i.id]).map(i => {
    const pos = positions[i.id];
    const sib = sibs.get(i.parent) || [];
    const k = sib.findIndex(x => x.id === i.id);
    const flags = { top: i.parent === null, selected: selected === i.id,
      dim: !!linking && linking === i.id, moving: !!moving || !!linking,
      bdrop: bdropId === i.id,
      linkTo: !!(linkingItem && (linkingItem.links || []).includes(i.id)), nLinks: (i.links || []).length,
      fold: i.fold === undefined ? fold : i.fold,
      canUp: k > 0 || canHop(i), canDown: (k >= 0 && k < sib.length - 1) || canHop(i),
      canPaste: selected === i.id && !!clip,
      selRows: rowSel.filter(r => r.startsWith(i.id + '|')).map(r => splitKey(r).i).sort((a, b) => a - b),
      drop: dropAt && dropAt.box === i.id ? dropAt : null,
      focusReq: focusReq && focusReq.box === i.id ? focusReq : null };
    const sig = JSON.stringify([i.text, flags, pos.x, pos.y]);
    const hit = nodeCache.current.get(i.id);
    if (hit && hit.sig === sig) return hit.node;
    const node = { id: i.id, type: 'branch', position: { x: pos.x, y: pos.y }, draggable: false, data: { text: i.text, ...flags, ...stable } };
    nodeCache.current.set(i.id, { sig, node });
    return node;
  });
  const edges = useMemo(() => {
    const tree = items.filter(i => i.parent && positions[i.id] && positions[i.parent]).map(i => ({
      id: 'e-' + i.id, source: i.parent, target: i.id, type: 'smoothstep', pathOptions: { borderRadius: 12 }, style: { stroke: 'rgba(55,53,47,.28)', strokeWidth: 1.5 } }));
    // extra connections: dashed lines (blue while one of their two boxes is selected)
    const extra = [];
    for (const i of items) for (const l of (i.links || [])) {
      if (!positions[i.id] || !positions[l]) continue;
      const hot = selected === i.id || selected === l;
      extra.push({ id: 'l-' + i.id + '-' + l, source: l, target: i.id, type: 'smoothstep', pathOptions: { borderRadius: 12, offset: 12 }, zIndex: hot ? 2 : 0,
        style: { stroke: hot ? 'rgba(35,131,226,.8)' : 'rgba(55,53,47,.38)', strokeWidth: 1.5, strokeDasharray: '5 4' } });
    }
    return [...tree, ...extra];
  }, [items, positions, selected]);

  return <div className={'app' + (active ? ' active' : '') + (moving || linking ? ' moving' : '') + (sweeping ? ' sweeping' : '') + (away ? ' away' : '')}>
    <style>{`
      *{box-sizing:border-box} html,body,#root{width:100%;height:100%;margin:0}
      body{font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
      /* Notion-like palette: warm ink, soft grey lines, blue selection */
      .app{--ink:#37352f;--ink2:rgba(55,53,47,.65);--ink3:rgba(55,53,47,.4);--line:rgba(55,53,47,.16);--soft:rgba(55,53,47,.09);--hover:rgba(55,53,47,.08);--blue:#2383e2;--gray:#f7f6f3;
        position:relative;height:100vh;height:100dvh;display:flex;flex-direction:column;background:#fff;color:var(--ink);user-select:none;-webkit-user-select:none}
      .canvas{flex:1;min-height:0;position:relative}
      /* React Flow hides a box for a moment each time it re-measures it, and a hidden text field loses the text cursor
         (this was the "I have to click again to keep writing" problem). The boxes are never hidden now. */
      .react-flow__node{outline:none!important;visibility:visible!important}

      /* Bottom bar */
      .bar{padding:4px 18px 12px 6px;background:#fff;border-top:1px solid var(--soft);display:flex;flex-wrap:nowrap;align-items:center;gap:4px;overflow:hidden}
      .app.active .bar{box-shadow:inset 0 2px 0 rgba(35,131,226,.55)}
      .bar button{height:22px;border:1px solid rgba(55,53,47,.12);border-radius:7px;padding:0 8px;background:#fff;cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:500;color:var(--ink2);white-space:nowrap;flex:none;transition:background .1s,color .1s}
      .bar button:hover:not(:disabled){background:var(--hover);color:rgba(55,53,47,.85)}
      .bar button:disabled{opacity:.35;cursor:default}
      /* narrow side panel: everything tightens so the ? button on the right is never cut */
      @media (max-width:330px){.bar{padding-right:14px;gap:2px}.bar button{padding:0 5px}.bar .arrow{width:16px}.bar .pagelabel{min-width:24px;padding:0 4px}.bar .tabadd,.bar .iconbtn{width:20px}}
      @media (max-width:270px){.bar{gap:1px}.bar button{padding:0 4px;font-size:11px}.bar .arrow{width:14px}.bar .pager{gap:0}}
      .bar .hint{font-size:11.5px;color:#d9730d;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}

      /* Page numbers: all grey, the current page only has a light grey chip */
      .tab .tx{position:absolute;right:3px;top:4px;width:14px;height:14px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;opacity:.6;font-size:13px;line-height:1}
      .tab .tx:hover{opacity:1;color:#eb5757;background:rgba(235,87,87,.12)}
      .bar .pager{display:flex;align-items:center;gap:1px;flex:none}
      .bar .pager button{border-color:transparent;background:transparent}
      .bar .arrow{width:20px;padding:0;font-size:13px}
      .bar .pagelabel{min-width:30px;padding:0 6px;font-variant-numeric:tabular-nums;color:rgba(55,53,47,.5)}
      .bar .pagelabel .of{opacity:.7;margin-left:1px}
      .bar .pagelabel.open{background:var(--hover)}
      .bar .spacer{flex:1;min-width:0}
      .undotoast{position:absolute;left:8px;right:8px;bottom:44px;z-index:40;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;background:#37352f;color:#fff;font-size:12px;border-radius:8px;box-shadow:rgba(15,15,15,.2) 0 6px 16px}
      .undotoast span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
      .undotoast button{flex:none;height:22px;padding:0 8px;border:0;border-radius:5px;background:rgba(255,255,255,.16);color:#fff;font-size:12px;cursor:pointer}
      .undotoast button:hover{background:rgba(255,255,255,.28)}
      .pagemenu{position:absolute;left:8px;bottom:44px;max-width:calc(100% - 16px);z-index:30;display:flex;flex-wrap:wrap;gap:3px;padding:5px;background:#fff;border-radius:10px;box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 6px,rgba(15,15,15,.2) 0 9px 24px}
      .pagemenu .tab{height:22px;min-width:24px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:rgba(55,53,47,.5);font-family:inherit;font-size:11.5px;font-weight:500;cursor:pointer;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
      .pagemenu .tab:hover{background:var(--hover)}
      .pagemenu .tab.closepage{margin-left:auto;color:rgba(55,53,47,.45)}
      .pagemenu .tab.closepage:hover{color:#eb5757;background:rgba(235,87,87,.1)}
      .pagemenu .tab.on{background:var(--hover);color:rgba(55,53,47,.5)}
      .pagemenu .menusep{flex-basis:100%;height:1px;background:var(--soft);margin:2px 0}
      .pagemenu .menulabel{font-size:11px;color:var(--ink3);align-self:center;padding:0 4px}
      .pagemenu .tab.map{display:block;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:22px;text-align:center}
      .pagemenu .tab.map.on{color:var(--ink2)}
      .pagemenu .tab.over,.mapchip.over{box-shadow:inset 0 0 0 1.5px var(--blue);background:rgba(35,131,226,.08)}
      .mapchip{display:inline-flex;align-items:center;border-radius:6px}
      .pagemenu .mv{min-width:18px;padding:0 4px;color:rgba(55,53,47,.55);font-size:14px;line-height:20px}
      .mapchip .mv{height:22px;width:16px;border:0;background:transparent;color:rgba(55,53,47,.55);cursor:pointer;font-size:14px;padding:0}
      .pagemenu .mv:disabled,.mapchip .mv:disabled{opacity:.25;cursor:default}
      .mapchip .mv:hover:not(:disabled){color:var(--ink)}
      .mapchip .x{display:none;width:14px;height:22px;margin-left:0;border:0;background:transparent;color:rgba(55,53,47,.4);cursor:pointer;font-size:13px;line-height:1;padding:0}
      .mapchip:hover .x{display:block}
      .mapchip .x:hover{color:#eb5757}
      .syncbox.confirm .danger{border-color:rgba(235,87,87,.5);color:#eb5757}
      .syncbox.confirm .danger:hover{background:rgba(235,87,87,.1)!important}
      .pagemenu .tab.syncchip{margin-left:auto;color:rgba(55,53,47,.55)}
      .tabinput.wide{width:130px}
      .syncbox{position:absolute;left:8px;right:8px;bottom:44px;z-index:35;background:#fff;border-radius:10px;padding:10px 12px;font-size:12px;line-height:1.4;color:var(--ink);box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 6px,rgba(15,15,15,.2) 0 9px 24px}
      .syncbox .st{font-weight:500}.syncbox .sub{color:var(--ink3);margin:3px 0 8px}
      .syncbox .line{display:flex;gap:4px;align-items:center;margin-top:6px}
      .syncbox input[type=text],.syncbox input:not([type]){flex:1;min-width:0;height:24px;border:1px solid var(--line);border-radius:7px;padding:0 8px;font:inherit;outline:none;color:var(--ink);user-select:text;-webkit-user-select:text}
      .syncbox input:focus{border-color:var(--blue);box-shadow:0 0 0 2px rgba(35,131,226,.2)}
      .syncbox button,.syncbox .filebtn{height:22px;border:1px solid var(--line);border-radius:7px;padding:0 8px;background:#fff;cursor:pointer;font:inherit;font-size:11.5px;font-weight:500;color:var(--ink2);white-space:nowrap;display:inline-flex;align-items:center}
      .syncbox button:hover:not(:disabled),.syncbox .filebtn:hover{background:var(--hover)}
      .syncbox button:disabled{opacity:.35;cursor:default}
      .syncbox .filebtn input{display:none}
      .syncbox .jsonbox{display:block;width:100%;height:84px;margin-top:6px;font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ink);background:var(--gray);border:1px solid var(--line);border-radius:8px;padding:6px 8px;outline:none;resize:none;user-select:text;-webkit-user-select:text}
      .syncbox .msg2{margin-top:6px;color:#d9730d;font-size:11.5px}
      .syncbox .msg{flex:1;min-width:0;color:#d9730d;font-size:11.5px}
      .syncbox .close{margin-left:auto}
      .bar .tabadd{width:22px;padding:0;font-size:14px;flex:none;color:var(--ink2);border-color:transparent;background:transparent}
      .tabinput{width:60px;height:22px;flex:none;border:1px solid var(--blue);box-shadow:0 0 0 2px rgba(35,131,226,.2);border-radius:7px;padding:0 7px;font-family:inherit;font-size:11.5px;outline:none;color:var(--ink)}

      /* Help and copy fallback */
      .help{position:absolute;left:8px;right:8px;top:8px;max-height:calc(100% - 16px);overflow:auto;z-index:20;background:#fff;border-radius:10px;padding:10px 12px;font-size:12.5px;line-height:1.85;color:var(--ink);box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 6px,rgba(15,15,15,.2) 0 9px 24px}
      .help b{display:inline-block;min-width:112px;font-weight:600;color:var(--ink2)}
      .help .dbg{margin-top:6px;padding-top:6px;border-top:1px solid var(--soft);font-size:11px;color:var(--ink3);line-height:1.4}
      .share{padding:8px;background:#fff;border-top:1px solid var(--soft);display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start}
      .share .sharehint{width:100%;font-size:11.5px;color:var(--ink3)}
      .share textarea{flex:1;min-width:0;height:80px;font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ink);background:var(--gray);border:1px solid var(--line);border-radius:8px;padding:6px 8px;outline:none;user-select:text;-webkit-user-select:text}
      .share button{height:22px;border:1px solid var(--line);border-radius:7px;padding:0 8px;background:#fff;cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:500;color:var(--ink2)}
      .share button:hover{background:var(--hover)}

      /* Boxes */
      .branch{width:240px;min-height:44px;background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 12px 11px;position:relative;box-shadow:0 1px 2px rgba(15,15,15,.05);transition:border-color .12s,box-shadow .12s}
      .branch:hover{border-color:rgba(55,53,47,.3)}
      .branch.root{background:#fbfbfa}
      .branch.selected{border-color:var(--blue);box-shadow:0 0 0 1px var(--blue),0 1px 2px rgba(15,15,15,.05)}
      .branch.dim{opacity:.35}
      .moving .branch:not(.dim):hover{border-color:#d9730d;box-shadow:0 0 0 1px #d9730d;cursor:pointer}
      .clamp{position:relative}
      .dots{position:absolute;right:0;bottom:0;padding-left:26px;font-size:15px;line-height:1.45;font-weight:600;color:var(--ink2);background:linear-gradient(to right,rgba(255,255,255,0),#fff 60%);pointer-events:none}
      .branch.root .dots{background:linear-gradient(to right,rgba(251,251,250,0),#fbfbfa 60%)}

      /* Lines inside a box: plain lines and bullet points */
      .row{position:relative;display:flex;align-items:flex-start;border-radius:5px}
      .row.b{padding-left:calc(15px + var(--lv, 0) * 17px)}
      .row .g{position:absolute;left:-12px;top:0;bottom:0;width:12px;border-radius:4px;cursor:grab;user-select:none;-webkit-user-select:none}
      .row.b .g{left:calc(-5px + var(--lv, 0) * 17px);width:20px;display:flex;align-items:flex-start;padding:0 0 0 5px;box-sizing:border-box;justify-content:center}
      .row.b .g::before{content:'';flex:none;margin:8.4px 0 0 0;width:5px;height:5px;border-radius:50%;background:var(--ink2)}
      .row.b.lv1 .g::before{width:4px;height:4px;margin-top:8.9px;background:var(--ink3)}
      .row.b.lv2 .g::before{width:4px;height:4px;margin-top:8.9px;background:transparent;box-shadow:inset 0 0 0 1px var(--ink3)}
      .row.b.lv3 .g::before{width:3px;height:3px;margin-top:9.4px;border-radius:1px;background:var(--ink3)}
      /* Divider line (a line made of ---) */
      .row.hr textarea{color:transparent;caret-color:transparent;cursor:default;user-select:none;-webkit-user-select:none}
      .row.hr textarea::selection{background:transparent}
      .row.hr::after{content:'';position:absolute;left:0;right:0;top:50%;border-top:1px solid rgba(55,53,47,.24);pointer-events:none}
      .row.hr:focus-within{background:var(--hover)}
      .row.hr:focus-within::after{border-top-color:rgba(55,53,47,.55)}
      .row .g:hover{background:var(--hover)}
      .row .g:active{cursor:grabbing}
      .sweeping .row textarea{user-select:none;-webkit-user-select:none;cursor:default}
      .row.sel{background:rgba(35,131,226,.14)}
      .row.drop-before{box-shadow:inset 0 2px 0 var(--blue)}
      .row.drop-after{box-shadow:inset 0 -2px 0 var(--blue)}
      .row textarea{display:block;flex:1;min-width:0;width:100%;border:0;padding:0;margin:0;resize:none;overflow:hidden;background:transparent;text-align:left;outline:none;color:var(--ink);caret-color:var(--ink);font:400 14.5px/1.5 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;word-break:break-word;user-select:text;-webkit-user-select:text;cursor:text}
      /* Title block (like a Notion page title): bigger, bold, its own space, a thin line when there is a list under it */
      .row.title{padding-left:0}
      .row.title textarea{font:600 16px/1.4 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;letter-spacing:-.005em}
      .row.title.hasbody{margin-bottom:7px;padding-bottom:7px;border-bottom:1px solid var(--soft);border-radius:0}
      .row.title.hasbody.sel{border-radius:5px 5px 0 0}
      .row.title textarea::placeholder{font-weight:500}
      .row textarea::placeholder{color:var(--ink3)}
      .row textarea::selection{background:rgba(35,131,226,.25)}

      .plus{position:absolute;right:-10px;bottom:-11px;width:22px;height:22px;border-radius:7px;border:1px solid var(--line);background:#fff;color:var(--ink2);cursor:pointer;font-size:15px;line-height:1;padding:0;display:flex;align-items:center;justify-content:center;opacity:.55;box-shadow:0 1px 2px rgba(15,15,15,.08);transition:opacity .12s,background .1s}
      .branch:hover .plus,.branch.selected .plus{opacity:1}
      .plus:hover{background:var(--hover);color:var(--ink)}
      .tools{position:absolute;right:6px;top:-16px;display:flex;gap:2px;z-index:5;background:#fff;border:1px solid var(--line);border-radius:8px;padding:2px;box-shadow:rgba(15,15,15,.1) 0 2px 6px}
      .tools button{height:20px;padding:0 7px;border-radius:6px;border:0;background:transparent;color:var(--ink2);cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:500;line-height:1;white-space:nowrap;display:flex;align-items:center;justify-content:center}
      .tools button:hover{background:var(--hover)}
      .tools .del{width:20px;padding:0;color:var(--ink2)}
      .tools .del:hover{background:rgba(235,87,87,.12);color:#eb5757}
      .app.away .tools,.app.away .fmt{display:none}
      .tools .sq{width:20px;padding:0}
      .tools .sq.on{color:var(--blue)}
      .branch.linkto{border-style:dashed;border-color:var(--blue);box-shadow:0 0 0 1px var(--blue)}
      /* Text format: whole lines. The bar sits under the selected box. */
      .fmt{position:absolute;left:0;top:-32px;z-index:6;display:flex;align-items:center;gap:1px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:2px;box-shadow:rgba(15,15,15,.1) 0 2px 6px}
      .fmt .fm{min-width:22px;height:20px;padding:0 4px;border:0;border-radius:6px;background:transparent;color:var(--ink2);cursor:pointer;font-family:inherit;font-size:12px;line-height:1;display:flex;align-items:center;justify-content:center}
      .fmt .fm:hover{background:var(--hover)}
      .fmt .fm.on{background:var(--soft);color:var(--ink);box-shadow:inset 0 0 0 1px var(--line)}
      .fmt .fm.clr{font-size:11.5px;font-weight:500;padding:0 6px}
      .fmt .fm.fb{font-weight:800}.fmt .fm.fi{font-style:italic;font-family:Georgia,serif}.fmt .fm.fu{text-decoration:underline}.fmt .fm.fs{text-decoration:line-through}
      .tools .grip{display:flex;align-items:center;justify-content:center;width:18px;height:20px;border-radius:6px;color:var(--ink3);cursor:grab;font-size:14px;line-height:1;user-select:none}
      .tools .grip:hover{background:var(--hover);color:var(--ink)}
      .branch.dropto{border-color:#d9730d!important;box-shadow:0 0 0 2px rgba(217,115,13,.35)!important}
      .fmt .sep{width:1px;height:12px;background:var(--line);margin:0 2px}
      .fmt .dot::before{content:'';width:10px;height:10px;border-radius:50%;background:currentColor;display:block}
      .fmt .cr{color:#e03e3e}.fmt .co{color:#d9730d}.fmt .cg{color:#0f7b6c}.fmt .cl{color:#2383e2}
      .row textarea.fb{font-weight:700}.row.title textarea.fb{font-weight:800}.row textarea.fi{font-style:italic}.row textarea.fu{text-decoration:underline}.row textarea.fs{text-decoration:line-through}
      .row textarea.fu.fs{text-decoration:underline line-through}
      .row textarea.fr{color:#e03e3e}.row textarea.fo{color:#d9730d}.row textarea.fg{color:#0f7b6c}.row textarea.fl{color:#2383e2}
      .row textarea.fs{color:var(--ink2)}.row textarea.fs.fr{color:#e03e3e}.row textarea.fs.fo{color:#d9730d}.row textarea.fs.fg{color:#0f7b6c}.row textarea.fs.fl{color:#2383e2}
      .tools button:disabled{opacity:.3;cursor:default}
      .tools button:disabled:hover{background:transparent}
      .bar .iconbtn{width:22px;padding:0;display:flex;align-items:center;justify-content:center}
      .bar .iconbtn.on{background:var(--hover);color:rgba(55,53,47,.7)}

      /* Zoom controls: same pill as the Notion toolbar, hidden until the mouse is over it. The + is on the right. */
      .app .react-flow__controls{display:flex;flex-direction:row-reverse;gap:1px;padding:2px;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:rgba(15,15,15,.1) 0 2px 6px;margin:0 0 6px 12px;opacity:0;transition:opacity .15s ease}
      .app .react-flow__controls::before{content:'';position:absolute;inset:-12px;z-index:-1;pointer-events:auto} /* bigger invisible hover zone so it is easy to find */
      .app .react-flow__controls:hover,.app .react-flow__controls:focus-within{opacity:1}
      @media (hover:none){.app .react-flow__controls{opacity:1}} /* touch screens have no hover */
      .app .react-flow__controls-button{position:relative;z-index:1;width:24px;height:22px;border:0;border-radius:5px;background:transparent;color:var(--ink2);padding:0;display:flex;align-items:center;justify-content:center;cursor:pointer}
      .app .react-flow__controls-button:hover{background:var(--hover);color:var(--ink)}
      .app .react-flow__controls-button:disabled{opacity:.35;cursor:default;background:transparent}
      .app .react-flow__controls-button svg{width:10px;height:10px;max-width:10px;max-height:10px;fill:currentColor}
    `}</style>
    <div className="canvas" onScrollCapture={stopScroll} onDragOver={onCanvasDragOver}>
      <ReactFlow key={current} nodes={nodes} edges={edges} nodeTypes={TYPES}
        defaultViewport={{ x: 6, y: 42, zoom: 1 }} minZoom={0.3} maxZoom={1.6}
        onInit={inst => { rf.current = inst; }}
        onPaneClick={() => { clearRows(); setSelected(null); setFocusId(null); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }}
        nodesDraggable={false} nodesConnectable={false} disableKeyboardA11y deleteKeyCode={null} selectionKeyCode={null} multiSelectionKeyCode={null} selectionOnDrag={false}
        panOnScroll={active} preventScrolling={active} panOnScrollSpeed={1} zoomOnScroll={false}
        zoomOnDoubleClick={false} panOnDrag proOptions={{ hideAttribution: true }}>
        <Background gap={24} size={1.3} color="#efeeec" /><Controls showInteractive={false} orientation="horizontal" />
      </ReactFlow>
      {help && <div className="help" onClick={() => setHelp(false)}>
        <div><b>Tab / Shift+Tab</b>next / previous box</div>
        <div><b>Arrow keys</b>navigate (left = parent, right = first child)</div>
        <div><b>A or +</b>add a sub-branch (it goes first)</div>
        <div><b>S</b>add a box at the same level</div>
        <div><b>Enter or E</b>write in the box</div>
        <div><b>Enter (writing)</b>new line, with a bullet only if the current line has one (Shift+Enter: never a bullet)</div>
        <div><b>- or * + space</b>turn a line into a bullet point</div>
        <div><b>Esc</b>stop writing / unselect lines / unselect the box (click on empty space does the same)</div>
        <div><b>Ctrl+A</b>select the line's text, again: select all lines of the box</div>
        <div><b>Press in a line, hold, move over other lines</b>selects whole lines (inside one text line it is a normal text selection)</div>
        <div><b>Click a line's dot</b>select that line (Shift: range, Ctrl: add)</div>
        <div><b>Tab / Shift+Tab</b>on a bullet line (or on selected lines): indent / outdent it, the bullet gets smaller</div>
        <div><b>- - -</b>typed on an empty line (three dashes) makes a divider line; Backspace removes it</div>
        <div><b>Drag a line's dot</b>moves that line, or all the selected lines when it is one of them (a blue label shows how many)</div>
        <div><b>Alt+↑ ↓</b>move the selected line(s) up / down in their box</div>
        <div><b>Ctrl+C / X / V</b>copy / cut / paste lines, or a whole branch (works between pages)</div>
        <div><b>C</b>copy this page as a text tree</div>
        <div><b>M</b>change the parent (then Enter on the new one)</div>
        <div><b>L</b>connect the box to one more parent (dashed line); click a connected box again to remove it</div>
        <div><b>Shift+↑ ↓</b>move the box up / down among its siblings (at the end it leaves its parent)</div>
        <div><b>Ctrl+B I U</b>bold / italic / underline on the line (or selected lines, or the whole selected box)</div>
        <div><b>Ctrl+Shift+X</b>strikethrough (colours and Clear: buttons under the box)</div>
        <div><b>W / Shift+W</b>fold long text: all boxes / only the selected box</div>
        <div><b>Del</b>delete the box (its sub-branches move up). Shift+Del: with them</div>
        <div><b>[ and ]</b>previous / next page</div>
        <div><b>Page number</b>opens pages, all your maps (click one to open it, double-click the current one to rename) and Sync / Export / Import</div>
        <div><b>Ctrl+Z / Ctrl+Y</b>undo / redo</div>
        <div><b>?</b>show or hide this help</div>
        <div className="dbg">Version {VERSION} · Map: {MAP || 'default'}<br />Last typing recovery: {dbg}</div>
      </div>}
    </div>
    {shareText !== null && <div className="share">
      <div className="sharehint">Copying is blocked here. Click the text, press Ctrl+A then Ctrl+C, and paste it where you need it.</div>
      <textarea readOnly value={shareText} onFocus={e => e.target.select()} />
      <button onClick={() => setShareText(null)}>Close</button>
    </div>}
    {closedPage && <div className="undotoast"><span>Page “{closedPage.name}” closed</span><button onClick={undoClose}>↶ Undo (Ctrl+Z)</button></div>}
    {pageMenu && !moving && !linking && <div className="pagemenu">
      {pages.map((p, idx) => renaming === p.id
        ? <input key={p.id} className="tabinput" autoFocus maxLength={14} value={draft}
            onChange={e => setDraft(e.target.value)} onBlur={() => finishRename(p.id)}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        : <button key={p.id} className={'tab' + (p.id === current ? ' on' : '') + (dropKey === 'p:' + p.id ? ' over' : '')} title="Open page (double-click to rename, drag to reorder or onto a map)"
            draggable onDragStart={e => { dnd.current = { kind: 'page', id: p.id }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', 'page'); } catch {} }}
            onDragOver={e => { if (!dnd.current || dnd.current.kind !== 'page') return; e.preventDefault(); if (dropKey !== 'p:' + p.id) setDropKey('p:' + p.id); }}
            onDrop={e => { e.preventDefault(); if (dnd.current && dnd.current.kind === 'page') reorderPage(dnd.current.id, p.id); dnd.current = null; setDropKey(null); }}
            onDragEnd={() => { dnd.current = null; setDropKey(null); }}
            onClick={() => { switchPage(p.id); clearTimeout(menuTimer.current); menuTimer.current = setTimeout(() => setPageMenu(false), 320); }}
            onDoubleClick={() => { clearTimeout(menuTimer.current); setRenaming(p.id); setDraft(labelOf(p, idx)); }}>
            {labelOf(p, idx)}
          </button>)}
      {pages.length > 1 && (() => { const k = pages.findIndex(p => p.id === current); return <>
        <button className="tab mv" title="Move the current page earlier" disabled={k <= 0} onClick={() => reorderPage(current, pages[k - 1].id)}>‹</button>
        <button className="tab mv" title="Move the current page later" disabled={k < 0 || k >= pages.length - 1} onClick={() => reorderPage(current, pages[k + 1].id)}>›</button>
      </>; })()}
      {pages.length > 1 && <button className="tab closepage" title="Close the current page (you can undo with Ctrl+Z)" onClick={() => deletePage(current)}>× Close this page</button>}
      <div className="menusep" />
      <span className="menulabel">Maps</span>
      {maps.map(mp => <span key={'m' + mp.m} className={'mapchip' + (dropKey === 'm:' + mp.m ? ' over' : '')} draggable={!(renamingMap && mp.m === MAP)}
          onDragStart={e => { dnd.current = { kind: 'map', m: mp.m }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', 'map'); } catch {} }}
          onDragOver={e => { const d = dnd.current; if (!d || (d.kind === 'map' ? d.m === mp.m : mp.m === MAP)) return; e.preventDefault(); if (dropKey !== 'm:' + mp.m) setDropKey('m:' + mp.m); }}
          onDrop={e => { e.preventDefault(); const d = dnd.current; if (d && d.kind === 'map') reorderMaps(d.m, mp.m); else if (d && d.kind === 'page') movePageToMap(d.id, mp.m); dnd.current = null; setDropKey(null); }}
          onDragEnd={() => { dnd.current = null; setDropKey(null); }}>
          {mp.m === MAP && renamingMap
            ? <input className="tabinput wide" autoFocus maxLength={40} value={draftMap} onChange={e => setDraftMap(e.target.value)} onBlur={finishMapRename}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
            : mp.m === MAP
              ? <button className="tab map on" title="This map (double-click to rename, drag to reorder)" onDoubleClick={() => { setRenamingMap(true); setDraftMap(mp.title); }}>{mp.title}</button>
              : <button className="tab map" title={'Open this map: ' + mp.title + ' (drag to reorder; drop a page on it to move the page there)'} onClick={() => goMap(mp.m)}>{mp.title}</button>}
          <button className="x" title="Delete this map and its pages…" onClick={e => { e.stopPropagation(); askDeleteMap(mp.m); }}>×</button>
          {mp.m === MAP && !renamingMap && maps.length > 1 && (() => { const k = maps.findIndex(x => x.m === MAP); return <>
            <button className="mv" title="Move this map earlier" disabled={k <= 0} onClick={e => { e.stopPropagation(); reorderMaps(MAP, maps[k - 1].m); }}>‹</button>
            <button className="mv" title="Move this map later" disabled={k < 0 || k >= maps.length - 1} onClick={e => { e.stopPropagation(); reorderMaps(MAP, maps[k + 1].m); }}>›</button>
          </>; })()}
        </span>)}
      <button className="tab" title="Start a new empty map" onClick={newMap}>+ New map</button>
      <button className="tab syncchip" title="Sync between computers, export, import" onClick={() => { setPageMenu(false); setSyncOpen(true); }}>☁ {syncState === 'off' ? 'Sync off' : syncState === 'busy' ? 'Syncing…' : syncState === 'ok' ? 'Synced' : syncState === 'nosrv' ? 'Server not set up' : 'Sync error'}</button>
    </div>}
    {notice && <div className="undotoast"><span>{notice}</span></div>}
    {confirmDel && <div className="syncbox confirm">
      <div className="st">Delete the map “{confirmDel.title}”{confirmDel.count ? ' and its ' + confirmDel.count + ' page' + (confirmDel.count > 1 ? 's' : '') : ''}?</div>
      <div className="sub">All its boxes disappear here{getCode() ? ' and on every computer that uses your sync code' : ''}. This cannot be undone from the app.</div>
      <div className="line"><button className="danger" onClick={doDeleteMap}>Delete map</button><button onClick={() => setConfirmDel(null)}>Cancel</button></div>
    </div>}
    {syncOpen && <div className="syncbox">
      <div className="st">Sync between computers: <b>{syncState === 'off' ? 'off' : syncState === 'busy' ? 'syncing…' : syncState === 'ok' ? 'on, up to date' : syncState === 'nosrv' ? 'the online storage is not set up yet (see Blueprint)' : 'cannot reach the server (offline?)'}</b></div>
      <div className="sub">Type the same private code on every computer. Anyone who knows it can read your maps, so keep it secret.</div>
      <div className="line">
        <input value={codeDraft} placeholder={getCode() ? 'Code saved here. Type a new one to change it' : 'Your private code (6 characters or more)'} onChange={e => setCodeDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') saveCode(); }} />
        <button onClick={saveCode} disabled={codeDraft.trim().length < 6}>Save</button>
        {getCode() && <button onClick={turnOff}>Turn off</button>}
      </div>
      <div className="line">
        <button onClick={exportAll} title="Every map of this browser as text (also copied, and downloaded when the browser allows it)">Export</button>
        <button onClick={() => { setImportOpen(o => !o); setJsonText(null); setSyncMsg(''); }} title="Paste an export here (or choose its file) to bring those maps in">Import</button>
        <button className="close" onClick={() => { setSyncOpen(false); setSyncMsg(''); setJsonText(null); setImportOpen(false); }}>Close</button>
      </div>
      {jsonText !== null && <textarea className="jsonbox" readOnly value={jsonText} onFocus={e => e.target.select()} />}
      {importOpen && <>
        <textarea className="jsonbox" placeholder="Paste the export text here" value={importDraft} onChange={e => setImportDraft(e.target.value)} />
        <div className="line">
          <button disabled={!importDraft.trim()} onClick={() => importText(importDraft)}>Load these maps</button>
          <label className="filebtn" title="Or choose a file made by Export">Choose a file<input type="file" accept=".json,application/json" onChange={e => { const f = e.target.files && e.target.files[0]; if (f) importFile(f); e.target.value = ''; }} /></label>
        </div>
      </>}
      {syncMsg && <div className="msg2">{syncMsg}</div>}
    </div>}
    <div className="bar">
      {linking ? <>
        <span className="hint">Click a box to connect / disconnect it</span>
        <button onClick={() => setLinking(null)}>Done</button>
      </> : moving ? <>
        <span className="hint">Click the new parent box (any box, any level)</span>
        <button onClick={() => reparent(moving, null)}>Main level</button>
        <button onClick={() => setMoving(null)}>Cancel</button>
      </> : <>
        <button title="Undo (Ctrl+Z)" disabled={!past.current.length} onClick={undo}>↶</button>
        <button title="Redo (Ctrl+Y)" disabled={!future.current.length} onClick={redo}>↷</button>
        <div className="pager">
          {pages.length > 1 && <button className="arrow" title="Previous page ([)" onClick={() => stepPage(-1)}>‹</button>}
          <button className={'pagelabel' + (pageMenu ? ' open' : '')} title="All pages" onClick={() => setPageMenu(o => !o)}>
            {labelOf(page, pages.findIndex(p => p.id === current))}{pages.length > 1 && <span className="of">/{pages.length}</span>}
          </button>
          {pages.length > 1 && <button className="arrow" title="Next page (])" onClick={() => stepPage(1)}>›</button>}
          <button className="tabadd" title="New page" onClick={newPage}>+</button>
        </div>
        <span className="spacer" />
        <button className={'iconbtn' + (fold ? ' on' : '')} title="Fold long text in all boxes: show only the first lines (W)" onClick={toggleFold}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M1.5 3h9M1.5 6h9M1.5 9h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
        <button title="Copy this page as a text tree (C)" onClick={share}>{copied ? 'Copied ✓' : 'Copy'}</button>
        <button title="Clear the current page" onClick={reset}>Reset</button>
        <button title="Keyboard shortcuts (?)" onClick={() => setHelp(h => !h)}>?</button>
      </>}
    </div>
  </div>;
}
