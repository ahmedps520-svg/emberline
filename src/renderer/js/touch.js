// Touch screens (iPhone, iPad, touch PCs): press and hold opens the same menu as a right-click,
// and a double tap works like a double-click.
export function initTouch() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  document.documentElement.classList.add('touch');

  let hold = 0;
  let start = null;
  let held = false;
  let lastTap = null;
  let tappedAt = 0;
  const cancel = () => { clearTimeout(hold); hold = 0; };

  addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    held = false;
    start = { x: e.clientX, y: e.clientY, target: e.target };
    cancel();
    hold = setTimeout(() => {
      held = true;
      start.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: start.x, clientY: start.y, button: 2 }));
    }, 500);
  }, true);
  addEventListener('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel(); }, true);
  addEventListener('pointercancel', cancel, true);
  addEventListener('pointerup', (e) => {
    cancel();
    if (e.pointerType !== 'touch' || held) return;
    const near = lastTap && e.timeStamp - lastTap.t < 330 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24;
    if (near) {
      lastTap = null;
      tappedAt = performance.now();
      e.target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
    } else {
      lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    }
  }, true);
  // The finger lifting after a press-and-hold isn't a tap; and iOS's own double-tap event
  // (when it sends one) shouldn't count twice.
  addEventListener('click', (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);
  addEventListener('dblclick', (e) => { if (e.isTrusted && performance.now() - tappedAt < 500) e.stopPropagation(); }, true);
}
