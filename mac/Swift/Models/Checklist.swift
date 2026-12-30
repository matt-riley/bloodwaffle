import Foundation

// A compatibility identifier and the text used to create a widget. This
// is never interpreted. The integration test checks the bytes published by
// this client against sampleWidget in web/widgets.js.
package struct Checklist {
    package static let html = #"""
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
