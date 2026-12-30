// Geometry is a preference. A narrow or zoomed view can temporarily
// constrain a pane without overwriting its preferred size on a wider screen.
export function setupPanes(app, read, write) {
  const rail = app.querySelector("#railGrip"),
    review = app.querySelector("#reviewGrip"),
    panes = app.querySelector("#panes"),
    panel = app.querySelector("#panel"),
    room = app.querySelector("#room"),
    sizes = app.querySelector("#sizes"),
    wide = matchMedia("(min-width: 1200px)");
  const saved = new Map();
  const key = (grip) => "bloodwaffle.width." + grip.id;
  const number = (grip, attr) => Number(grip.getAttribute("aria-value" + attr));
  let sizing;
  function fit(grip, min, max, initial) {
    const preferred = saved.get(grip) || initial;
    const value = Math.max(min, Math.min(preferred, max));
    grip.setAttribute("aria-valuemin", min);
    grip.setAttribute("aria-valuemax", max);
    grip.setAttribute("aria-valuenow", value);
    grip.setAttribute("aria-valuetext", value + " pixels");
    app.style.setProperty(
      grip === rail ? "--rail-width" : "--review-width",
      value + "px",
    );
    if (sizing === grip) {
      sizes.firstElementChild.disabled = value === min;
      sizes.children[1].disabled = value === max;
    }
  }
  function sync() {
    fit(rail, 208, 320, 248);
    const space = panes.clientWidth - 1;
    const split = wide.matches && space >= 448 + 360;
    const overlay = !panel.hidden && !split;
    panes.classList.toggle("overlay", overlay);
    review.hidden = panel.hidden || !split;
    if (split)
      fit(
        review,
        360,
        Math.min(space - 448, Math.floor(space * 0.6)),
        Math.round(space * 0.44),
      );
    if (sizing && !sizing.getClientRects().length) sizes.hidePopover();
    if (
      overlay &&
      (room.contains(document.activeElement) ||
        document.activeElement === review)
    )
      panel.querySelector("[data-act=panel-close]")?.focus();
    room.inert = overlay;
  }
  function resize(grip, value, persist = true) {
    if (value)
      saved.set(
        grip,
        Math.max(
          number(grip, "min"),
          Math.min(Math.round(value), number(grip, "max")),
        ),
      );
    else saved.delete(grip);
    sync();
    if (persist) write(key(grip), String(saved.get(grip) || 0));
  }
  function controls(grip) {
    sizing = grip;
    sizes.setAttribute("aria-label", grip.getAttribute("aria-label"));
    sync();
    sizes.showPopover();
    const box = grip.getBoundingClientRect();
    sizes.style.left =
      Math.max(
        6,
        Math.min(
          innerWidth - sizes.offsetWidth - 6,
          box.x - sizes.offsetWidth / 2,
        ),
      ) + "px";
    sizes.style.top =
      Math.min(innerHeight - sizes.offsetHeight - 6, box.y + 52) + "px";
    sizes.querySelector("button:enabled").focus();
  }
  sizes.onclick = (e) => {
    const button = e.target.closest("button");
    if (!button || !sizing) return;
    const step = Number(button.value);
    resize(sizing, step && number(sizing, "now") + step);
    if (!step) {
      sizes.hidePopover();
      sizing.focus({ preventScroll: true });
    } else if (button.disabled) sizes.querySelector("button:enabled").focus();
  };
  sizes.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      sizes.hidePopover();
      sizing.focus();
    }
  });
  sizes.ontoggle = () => {
    if (!sizes.matches(":popover-open")) sizing = null;
  };
  for (const grip of [rail, review]) {
    const value = Number(read(key(grip)));
    if (Number.isSafeInteger(value) && value > 0) saved.set(grip, value);
    grip.setAttribute("aria-describedby", "gripHelp");
    grip.title = "Drag to resize or click for width controls";
    const direction = grip === rail ? 1 : -1;
    grip.onkeydown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      const step = direction * (e.shiftKey ? 1 : 16);
      const value = {
        ArrowLeft: number(grip, "now") - step,
        ArrowRight: number(grip, "now") + step,
        Home: number(grip, "min"),
        End: number(grip, "max"),
      }[e.key];
      if (typeof value === "number") resize(grip, value);
      else if (e.key === "Enter" || e.key === " ") controls(grip);
      else return;
      e.preventDefault();
    };
    let drag;
    grip.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      grip.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, start: number(grip, "now"), moved: false };
    };
    grip.onpointermove = (e) => {
      if (!drag || !grip.hasPointerCapture(e.pointerId)) return;
      const distance = e.clientX - drag.x;
      if (!drag.moved && Math.abs(distance) < 2) return;
      drag.moved = true;
      resize(grip, Math.max(1, drag.start + direction * distance), false);
    };
    grip.onpointerup = (e) => {
      if (!drag || !grip.hasPointerCapture(e.pointerId)) return;
      if (drag.moved) resize(grip, number(grip, "now"));
    };
    grip.onclick = (e) => {
      if (e.detail === 2) {
        sizes.hidePopover();
        resize(grip, 0);
      } else if (!e.detail || !drag?.moved) controls(grip);
    };
  }
  new ResizeObserver(sync).observe(panes);
  wide.addEventListener("change", sync);
  sync();
  return sync;
}
