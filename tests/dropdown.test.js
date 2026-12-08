import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { Dropdown, closeAllDropdowns } from '../src/js/dropdown.js';

/// 轻量 DOM 桩：只实现 Dropdown 用到的 API，避免引入 jsdom 依赖。
class El {
  constructor(name) {
    this.name = name;
    this.parent = null;
    this.children = [];
    this.classes = new Set();
    this.attrs = {};
    this.listeners = {};
    this.classList = {
      add: (c) => this.classes.add(c),
      remove: (c) => this.classes.delete(c),
      contains: (c) => this.classes.has(c),
      toggle: (c) => this.classes.has(c) ? this.classes.delete(c) : this.classes.add(c),
    };
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this.listeners[type] || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  contains(node) {
    for (let n = node; n; n = n.parent) if (n === this) return true;
    return false;
  }
  emit(type, e = {}) {
    e.target ||= this;
    for (let n = this; n; n = n.parent) {
      (n.listeners[type] || []).forEach(fn => fn(e));
    }
  }
}

class Bus {
  constructor() { this.listeners = {}; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) {
    const arr = this.listeners[type] || [];
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  emit(type, e = {}) { (this.listeners[type] || []).forEach(fn => fn(e)); }
}

const doc = new Bus();
const win = new Bus();
globalThis.document = doc;
globalThis.window = win;

let instances = [];

function makeDropdown(name, { closeOnSelect = true } = {}) {
  const root = new El(`${name}-root`);
  const trigger = root.appendChild(new El(`${name}-trigger`));
  const panel = root.appendChild(new El(`${name}-panel`));
  const d = new Dropdown({ root, trigger, panel, closeOnSelect });
  instances.push(d);
  return { d, root, trigger, panel };
}

beforeEach(() => {
  closeAllDropdowns();
});

afterEach(() => {
  for (const d of instances) d.dispose();
  instances = [];
});

describe('Dropdown', () => {
  it('打开 A 时自动关闭 B（本次 Bug 的直接回归）', () => {
    const a = makeDropdown('a');
    const b = makeDropdown('b');

    a.d.open();
    expect(a.d.isOpen).toBe(true);
    expect(b.d.isOpen).toBe(false);

    b.d.open();
    expect(b.d.isOpen).toBe(true);
    expect(a.d.isOpen).toBe(false);
    expect(a.trigger.attrs['aria-expanded']).toBe('false');
  });

  it('点击外部区域全部关闭', () => {
    const a = makeDropdown('a');
    const outside = new El('outside');
    a.d.open();
    doc.emit('click', { target: outside });
    expect(a.d.isOpen).toBe(false);
  });

  it('点击自身面板不会误关', () => {
    const a = makeDropdown('a');
    a.d.open();
    doc.emit('click', { target: a.panel });
    expect(a.d.isOpen).toBe(true);
  });

  it('重复点击 trigger 可收起', () => {
    const a = makeDropdown('a');
    a.trigger.emit('click');
    expect(a.d.isOpen).toBe(true);
    a.trigger.emit('click');
    expect(a.d.isOpen).toBe(false);
  });

  it('面板嵌在 trigger 根内时，点面板不触发 toggle', () => {
    const root = new El('select-root');
    const panel = root.appendChild(new El('select-panel'));
    const option = panel.appendChild(new El('option'));
    const d = new Dropdown({ root, trigger: root, panel });
    instances.push(d);
    d.open();
    option.emit('click');
    expect(d.isOpen).toBe(false);
    root.emit('click', { target: root });
    expect(d.isOpen).toBe(true);
  });

  it('Esc / blur / contextmenu 统一收起', () => {
    const a = makeDropdown('a');
    a.d.open();
    doc.emit('keydown', { key: 'Escape' });
    expect(a.d.isOpen).toBe(false);

    a.d.open();
    win.emit('blur');
    expect(a.d.isOpen).toBe(false);

    a.d.open();
    doc.emit('contextmenu');
    expect(a.d.isOpen).toBe(false);
  });

  it('closeOnSelect: false 时点面板保持展开', () => {
    const a = makeDropdown('a', { closeOnSelect: false });
    a.d.open();
    a.panel.emit('click');
    expect(a.d.isOpen).toBe(true);
  });
});
