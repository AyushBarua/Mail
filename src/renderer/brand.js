import { h } from "./dom.js";

const api = window.mail;
const PREVIEW_DELAY_MS = 300;

const COLOR_GROUPS = [
  ["Page around the mail", [["page", "Top"], ["pageEnd", "Bottom"]]],
  ["Writing area", [["sky", "Background"], ["text", "Writing"], ["link", "Links"], ["caption", "Name and date line"]]],
  ["Headline lines", [["headline.0", "First"], ["headline.1", "Second"], ["headline.2", "Third"]]],
  ["Signature", [["signature", "Background"], ["signatureText", "Writing"], ["signatureLine", "Separators"]]],
  ["Small print", [["ink", "Links row"], ["body", "Browser copy sentence"], ["dim", "Notes"]]],
];

const ROLE_LABELS = { hero: "Writing area background", watermark: "Soft mark behind the opening", signatureTop: "Signature top edge", signatureTexture: "Signature texture", wordmark: "Wordmark or logo" };

export function kitPage(ctx, id) {
  const saved = id === "new" ? null : ctx.kits.find((k) => k.id === id);
  if (id !== "new" && !saved) return h("div", { class: "page" }, h("h1", {}, "Brand kit not found"), h("p", {}, h("a", { href: "#settings" }, "Back to Settings")));

  const k = structuredClone(saved || { name: "", senderName: "", colors: {}, fonts: {}, wordmark: {}, images: {}, assetBaseUrl: "", links: [], smallPrint: [], browserCopy: {} });
  k.links = Array.isArray(k.links) ? k.links : [];
  k.smallPrint = Array.isArray(k.smallPrint) ? k.smallPrint : [];
  k.images = k.images && typeof k.images === "object" ? k.images : {};
  k.colors = { page: "#eef2f7", pageEnd: "#f3f5f9", sky: "#2b4a8b", signature: "#1f376b", text: "#f3f6fb", link: "#d6e4ff", headline: ["#ffffff", "#dfe8f7", "#b8cbea"], caption: "#c9d7ef", ink: "#0d1b33", body: "#26364d", dim: "#5b6b82", signatureText: "#ffffff", signatureLine: "#6f86bd", ...k.colors };
  k.fonts = { sans: "'Segoe UI',Helvetica,Arial,sans-serif", mono: "Consolas,'Courier New',monospace", ...k.fonts };
  k.wordmark = { width: 280, height: 51, ...k.wordmark };
  k.browserCopy = { enabled: false, publicBase: "", keyPrefix: "mail/", accountId: "", bucket: "", accessKeyId: "", title: "If this email does not display properly, you can read it in your browser:", ...k.browserCopy };
  let secret = "";

  const frame = h("iframe", { class: "previewframe", title: "Sample mail", sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox" });
  const note = h("p", { class: "note preview-note" });
  const status = h("div", { class: "status" });

  let timer = null, seq = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, PREVIEW_DELAY_MS); };
  async function refresh() {
    const mine = ++seq;
    try { const url = await api.previewKit(saved?.id || "", k); if (mine === seq) { frame.src = url; note.textContent = ""; } }
    catch (e) { if (mine === seq) note.textContent = e.message; }
  }

  const bind = (get, set, props = {}) => {
    const el = h("input", { ...props, value: get() ?? "" });
    el.addEventListener("input", () => { set(props.type === "checkbox" ? el.checked : el.value); schedule(); });
    if (props.type === "checkbox") el.checked = Boolean(get());
    return el;
  };
  const field = (label, el, hint) => h("label", {}, h("span", {}, label), el, hint ? h("small", { class: "hint-line" }, hint) : null);

  const colorField = ([key, label]) => {
    const [a, i] = key.split(".");
    const get = () => (i === undefined ? k.colors[a] : k.colors[a][Number(i)]);
    const set = (v) => { if (i === undefined) k.colors[a] = v; else k.colors[a][Number(i)] = v; };
    return h("label", { class: "color" }, bind(get, set, { type: "color" }), h("span", {}, label));
  };

  const linksBox = h("div", { class: "links-edit" });
  function drawLinks() {
    linksBox.replaceChildren(...k.links.map((l, i) => h("div", { class: "row3 link-row" },
      bind(() => l.label, (v) => { l.label = v; }, { placeholder: "Shown as, for example LinkedIn" }),
      bind(() => l.url, (v) => { l.url = v; }, { placeholder: "https://... or mailto:..." }),
      h("button", { type: "button", class: "quiet", onclick: () => { k.links.splice(i, 1); drawLinks(); schedule(); } }, "Remove"))),
      k.links.length < 8 ? h("button", { type: "button", class: "quiet", onclick: () => { k.links.push({ label: "", url: "" }); drawLinks(); } }, "Add a link") : null);
  }

  const smallPrint = h("textarea", { rows: 4, placeholder: "One line per note. {year} becomes the current year." });
  smallPrint.value = k.smallPrint.join("\n");
  smallPrint.addEventListener("input", () => { k.smallPrint = smallPrint.value.split("\n").map((s) => s.trim()).filter(Boolean); schedule(); });

  const picturesBox = h("div", { class: "pictures-edit" });
  function drawPictures() {
    if (!saved) { picturesBox.replaceChildren(h("p", { class: "note" }, "Save the kit first, then add pictures. Without pictures the mail uses plain colour bands.")); return; }
    picturesBox.replaceChildren(...Object.entries(ROLE_LABELS).map(([role, label]) => h("div", { class: "picture-row" },
      h("div", {}, h("strong", {}, label), h("div", { class: "meta" }, k.images[role] || "None")),
      h("div", { class: "actions" },
        h("button", { type: "button", onclick: () => pictureAction(() => api.pickKitImage(saved.id, role)) }, k.images[role] ? "Replace" : "Choose"),
        k.images[role] ? h("button", { type: "button", class: "quiet", onclick: () => pictureAction(() => api.removeKitImage(saved.id, role)) }, "Remove") : null))));
  }
  async function pictureAction(fn) {
    try {
      const r = await fn();
      if (!r) return;
      k.images = r.images;
      await ctx.refresh();
      drawPictures();
      refresh();
    } catch (e) { status.replaceChildren(h("div", { class: "bad" }, e.message)); }
  }

  const bc = k.browserCopy;
  const secretInput = h("input", { type: "password", autocomplete: "new-password", placeholder: saved?.hasSecret ? "Saved (leave empty to keep)" : "" });
  secretInput.addEventListener("input", () => { secret = secretInput.value; });

  async function save() {
    status.replaceChildren("Saving...");
    try {
      const r = await api.saveKit(saved?.id || "", { ...k, ...(secret ? { secret } : {}) });
      await ctx.refresh();
      if (!saved) { location.hash = `#kit/${r.id}`; return; }
      secret = ""; secretInput.value = ""; secretInput.placeholder = r.hasSecret ? "Saved (leave empty to keep)" : "";
      status.replaceChildren(h("div", { class: "good" }, "Saved."));
    } catch (e) { status.replaceChildren(h("div", { class: "bad" }, e.message)); }
  }
  async function testUpload() {
    status.replaceChildren("Uploading a small check file...");
    try { await api.testKitUpload(saved.id, { ...k, ...(secret ? { secret } : {}) }); status.replaceChildren(h("div", { class: "good" }, "The upload works.")); }
    catch (e) { status.replaceChildren(h("div", { class: "bad" }, e.message)); }
  }

  drawLinks();
  drawPictures();
  refresh();

  return h("div", { class: "compose" },
    h("section", { class: "compose-form" },
      h("div", { class: "list-head" }, h("h1", {}, saved ? "Edit brand kit" : "New brand kit")),
      saved?.broken ? h("p", { class: "bad" }, `This brand kit could not be read (${saved.broken}). Check the fields below and save to repair it.`) : null,
      h("p", { class: "lead" }, "Every mail sent from an account with this kit is wrapped in it: colours, pictures, signature, links and small print."),
      h("div", { class: "row" },
        field("Kit name", bind(() => k.name, (v) => { k.name = v; })),
        field("Name in the mail", bind(() => k.senderName, (v) => { k.senderName = v; }), "Top line and signature")),
      h("h2", {}, "Colours"),
      ...COLOR_GROUPS.map(([title, keys]) => h("div", { class: "color-group" }, h("div", { class: "field-label" }, title), h("div", { class: "colors" }, ...keys.map(colorField)))),
      h("h2", {}, "Fonts"),
      h("p", { class: "note" }, "Lists of fonts, first choice first. Most mail programs only show fonts installed on the reader's device, so end each list with a common one."),
      field("Writing", bind(() => k.fonts.sans, (v) => { k.fonts.sans = v; })),
      field("Name and date line", bind(() => k.fonts.mono, (v) => { k.fonts.mono = v; })),
      h("h2", {}, "Pictures"),
      picturesBox,
      h("div", { class: "row" },
        field("Wordmark width", bind(() => k.wordmark.width, (v) => { k.wordmark.width = v; }, { inputmode: "numeric" })),
        field("Wordmark height", bind(() => k.wordmark.height, (v) => { k.wordmark.height = v; }, { inputmode: "numeric" }))),
      field("Where the pictures are online (optional)", bind(() => k.assetBaseUrl, (v) => { k.assetBaseUrl = v; }, { placeholder: "https://media.example.com/email/" }),
        "With an address, mails link to the pictures there. Without one, the pictures travel inside each mail."),
      h("h2", {}, "Links"),
      h("p", { class: "note" }, "Shown in the signature and again in the small print."),
      linksBox,
      h("h2", {}, "Small print"),
      smallPrint,
      h("h2", {}, "Browser copies"),
      h("p", { class: "note" }, "A copy of each mail as a web page at a private address, linked in the small print for mail programs that cannot show the mail properly. Uploaded to your own Cloudflare R2 bucket when you press Send."),
      h("label", { class: "check" }, bind(() => bc.enabled, (v) => { bc.enabled = v; }, { type: "checkbox" }), h("span", {}, "Make a browser copy of every mail")),
      field("Public address of the copies", bind(() => bc.publicBase, (v) => { bc.publicBase = v; }, { placeholder: "https://media.example.com/mail/" })),
      field("Sentence before the link", bind(() => bc.title, (v) => { bc.title = v; })),
      h("div", { class: "row" },
        field("Cloudflare account id", bind(() => bc.accountId, (v) => { bc.accountId = v; })),
        field("Bucket", bind(() => bc.bucket, (v) => { bc.bucket = v; }))),
      h("div", { class: "row" },
        field("Folder in the bucket", bind(() => bc.keyPrefix, (v) => { bc.keyPrefix = v; }, { placeholder: "mail/" })),
        field("R2 access key id", bind(() => bc.accessKeyId, (v) => { bc.accessKeyId = v; }))),
      field("R2 secret access key", secretInput, "Kept in this computer's protected storage, never in the kit folder."),
      h("div", { class: "actions" },
        h("button", { class: "primary", onclick: save }, saved ? "Save changes" : "Create kit"),
        saved ? h("button", { onclick: testUpload }, "Test the upload") : null,
        h("button", { onclick: () => (location.hash = "#settings") }, "Back to Settings")),
      status),
    h("section", { class: "compose-preview" },
      h("div", { class: "list-head" }, h("h2", {}, "Sample mail")),
      note,
      h("div", { class: "previewbox computer" }, frame)));
}
