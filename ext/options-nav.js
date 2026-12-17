(() => {
  const nav = document.querySelector('.nav');
  const indicator = nav.querySelector('.nav-indicator');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let motion;

  function align(animate = false) {
    const bounds = nav.getBoundingClientRect();
    const target = nav.querySelector('.active').getBoundingClientRect();
    // Start a new trip at the visible position, even halfway through a bounce.
    const start = indicator.getBoundingClientRect();
    const dx = target.left - start.left;
    const dy = target.top - start.top;
    const distance = Math.hypot(dx, dy);
    motion?.cancel();
    Object.assign(indicator.style, {
      left: target.left - bounds.left + 'px',
      top: target.top - bounds.top + 'px',
      width: target.width + 'px',
      height: target.height + 'px',
    });
    if (!animate || reduced.matches || distance < 1) return;

    // Limit overshoot on long jumps and on the two-dimensional grid.
    const bounce = Math.min(0.08, 5 / distance);
    const frame = (factor, offset) => ({
      transform: `translate(${dx * factor}px, ${dy * factor}px)`,
      offset,
      easing: 'ease-out',
    });
    motion = indicator.animate([
      frame(-1, 0), frame(bounce, 0.6), frame(-bounce / 4, 0.84), frame(0, 1),
    ], 300);
  }

  // options.js updates the selected button synchronously before bubbling.
  nav.addEventListener('click', event => {
    if (event.target.closest('.nav-btn')) align(true);
  });
  reduced.addEventListener('change', () => align());
  const resize = new ResizeObserver(() => align());
  resize.observe(nav);
  nav.querySelectorAll('.nav-btn').forEach(button => resize.observe(button));
  align();
})();
