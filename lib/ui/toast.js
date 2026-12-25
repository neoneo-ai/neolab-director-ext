/**
 * 轻量 Toast 提示。
 */
export function createToast(el) {
  let timer = null;

  function show(msg) {
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  return { show };
}
