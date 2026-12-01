(() => {
  if (window.__TAURI_INTERNALS__.metadata.currentWindow.label !== "main") return;

  const report = (message) => fetch(`http://127.0.0.1:BENCH_PORT/${encodeURIComponent(JSON.stringify(message))}`);
  const find = (selector) => document.querySelector(selector);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const wait = async (condition, name) => {
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
      const value = condition();
      if (value) return value;
      await frame();
    }
    throw new Error(`Timed out waiting for ${name}`);
  };

  function untilMutation(container, condition) {
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (!condition()) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve(performance.now());
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error("Timed out waiting for rendered results"));
      }, 5000);
      observer.observe(container, { attributes: true, childList: true, subtree: true });
    });
  }

  function input(control, text) {
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    set.call(control, text);
    control.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function key(control, name, options = {}) {
    control.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options }));
  }

  async function run() {
    const config = await (await fetch("http://127.0.0.1:BENCH_PORT/config")).json();
    await wait(() => find(".workspace-navigation"), "workspace");
    const inbox = find('a[href="#inbox"]');
    if (inbox.getAttribute("aria-current") !== "page") inbox.click();
    await wait(() => find(".task-list .task-title") || (config.count === 0 && find("#task-title")), "Inbox");
    await frame();
    await report({ phase: "ready" });
    if (config.count === 0 || config.coldOnly) return;

    const select = [];
    const edit = [];
    const search = [];
    const queries = ["planning", "Planning 0001", "复核", "复核 0002", "Planning 00", "复核 00"];
    const list = find(".task-list");
    const page = find(".page");
    for (let i = 0; i < 66; i++) {
      const id = `#edit-bench-${i}`;
      if (!find(id)) {
        // Fixture rows are ordered newest first. Scroll near the older sample
        // before timing the same click and edit that a user would perform.
        page.scrollTop = page.scrollHeight - page.clientHeight - Math.max(0, i - 8) * 46;
      }
      const title = await wait(() => find(id), id);
      const selected = untilMutation(list, () => title.closest("li").dataset.selected === "true");
      const selectStart = performance.now();
      title.click();
      const selectionTime = await selected - selectStart;
      const editor = untilMutation(list, () => Boolean(find("#edit-title")));
      const editStart = performance.now();
      key(title, "Enter");
      const editTime = await editor - editStart;
      key(find("#edit-title"), "Escape");
      await wait(() => find(`#edit-bench-${i}`), "editor to close");
      if (i >= 6) {
        select.push(selectionTime);
        edit.push(editTime);
      }
    }

    const quickFind = find('[aria-keyshortcuts$="Shift+F"]');
    quickFind.click();
    const query = await wait(() => find("#find-query"), "Quick Find");
    const results = find("#find-results");
    for (let i = 0; i < 66; i++) {
      const ready = untilMutation(results, () =>
        results.getAttribute("aria-busy") === "false" && Boolean(results.querySelector('[role="option"]')));
      const started = performance.now();
      input(query, queries[i % queries.length]);
      const elapsed = await ready - started;
      if (i >= 6) search.push(elapsed);
    }
    key(query, "Escape");
    await wait(() => !find("dialog[open]"), "Quick Find to close");

    const intervals = [];
    let previous = await frame();
    for (let index = 1; index <= 180; index++) {
      page.scrollTop = (page.scrollHeight - page.clientHeight) * index / 180;
      // Reading visible geometry exercises layout after each scroll.
      document.elementFromPoint(page.offsetLeft + 100, 150)?.getBoundingClientRect();
      const now = await frame();
      intervals.push(now - previous);
      previous = now;
    }
    await report({ phase: "benchmark", select, edit, search, intervals });
  }

  run().catch((error) => report({ phase: "error", error: String(error) }));
})();
