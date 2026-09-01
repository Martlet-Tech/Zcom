/// 通用右键菜单渲染器。
///
/// 一个懒创建的单例 DOM，负责定位、分组/分隔线、禁用态、勾选态、快捷键标注、
/// 视口边界收拢与各种关闭时机（Escape / 外部点击 / 失焦 / 滚动 / 语言切换）。
/// 视图层（receive.js / terminal.js）只需要描述"有哪些条目"，不碰 DOM 细节。
///
///   showContextMenu({
///     x: e.clientX,
///     y: e.clientY,
///     items: [
///       { label: t('common.copy'), shortcut: 'Ctrl+C', action: () => {} },
///       { type: 'separator' },
///       { label: t('statusbar.hexDisplay'), checked: hexDisplay, action: () => {} },
///       { label: t('receive.clear'), danger: true, action: () => {} },
///     ],
///   });
///
/// 条目字段:
///   type      'item' (默认) | 'separator'
///   label     显示文案（调用方自行 i18n）
///   shortcut  右侧快捷键提示，如 'Ctrl+C'
///   disabled  禁用态（不可点击、不触发 action）
///   checked   勾选态（true/false 显示勾选位；undefined 则不占位）
///   danger    危险操作（hover 时转警示色）
///   action    点击回调，回调返回 false 时不关闭菜单

const EDGE_GAP = 6;

let menuEl = null;
let isOpen = false;

function ensureMenuEl() {
  if (menuEl) return menuEl;

  menuEl = document.createElement('div');
  menuEl.className = 'context-menu';
  menuEl.setAttribute('role', 'menu');
  document.body.appendChild(menuEl);

  // 关闭判定用 mousedown：此时 click 尚未派发，避免"点菜单项时先被外部点击关闭"。
  document.addEventListener('mousedown', (e) => {
    if (isOpen && menuEl && !menuEl.contains(e.target)) hideContextMenu();
  }, true);

  // 右键打开另一个菜单：先收起旧的，保证全局只有一个。
  document.addEventListener('contextmenu', () => {
    if (isOpen) hideContextMenu();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (isOpen && e.key === 'Escape') {
      e.stopPropagation();
      hideContextMenu();
    }
  }, true);

  window.addEventListener('blur', () => {
    if (isOpen) hideContextMenu();
  });

  // 任何滚动都让菜单失去参照，直接收起（capture 才能收到内部滚动容器的事件）。
  window.addEventListener('scroll', () => {
    if (isOpen) hideContextMenu();
  }, true);

  // 语言切换后菜单里的文案已过期，收起等下次重新构建。
  document.addEventListener('i18n-changed', () => {
    if (isOpen) hideContextMenu();
  });

  return menuEl;
}

function buildItem(item) {
  const el = document.createElement('div');
  el.className = 'context-item';
  el.setAttribute('role', 'menuitem');
  if (item.disabled) {
    el.classList.add('disabled');
    el.setAttribute('aria-disabled', 'true');
  }
  if (item.danger) el.classList.add('danger');

  // 勾选位：有 checked 定义就占位，保证同一菜单里文案左边缘对齐。
  if (item.checked !== undefined) {
    const check = document.createElement('span');
    check.className = 'ctx-check';
    check.textContent = item.checked ? '✓' : '';
    el.classList.add('checkable');
    if (item.checked) el.classList.add('checked');
    el.appendChild(check);
  }

  const label = document.createElement('span');
  label.className = 'ctx-label';
  label.textContent = item.label || '';
  el.appendChild(label);

  if (item.shortcut) {
    const sc = document.createElement('span');
    sc.className = 'ctx-shortcut';
    sc.textContent = item.shortcut;
    el.appendChild(sc);
  }

  el.addEventListener('click', () => {
    if (item.disabled) return;
    // action 显式返回 false 时保持菜单打开（例如"重命名"这类需要二次交互的项）。
    const keepOpen = item.action ? item.action() === false : false;
    if (!keepOpen) hideContextMenu();
  });

  return el;
}

/// 渲染并弹出菜单。坐标是视口坐标（clientX/clientY）。
export function showContextMenu({ x, y, items }) {
  const el = ensureMenuEl();
  if (!Array.isArray(items) || items.length === 0) return;

  el.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const item of items) {
    if (!item) continue;
    if (item.type === 'separator') {
      const sep = document.createElement('div');
      sep.className = 'context-menu-separator';
      sep.setAttribute('role', 'separator');
      frag.appendChild(sep);
    } else {
      frag.appendChild(buildItem(item));
    }
  }
  el.appendChild(frag);

  // 先显示再量尺寸，才能按真实高度做边界收拢。
  el.classList.add('visible');
  isOpen = true;

  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = x;
  let top = y;
  // 右侧越界：贴住右边缘。
  if (left + rect.width + EDGE_GAP > vw) {
    left = Math.max(EDGE_GAP, vw - rect.width - EDGE_GAP);
  }
  // 下方越界：优先向上翻转，翻不开再贴住底边。
  if (top + rect.height + EDGE_GAP > vh) {
    const flipped = y - rect.height;
    top = flipped >= EDGE_GAP ? flipped : Math.max(EDGE_GAP, vh - rect.height - EDGE_GAP);
  }

  el.style.left = Math.max(EDGE_GAP, left) + 'px';
  el.style.top = Math.max(EDGE_GAP, top) + 'px';
}

export function hideContextMenu() {
  if (menuEl) menuEl.classList.remove('visible');
  isOpen = false;
}

export function isContextMenuOpen() {
  return isOpen;
}
