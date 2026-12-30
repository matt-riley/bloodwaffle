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

// The dock stays in the work column. Keep one preference through temporary
// constraints (the visual keyboard, zoom, sidebars and maximise).
export function terminalDock(read, write) {
  const dock = document.getElementById("terminalDock"),
    work = document.getElementById("work"),
    panes = document.getElementById("panes"),
    bar = dock.querySelector(".terminalBar"),
    grip = document.getElementById("terminalGrip"),
    size = dock.querySelector("[data-act=term-size]"),
    hide = dock.querySelector("[data-act=term-hide]"),
    key = "bloodwaffle.terminalHeight";
  const clamp = (v, max) => Math.min(max, Math.max(140, Math.round(v)));
  let preferred = Number(read(key)) || 220,
    maximised = false,
    current,
    limit,
    drag,
    frame;
  function fit() {
    const room =
      work.clientHeight - document.getElementById("bar").offsetHeight;
    limit = Math.max(140, room - 236);
    current = clamp(preferred, limit);
    const narrow =
      work.clientWidth < 760 || room < 376 || bar.offsetHeight + 60 > current;
    const full = !dock.hidden && (maximised || narrow);
    panes.inert = full;
    work.classList.toggle("terminalFull", full);
    if (dock.hidden) return;
    grip.hidden = full;
    size.hidden = narrow;
    size.textContent = maximised ? "Restore" : "Maximise";
    size.setAttribute("aria-label", size.textContent + " terminal");
    hide.textContent = narrow ? "Return" : "Hide";
    hide.setAttribute(
      "aria-label",
      narrow ? "Return to work" : "Hide terminal",
    );
    hide.title = "Return to work (F6 from shell). Hidden shells can expire.";
    dock.style.height = current + "px";
    grip.setAttribute("aria-valuemin", 140);
    grip.setAttribute("aria-valuemax", limit);
    grip.setAttribute("aria-valuenow", current);
    grip.setAttribute("aria-valuetext", current + " pixels");
  }
  function resize(value, persist = true) {
    preferred = clamp(value, limit);
    if (persist) write(key, String(preferred));
    fit();
  }
  grip.onkeydown = (e) => {
    const value = {
      ArrowUp: current + 16,
      ArrowDown: current - 16,
      Home: 140,
      End: limit,
      Enter: 220,
    }[e.key];
    if (typeof value !== "number") return;
    e.preventDefault();
    resize(value);
  };
  grip.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    grip.setPointerCapture(e.pointerId);
    drag = e.clientY + current;
  };
  grip.onpointermove = (e) => {
    if (grip.hasPointerCapture(e.pointerId)) resize(drag - e.clientY, false);
  };
  grip.onpointerup = (e) => {
    if (grip.hasPointerCapture(e.pointerId)) resize(drag - e.clientY);
  };
  grip.ondblclick = () => resize(220);
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fit);
  });
  observer.observe(work);
  observer.observe(bar);
  return {
    show(visible) {
      dock.hidden = !visible;
      if (!visible) maximised = false;
      fit();
    },
    toggle() {
      maximised = !maximised;
      fit();
    },
  };
}

export function terminalColors() {
  const dark = document.documentElement.dataset.theme === "dark";
  const background = dark ? "#1b161b" : "#fcf9f5";
  const foreground = dark ? "#faf3ef" : "#271a21";
  const ansi = dark
    ? [
        "#8e828d",
        "#ff8797",
        "#78d5a3",
        "#efc36c",
        "#8bbdff",
        "#d2a4ed",
        "#71d6db",
        "#e5dce1",
        "#a99fa9",
        "#ffadbc",
        "#a1efbf",
        "#ffe199",
        "#b0d1ff",
        "#ecc2ff",
        "#a3f4f4",
        "#ffffff",
      ]
    : [
        "#211a20",
        "#a4213b",
        "#14603a",
        "#79510b",
        "#23558c",
        "#734089",
        "#026166",
        "#776c74",
        "#534651",
        "#c02844",
        "#00744c",
        "#925e00",
        "#1867b1",
        "#9244a4",
        "#00767a",
        "#62585d",
      ];
  const names = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
  ];
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: dark ? "#543755" : "#f8d9cb",
    selectionForeground: foreground,
    ...Object.fromEntries(
      ansi.map((value, i) => {
        const name = names[i % 8];
        return [
          i < 8 ? name : "bright" + name[0].toUpperCase() + name.slice(1),
          value,
        ];
      }),
    ),
  };
}
