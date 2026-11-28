// The scroll-down arrows: glide to an element, easing in and out, one step per screen refresh.
// Longer trips take a little longer, capped so a far target doesn't drag. A wheel, touch or key
// from the visitor stops the glide where it is; with reduced motion on, it jumps straight there.
var scrollGlide = null;

function autoScrollTo(id) {
  var el = document.getElementById(id);
  if (!el) return;
  var maxY = document.documentElement.scrollHeight - window.innerHeight;
  var startY = window.scrollY;
  var targetY = Math.max(0, Math.min(maxY, el.getBoundingClientRect().top + startY));
  var distance = targetY - startY;
  stopScrollGlide();
  if (Math.abs(distance) < 1) return;

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.scrollTo(0, targetY);
    return;
  }

  var duration = Math.min(1100, 500 + Math.abs(distance) * 0.3);
  var start = null;
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function step(now) {
    if (start === null) start = now;
    var t = Math.min(1, (now - start) / duration);
    window.scrollTo(0, startY + distance * ease(t));
    scrollGlide = t < 1 ? requestAnimationFrame(step) : null;
    if (!scrollGlide) removeScrollGlideListeners();
  }
  ['wheel', 'touchstart', 'keydown'].forEach(function (type) {
    window.addEventListener(type, stopScrollGlide, { passive: true });
  });
  scrollGlide = requestAnimationFrame(step);
}

function stopScrollGlide() {
  if (scrollGlide) cancelAnimationFrame(scrollGlide);
  scrollGlide = null;
  removeScrollGlideListeners();
}

function removeScrollGlideListeners() {
  ['wheel', 'touchstart', 'keydown'].forEach(function (type) {
    window.removeEventListener(type, stopScrollGlide, { passive: true });
  });
}
