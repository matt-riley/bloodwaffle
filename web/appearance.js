// Parser-blocking, before the stylesheets and the first visible content.
// This is a browser preference, independent of login and workspace data.
(() => {
  const root = document.documentElement;
  const system = matchMedia("(prefers-color-scheme: dark)");
  const key = "bloodwaffle.appearance";
  const valid = (value) =>
    value === "light" || value === "dark" ? value : "system";
  let choice = "system";
  try {
    choice = valid(localStorage.getItem(key));
  } catch {
    // Private browsing may make the storage object itself inaccessible.
  }
  function apply() {
    const dark = choice === "system" ? system.matches : choice === "dark";
    root.dataset.appearance = choice;
    root.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]').content = dark
      ? "#1b161b"
      : "#fcf9f5";
    const field = document.getElementById("appearance");
    if (field) field.value = choice;
  }
  apply();
  system.addEventListener("change", () => {
    if (choice === "system") apply();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== key && event.key !== null) return;
    try {
      if (event.storageArea !== localStorage) return;
      choice = valid(localStorage.getItem(key));
    } catch {
      return;
    }
    apply();
  });
  document.addEventListener("change", (event) => {
    if (event.target.id !== "appearance") return;
    choice = valid(event.target.value);
    apply();
    try {
      if (choice === "system") localStorage.removeItem(key);
      else localStorage.setItem(key, choice);
    } catch {
      // Keep the choice in this page even if it can't be persisted.
    }
  });
})();
