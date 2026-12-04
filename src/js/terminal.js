import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { invoke } from '@tauri-apps/api/core';
import '@xterm/xterm/css/xterm.css';
import { TerminalZoom, getZoomLevel } from './zoom.js';
import { t } from './i18n.js';
import { showContextMenu } from './context-menu.js';
import { copyText, textToUtf8Bytes } from './utils.js';
import { registerResumeAction, addUnread, setFollowing } from './follow-pill.js';

let term = null;
let fitAddon = null;
let termZoom = null;
let baseFontSize = 14;
let echoEnabled = true;

/// xterm 的 viewportY 是当前视口顶行，baseY 是能滚到的最大行号；
/// 两者相等（或视口更大）即表示贴着最后一行。
function terminalAtBottom() {
  if (!term) return true;
  const buf = term.buffer.active;
  return buf.viewportY >= buf.baseY;
}

/// 终端右键菜单。xterm 本身不提供右键菜单，这里补上最基本的复制/粘贴。
/// 粘贴走 term.paste()，等价于把剪贴板内容当作键盘输入发给对端。
function showTerminalContextMenu(e) {
  if (!term) return;
  const hasSel = term.hasSelection();
  const items = [
    {
      label: t('ctx.copySelected'),
      shortcut: 'Ctrl+Shift+C',
      disabled: !hasSel,
      action: () => copyText(term.getSelection()),
    },
    {
      label: t('ctx.paste'),
      shortcut: 'Ctrl+Shift+V',
      action: async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (text) term.paste(text);
        } catch (err) {
          console.error('Terminal paste error:', err);
        }
      },
    },
    { label: t('ctx.selectAll'), action: () => term.selectAll() },
    { type: 'separator' },
    {
      label: t('ctx.copyAll'),
      action: () => {
        term.selectAll();
        const all = term.getSelection();
        term.clearSelection();
        copyText(all);
      },
    },
    { label: t('ctx.clearTerminal'), action: () => clearTerminal() },
    { label: t('ctx.resetTerminal'), danger: true, action: () => term.reset() },
  ];
  showContextMenu({ x: e.clientX, y: e.clientY, items });
}

/// Creates the terminal once. It stays alive forever; visibility is controlled
/// separately via setTerminalVisible (terminal = primary data path, debug view
/// is just a mirror). The terminal is a transparent pipe: keystrokes go out,
/// only remote return data is displayed (no local echo on the terminal
/// screen). Keystrokes are still mirrored to the debug view as [T] frames
/// when the echo switch is on.
export function createTerminal(settings) {
  if (term) return;

  baseFontSize = settings.receiveSize || 14;
  term = new Terminal({
    fontSize: Math.max(4, Math.round(baseFontSize * getZoomLevel())),
    fontFamily: settings.receiveFont || 'Consolas',
    theme: {
      background: settings.bgColor || '#0d0d1a',
      foreground: settings.receiveColor || '#00ff00',
      cursor: settings.receiveColor || '#00ff00',
    },
    scrollback: 10000,
    cursorBlink: true,
  });

  fitAddon = new FitAddon();
  term.loadAddon(fitAddon);

  const container = document.getElementById('terminal-container');
  term.open(container);
  termZoom = new TerminalZoom(container, term, baseFontSize);

  // 全局 keybindings 只在 document 冒泡阶段 preventDefault（不 stopPropagation），
  // 所以这里照常收到事件，正好借它挡掉浏览器原生菜单。
  // element 在 v6 里是可选属性，判空后再绑。
  if (term.element) {
    term.element.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showTerminalContextMenu(e);
    });
  }

  echoEnabled = settings.echoEnabled !== false;

  term.onData((data) => {
    const bytes = textToUtf8Bytes(data);
    invoke('send_raw_bytes', { bytes }).catch(() => {});
    if (echoEnabled) {
      document.dispatchEvent(new CustomEvent('terminal-input-echo', { detail: { text: data } }));
    }
  });

  // SSH PTY 尺寸同步（非 SSH 连接时后端空操作，安全）。
  term.onResize(({ cols, rows }) => {
    invoke('ssh_resize', { cols, rows }).catch(() => {});
  });

  // 用户上滚 / 滚回底部都会触发 onScroll，用它同步胶囊的跟随状态。
  term.onScroll(() => {
    setFollowing('terminal', terminalAtBottom());
  });

  registerResumeAction('terminal', () => term.scrollToBottom());
  setFollowing('terminal', true);

  document.addEventListener('settings-applied', (e) => {
    echoEnabled = e.detail.echoEnabled !== false;
  });
  document.addEventListener('echo-enabled-change', (e) => {
    echoEnabled = e.detail.on;
  });

  requestAnimationFrame(() => termFit());
}

/// Shows/hides the terminal container (mode switch = visibility only).
export function setTerminalVisible(visible) {
  const container = document.getElementById('terminal-container');
  if (!container) return;
  container.classList.toggle('hidden', !visible);
  if (visible) {
    requestAnimationFrame(() => {
      termFit();
      syncTerminalFollowState();
    });
  }
}

/// 与调试视图对称：切回终端时按真实 viewport 位置重新判定跟随状态。
export function syncTerminalFollowState() {
  setFollowing('terminal', terminalAtBottom());
}

export function termWrite(text) {
  if (!term) return;
  const wasFollowing = terminalAtBottom();
  term.write(text);
  // 写完后判断：若用户此前已脱离跟随，累计未读；xterm 自己不会自动滚。
  if (!wasFollowing) addUnread('terminal');
}

export function termFit() {
  if (fitAddon) fitAddon.fit();
}

/// 当前终端尺寸（SSH 连接时作为 PTY 初始尺寸）。
export function getTermSize() {
  return term ? { cols: term.cols, rows: term.rows } : { cols: 80, rows: 24 };
}

export function clearTerminal() {
  if (term) term.clear();
}

export function updateTerminalTheme(settings) {
  if (term) {
    baseFontSize = settings.receiveSize || 14;
    term.options.theme = {
      background: settings.bgColor || '#0d0d1a',
      foreground: settings.receiveColor || '#00ff00',
      cursor: settings.receiveColor || '#00ff00',
    };
    term.options.fontSize = Math.max(4, Math.round(baseFontSize * getZoomLevel()));
    term.options.fontFamily = settings.receiveFont || 'Consolas';
  }
}
