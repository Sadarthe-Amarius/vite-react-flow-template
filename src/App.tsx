// @ts-nocheck
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, Background, Controls, Handle, Position } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const OLD_KEY = 'branchlab-notion-v2'; // single-page storage of earlier versions (never touched, so it stays as a backup)
// Every Notion page can have its own map: the link ends with ?m=<anything unique> (for example the Notion page id).
// Without ?m the default map is used, exactly as before, so nothing already saved is touched.
const MAP = (() => { try { return (new URLSearchParams(window.location.search).get('m') || '').replace(/[^\w-]/g, '').slice(0, 64); } catch { return ''; } })();
const KEY = MAP ? 'branchlab-pages-v1:' + MAP : 'branchlab-pages-v1';
const makeStart = () => [
  { id: 'root', parent: null, side: 'bottom', text: 'My main decision' },
  { id: 'a', parent: 'root', side: 'left', text: 'Possibility A' },
  { id: 'b', parent: 'root', side: 'right', text: 'Possibility B' },
];
// Layout made for a narrow panel: the tree goes down and every level is shifted a little to the right
const INDENT = 34;
const GAP = 24;
const PAD = 14;
const TYPES = { branch: Branch };

const validItems = list => Array.isArray(list) && list.some(i => i && i.id === 'root');
// A page only keeps a name when you renamed it; otherwise its label is its position (1, 2, 3...), so numbering is always continuous
const normPages = list => list.map(p => ({ ...p, name: /^\d+$/.test(String(p.name || '').trim()) ? '' : String(p.name || '') }));
const labelOf = (p, i) => p.name || String(i + 1);
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    const pages = raw && Array.isArray(raw.pages) ? normPages(raw.pages.filter(p => p && p.id && validItems(p.items))) : [];
    if (pages.length) return { pages, current: pages.some(p => p.id === raw.current) ? raw.current : pages[0].id };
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

function Branch({ id, data }) {
  const box = useRef(null);
  const area = useRef(null);
  const caret = useRef(null);
  const guard = useRef(0);
  const focusedRef = useRef(false);
  const [focused, setFocused] = useState(false);
  const [clipped, setClipped] = useState(false);
  // The box grows while typing (no inner scrolling) and any shift added by the browser is reset.
  // Fold mode: a long box shows only its first 3 lines until you click into it (while you write, you always see everything)
  const fit = () => {
    const a = area.current;
    if (!a) return;
    a.style.height = 'auto';
    const full = a.scrollHeight;
    const lh = parseFloat(getComputedStyle(a).lineHeight) || 21;
    const max = Math.round(lh * 3);
    const folded = !!data.fold && !focusedRef.current && full > max + 2;
    a.style.height = (folded ? max : full) + 'px';
    setClipped(folded);
    for (let p = a; p; p = p.parentElement) { if (p.scrollTop) p.scrollTop = 0; if (p.scrollLeft) p.scrollLeft = 0; }
  };
  useLayoutEffect(() => { fit(); }, [data.text, data.fold, focused]);
  // Focus guard: for a moment after each keystroke, if the text cursor disappears without the user clicking
  // somewhere else, it is put back at the same place (frame by frame, so it also works if the box is briefly hidden)
  const watch = () => {
    const started = Date.now();
    guard.current = started;
    const tick = () => {
      const a = area.current;
      if (!a || guard.current !== started || Date.now() - started > 900 || data.lastIntent() >= started) return;
      if (document.hasFocus() && document.activeElement !== a) {
        a.focus({ preventScroll: true });
        const c = caret.current;
        if (c) { try { a.setSelectionRange(c[0], c[1]); } catch {} }
        data.report('cursor restored ' + (Date.now() - started) + ' ms after a keystroke');
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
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
  // A new branch gets the cursor immediately: just type
  useEffect(() => {
    if (!data.focusMe) return;
    const t = setTimeout(() => { area.current?.focus({ preventScroll: true }); area.current?.select(); }, 90);
    return () => clearTimeout(t);
  }, [data.focusMe]);
  // While typing, the view follows the text so you never write off screen
  useEffect(() => {
    if (document.activeElement !== area.current) return;
    const r = requestAnimationFrame(() => data.follow(id, true));
    return () => cancelAnimationFrame(r);
  }, [data.text]);
  const cls = 'branch' + (data.top ? ' root' : '') + (data.selected ? ' selected' : '') + (data.dim ? ' dim' : '');
  return <div ref={box} className={cls} onClick={() => data.pick(id)}>
    <Handle type="target" position={Position.Left} style={{ opacity: 0, top: 24 }} />
    <div className={'txt' + (clipped ? ' clipped' : '')}>
      <textarea ref={area} className="nodrag nopan" value={data.text} rows={1} spellCheck={false} aria-label="Branch text"
        onChange={e => { fit(); caret.current = [e.target.selectionStart, e.target.selectionEnd]; watch(); data.rename(id, e.target.value); }}
        onSelect={e => { caret.current = [e.target.selectionStart, e.target.selectionEnd]; }}
        onFocus={() => { focusedRef.current = true; setFocused(true); data.select(id); }}
        onBlur={() => { focusedRef.current = false; setFocused(false); data.endEdit(); }}
        placeholder="Write your idea..." />
    </div>
    {data.selected && !data.moving && <div className="tools nodrag nopan">
      <button className="sq" title="Move up among its siblings (Shift+↑)" disabled={!data.canUp} onClick={e => { e.stopPropagation(); data.reorder(id, -1); }}>↑</button>
      <button className="sq" title="Move down among its siblings (Shift+↓)" disabled={!data.canDown} onClick={e => { e.stopPropagation(); data.reorder(id, 1); }}>↓</button>
      {id !== 'root' && <button title="Change the parent of this branch (M)" onClick={e => { e.stopPropagation(); data.startMove(id); }}>Move</button>}
      <button title="Add a box at the same level (S)" onClick={e => { e.stopPropagation(); data.addSibling(id); }}>+ Sibling</button>
      {id !== 'root' && <button className="del" title="Delete branch (Del)" onClick={e => { e.stopPropagation(); data.remove(id); }}>✕</button>}
    </div>}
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

// The whole page as a plain text tree (no instructions: the structure alone tells the story)
function toOutline(items) {
  const groups = groupItems(items);
  const lines = [];
  const seen = new Set();
  const clean = item => (item.text || '').trim().replace(/\s*\n\s*/g, ' ') || '(empty)';
  const walk = (item, prefix, last, top) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    lines.push(top ? clean(item) : prefix + (last ? '└─ ' : '├─ ') + clean(item));
    const kids = groups.get(item.id) || [];
    const next = top ? '' : prefix + (last ? '   ' : '│  ');
    kids.forEach((child, i) => walk(child, next, i === kids.length - 1, false));
  };
  (groups.get(null) || []).forEach((top, i) => { if (i) lines.push(''); walk(top, '', true, true); });
  return lines.join('\n');
}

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
  const [selected, setSelected] = useState('root');
  const [focusId, setFocusId] = useState(null);
  const [heights, setHeights] = useState({});
  const [moving, setMoving] = useState(null); // box being moved
  const [help, setHelp] = useState(false);
  const [pageMenu, setPageMenu] = useState(false); // popup with every page, opened from the page label
  const [fold, setFold] = useState(() => { try { return localStorage.getItem('branchlab-fold') === '1'; } catch { return false; } }); // long boxes show only their first lines
  const [dbg, setDbg] = useState('none so far');
  const [shareText, setShareText] = useState(null); // shown only if the clipboard is blocked
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [draft, setDraft] = useState('');
  // The map only catches the mouse wheel after a click on it (otherwise the Notion page scrolls normally)
  const [active, setActive] = useState(() => typeof document !== 'undefined' && document.hasFocus());
  const rf = useRef(null);
  const intent = useRef(0); // last moment a loss of focus was wanted (click, Tab, Esc)

  useEffect(() => {
    const on = () => setActive(true);
    const off = () => setActive(false);
    const mark = () => { intent.current = Date.now(); };
    window.addEventListener('focus', on);
    window.addEventListener('blur', off);
    window.addEventListener('pointerdown', on, true);
    window.addEventListener('pointerdown', mark, true);
    return () => {
      window.removeEventListener('focus', on);
      window.removeEventListener('blur', off);
      window.removeEventListener('pointerdown', on, true);
      window.removeEventListener('pointerdown', mark, true);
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
    const m = 16, mt = 56; // mt: extra room at the top for the toolbar Notion shows over the embed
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
  const resetView = () => { setHeights({}); setSelected('root'); setFocusId(null); setMoving(null); typing.current = null; };
  const restore = snap => {
    if (snap.current !== storeRef.current.current) resetView();
    storeRef.current = snap; setStore(snap); typing.current = null; setFocusId(null); setMoving(null);
    const snapItems = (snap.pages.find(p => p.id === snap.current) || { items: [] }).items;
    setSelected(s => snapItems.some(i => i.id === s) ? s : 'root'); bump(n => n + 1);
  };
  const undo = () => {
    if (!past.current.length) return;
    future.current.push(storeRef.current); restore(past.current.pop());
  };
  const redo = () => {
    if (!future.current.length) return;
    past.current.push(storeRef.current); restore(future.current.pop());
  };

  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {} }, [store]);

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

  const rename = (id, text) => {
    if (typing.current !== id) { commit(); typing.current = id; }
    setItems(old => old.map(i => i.id === id ? { ...i, text } : i));
  };
  const endEdit = () => { typing.current = null; };
  const add = (parent, side) => { const id = crypto.randomUUID();
    commit(); typing.current = null;
    setItems(old => [...old, { id, parent, side, text: 'New possibility' }]);
    setSelected(id); setFocusId(id); };
  // Same level as the chosen box, placed right after it (also works for the initial box)
  const addSibling = id => {
    const cur = items.find(i => i.id === id);
    if (!cur) return;
    const nid = crypto.randomUUID();
    commit(); typing.current = null;
    setItems(old => {
      const idx = old.findIndex(i => i.id === id);
      const copy = old.slice();
      copy.splice(idx + 1, 0, { id: nid, parent: cur.parent, side: cur.side, text: cur.parent === null ? 'New decision' : 'New possibility' });
      return copy;
    });
    setSelected(nid); setFocusId(nid);
  };
  const remove = (target = selected) => {
    if (target === 'root') return;
    const cur = items.find(i => i.id === target);
    if (!cur) return;
    const gone = descendants(items, target);
    commit(); typing.current = null;
    setItems(old => old.filter(i => !gone.has(i.id)));
    setSelected(cur.parent || 'root'); setFocusId(null);
  };
  // Clears the current page only (other pages are untouched)
  const reset = () => { commit(); resetView(); setItems(makeStart()); };
  // Changes the parent of a branch (with all its descendants) without deleting anything
  const reparent = (id, newParent) => {
    commit(); typing.current = null;
    setItems(old => {
      const moved = old.find(i => i.id === id);
      if (!moved) return old;
      return [...old.filter(i => i.id !== id), { ...moved, parent: newParent, side: 'bottom' }];
    });
    setMoving(null); setSelected(id);
    intent.current = Date.now();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    setTimeout(() => keepVisible(id), 140);
  };
  const startMove = id => { if (id !== 'root') setMoving(id); };
  const toggleFold = () => { const n = !fold; setFold(n); try { localStorage.setItem('branchlab-fold', n ? '1' : '0'); } catch {} };
  // Reorders a box among the boxes that share its parent (its sub-branches follow it). Ctrl+Z undoes it.
  const reorder = (id, d) => {
    const cur = items.find(i => i.id === id);
    if (!cur) return;
    const sib = groupItems(items).get(cur.parent) || [];
    const i = sib.findIndex(x => x.id === id), j = i + d;
    if (i < 0 || j < 0 || j >= sib.length) return;
    const order = sib.slice(); [order[i], order[j]] = [order[j], order[i]];
    const ids = new Set(sib.map(x => x.id));
    commit(); typing.current = null;
    setItems(old => {
      const slots = []; old.forEach((it, k) => { if (ids.has(it.id)) slots.push(k); });
      const byId = new Map(old.map(it => [it.id, it]));
      const out = old.slice();
      // siblings are all stored as 'bottom' from now on, so the order of the list is the only thing that decides the display order
      slots.forEach((k, n) => { out[k] = { ...byId.get(order[n].id), side: 'bottom' }; });
      return out;
    });
    setTimeout(() => keepVisible(id), 140);
  };
  const pick = id => {
    if (moving) { if (!descendants(items, moving).has(id)) reparent(moving, id); return; }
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
    setStore(s => ({ pages: [...s.pages, { id, name: '', items: makeStart() }], current: id }));
  };
  const deletePage = id => {
    if (pages.length <= 1) return;
    commit();
    const idx = pages.findIndex(p => p.id === id);
    const rest = pages.filter(p => p.id !== id);
    const nextCurrent = id === current ? rest[Math.max(0, idx - 1)].id : current;
    if (nextCurrent !== current) resetView();
    setStore({ pages: rest, current: nextCurrent });
  };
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
  const invalid = moving ? descendants(items, moving) : null;

  const choose = id => { setSelected(id); setTimeout(() => keepVisible(id), 30); };
  const go = (d, wrap) => {
    if (!order.length) return;
    let i = order.indexOf(selected);
    if (i < 0) i = 0;
    i += d;
    i = wrap ? (i + order.length) % order.length : Math.max(0, Math.min(order.length - 1, i));
    choose(order[i]);
  };
  const edit = id => {
    const ta = document.querySelector('.react-flow__node[data-id="' + id + '"] textarea');
    if (ta) { ta.focus({ preventScroll: true }); const n = ta.value.length; ta.setSelectionRange(n, n); }
  };

  // Keyboard shortcuts (the handler is replaced on every render so it always sees the latest state)
  const keyRef = useRef(null);
  keyRef.current = e => {
    const t = e.target;
    const typingNow = !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT');
    const k = e.key;
    if (e.ctrlKey || e.metaKey) {
      const kk = k.toLowerCase();
      if (kk === 'a') { // select all: only the text of the box, never the interface around it
        if (t && t.tagName === 'INPUT') return;
        e.preventDefault();
        const ta = typingNow ? t : document.querySelector('.react-flow__node[data-id="' + selected + '"] textarea');
        if (ta) { ta.focus({ preventScroll: true }); ta.select(); }
        return;
      }
      if (kk === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (kk === 'y' || (kk === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      return;
    }
    if (e.altKey) return;
    if (k === 'Escape') {
      if (moving) setMoving(null);
      else if (pageMenu) setPageMenu(false);
      else if (typingNow) { intent.current = Date.now(); t.blur(); }
      else if (help) setHelp(false);
      return;
    }
    if (k === 'Tab') { e.preventDefault(); if (typingNow) { intent.current = Date.now(); t.blur(); } go(e.shiftKey ? -1 : 1, true); return; }
    if (typingNow) return;
    const cur = items.find(i => i.id === selected);
    if (k === 'ArrowDown') { e.preventDefault(); if (e.shiftKey) reorder(selected, 1); else go(1); }
    else if (k === 'ArrowUp') { e.preventDefault(); if (e.shiftKey) reorder(selected, -1); else go(-1); }
    else if (k === 'ArrowLeft') { e.preventDefault(); if (cur && cur.parent) choose(cur.parent); }
    else if (k === 'ArrowRight') { e.preventDefault(); const kid = order.find(id => (items.find(i => i.id === id) || {}).parent === selected); if (kid) choose(kid); }
    else if (moving && k === 'Enter') { e.preventDefault(); pick(selected); }
    else if (k === 'Enter' || k === 'F2' || k === 'e' || k === 'E') { e.preventDefault(); edit(selected); }
    else if (k === 'a' || k === 'A' || k === '+' || k === '=') { e.preventDefault(); add(selected, 'bottom'); }
    else if (k === 's' || k === 'S') { e.preventDefault(); addSibling(selected); }
    else if (k === 'c' || k === 'C') { e.preventDefault(); share(); }
    else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); remove(selected); }
    else if (k === 'm' || k === 'M') { e.preventDefault(); startMove(selected); }
    else if (k === 'w' || k === 'W') { e.preventDefault(); toggleFold(); }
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

  // Callbacks given to the boxes keep the same identity forever, and a box object is only rebuilt when
  // something about it really changed: this keeps React Flow from re-reading every box on every keystroke
  const api = useRef({});
  api.current = { rename, endEdit, add, addSibling, remove, startMove, reorder, pick, measure, follow: keepVisible,
    lastIntent: () => intent.current, report: setDbg };
  const stable = useMemo(() => {
    const w = name => (...args) => api.current[name](...args);
    return { rename: w('rename'), endEdit: w('endEdit'), add: w('add'), addSibling: w('addSibling'), remove: w('remove'),
      startMove: w('startMove'), reorder: w('reorder'), pick: w('pick'), measure: w('measure'), follow: w('follow'), lastIntent: w('lastIntent'),
      report: w('report'), select: setSelected };
  }, []);
  const sibs = useMemo(() => groupItems(items), [items]);
  const nodeCache = useRef(new Map());
  const nodes = items.filter(i => positions[i.id]).map(i => {
    const pos = positions[i.id];
    const sib = sibs.get(i.parent) || [];
    const k = sib.findIndex(x => x.id === i.id);
    const flags = { top: i.parent === null, selected: selected === i.id, focusMe: focusId === i.id,
      dim: !!(invalid && invalid.has(i.id)), moving: !!moving, fold,
      canUp: k > 0, canDown: k >= 0 && k < sib.length - 1 };
    const sig = JSON.stringify([i.text, flags, pos.x, pos.y]);
    const hit = nodeCache.current.get(i.id);
    if (hit && hit.sig === sig) return hit.node;
    const node = { id: i.id, type: 'branch', position: { x: pos.x, y: pos.y }, draggable: false, data: { text: i.text, ...flags, ...stable } };
    nodeCache.current.set(i.id, { sig, node });
    return node;
  });
  const edges = useMemo(() => items.filter(i => i.parent && positions[i.id] && positions[i.parent]).map(i => ({
    id: 'e-' + i.id, source: i.parent, target: i.id, type: 'smoothstep', pathOptions: { borderRadius: 12 }, style: { stroke: 'rgba(55,53,47,.28)', strokeWidth: 1.5 } })), [items, positions]);

  return <div className={'app' + (active ? ' active' : '') + (moving ? ' moving' : '')}>
    <style>{`
      *{box-sizing:border-box} html,body,#root{width:100%;height:100%;margin:0}
      body{font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
      /* Notion-like palette: warm ink, soft grey lines, blue selection */
      .app{--ink:#37352f;--ink2:rgba(55,53,47,.65);--ink3:rgba(55,53,47,.4);--line:rgba(55,53,47,.16);--soft:rgba(55,53,47,.09);--hover:rgba(55,53,47,.08);--blue:#2383e2;--gray:#f7f6f3;
        position:relative;height:100vh;height:100dvh;display:flex;flex-direction:column;background:#fff;color:var(--ink);user-select:none;-webkit-user-select:none}
      .canvas{flex:1;min-height:0;position:relative}
      .react-flow__node{outline:none!important}

      /* Bottom bar */
      .bar{padding:4px 12px 12px;background:#fff;border-top:1px solid var(--soft);display:flex;flex-wrap:nowrap;align-items:center;gap:4px;overflow:hidden}
      .app.active .bar{box-shadow:inset 0 2px 0 rgba(35,131,226,.55)}
      .bar button{height:22px;border:1px solid rgba(55,53,47,.12);border-radius:7px;padding:0 8px;background:#fff;cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:500;color:var(--ink2);white-space:nowrap;flex:none;transition:background .1s,color .1s}
      .bar button:hover:not(:disabled){background:var(--hover);color:rgba(55,53,47,.85)}
      .bar button:disabled{opacity:.35;cursor:default}
      .bar .hint{font-size:11.5px;color:#d9730d;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}

      /* Page numbers */
      .tab .tx{margin-left:5px;width:14px;height:14px;border-radius:4px;display:inline-flex;align-items:center;justify-content:center;opacity:.6;font-size:13px;line-height:1}
      .tab .tx:hover{opacity:1;color:#eb5757;background:rgba(235,87,87,.12)}
      /* Compact page switcher: ‹ 3/5 › + , the full list opens in a small popup only when asked */
      .bar .pager{display:flex;align-items:center;gap:1px;flex:none}
      .bar .pager button{border-color:transparent;background:transparent}
      .bar .arrow{width:20px;padding:0;font-size:13px}
      .bar .pagelabel{min-width:30px;padding:0 6px;font-variant-numeric:tabular-nums;color:rgba(55,53,47,.8)}
      .bar .pagelabel .of{opacity:.45;margin-left:1px}
      .bar .pagelabel.open{background:var(--hover)}
      .bar .spacer{flex:1;min-width:0}
      .pagemenu{position:absolute;left:8px;bottom:44px;max-width:calc(100% - 16px);z-index:30;display:flex;flex-wrap:wrap;gap:3px;padding:5px;background:#fff;border-radius:10px;box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 6px,rgba(15,15,15,.2) 0 9px 24px}
      .pagemenu .tab{height:22px;min-width:24px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:rgba(55,53,47,.55);font-family:inherit;font-size:11.5px;font-weight:500;cursor:pointer;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}
      .pagemenu .tab:hover{background:var(--hover)}
      .pagemenu .tab.on{background:var(--hover);color:rgba(55,53,47,.85)}
      .bar .tabadd{width:22px;padding:0;font-size:14px;flex:none;color:var(--ink2);border-color:transparent;background:transparent}
      .tabinput{width:60px;height:22px;flex:none;border:1px solid var(--blue);box-shadow:0 0 0 2px rgba(35,131,226,.2);border-radius:7px;padding:0 7px;font-family:inherit;font-size:11.5px;outline:none;color:var(--ink)}

      /* Help and copy fallback */
      .help{position:absolute;left:8px;right:8px;top:8px;max-height:calc(100% - 16px);overflow:auto;z-index:20;background:#fff;border-radius:10px;padding:10px 12px;font-size:12.5px;line-height:1.85;color:var(--ink);box-shadow:rgba(15,15,15,.05) 0 0 0 1px,rgba(15,15,15,.1) 0 3px 6px,rgba(15,15,15,.2) 0 9px 24px}
      .help b{display:inline-block;min-width:100px;font-weight:600;color:var(--ink2)}
      .help .dbg{margin-top:6px;padding-top:6px;border-top:1px solid var(--soft);font-size:11px;color:var(--ink3);line-height:1.4}
      .share{padding:8px;background:#fff;border-top:1px solid var(--soft);display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start}
      .share .sharehint{width:100%;font-size:11.5px;color:var(--ink3)}
      .share textarea{flex:1;min-width:0;height:80px;font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ink);background:var(--gray);border:1px solid var(--line);border-radius:8px;padding:6px 8px;outline:none;user-select:text;-webkit-user-select:text}
      .share button{height:22px;border:1px solid var(--line);border-radius:7px;padding:0 8px;background:#fff;cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:500;color:var(--ink2)}
      .share button:hover{background:var(--hover)}

      /* Boxes */
      .branch{width:240px;min-height:44px;background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 12px 11px;position:relative;box-shadow:0 1px 2px rgba(15,15,15,.05);transition:border-color .12s,box-shadow .12s}
      .branch:hover{border-color:rgba(55,53,47,.3)}
      .branch.root{background:var(--gray)}
      .branch.selected{border-color:var(--blue);box-shadow:0 0 0 1px var(--blue),0 1px 2px rgba(15,15,15,.05)}
      .branch.dim{opacity:.35}
      .moving .branch:not(.dim):hover{border-color:#d9730d;box-shadow:0 0 0 1px #d9730d;cursor:pointer}
      .branch textarea{display:block;width:100%;border:0;padding:0;margin:0;resize:none;overflow:hidden;background:transparent;text-align:left;outline:none;color:var(--ink);caret-color:var(--ink);font:500 15px/1.45 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;word-break:break-word;user-select:text;-webkit-user-select:text;cursor:text}
      .branch.root textarea{font-weight:600}
      .branch textarea::placeholder{color:var(--ink3)}
      .branch textarea::selection{background:rgba(35,131,226,.25)}
      .plus{position:absolute;right:-10px;bottom:-11px;width:22px;height:22px;border-radius:7px;border:1px solid var(--line);background:#fff;color:var(--ink2);cursor:pointer;font-size:15px;line-height:1;padding:0;display:flex;align-items:center;justify-content:center;opacity:.55;box-shadow:0 1px 2px rgba(15,15,15,.08);transition:opacity .12s,background .1s}
      .branch:hover .plus,.branch.selected .plus{opacity:1}
      .plus:hover{background:var(--hover);color:var(--ink)}
      .tools{position:absolute;right:8px;top:-16px;display:flex;gap:2px;z-index:5;background:#fff;border:1px solid var(--line);border-radius:8px;padding:2px;box-shadow:rgba(15,15,15,.1) 0 2px 6px}
      .tools button{height:20px;padding:0 7px;border-radius:6px;border:0;background:transparent;color:var(--ink2);cursor:pointer;font-family:inherit;font-size:11.5px;font-weight:500;line-height:1;white-space:nowrap}
      .tools button:hover{background:var(--hover)}
      .tools .del{width:20px;padding:0;color:var(--ink2)}
      .tools .del:hover{background:rgba(235,87,87,.12);color:#eb5757}
      .txt{position:relative}
      .txt.clipped::after{content:'';position:absolute;left:0;right:0;bottom:0;height:18px;pointer-events:none;background:linear-gradient(to bottom,rgba(255,255,255,0),#fff)}
      .branch.root .txt.clipped::after{background:linear-gradient(to bottom,rgba(247,246,243,0),#f7f6f3)}
      .tools .sq{width:20px;padding:0}
      .tools button:disabled{opacity:.3;cursor:default}
      .tools button:disabled:hover{background:transparent}
      .bar .iconbtn{width:22px;padding:0;display:flex;align-items:center;justify-content:center}
      .bar .iconbtn.on{background:var(--hover);color:rgba(55,53,47,.9)}

      /* Zoom controls: same pill as the Notion toolbar, hidden until the mouse is over it */
      .app .react-flow__controls{display:flex;flex-direction:row;gap:1px;padding:2px;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:rgba(15,15,15,.1) 0 2px 6px;margin:0 0 6px 12px;opacity:0;transition:opacity .15s ease}
      .app .react-flow__controls::before{content:'';position:absolute;inset:-12px;z-index:-1;pointer-events:auto} /* bigger invisible hover zone so it is easy to find */
      .app .react-flow__controls:hover,.app .react-flow__controls:focus-within{opacity:1}
      @media (hover:none){.app .react-flow__controls{opacity:1}} /* touch screens have no hover */
      .app .react-flow__controls-button{position:relative;z-index:1;width:24px;height:22px;border:0;border-radius:5px;background:transparent;color:var(--ink2);padding:0;display:flex;align-items:center;justify-content:center;cursor:pointer}
      .app .react-flow__controls-button:hover{background:var(--hover);color:var(--ink)}
      .app .react-flow__controls-button:disabled{opacity:.35;cursor:default;background:transparent}
      .app .react-flow__controls-button svg{width:10px;height:10px;max-width:10px;max-height:10px;fill:currentColor}
    `}</style>
    <div className="canvas" onScrollCapture={stopScroll}>
      <ReactFlow key={current} nodes={nodes} edges={edges} nodeTypes={TYPES}
        defaultViewport={{ x: 6, y: 42, zoom: 1 }} minZoom={0.3} maxZoom={1.6}
        onInit={inst => { rf.current = inst; }}
        nodesDraggable={false} nodesConnectable={false} disableKeyboardA11y deleteKeyCode={null}
        panOnScroll={active} preventScrolling={active} panOnScrollSpeed={1} zoomOnScroll={false}
        zoomOnDoubleClick={false} panOnDrag proOptions={{ hideAttribution: true }}>
        <Background gap={24} size={1.3} color="#e6e5e1" /><Controls showInteractive={false} orientation="horizontal" />
      </ReactFlow>
      {help && <div className="help" onClick={() => setHelp(false)}>
        <div><b>Tab / Shift+Tab</b>next / previous box</div>
        <div><b>Arrow keys</b>navigate (left = parent, right = first child)</div>
        <div><b>A or +</b>add a sub-branch</div>
        <div><b>S</b>add a box at the same level</div>
        <div><b>Enter or E</b>write in the box</div>
        <div><b>Esc</b>stop writing</div>
        <div><b>Ctrl+A</b>select all the text of the box</div>
        <div><b>C</b>copy this page as a text tree</div>
        <div><b>M</b>change the parent (then Enter on the new one)</div>
        <div><b>Shift+↑ ↓</b>move the box up / down among its siblings</div>
        <div><b>W</b>fold / unfold long text in all boxes</div>
        <div><b>Del</b>delete the branch</div>
        <div><b>[ and ]</b>previous / next page</div>
        <div><b>Ctrl+Z / Ctrl+Y</b>undo / redo</div>
        <div><b>?</b>show or hide this help</div>
        <div className="dbg">Map: {MAP || 'default'}<br />Last typing recovery: {dbg}</div>
      </div>}
    </div>
    {shareText !== null && <div className="share">
      <div className="sharehint">Copying is blocked here. Click the text, press Ctrl+A then Ctrl+C, and paste it where you need it.</div>
      <textarea readOnly value={shareText} onFocus={e => e.target.select()} />
      <button onClick={() => setShareText(null)}>Close</button>
    </div>}
    {pageMenu && !moving && <div className="pagemenu">
      {pages.map((p, idx) => renaming === p.id
        ? <input key={p.id} className="tabinput" autoFocus maxLength={14} value={draft}
            onChange={e => setDraft(e.target.value)} onBlur={() => finishRename(p.id)}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        : <button key={p.id} className={'tab' + (p.id === current ? ' on' : '')} title="Open page (double-click to rename)"
            onClick={() => { switchPage(p.id); setPageMenu(false); }} onDoubleClick={() => { setRenaming(p.id); setDraft(labelOf(p, idx)); }}>
            {labelOf(p, idx)}
            {p.id === current && pages.length > 1 && <span className="tx" title="Delete this page"
              onClick={e => { e.stopPropagation(); deletePage(p.id); }}>×</span>}
          </button>)}
    </div>}
    <div className="bar">
      {moving ? <>
        <span className="hint">Click the new parent box</span>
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
        <button className={'iconbtn' + (fold ? ' on' : '')} title="Fold long text: show only the first lines of each box (W)" onClick={toggleFold}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M1.5 3h9M1.5 6h9M1.5 9h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
        <button title="Copy this page as a text tree (C)" onClick={share}>{copied ? 'Copied ✓' : 'Copy'}</button>
        <button title="Clear the current page" onClick={reset}>Reset</button>
        <button title="Keyboard shortcuts (?)" onClick={() => setHelp(h => !h)}>?</button>
      </>}
    </div>
  </div>;
}
