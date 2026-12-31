import Foundation

// A compatibility identifier and the text used to create a widget. This
// is never interpreted. The integration test checks the bytes published by
// this client against sampleWidget in web/widgets.js.
package struct Checklist {
    package static let legacyHTML = #"""
        <!doctype html>
        <html lang="en"><meta charset="utf-8">
        <style>
        body { margin: 5%; font: 16px/1.5 system-ui; color:#211e1c }
        h2 { letter-spacing:-.6px; margin:0 } small { color:#766d66 }
        div,label { display:flex; align-items:center; gap:12px; padding:14px 0; border-bottom:1px solid #e6deda }
        input,button { font:inherit; padding:10px 14px; border:1px solid #ded9d6; border-radius:8px; min-width:0 }
        input { flex:1; accent-color:#ae150f } input[type=checkbox] { flex:none; width:18px; height:18px }
        button { color:#fff; background:#ae150f; cursor:pointer } label:has(:checked) { color:#766d66; text-decoration:line-through }
        </style><h2>Shared checklist</h2><small id="status"></small>
        <div><input placeholder="Add a task" required><button type="button">Add</button></div><section></section>
        <script>
        const area = document.querySelector("section");
        bloodwaffle.state.watch(state => {
          area.replaceChildren();
          for (const [key,item] of Object.entries(state)) {
            const box=document.createElement("input"), row=document.createElement("label");
            box.type="checkbox"; box.checked=!!item?.done;
            box.onchange=()=>bloodwaffle.state.change(draft=>{ draft[key].done=box.checked });
            row.append(box,document.createTextNode(String(item?.name))); area.append(row);
          }
        });
        bloodwaffle.presence.watch(people=>document.querySelector("#status").textContent=people.map(p=>p.name).join(", "));
        const input=document.querySelector("div input"), add=document.querySelector("button");
        input.onkeydown=e=>{ if(e.key==="Enter")add.click() };
        add.onclick=()=>{
          const name=input.value.trim();
          if (!name) return; const key="task-"+Date.now()+"-"+Math.random();
          bloodwaffle.state.change(draft=>{ draft[key]={name,done:false} }); input.value="";
        };
        </script></html>
        """#

    package static let html = #"""
        <!doctype html>
        <html lang="en"><meta charset="utf-8">
        <style>
        :root {
          color-scheme: light;
          --canvas:#fcf9f5; --text:#271a21; --secondary:#66545d; --surface:#fff;
          --line:#e4d9d3; --control:#89747a; --brand:#b9331b; --onBrand:#fff;
          --brandHover:#a32b16; --brandPressed:#90200f; --focus:#255691;
          --running:#3b509e; --danger:#9d203b; --pass:#19603e;
        }
        :root[data-theme="dark"] {
          color-scheme: dark;
          --canvas:#1b161b; --text:#f8f0ec; --secondary:#c9b8bf; --surface:#251f25;
          --line:#453841; --control:#97838d; --brand:#ff8265; --onBrand:#30150f;
          --brandHover:#ff977c; --brandPressed:#e86b51; --focus:#a9ceff;
          --running:#afbaff; --danger:#ff9ba8; --pass:#8bddad;
        }
        body {
          margin: 0 auto; max-width: min(72ch, 720px); padding: 24px;
          font: 1rem/1.56 system-ui; overflow-wrap: anywhere;
          color: var(--text); background: var(--canvas);
        }
        @media (max-width: 480px) { body { padding: 16px } }
        h2 { font-size: 1.5rem; line-height: 1.34; margin: 0 }
        small, p { margin: 4px 0 0; color: var(--secondary); font-size: .875rem }
        small { display: block }
        div, label { display: flex; align-items: center; gap: 8px; min-height: 44px }
        div { margin-block: 16px 12px }
        input, button { font: inherit; margin: 0; min-width: 0 }
        input[type=text], button {
          min-height: 44px; padding: 6px 12px; box-sizing: border-box;
          border: 1px solid var(--control); border-radius: 6px;
        }
        input[type=text] { flex: 1; background: var(--surface); color: var(--text) }
        input::placeholder { color: var(--secondary); opacity: 1 }
        button { color: var(--onBrand); background: var(--brand); cursor: pointer; font-weight: 600 }
        button:hover { background: var(--brandHover) }
        button:active { background: var(--brandPressed) }
        :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px }
        section { border-bottom: 1px solid var(--line) }
        label { border-top: 1px solid var(--line); cursor: pointer }
        label span { padding-block: 8px }
        input[type=checkbox] { flex: none; width: 20px; height: 20px; accent-color: var(--brand) }
        input:checked + span { color: var(--secondary); text-decoration: line-through }
        [aria-disabled=true] { cursor: progress }
        label:has([aria-disabled=true])::after { content: "Saving…"; color: var(--running); font-size: .875rem; margin-inline-start: auto }
        p[data-failed] { color: var(--danger) }
        p[role=status]:not([data-failed]) { color: var(--pass) }
        </style>
        <h2>Shared checklist</h2>
        <small></small>
        <div>
          <input type="text" aria-label="Add a task" placeholder="Add a task" required>
          <button type="button">Add</button>
        </div>
        <p role="status" aria-atomic="true"></p>
        <p id="empty">No tasks yet. Add the first task to share it with everyone who has access.</p>
        <section></section>
        <script>
        const { state, presence } = bloodwaffle;
        const area = document.querySelector("section");
        const input = document.querySelector("input");
        const add = document.querySelector("button");
        const status = document.querySelector("[role=status]");
        const rows = new Map();

        function report(message, failed = false) {
          status.toggleAttribute("data-failed", failed);
          status.textContent = message;
        }
        function makeRow(key) {
          const row = document.createElement("label");
          const box = document.createElement("input");
          const text = document.createElement("span");
          box.type = "checkbox";
          row.append(box, text);
          area.append(row);
          box.onchange = async () => {
            if (box.getAttribute("aria-disabled") === "true") {
              box.checked = !box.checked;
              return;
            }
            const name = text.textContent, done = box.checked;
            report("");
            box.setAttribute("aria-disabled", "true");
            try {
              await state.change(draft => {
                if (draft[key]?.name !== name) throw new Error("Task removed or renamed. Check the latest list.");
                draft[key].done = done;
              });
              report("Task saved.");
            } catch (error) {
              report("Could not save " + name + ". " + error.message, true);
            } finally {
              box.removeAttribute("aria-disabled");
              box.checked = !!state.value[key]?.done;
            }
          };
          return { row, box, text };
        }

        state.watch(data => {
          for (const [key, { row }] of rows) {
            if (!Object.hasOwn(data, key)) {
              row.remove();
              rows.delete(key);
            }
          }
          for (const [key, item] of Object.entries(data)) {
            const entry = rows.get(key) ?? makeRow(key);
            rows.set(key, entry);
            const name = String(item?.name);
            if (entry.text.textContent !== name) entry.text.textContent = name;
            if (entry.box.checked !== !!item?.done) entry.box.checked = !!item?.done;
          }
          document.querySelector("#empty").hidden = rows.size > 0;
          area.hidden = !rows.size;
        });

        presence.watch(people => {
          const names = new Map(people.map(person => [person.person, person.name]));
          const viewers = document.querySelector("small");
          viewers.textContent = names.size ? "Viewing · " + [...names.values()].join(", ") : "";
        });

        input.onkeydown = event => {
          if (event.key === "Enter" && !event.isComposing && !event.repeat &&
              !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) add.click();
        };
        add.onclick = async () => {
          const name = input.value.trim();
          if (!name || add.disabled) return;
          const key = "task-" + Date.now() + "-" + Math.random();
          add.disabled = true;
          report("");
          try {
            await state.change(draft => {
              if (Object.hasOwn(draft, key)) throw new Error("Task already exists.");
              draft[key] = { name, done: false };
            });
            if (input.value.trim() === name) input.value = "";
            report("Task added.");
          } catch (error) {
            report("Could not add " + name + ". " + error.message, true);
          } finally {
            add.disabled = false;
          }
        };
        </script></html>
        """#

    package static func recognizes(_ source: String) -> Bool {
        source.utf8.elementsEqual(html.utf8) || source.utf8.elementsEqual(legacyHTML.utf8)
    }

    package struct Context: Hashable {
        package let id, source, who: UInt64
        package let server: String
        package let navigation: UUID

        package func matches(_ state: Snapshot, instance: String) -> Bool {
            server == instance && who == state.who && id == state.selected &&
            source == state.current?.version && state.current?.active == true && state.isChecklist
        }
    }

    package struct Item: Identifiable, Equatable {
        package let id, name: String
        package var done: Bool
    }

    package enum Change {
        case add(Item)
        case set(Item, Bool)

        // Keep a stable key across a rejected write or a lost response.
        package static func adding(_ text: String) -> Self {
            let time = UInt64(Date().timeIntervalSince1970 * 1000)
            let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return .add(Item(id: "task-\(time)-\(UUID().uuidString)", name: name, done: false))
        }
    }

    package static let limit = 256 * 1024
    package let items: [Item]

    package init(data: String) throws {
        // A custom widget can leave unrelated data behind after a restore.
        // Never silently coerce it or drop fields by re-encoding a subset.
        let unsupported = ClientError.rejected("This checklist contains custom data. Open the web client to inspect it.")
        guard data.utf8.count <= Self.limit,
              let object = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: [String: Any]]
        else { throw unsupported }
        var result = [Item]()
        for (key, value) in object {
            guard key.hasPrefix("task-"), value.count == 2, let name = value["name"] as? String,
                  let done = value["done"] as? NSNumber, CFGetTypeID(done) == CFBooleanGetTypeID() else { throw unsupported }
            result.append(Item(id: key, name: name, done: done.boolValue))
        }
        items = result.sorted { $0.id < $1.id }
    }

    // Only the two operations offered by the browser's built-in checklist
    // are available. An already-applied change is an idempotent success.
    package func applying(_ edit: Change) throws -> String? {
        var next = items
        switch edit {
        case .add(let task):
            guard !task.name.isEmpty, task.name.utf8.count <= Self.limit else {
                throw ClientError.rejected("Enter a task that fits within 256 KiB.")
            }
            if let stored = items.first(where: { $0.id == task.id }) {
                guard stored.name.utf8.elementsEqual(task.name.utf8) else {
                    throw ClientError.rejected("This task changed. Check the list before trying again.")
                }
                return nil
            }
            next.append(task)
        case .set(let original, let done):
            guard let index = items.firstIndex(where: { $0.id == original.id }),
                  items[index].name.utf8.elementsEqual(original.name.utf8) else {
                throw ClientError.rejected("That task was removed or renamed. Check the latest list.")
            }
            guard items[index].done != done else { return nil }
            next[index].done = done
        }
        let object = Dictionary(uniqueKeysWithValues: next.map { item in
            (item.id, ["name": item.name, "done": item.done] as [String: Any])
        })
        let bytes = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        guard bytes.count <= Self.limit else { throw ClientError.rejected("The shared checklist would exceed 256 KiB.") }
        return String(decoding: bytes, as: UTF8.self)
    }
}
