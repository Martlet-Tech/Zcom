import { initIcons } from './icons.js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { initTitlebar } from './titlebar.js';
import { initMenu, initHelpMenu } from './menu.js';
import { initReceive, clearReceive, setHexDisplay, setShowTimestamp, applyReceiveStyle, isTerminalMode, setTerminalMode, syncDebugFollowState } from './receive.js';
import { createTerminal, termFit, setTerminalVisible } from './terminal.js';
import { initBottom } from './bottom.js';
import { initStatusBar } from './statusbar.js';
import { initViewMenu } from './view.js';
import { initSettings } from './settings.js';
import { getSettings, patchSettings } from './utils.js';
import { Keybindings } from './keybindings.js';
import { setLang, applyI18n, getLang, detectLang } from './i18n.js';
import { initFollowPill, setFollowPillMode } from './follow-pill.js';

document.addEventListener('DOMContentLoaded', async () => {
  const settings = await getSettings();
  const mode = settings.mode || 'standard';
  Keybindings.defaults().enable();

  setLang(settings.language || detectLang());
  applyI18n();
  invoke('set_tray_menu_language', { lang: getLang() }).catch(() => {});
  document.addEventListener('i18n-changed', applyI18n);

  initIcons();
  initTitlebar();
  initMenu();
  initHelpMenu();
  await initReceive();
  await initBottom();
  await initStatusBar();
  await initViewMenu();
  await initSettings();
  initFollowPill();

  // Terminal is the primary data path: created once at startup and kept
  // alive forever. Mode switching only toggles which view is visible.
  createTerminal(settings);

  function applyTerminalUI(isTerminal) {
    const ids = ['send-drag-handle', 'send-area', 'file-ops', 'checksum-area', 'filter-bar', 'receive-area'];
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isTerminal ? 'none' : '';
    });

    const statusEl = document.getElementById('status-debug');
    if (statusEl) statusEl.style.display = isTerminal ? 'none' : '';

    // 只禁用「视图」菜单项；帮助菜单复用 .view-item 样式，不应一起禁用
    document.querySelectorAll('#view-dropdown .view-item').forEach(item => {
      item.classList.toggle('disabled', isTerminal);
    });

    document.querySelectorAll('.mode-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.mode === (isTerminal ? 'terminal' : 'standard')));

    setTerminalVisible(isTerminal);
    setFollowPillMode(isTerminal ? 'terminal' : 'debug');
    // display 从 none 恢复后需等 layout 完成，clientHeight/scrollHeight 才有效。
    if (!isTerminal) requestAnimationFrame(syncDebugFollowState);
  }

  // Mode switch handler: visibility only, data keeps flowing to both views.
  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const newMode = btn.dataset.mode;
      const isTerminal = newMode === 'terminal';

      const s = await getSettings();
      setTerminalMode(isTerminal);
      applyTerminalUI(isTerminal);
      await patchSettings({ mode: newMode });
    });
  });

  // Apply initial mode
  if (mode === 'terminal') {
    setTerminalMode(true);
    applyTerminalUI(true);
  }

  document.addEventListener('clear-receive', clearReceive);
  listen('clear-receive', clearReceive);

  document.addEventListener('open-monitor', async () => {
    // After flashing, stay in the standard receive view for monitoring.
    // The terminal stays alive in the background and keeps recording.
    if (isTerminalMode) {
      setTerminalMode(false);
      applyTerminalUI(false);
      await patchSettings({ mode: 'standard' });
    }
  });

  document.addEventListener('hex-display-change', (e) => {
    setHexDisplay(e.detail.on);
  });

  document.addEventListener('timestamp-change', (e) => {
    setShowTimestamp(e.detail.on);
  });

  document.addEventListener('settings-applied', (e) => {
    applyReceiveStyle(e.detail);
    import('./terminal.js').then(m => m.updateTerminalTheme(e.detail));
  });

  // Resize terminal when window resizes
  window.addEventListener('resize', () => {
    if (isTerminalMode) termFit();
  });

  const multiBtn = document.getElementById('btn-multi');
  if (multiBtn) {
    multiBtn.addEventListener('click', () => {
      invoke('open_multi_string_window').catch(console.error);
    });
  }

});
