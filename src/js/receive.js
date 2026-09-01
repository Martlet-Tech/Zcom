import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { timestamp, bytesToHex, getSettings, decodeDisplay } from './utils.js';
import { termWrite, clearTerminal } from './terminal.js';
import { t } from './i18n.js';
import { ReceiveZoom } from './zoom.js';
import { FrameLayout } from './frame-layout.js';
import { showContextMenu } from './context-menu.js';

export let isTerminalMode = false;
export function setTerminalMode(v) { isTerminalMode = v; }

let autoScroll = true;
let hexDisplay = false;
let showTimestamp = true;
let showEscapes = true;
let encoding = 'utf-8';
let echoEnabled = true;
let echoPrefix = true;
let receiveContent = null;
let receiveArea = null;
const MAX_FRAMES = 10000;

let filterText = '';
let filterCaseSensitive = false;
let filterRegex = false;
let filterInput = null;

let filterDebounceTimer = null;

let foldEnabled = false;
let foldThreshold = 5;
let foldActive = false;
let foldText = '';
let foldCount = 0;
let foldBadge = null;

let frameRepeat = 0;
let prevFrameRaw = '';

let openFrame = null;
let frameText = '';
let framePure = '';   // pure decoded text of the current frame (MCP buffer)

let mcpBuffer = [];
let mcpFlushTimer = null;

function matchesFilter(text) {
  if (!filterText) return true;
  let content = text;
  let search = filterText;
  if (!filterCaseSensitive) {
    content = content.toLowerCase();
    search = search.toLowerCase();
  }
  if (filterRegex) {
    try {
      return new RegExp(filterText, filterCaseSensitive ? '' : 'i').test(text);
    } catch {
      return false;
    }
  }
  return content.includes(search);
}

function stripTimestamp(text) {
  return text.replace(/^\[[RT]-?(?:\d{2}:\d{2}:\d{2}\.\d{3})?\]/, '');
}

function applyFilter() {
  filterText = filterInput ? filterInput.value : '';
  if (!receiveContent) return;

  const lines = receiveContent.children;
  let matchCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const matches = matchesFilter(lines[i].textContent);
    lines[i].style.display = matches ? '' : 'none';
    if (matches) matchCount++;
  }

}

function clearFilter() {
  if (filterInput) {
    filterInput.value = '';
    filterInput.blur();
  }
  filterText = '';
  applyFilter();
}

function buildFrameEl(marker, text) {
  const line = document.createElement('div');
  line.className = 'receive-line frame';
  if (marker) {
    const m = document.createElement('span');
    m.className = 'marker';
    m.textContent = marker;
    line.appendChild(m);
    line.dataset.marker = marker;
  }
  line.appendChild(document.createTextNode(text));
  line.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showReceiveMenu(e, line, false);
  });
  return line;
}

function createFoldBadge(marker, text, count) {
  const badge = document.createElement('div');
  badge.className = 'receive-line fold-badge';
  if (marker) badge.dataset.marker = marker;
  const textSpan = document.createElement('span');
  textSpan.className = 'fold-text';
  if (marker) {
    const m = document.createElement('span');
    m.className = 'marker';
    m.textContent = marker;
    textSpan.appendChild(m);
  }
  textSpan.appendChild(document.createTextNode(text));
  const countSpan = document.createElement('span');
  countSpan.className = 'fold-count';
  countSpan.textContent = ` [×${count}]`;
  badge.appendChild(textSpan);
  badge.appendChild(countSpan);
  badge.addEventListener('click', () => expandFold(badge));
  badge.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showReceiveMenu(e, badge, true);
  });
  return badge;
}

function expandFold(badge) {
  const text = badge.querySelector('.fold-text').textContent;
  const marker = badge.dataset.marker || null;
  const content = marker ? text.slice(marker.length) : text;
  const match = badge.querySelector('.fold-count').textContent.match(/×(\d+)/);
  if (!match) return;
  const count = parseInt(match[1]);
  for (let i = 0; i < count; i++) {
    const line = buildFrameEl(marker, content);
    if (filterText && !matchesFilter(text)) {
      line.style.display = 'none';
    }
    receiveContent.insertBefore(line, badge);
  }
  badge.remove();
  if (foldActive && foldBadge === badge) {
    foldActive = false;
    foldBadge = null;
    foldText = '';
    foldCount = 0;
    frameRepeat = 0;
    prevFrameRaw = '';
  }
}

// ===== 右键菜单 =====

function copyText(text) {
  if (!text) return;
  navigator.clipboard.writeText(text).catch(() => {});
}

/// 文本按 UTF-8 编码转成 Hex 串（与发送区 hex 语义一致：大写、空格分隔）。
function textToHex(text) {
  return bytesToHex(Array.from(new TextEncoder().encode(text)));
}

/// 接收区当前可见内容（尊重过滤），每行一条。
function getReceiveText() {
  if (!receiveContent) return '';
  const lines = [];
  for (const child of receiveContent.children) {
    if (child.style.display === 'none') continue;
    lines.push(child.textContent);
  }
  return lines.join('\n');
}

function selectAllReceive() {
  if (!receiveContent) return;
  const range = document.createRange();
  range.selectNodeContents(receiveContent);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/// 复用状态栏复选框自身的 change 流程（持久化 + 广播），菜单不做第二套实现。
function toggleStatusBarCheck(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.checked = !el.checked;
  el.dispatchEvent(new Event('change'));
}

/// 下方是否还有相同的帧可以折叠——没有就把菜单项置灰，避免点了没反应。
function hasRepeatBelow(element) {
  const raw = stripTimestamp(element.textContent);
  const next = element.nextElementSibling;
  return !!next && stripTimestamp(next.textContent) === raw;
}

function filterByText(text) {
  if (!filterInput) return;
  filterInput.value = stripTimestamp(text).trim();
  filterText = filterInput.value;
  applyFilter();
}

function buildReceiveMenu(target, isBadge) {
  const sel = window.getSelection();
  const selText = sel && !sel.isCollapsed ? sel.toString() : '';
  const hasSel = selText.trim().length > 0;
  const lineText = isBadge
    ? (target.querySelector('.fold-text')?.textContent || target.textContent)
    : target.textContent;
  // 复制一律"所见即所得"：选中就是选中的，没选中就是整行（含时间戳前缀）。
  const copySource = hasSel ? selText : lineText;
  const copyLabel = hasSel ? t('ctx.copySelected') : t('ctx.copyLine');

  const items = [
    { label: copyLabel, shortcut: hasSel ? 'Ctrl+C' : '', action: () => copyText(copySource) },
    { label: hasSel ? t('ctx.copySelectedHex') : t('ctx.copyLineHex'), action: () => copyText(textToHex(copySource)) },
    { label: t('ctx.copyAll'), action: () => copyText(getReceiveText()) },
    { type: 'separator' },
    { label: t('ctx.selectAll'), shortcut: 'Ctrl+A', action: selectAllReceive },
  ];

  if (isBadge) {
    items.push({ label: t('ctx.expandFold'), action: () => expandFold(target) });
    items.push({ label: t('receive.foldRepeat'), action: () => foldConsecutiveBelow(target), disabled: !hasRepeatBelow(target) });
  } else {
    items.push({ label: t('receive.foldRepeat'), action: () => foldFromElement(target), disabled: !hasRepeatBelow(target) });
  }

  items.push({ type: 'separator' });
  items.push({ label: t('ctx.filterByThis'), action: () => filterByText(lineText) });
  items.push({ label: t('filter.clear'), action: clearFilter, disabled: !filterText });

  items.push({ type: 'separator' });
  items.push({ label: t('statusbar.hexDisplay'), checked: hexDisplay, action: () => toggleStatusBarCheck('chk-hex-display') });
  items.push({ label: t('statusbar.timestamp'), checked: showTimestamp, action: () => toggleStatusBarCheck('chk-timestamp') });
  items.push({ label: t('ctx.autoScroll'), checked: autoScroll, action: () => setAutoScroll(!autoScroll) });

  items.push({ type: 'separator' });
  items.push({ label: t('file.save'), action: saveReceiveToFile });
  items.push({ label: t('receive.clear'), danger: true, action: () => document.dispatchEvent(new CustomEvent('clear-receive')) });

  return items;
}

/// 行与折叠徽标共用一套菜单；空白处右键时 target 为 null，只出全局项。
function showReceiveMenu(e, target, isBadge = false) {
  const items = target
    ? buildReceiveMenu(target, isBadge)
    : [
        { label: t('ctx.copyAll'), action: () => copyText(getReceiveText()) },
        { type: 'separator' },
        { label: t('ctx.selectAll'), shortcut: 'Ctrl+A', action: selectAllReceive },
        { type: 'separator' },
        { label: t('statusbar.hexDisplay'), checked: hexDisplay, action: () => toggleStatusBarCheck('chk-hex-display') },
        { label: t('statusbar.timestamp'), checked: showTimestamp, action: () => toggleStatusBarCheck('chk-timestamp') },
        { label: t('ctx.autoScroll'), checked: autoScroll, action: () => setAutoScroll(!autoScroll) },
        { type: 'separator' },
        { label: t('file.save'), action: saveReceiveToFile },
        { label: t('receive.clear'), danger: true, action: () => document.dispatchEvent(new CustomEvent('clear-receive')) },
      ];
  showContextMenu({ x: e.clientX, y: e.clientY, items });
}

/// 保存接收区当前可见内容到文件（与"复制全部"同一份文本）。
export async function saveReceiveToFile() {
  const text = getReceiveText();
  if (!text) return;
  try {
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const yy = String(now.getFullYear()).slice(2);
    const stamp = `${yy}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
    const path = await save({
      defaultPath: stamp + '.txt',
      filters: [{ name: 'Text Files', extensions: ['txt', 'log'] }, { name: 'All Files', extensions: ['*'] }],
    });
    if (!path) return;
    await writeTextFile(/\.\w+$/.test(path) ? path : path + '.txt', text);
  } catch (e) {
    console.error('Save receive error:', e);
  }
}

export function setAutoScroll(v) {
  autoScroll = v;
  if (v && receiveArea) receiveArea.scrollTop = receiveArea.scrollHeight;
}

function foldConsecutiveBelow(badge) {
  let next = badge.nextElementSibling;
  const raw = stripTimestamp(badge.querySelector('.fold-text').textContent);
  let hidden = 0;
  while (next) {
    const nextRaw = stripTimestamp(next.textContent);
    if (nextRaw !== raw) break;
    const toRemove = next;
    next = next.nextElementSibling;
    toRemove.remove();
    hidden++;
  }
  if (hidden > 0) {
    const match = badge.querySelector('.fold-count').textContent.match(/×(\d+)/);
    if (match) {
      const current = parseInt(match[1]);
      badge.querySelector('.fold-count').textContent = ` [×${current + hidden}]`;
      if (foldActive && foldBadge === badge) foldCount = current + hidden;
    }
  }
}

function foldFromElement(element) {
  const raw = stripTimestamp(element.textContent);
  const text = element.textContent;
  const marker = element.dataset.marker || null;
  const content = marker ? text.slice(marker.length) : text;
  const siblings = [element];
  let next = element.nextElementSibling;
  while (next) {
    const nextRaw = stripTimestamp(next.textContent);
    if (nextRaw !== raw) break;
    siblings.push(next);
    next = next.nextElementSibling;
  }
  if (siblings.length < 2) return;
  for (const el of siblings) el.remove();
  const badge = createFoldBadge(marker, content, siblings.length - 1);
  if (next && next.parentNode) {
    next.parentNode.insertBefore(badge, next);
  } else {
    receiveContent.appendChild(badge);
  }
  if (foldEnabled) {
    foldActive = true;
    foldText = raw;
    foldCount = siblings.length - 1;
    foldBadge = badge;
  }
}

function initFilter() {
  filterInput = document.getElementById('filter-input');

  const caseBtn = document.getElementById('filter-btn-case');
  const regexBtn = document.getElementById('filter-btn-regex');
  const clearBtn = document.getElementById('filter-btn-clear');

  if (!filterInput) return;

  filterInput.addEventListener('input', () => {
    clearTimeout(filterDebounceTimer);
    filterDebounceTimer = setTimeout(applyFilter, 150);
  });

  filterInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      clearFilter();
    }
  });

  if (caseBtn) {
    caseBtn.addEventListener('click', () => {
      filterCaseSensitive = !filterCaseSensitive;
      caseBtn.classList.toggle('active');
      applyFilter();
    });
  }

  if (regexBtn) {
    regexBtn.addEventListener('click', () => {
      filterRegex = !filterRegex;
      regexBtn.classList.toggle('active');
      applyFilter();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', clearFilter);
  }

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
      e.preventDefault();
      filterInput.focus();
      filterInput.select();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      selectAllReceive();
    }
  });
}

function evictIfNeeded() {
  while (receiveContent.children.length > MAX_FRAMES) {
    const removed = receiveContent.removeChild(receiveContent.firstChild);
    if (removed === foldBadge) {
      foldActive = false;
      foldBadge = null;
      foldText = '';
      foldCount = 0;
      frameRepeat = 0;
    }
  }
}

const layout = new FrameLayout();

function applyFrameActions(actions) {
  for (const a of actions) {
    if (a.type === 'frame-start') {
      if (!openFrame) {
        openFrame = buildFrameEl(a.marker, '');
        receiveContent.appendChild(openFrame);
        frameText = '';
        framePure = '';
      }
    } else if (a.type === 'frame-append') {
      if (!openFrame) {
        openFrame = buildFrameEl(null, '');
        receiveContent.appendChild(openFrame);
        frameText = '';
        framePure = '';
      }
      openFrame.appendChild(document.createTextNode(a.text));
      frameText += a.text;
      if (filterText) {
        openFrame.style.display = matchesFilter(frameText) ? '' : 'none';
      }
    } else if (a.type === 'frame-end') {
      finalizeFrame();
    }
  }
}

/// Closes the current R-frame: fold/filter/mcp/eviction.
function finalizeFrame() {
  if (!openFrame) return;
  const line = openFrame;
  const raw = frameText;
  const pure = framePure;
  openFrame = null;
  frameText = '';
  framePure = '';

  if (foldEnabled) {
    if (foldActive && foldBadge && raw === foldText) {
      foldCount++;
      foldBadge.querySelector('.fold-count').textContent = ` [×${foldCount}]`;
      evictIfNeeded();
      return;
    }
    foldActive = false;
    foldBadge = null;
    foldText = '';
    foldCount = 0;
    frameRepeat = 0;

    if (raw === prevFrameRaw) {
      frameRepeat++;
      if (frameRepeat >= foldThreshold) {
        for (let i = 0; i < frameRepeat - 1; i++) {
          const last = receiveContent.lastElementChild;
          if (last) last.remove();
        }
        const marker = line.dataset.marker || null;
        const badge = createFoldBadge(marker, raw, frameRepeat);
        receiveContent.appendChild(badge);
        for (let i = 0; i < frameRepeat - 1; i++) mcpBuffer.pop();
        mcpBuffer.push(pure);
        foldActive = true;
        foldText = raw;
        foldCount = frameRepeat;
        foldBadge = badge;
        if (autoScroll) receiveArea.scrollTop = receiveArea.scrollHeight;
        evictIfNeeded();
        return;
      }
    } else {
      frameRepeat = 1;
    }
  }
  prevFrameRaw = raw;

  if (filterText && !matchesFilter(raw)) line.style.display = 'none';
  mcpBuffer.push(pure);
  evictIfNeeded();
  if (autoScroll) receiveArea.scrollTop = receiveArea.scrollHeight;
}

/// One send or terminal keystroke = one echo frame (immediate, no
/// aggregation) — the debug mirror shows exactly what the user produced.
/// Hex display mode applies to echo frames too, so [T]/[R] frames match.
/// `alreadyHex` marks echo content that already is the hex of the actual
/// sent bytes (hex-send / checksum mode) — it must NOT be re-encoded.
function appendEchoFrame(text, marker, alreadyHex = false) {
  if (!echoEnabled) return;
  const display = alreadyHex
    ? text
    : (hexDisplay
      ? bytesToHex(Array.from(new TextEncoder().encode(text)))
      : decodeDisplay(Array.from(new TextEncoder().encode(text)), encoding, showEscapes));
  const line = buildFrameEl(marker, '');
  receiveContent.appendChild(line);
  line.appendChild(document.createTextNode(display));
  if (filterText && !matchesFilter(display)) line.style.display = 'none';
  mcpBuffer.push(text);
  evictIfNeeded();
  if (autoScroll) receiveArea.scrollTop = receiveArea.scrollHeight;
}

export async function appendData({ bytes, frameEnd }, direction) {
  let text;
  try {
    text = await invoke('decode_bytes', { bytes, encoding });
  } catch {
    text = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
  }

  // Terminal is the primary data path: always feed it, regardless of mode.
  termWrite(text);

  // Debug view is the mirror: one frame = one div, raw content, long frames
  // are flushed progressively (256B chunks, see FrameLayout). Display form
  // (hex / control pictures / CP437) is a frontend-only concern — the MCP
  // buffer receives the pure decoded text.
  // [R] marker only makes sense to distinguish receive from echo frames:
  // with both echo and timestamps off, drop it entirely (clean mirror).
  const marker = showTimestamp ? `[${direction}-${timestamp()}]` : (echoEnabled ? '[R]' : null);
  const actions = layout.push(
    hexDisplay ? bytesToHex(bytes) : decodeDisplay(bytes, encoding, showEscapes),
    { frameEnd: !!frameEnd, marker },
  );
  if (actions.some(a => a.type === 'frame-start')) framePure = '';
  framePure += text;
  applyFrameActions(actions);
}

function appendSentText(text, isHex) {
  if (!echoEnabled) return;
  const marker = echoPrefix ? (showTimestamp ? `[T-${timestamp()}]` : '[T]') : null;
  appendEchoFrame(text, marker, isHex);
}

export async function initReceive() {
  receiveContent = document.getElementById('receive-content');
  receiveArea = document.getElementById('receive-area');
  if (!receiveContent || !receiveArea) return;

  initFilter();

  const s = await getSettings();
  hexDisplay = s.hexDisplay;
  showTimestamp = s.showTimestamp;
  showEscapes = s.showEscapes !== false;
  encoding = s.encoding || 'utf-8';
  echoEnabled = s.echoEnabled !== false;
  echoPrefix = s.echoPrefix !== false;

  const receiveZoom = new ReceiveZoom(receiveArea, receiveContent);

  receiveArea.addEventListener('wheel', (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      receiveZoom.setZoom(receiveZoom.getLevel() - e.deltaY * 0.002);
    }
  }, { passive: false });

  receiveArea.addEventListener('scroll', () => {
    const el = receiveArea;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
    if (!atBottom && autoScroll) {
      autoScroll = false;
    } else if (atBottom && !autoScroll) {
      autoScroll = true;
    }
  });

  // 空白处右键（没落在任何行上）：行的 contextmenu 会冒泡到这里，跳过即可。
  receiveArea.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.receive-line')) return;
    e.preventDefault();
    showReceiveMenu(e, null);
  });

  listen('serial-data', async (event) => {
    await appendData(event.payload, 'R');
  });
  document.addEventListener('send-echo', (e) => {
    appendSentText(e.detail.text, e.detail.isHex === true);
  });

  // Cross-window echo from the multi-string window (Tauri event broadcast).
  listen('send-echo', (e) => {
    appendSentText(e.payload.text, e.payload.isHex === true);
  });

  document.addEventListener('terminal-input-echo', (e) => {
    const marker = echoPrefix ? (showTimestamp ? `[T-${timestamp()}]` : '[T]') : null;
    appendEchoFrame(e.detail.text, marker, false);
  });

  document.addEventListener('encoding-change', (e) => {
    encoding = e.detail.encoding;
  });

  document.addEventListener('settings-applied', (e) => {
    echoEnabled = e.detail.echoEnabled !== false;
    echoPrefix = e.detail.echoPrefix !== false;
    showEscapes = e.detail.showEscapes !== false;
  });

  document.addEventListener('echo-enabled-change', (e) => {
    echoEnabled = e.detail.on;
  });

  foldEnabled = document.getElementById('chk-fold-repeat').checked;
  foldThreshold = s.foldRepeatCount || 5;

  document.getElementById('chk-fold-repeat').addEventListener('change', (e) => {
    foldEnabled = e.target.checked;
    if (!foldEnabled && foldActive) {
      if (foldBadge) expandFold(foldBadge);
    }
  });

  document.addEventListener('fold-repeat-changed', (e) => {
    foldThreshold = e.detail.foldRepeatCount || 5;
  });

  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      if (receiveContent && receiveContent.contains(range.commonAncestorContainer)) {
        const bytes = new TextEncoder().encode(sel.toString()).length;
        document.dispatchEvent(new CustomEvent('selection-bytes-changed', { detail: { bytes } }));
        return;
      }
    }
    document.dispatchEvent(new CustomEvent('selection-bytes-changed', { detail: { bytes: null } }));
  });

  mcpFlushTimer = setInterval(flushMcp, 1000);
}

function clearReceiveLines() {
  if (receiveContent) {
    receiveContent.innerHTML = '';
  }
  openFrame = null;
  frameText = '';
  framePure = '';
  layout.reset();
  foldActive = false;
  foldBadge = null;
  foldText = '';
  foldCount = 0;
  frameRepeat = 0;
  prevFrameRaw = '';
  mcpBuffer = [];
}

export async function clearReceive() {
  await flushMcp();
  clearReceiveLines();
  clearTerminal();
  invoke('mcp_clear_buffer').catch(() => {});
  invoke('reset_io_counters').catch(() => {});
}

async function flushMcp() {
  if (mcpBuffer.length === 0) return;
  const lines = mcpBuffer.splice(0);
  try {
    await invoke('mcp_push_lines', { lines });
  } catch {
    mcpBuffer.unshift(...lines);
    console.warn('MCP flush failed, will retry');
  }
}

export function setHexDisplay(v) {
  hexDisplay = v;
}

export function setShowTimestamp(v) {
  showTimestamp = v;
}

function averageColor(fg, bg) {
  const parse = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  };
  const f = parse(fg);
  const b = parse(bg);
  if (!f || !b) return null;
  return '#' + f.map((v, i) =>
    Math.round((v + b[i]) / 2).toString(16).padStart(2, '0')
  ).join('');
}

export function applyReceiveStyle(settings) {
  if (!receiveArea) return;
  receiveArea.style.fontFamily = settings.receiveFont || 'Consolas';
  receiveArea.style.fontSize = (settings.receiveSize || 14) + 'px';
  receiveArea.style.color = settings.receiveColor || '#00ff00';
  if (settings.bgColor) {
    receiveArea.style.backgroundColor = settings.bgColor;
  }
  const avg = averageColor(settings.receiveColor, settings.bgColor);
  if (avg) receiveArea.style.setProperty('--receive-marker', avg);
}
