import { h } from "./dom.js";
import { setDraft, hasDraft } from "./compose.js";

const api = window.mail;

export function templatePage(ctx, id) {
  const saved = id === "new" ? null : ctx.templates.find((t) => t.id === id);
  const t = { ...(saved || { name: "", format: "letter", title: "", subject: "", body: "" }) };
  const status = h("div", { class: "status" });
  const bind = (key, props = {}) => {
    const { multiline, ...rest } = props;
    const el = h(multiline ? "textarea" : "input", { ...rest, value: t[key] ?? "" });
    el.addEventListener("input", () => { t[key] = el.value; });
    return el;
  };
  const field = (label, el) => h("label", {}, h("span", {}, label), el);
  const titleRow = field("Headline (a / starts a new line)", bind("title"));
  titleRow.hidden = t.format !== "poster";
  const format = h("select", { onchange: (e) => { t.format = e.target.value; titleRow.hidden = t.format !== "poster"; } },
    h("option", { value: "letter", selected: t.format === "letter" }, "Letter (no headline)"),
    h("option", { value: "poster", selected: t.format === "poster" }, "Poster (headline and cards)"));

  async function save() {
    try {
      await api.saveTemplate(t);
      await ctx.refreshTemplates();
      location.hash = "#settings";
    } catch (e) { status.replaceChildren(h("div", { class: "bad" }, e.message)); }
  }
  function tryIt() {
    if (!ctx.accounts.length) return;
    if (hasDraft() && !confirm("You have a mail you have not sent. Replace it with this one?")) return;
    setDraft({ account: ctx.accounts[0].id, format: t.format, title: t.title, subject: t.subject, body: t.body });
    location.hash = "#compose";
  }

  return h("div", { class: "page" },
    h("h1", {}, saved ? "Edit template" : "New template"),
    h("p", { class: "lead" }, "Write [square brackets] around anything that changes from mail to mail. A mail cannot be sent until every bracket is replaced."),
    h("div", { class: "card" },
      h("div", { class: "row" }, field("Template name", bind("name")), field("Format", format)),
      titleRow,
      field("Subject", bind("subject")),
      field("Writing", bind("body", { multiline: true, rows: 14 })),
      h("div", { class: "actions" },
        h("button", { class: "primary", onclick: save }, saved ? "Save changes" : "Save template"),
        ctx.accounts.length ? h("button", { onclick: tryIt }, "Write a mail with it") : null,
        h("button", { onclick: () => (location.hash = "#settings") }, "Cancel")),
      status));
}
