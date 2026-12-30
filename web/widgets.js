// Trusted half of the widget protocol. The message channel belongs to exactly
// one frame and one version. A frame may never choose an operation on another
// item, the account used, a destination session, or a host file path.
const size = (text) => new TextEncoder().encode(text).length;
export function downloadName(value) {
  const clean = value
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/^[.\s]+/, "");
  let name = "",
    bytes = 0;
  for (const point of clean) {
    bytes += size(point);
    if (bytes > 120) break;
    name += point;
  }
  return name.replace(/[.\s]+$/, "") || "download.bin";
}

export function saveDownload(blob, name) {
  const a = document.createElement("a");
  a.download = name;
  a.href = URL.createObjectURL(
    new Blob([blob], { type: "application/octet-stream" }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function checkJSON(text, limit) {
  if (typeof text !== "string" || text.length > limit || size(text) > limit)
    throw new Error("Value too large.");
  return JSON.parse(text);
}
export function sandbox(
  container,
  p,
  initial,
  { api, frame, refresh, ask, send },
) {
  const iframe = document.createElement("iframe");
  iframe.title = p.name;
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.referrerPolicy = "no-referrer";
  const { port1: port, port2 } = new MessageChannel();
  let current = initial,
    opened = false,
    busy = false,
    presenceBatch;
  const alive = () => container.isConnected && iframe.isConnected;
  const snapshot = () => ({
    data: JSON.parse(current.data),
    version: current.dataVersion,
    people: current.online.map((q) => ({
      name: q.name,
      person: q.id,
      frame: q.id + "-" + q.frame,
      me: q.id === current.who && q.frame === frame,
      since: q.since,
      visible: true,
      value: JSON.parse(q.value),
    })),
  });
  async function handle(r) {
    if (!alive()) throw new Error("Widget closed.");
    if (r.op === "change") {
      const data = checkJSON(r.text, 262144);
      if (
        !Number.isSafeInteger(r.version) ||
        !data ||
        typeof data !== "object" ||
        Array.isArray(data)
      )
        throw new Error("Invalid state.");
      try {
        const { version } = await api("widget-state", {
          id: p.id,
          root: initial.instance,
          subject: p.version,
          version: r.version,
          text: r.text,
        });
        return { version, data };
      } catch (e) {
        if (e.status !== 409) throw e;
        await refresh(true);
        if (!alive()) throw new Error("Widget changed.");
        return { ...snapshot(), retry: true };
      }
    }
    if (r.op === "presence") {
      checkJSON(r.text, 4096);
      // Coalesce rapid pointer traces to the last value in each 100 ms.
      if (!presenceBatch) {
        const batch = {};
        presenceBatch = batch;
        batch.done = new Promise((resolve) => setTimeout(resolve, 100)).then(
          () => {
            presenceBatch = undefined;
            if (alive())
              return api("presence", {
                id: p.id,
                name: frame,
                text: batch.text,
              });
          },
        );
      }
      presenceBatch.text = r.text;
      return presenceBatch.done;
    }
    if (
      busy ||
      document.hidden ||
      !document.hasFocus() ||
      document.querySelector("dialog[open]")
    )
      throw new Error("Bring the widget to the front first.");
    busy = true;
    try {
      if (r.op === "send") {
        checkJSON(r.text, 64000);
        return await send(p, r.text, alive);
      }
      if (r.op === "download") {
        if (
          !(r.blob instanceof Blob) ||
          typeof r.name !== "string" ||
          r.name.length > 4096 ||
          size(r.name) > 4096
        )
          throw new Error("Expected a Blob and a filename.");
        if (r.blob.size > 4194304)
          throw new Error("Save a file of up to 4 MiB.");
        const name = downloadName(r.name);
        if (
          !(await ask(
            "Save this file?",
            name +
              " · " +
              r.blob.size +
              (r.blob.size === 1 ? " byte" : " bytes"),
            "Save",
          )) ||
          !alive()
        )
          return false;
        saveDownload(r.blob, name);
        return true;
      }
      throw new Error("Unknown widget request.");
    } finally {
      busy = false;
    }
  }
  port.onmessage = async ({ data: r }) => {
    if (!alive() || !r || !Number.isSafeInteger(r.id)) return;
    try {
      port.postMessage({ id: r.id, result: await handle(r) });
    } catch (e) {
      port.postMessage({ id: r.id, error: e.message || "Request failed." });
    }
  };
  const checklist = initial.text === sampleWidget;
  const appearance = () =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const observer = new MutationObserver(() => {
    if (opened && alive()) port.postMessage({ appearance: appearance() });
  });
  if (checklist)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  iframe.addEventListener(
    "load",
    () => {
      if (!alive()) return;
      iframe.contentWindow.postMessage(
        {
          ...snapshot(),
          html: checklist
            ? themedChecklist.replace(
                "<html ",
                `<html data-theme="${appearance()}" `,
              )
            : initial.text,
        },
        "*",
        [port2],
      );
      opened = true;
    },
    { once: true },
  );
  iframe.src = "/frame.html";
  container.append(iframe);
  return {
    id: p.id,
    instance: initial.instance,
    version: p.version,
    update(state) {
      const changed =
        current.dataVersion !== state.dataVersion ||
        current.who !== state.who ||
        JSON.stringify(current.online) !== JSON.stringify(state.online);
      current = state;
      if (opened && changed) port.postMessage({ ...snapshot(), update: true });
    },
    close() {
      observer.disconnect();
      port.close();
      if (!opened) port2.close();
      iframe.remove();
    },
  };
}

export const sampleWidget = [
  "<!doctype html>",
  '<html lang="en"><meta charset="utf-8">',
  "<style>",
  "body { margin: 5%; font: 16px/1.5 system-ui; color:#211e1c }",
  "h2 { letter-spacing:-.6px; margin:0 } small { color:#766d66 }",
  "div,label { display:flex; align-items:center; gap:12px; padding:14px 0; border-bottom:1px solid #e6deda }",
  "input,button { font:inherit; padding:10px 14px; border:1px solid #ded9d6; border-radius:8px; min-width:0 }",
  "input { flex:1; accent-color:#ae150f } input[type=checkbox] { flex:none; width:18px; height:18px }",
  "button { color:#fff; background:#ae150f; cursor:pointer } label:has(:checked) { color:#766d66; text-decoration:line-through }",
  '</style><h2>Shared checklist</h2><small id="status"></small>',
  '<div><input placeholder="Add a task" required><button type="button">Add</button></div><section></section>',
  "<script>",
  'const area = document.querySelector("section");',
  "bloodwaffle.state.watch(state => {",
  "  area.replaceChildren();",
  "  for (const [key,item] of Object.entries(state)) {",
  '    const box=document.createElement("input"), row=document.createElement("label");',
  '    box.type="checkbox"; box.checked=!!item?.done;',
  "    box.onchange=()=>bloodwaffle.state.change(draft=>{ draft[key].done=box.checked });",
  "    row.append(box,document.createTextNode(String(item?.name))); area.append(row);",
  "  }",
  "});",
  'bloodwaffle.presence.watch(people=>document.querySelector("#status").textContent=people.map(p=>p.name).join(", "));',
  'const input=document.querySelector("div input"), add=document.querySelector("button");',
  'input.onkeydown=e=>{ if(e.key==="Enter")add.click() };',
  "add.onclick=()=>{",
  "  const name=input.value.trim();",
  '  if (!name) return; const key="task-"+Date.now()+"-"+Math.random();',
  '  bloodwaffle.state.change(draft=>{ draft[key]={name,done:false} }); input.value="";',
  "};",
  "</script></html>",
].join("\n");

// Keep the exact, persisted sampleWidget identifier compatible with the Mac
// client. Only the built-in template gets this presentation at render time.
// Only a resolved light or dark choice travels on its existing private port.
const themedChecklist = sampleWidget.replace(
  "</style>",
  `
  :root { color-scheme: light; --paper:#fcf9f5; --text:#271a21; --muted:#725e65; --line:#e4d9d3; --control:#89747a; --brand:#b9331b; --onBrand:white }
  :root[data-theme="dark"] { color-scheme: dark; --paper:#1b161b; --text:#f8f0ec; --muted:#b9a7b0; --line:#453841; --control:#97838d; --brand:#ff8265; --onBrand:#30150f }
  body { background:var(--paper); color:var(--text) }
  small,label:has(:checked) { color:var(--muted) }
  div,label { border-color:var(--line) }
  input,button { border-color:var(--control); accent-color:var(--brand) }
  button { color:var(--onBrand); background:var(--brand) }
</style>`,
);
