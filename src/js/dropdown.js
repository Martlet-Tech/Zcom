/// 下拉菜单基类。
///
/// 所有顶层菜单（视图 / 帮助）与自定义下拉（COM / 连接类型 / 波特率）都是本类的实例。
/// 互斥与关闭能力内聚在这里，实例之间互不引用：
///   - open() 时自动关闭其它所有实例（单例互斥）；
///   - document 级 click / Escape / blur / contextmenu 只绑定一次，统一收起；
///   - aria-expanded 状态由基类同步；
///   - 点击面板条目后自动关闭（closeOnSelect: false 可关闭该行为）。
///
/// 用法：
///   const menu = new Dropdown({ root: wrap, trigger: btn, panel: dropdown });
///   menu.toggle(); / menu.open(); / menu.close(); / menu.isOpen

const instances = new Set();
let globalBound = false;

function closeAll(except) {
  for (const d of instances) {
    if (d !== except) d.close();
  }
}

function bindGlobalOnce() {
  if (globalBound) return;
  globalBound = true;

  // 关闭判定用冒泡阶段的 click：此时实例的 trigger / panel 处理器已执行完毕。
  // root.contains(target) 保证点击自身（含面板内条目）不会被误关。
  document.addEventListener('click', (e) => {
    for (const d of instances) {
      if (!d.root.contains(e.target)) d.close();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAll();
  });
  window.addEventListener('blur', () => closeAll());
  document.addEventListener('contextmenu', () => closeAll());
}

export class Dropdown {
  constructor({ root, trigger, panel, onOpen, onSelect, closeOnSelect = true, openClass = 'open' }) {
    this.root = root;
    this.trigger = trigger;
    this.panel = panel;
    this.onOpen = onOpen;
    this.onSelect = onSelect;
    this.closeOnSelect = closeOnSelect;
    this.openClass = openClass;

    this._onTriggerClick = (e) => {
      // 自定义下拉的 panel 嵌在 root 内，点面板不应再触发 trigger 的 toggle。
      if (e.target !== trigger && panel.contains(e.target)) return;
      this.toggle();
    };
    this._onPanelClick = (e) => {
      if (this.onSelect) this.onSelect(e);
      if (this.closeOnSelect) this.close();
    };
    trigger.addEventListener('click', this._onTriggerClick);
    panel.addEventListener('click', this._onPanelClick);
    trigger.setAttribute('aria-expanded', 'false');

    instances.add(this);
    bindGlobalOnce();
  }

  get isOpen() {
    return this.root.classList.contains(this.openClass);
  }

  open() {
    if (this.isOpen) return;
    closeAll(this);
    this.root.classList.add(this.openClass);
    this.trigger.setAttribute('aria-expanded', 'true');
    try {
      if (this.onOpen) this.onOpen();
    } catch (e) {
      console.warn('dropdown onOpen:', e);
    }
  }

  close() {
    if (!this.isOpen) return;
    this.root.classList.remove(this.openClass);
    this.trigger.setAttribute('aria-expanded', 'false');
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  dispose() {
    this.close();
    this.trigger.removeEventListener('click', this._onTriggerClick);
    this.panel.removeEventListener('click', this._onPanelClick);
    instances.delete(this);
  }
}

export function closeAllDropdowns() {
  closeAll();
}
