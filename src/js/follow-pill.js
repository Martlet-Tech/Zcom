import { t } from './i18n.js';

/// 右下角「回到最新」胶囊。两个模式共用一个 DOM，但各自维护"是否跟随"和未读计数。
/// 脱离跟随时显示；点击后调用当前模式注册的恢复动作（调试：setAutoScroll(true)；
/// 终端：term.scrollToBottom()）。不劫持任何键盘按键——Esc / Ctrl+End 在终端里是
/// 要发给远端程序的控制键，抢掉会破坏 vim 等交互。

const state = {
  debug: { following: true, unread: 0 },
  terminal: { following: true, unread: 0 },
};
const resumeActions = { debug: null, terminal: null };

let activeMode = 'debug';
let pillEl = null;
let countEl = null;

function render() {
  if (!pillEl) return;
  const s = state[activeMode];
  pillEl.classList.toggle('hidden', s.following);
  if (s.following) return;
  countEl.textContent = s.unread > 0 ? t('follow.pillWithCount', { n: Math.min(s.unread, 99) }) : t('follow.pill');
}

/// 贴着当前视图底边（调试模式在发送栏上方、终端模式贴窗口底部）。
/// 发送栏/过滤栏高度会变，写死 bottom 会错位，所以按实际几何算。
function updatePosition() {
  if (!pillEl) return;
  const content = document.getElementById('content');
  const view = document.getElementById(activeMode === 'terminal' ? 'terminal-container' : 'receive-area');
  if (!content || !view) return;
  const gap = content.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom;
  pillEl.style.bottom = `${Math.max(8, Math.round(gap) + 12)}px`;
}

export function initFollowPill() {
  pillEl = document.getElementById('follow-pill');
  if (!pillEl) return;
  countEl = pillEl.querySelector('.pill-label');
  pillEl.addEventListener('click', () => {
    const action = resumeActions[activeMode];
    if (action) action();
  });
  document.addEventListener('i18n-changed', render);
  window.addEventListener('resize', updatePosition);
  render();
  updatePosition();
}

/// 模式切换时换状态源并重新贴边（调试模式的发送栏会消失/出现）。
export function setFollowPillMode(mode) {
  activeMode = mode === 'terminal' ? 'terminal' : 'debug';
  render();
  updatePosition();
}

export function registerResumeAction(mode, action) {
  resumeActions[mode] = action;
}

/// 数据到达时调用：仅在当前模式已脱离跟随的情况下累加未读。
export function addUnread(mode, n = 1) {
  const s = state[mode];
  if (!s || s.following) return;
  s.unread += n;
  render();
}

/// 跟随状态变化时由各模式上报；恢复跟随时顺便清零未读。
export function setFollowing(mode, following) {
  const s = state[mode];
  if (!s) return;
  s.following = !!following;
  if (following) s.unread = 0;
  render();
}
