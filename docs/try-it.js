(() => {
  const demo = document.querySelector(".demo");
  const tabs = [...demo.querySelectorAll('[role="tab"]')];
  const viewOf = (tab) => document.getElementById(tab.getAttribute("aria-controls"));

  const load = (view) => {
    if (view.querySelector("iframe")) return;
    const frame = document.createElement("iframe");
    frame.title = view.dataset.title;
    frame.src = `demo.html?view=${view.id.replace("demo-", "")}`;
    view.append(frame);
  };

  const select = (tab) => {
    for (const other of tabs) {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
      viewOf(other).hidden = !selected;
    }
    load(viewOf(tab));
  };

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      const next = {
        ArrowRight: (index + 1) % tabs.length,
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs[next].focus();
      select(tabs[next]);
    });
  });

  demo.hidden = false;
  document.querySelector(".demo-still").hidden = true;

  new IntersectionObserver((entries, observer) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    load(viewOf(tabs.find((tab) => tab.getAttribute("aria-selected") === "true")));
  }, { rootMargin: "400px" }).observe(demo);
})();
