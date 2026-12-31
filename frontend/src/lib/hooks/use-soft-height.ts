import * as React from "react";

/** Less than a line of text: not worth moving for. */
const WORTH_MOVING = 8;

/**
 * A box as high as what is in it grows and shrinks softly instead of at once:
 * when its details arrive, when a line is added. `inner` is the box's scrolling
 * part, a child of the box. While it moves the box carries `data-growing`, so
 * that no scrollbar shows for that moment (globals.css).
 *
 * Not when the window itself changes size, and not with reduced motion.
 */
export function useSoftHeight(inner: React.RefObject<HTMLElement | null>) {
  React.useLayoutEffect(() => {
    const box = inner.current?.parentElement;
    if (!box || typeof ResizeObserver === "undefined" || typeof box.animate !== "function") return;
    let last: number | null = null;
    let moving: Animation | null = null;
    const observer = new ResizeObserver(() => {
      if (moving) return; // these are its own steps; what else changed is seen once it is done
      const from = last;
      const to = box.offsetHeight;
      last = to;
      if (from === null || Math.abs(to - from) < WORTH_MOVING) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      box.setAttribute("data-growing", "");
      moving = box.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
      moving.onfinish = () => {
        moving = null;
        box.removeAttribute("data-growing");
      };
    });
    const forget = () => {
      last = null;
    };
    observer.observe(box);
    window.addEventListener("resize", forget);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", forget);
      moving?.cancel();
    };
  }, [inner]);
}
