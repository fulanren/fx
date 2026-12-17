import { el } from '../utils/dom.js';
const root = () => document.getElementById('toast-root');
export function toast(message, opts = {}) {
  const { type = '', duration = 2500, action = null } = opts;
  const textEl = el('span', { text: message });
  const node = el('div', { class: `toast ${type}` }, [
    textEl,
    action ? el('button', { class: 'toast-action', text: action.label,
      onClick: () => { action.onClick(); remove(); } }) : null,
  ]);
  root().appendChild(node);
  let timer = duration > 0 ? setTimeout(remove, duration) : null;
  function remove() {
    clearTimeout(timer); timer = null;
    if (node.dataset.removing) return;
    node.dataset.removing = '1';
    node.style.opacity = '0'; node.style.transition = 'opacity .2s';
    setTimeout(() => node.remove(), 200);
  }
  function update(next) { textEl.textContent = next; }
  return { remove, update };
}
export function toastSuccess(msg, opts={}) { return toast(msg, { ...opts, type: 'success' }); }
export function toastError(msg, opts={}) { return toast(msg, { ...opts, type: 'error', duration: 3500 }); }