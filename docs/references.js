"use strict";
(() => {
  const list = document.querySelector(".references");
  const title = document.querySelector(".references-title");
  if (!list || !title || !navigator.clipboard) return;

  const escapeHtml = (text) =>
    text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const tidy = (text) => text.replace(/\s+/g, " ").trim();

  function readReference(item) {
    const html = [...item.childNodes]
      .map((node) => {
        const text = escapeHtml(node.textContent);
        if (node.nodeName === "CITE") return `<i>${text}</i>`;
        if (node.nodeName === "A") return `<a href="${escapeHtml(node.href)}">${text}</a>`;
        return text;
      })
      .join("");
    return { text: tidy(item.textContent), html: `<p>${tidy(html)}</p>` };
  }

  async function copy(references) {
    const text = references.map((r) => r.text).join("\n\n");
    const html = references.map((r) => r.html).join("");
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
    } catch {
      await navigator.clipboard.writeText(text);
    }
  }

  const status = document.createElement("span");
  status.className = "visually-hidden";
  status.setAttribute("role", "status");

  const icon = (paths) =>
    `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICONS = {
    idle: icon('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5V3A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v6A1.5 1.5 0 0 0 4 10.5"/>'),
    done: icon('<path d="m3 8.5 3.5 3.5L13 4.5"/>'),
    failed: icon('<path d="m4 4 8 8M12 4l-8 8"/>'),
  };

  function copyButton(name, references, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = label ? "btn btn-ghost btn-copy" : "btn-copy btn-copy-icon";
    button.setAttribute("aria-label", name);
    const show = (state, text) => {
      button.dataset.state = state;
      button.innerHTML = ICONS[state];
      if (label) button.append(text);
      else button.title = text;
    };
    const showIdle = () => show("idle", label ?? "Copy reference");
    showIdle();
    let reset;
    button.addEventListener("click", async () => {
      let state = "done";
      try {
        await copy(references);
      } catch {
        state = "failed";
      }
      const result = state === "done" ? "Copied" : "Copy failed";
      show(state, result);
      status.textContent = "";
      requestAnimationFrame(() => { status.textContent = result; });
      clearTimeout(reset);
      reset = setTimeout(showIdle, 2000);
    });
    return button;
  }

  const items = [...list.children];
  const references = items.map(readReference);
  items.forEach((item, i) => {
    const work = tidy(item.querySelector("cite").textContent);
    item.append(copyButton(`Copy reference: ${work}`, [references[i]]));
  });
  list.classList.add("has-copy");

  const head = document.createElement("div");
  head.className = "references-head";
  title.before(head);
  head.append(title, copyButton("Copy all references", references, "Copy all"));
  list.after(status);
})();
