import { h } from "./dom.js";

const api = window.mail;

export function welcomePage(ctx) {
  return h("div", { class: "page" },
    h("h1", {}, "Welcome to Mail"),
    h("p", { class: "lead" }, "Add your mail account to begin. The password is kept in this computer's protected storage and only used to connect to your mail server."),
    accountForm(ctx, null),
  );
}

const MB = 1024 * 1024;
const sizeText = (bytes) => (!bytes || bytes <= 0 ? "0 KB"
  : bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB`
  : bytes >= MB ? `${Math.round(bytes / MB)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const budgetText = (mb) => (mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`);

function storageSection() {
  const box = h("div", { class: "card storage" }, h("p", { class: "hint" }, "Reading storage..."));
  const draw = (st) => {
    const used = Math.min(1, st.savedBytes / (st.budgetMB * MB));
    const budget = h("select", { "aria-label": "Mail kept on this computer, at most",
      onchange: (e) => api.setStorageBudget(Number(e.target.value)).then(draw).catch((err) => alert(err.message)) },
      ...st.budgetChoices.map((mb) => { const o = h("option", { value: String(mb) }, budgetText(mb)); o.selected = mb === st.budgetMB; return o; }));
    const fill = h("span");
    fill.style.width = `${(used * 100).toFixed(1)}%`;
    const background = h("input", { type: "checkbox", onchange: (e) => api.setBackgroundDownload(e.target.checked).then(draw).catch((err) => alert(err.message)) });
    background.checked = st.background;
    box.replaceChildren(
      h("div", { class: "storage-levels" },
        h("div", { class: "level" }, h("div", { class: "level-name" }, "Server"), h("div", { class: "level-figure" }, "Everything"), h("div", { class: "level-note" }, "Every mail stays here. Nothing below ever deletes from it.")),
        h("div", { class: "level" }, h("div", { class: "level-name" }, "This computer"), h("div", { class: "level-figure" }, `${sizeText(st.savedBytes)} of ${budgetText(st.budgetMB)}`),
          h("div", { class: "meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(Math.round(used * 100)), "aria-label": "Space used on this computer" }, fill),
          h("div", { class: "level-note" }, `${st.savedMessages} mails saved. Past the limit, the ones unopened longest are removed from this computer first.`)),
        h("div", { class: "level" }, h("div", { class: "level-name" }, "Memory"), h("div", { class: "level-figure" }, `${st.memoryMessages} mails ready`), h("div", { class: "level-note" }, "The mails you are likely to open next, loaded before you click."))),
      h("label", {}, h("span", {}, "Mail kept on this computer, at most"), budget),
      h("label", { class: "check" }, background, h("span", {}, "Download new mail in the background (Inbox, Sent and Archive)")),
      h("p", { class: "note" }, st.syncing ? "Downloading now..." : st.lastError ? `Last background download stopped: ${st.lastError}` : st.lastSync ? `Last background download: ${new Date(st.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "The first background download starts shortly after Mail opens."),
      h("div", { class: "actions" }, h("button", { class: "danger", onclick: () => {
        if (!confirm("Remove all saved mail from this computer? Nothing is deleted from the server; mails download again when you open them.")) return;
        api.clearSavedMail().then(draw).catch((err) => alert(err.message));
      } }, "Clear saved mail")));
  };
  api.storageStatus().then(draw).catch((e) => box.replaceChildren(h("p", { class: "problem" }, e.message)));
  return box;
}

function picturesSection() {
  const box = h("div", { class: "card" });
  const draw = (mode) => {
    const choice = (value, title, note) => {
      const input = h("input", { type: "radio", name: "pictures-mode", value, onchange: () => api.setPicturesMode(value).then(draw).catch((err) => alert(err.message)) });
      input.checked = mode === value;
      return h("label", { class: "check" }, input, h("span", {}, h("strong", {}, title), " ", note));
    };
    box.replaceChildren(
      choice("always", "Always show pictures.", "Every mail shows its pictures, as Gmail does. Senders can tell when you open their mail."),
      choice("ask", "Ask once per sender.", "Pictures stay hidden until you press Show pictures; after that, that sender's pictures always show."),
      h("p", { class: "note" }, "Changes apply to mails opened from now on."));
  };
  api.picturesMode().then(draw).catch((e) => box.replaceChildren(h("p", { class: "problem" }, e.message)));
  return box;
}

function updatesSection(ctx) {
  const defaultText = ctx.version ? `Installed version: Mail ${ctx.version}.` : "Checking version...";
  const status = h("p", { class: "meta", role: "status" }, defaultText);
  const actions = h("div", { class: "actions" });
  let checked = false;
  const checkBtn = h("button", { type: "button", onclick: async () => {
    checked = true;
    checkBtn.disabled = true;
    status.textContent = "Checking for updates...";
    try {
      const r = await api.checkUpdates();
      showStatus(r);
      if (r.status === "available" || r.status === "ready" || r.status === "downloading") ctx.showUpdateBar?.();
    } catch (e) {
      showStatus({ status: "error", error: e.message || "Could not check for updates." });
    } finally {
      checkBtn.disabled = false;
    }
  } }, "Check for updates");

  const showStatus = (r) => {
    let extra = null;
    if (r.status === "ready") {
      status.textContent = `Mail ${r.version} is downloaded and ready to install.`;
      extra = h("button", { type: "button", class: "primary", onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try { if (!(await api.installUpdate())) b.disabled = false; } catch { b.disabled = false; }
      } }, "Restart now");
    } else if (r.status === "downloading") {
      status.textContent = `Downloading Mail ${r.version}...`;
      extra = h("button", { type: "button", onclick: () => ctx.showUpdateBar?.() }, "Show progress");
    } else if (r.status === "available") {
      status.textContent = r.error
        ? `Could not download version ${r.version}: ${r.error}`
        : `Version ${r.version} is available.`;
      extra = h("button", { type: "button", class: "primary", onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        b.textContent = "Starting…";
        try {
          if (await api.downloadUpdate()) {
            ctx.showUpdateBar?.();
            showStatus({ status: "downloading", version: r.version });
          } else {
            b.disabled = false;
            b.textContent = r.error ? "Try again" : "Download";
          }
        } catch (err) {
          showStatus({ status: "available", version: r.version, error: err?.message || "Download failed." });
        }
      } }, r.error ? "Try again" : "Download");
    } else if (r.status === "up-to-date") {
      status.textContent = `You are up to date (Mail ${ctx.version || "latest"}).`;
    } else if (r.status === "disabled") {
      status.textContent = "Automatic updates are off in this session.";
    } else {
      status.textContent = r.error || "Could not check for updates.";
    }
    actions.replaceChildren(checkBtn, ...(extra ? [extra] : []));
  };

  actions.replaceChildren(checkBtn);
  api.updateState?.().then((st) => {
    if (!status.isConnected || checked || !st?.version) return;
    if (st.download && st.downloading) showStatus({ status: "downloading", version: st.version });
    else if (st.download) showStatus({ status: "available", version: st.version, error: st.error || "" });
    else showStatus({ status: "ready", version: st.version });
  }, () => {});
  return h("div", { class: "card" }, status, actions);
}

export function settingsPage(ctx) {
  const list = ctx.accounts.length
    ? ctx.accounts.map((a) => h("div", { class: "card account" },
        h("div", {}, h("div", {}, h("strong", {}, a.name), "  ", a.email), h("div", { class: "meta" }, `Incoming ${a.imap.host}:${a.imap.port}, outgoing ${a.smtp.host}:${a.smtp.port}`)),
        h("div", { class: "actions" },
          h("button", { onclick: () => (location.hash = `#account/${a.id}`) }, "Edit"),
          h("button", { class: "danger", onclick: () => removeAccount(ctx, a) }, "Remove"),
        )))
    : [h("p", { class: "empty" }, "No accounts yet.")];
  const kitName = (id) => ctx.kits.find((k) => k.id === id)?.name;
  for (const [i, a] of ctx.accounts.entries()) list[i]?.querySelector(".meta")?.append(h("div", {}, `Brand kit: ${kitName(a.brandId) || "none (plain mail)"}`));
  const kits = ctx.kits.length
    ? ctx.kits.map((k) => h("div", { class: "card account" },
        h("div", {}, h("strong", {}, k.name), h("div", { class: "meta" }, k.broken ? `Could not be read: ${k.broken}` : `${Object.keys(k.images).length} pictures, ${k.links.length} links${k.browserCopy.enabled ? ", browser copies on" : ""}`)),
        h("div", { class: "actions" },
          h("button", { onclick: () => (location.hash = `#kit/${k.id}`) }, "Edit"),
          h("button", { onclick: () => api.exportKit(k.id).then((d) => d && alert(`Saved a copy in ${d}`)).catch((e) => alert(e.message)) }, "Export"),
          h("button", { class: "danger", onclick: () => removeKit(ctx, k) }, "Remove"))))
    : [h("p", { class: "empty" }, "No brand kits yet. Without one, mails are sent in plain colours with your name.")];
  const templates = ctx.templates.map((t) => h("div", { class: "card account" },
    h("div", {}, h("strong", {}, t.name), h("div", { class: "meta" }, `${t.format === "poster" ? "Poster" : "Letter"}${t.subject ? `, subject: ${t.subject}` : ""}`)),
    h("div", { class: "actions" },
      h("button", { onclick: () => (location.hash = `#template/${t.id}`) }, "Edit"),
      h("button", { class: "danger", onclick: () => removeTemplate(ctx, t) }, "Remove"))));
  const page = h("div", { class: "page" },
    h("h1", {}, "Settings"),
    h("p", { class: "lead" }, "Accounts, brand kits and templates."),
    h("h2", {}, "Accounts"),
    ...list,
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: () => (location.hash = "#account/new") }, "Add account")),
    h("h2", { class: "section-gap" }, "Brand kits"),
    ...kits,
    h("div", { class: "actions" },
      h("button", { class: "primary", onclick: () => (location.hash = "#kit/new") }, "New brand kit"),
      h("button", { onclick: () => api.importKit().then(async (k) => { if (k) { await ctx.refresh(); ctx.rerender(); } }).catch((e) => alert(e.message)) }, "Import a kit folder")),
    h("h2", { class: "section-gap" }, "Storage"),
    storageSection(),
    h("h2", { class: "section-gap" }, "Pictures in mail"),
    picturesSection(),
    h("h2", { class: "section-gap" }, "Templates"),
    ...templates,
    h("div", { class: "actions" }, h("button", { class: "primary", onclick: () => (location.hash = "#template/new") }, "New template")),
    h("h2", { class: "section-gap" }, "Updates"),
    updatesSection(ctx),
  );
  import("./private-settings.js").then((m) => m.addPrivateSettings(page), () => {});
  return page;
}

async function removeKit(ctx, k) {
  if (!confirm(`Remove the brand kit "${k.name}"? Its folder goes to the Recycle Bin, so it can be brought back.`)) return;
  try { await api.removeKit(k.id); await ctx.refresh(); ctx.rerender(); } catch (e) { alert(e.message); }
}

async function removeTemplate(ctx, t) {
  if (!confirm(`Remove the template "${t.name}"?`)) return;
  try { await api.removeTemplate(t.id); await ctx.refreshTemplates(); ctx.rerender(); } catch (e) { alert(e.message); }
}

function googleMark() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 48 48");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  for (const [fill, d] of [
    ["#EA4335", "M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"],
    ["#4285F4", "M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"],
    ["#FBBC05", "M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"],
    ["#34A853", "M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"],
  ]) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("fill", fill);
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

export function accountPage(ctx, id) {
  const acc = id === "new" ? null : ctx.accounts.find((a) => a.id === id);
  if (acc) {
    const lead = acc.auth === "google"
      ? "This account signs in with Google. Leave the password empty to keep Google sign-in, or enter an app password to switch to password sign-in."
      : "Leave the password empty to keep the saved one.";
    return h("div", { class: "page" },
      h("h1", {}, "Edit account"),
      h("p", { class: "lead" }, lead),
      accountForm(ctx, acc));
  }

  const manual = accountForm(ctx, null);
  manual.hidden = true;
  const emailInput = h("input", { type: "email", name: "email", required: true, placeholder: "you@example.com", autocomplete: "email", spellcheck: "false" });
  const passwordInput = h("input", { type: "password", name: "password", required: true, autocomplete: "current-password" });
  const status = h("div", { class: "status", role: "status" });
  const signInButton = h("button", { type: "submit", class: "primary" }, "Sign in");
  const showManual = (r) => {
    manual.hidden = false;
    manual.applyFound(emailInput.value.trim(), r || { found: false });
    manual.elements.password.value = passwordInput.value;
    if (!manual.elements.name.value) manual.elements.name.value = ctx.accounts[0]?.name || "";
  };
  emailInput.addEventListener("input", () => {
    if (!manual.hidden && manual.elements.email.closest("label").hidden) manual.elements.email.value = emailInput.value.trim();
  });
  const showPassword = h("button", { type: "button", class: "reveal", "aria-pressed": "false", "aria-label": "Show password" }, "Show");
  showPassword.addEventListener("click", () => {
    const shown = passwordInput.type === "password";
    passwordInput.type = shown ? "text" : "password";
    showPassword.textContent = shown ? "Hide" : "Show";
    showPassword.setAttribute("aria-pressed", String(shown));
    showPassword.setAttribute("aria-label", shown ? "Hide password" : "Show password");
  });
  const googleButton = h("button", { type: "button", class: "provider google-main" }, googleMark(), "Continue with Google");
  googleButton.addEventListener("click", () => googleSignIn());
  const setAuthBusy = (on) => { signInButton.disabled = on; googleButton.disabled = on; };

  const passwordFields = h("div", { class: "password-fields", hidden: true },
    h("label", {}, h("span", {}, "Email"), emailInput),
    h("label", {}, h("span", {}, "Password"), h("div", { class: "password-row" }, passwordInput, showPassword)),
    signInButton,
    h("button", { type: "button", class: "link-button manual-link", onclick: () => showManual(null) }, "Enter the server settings yourself"));
  const usePassword = h("button", { type: "button", class: "link-button manual-link", "aria-expanded": "false", onclick: () => {
    passwordFields.hidden = !passwordFields.hidden;
    usePassword.setAttribute("aria-expanded", String(!passwordFields.hidden));
    usePassword.textContent = passwordFields.hidden ? "Use an email and password instead" : "Hide the password form";
    if (!passwordFields.hidden) emailInput.focus();
  } }, "Use an email and password instead");
  const signIn = h("form", { class: "sign-in" },
    h("h1", {}, "Sign in"),
    h("p", { class: "sub" }, "Add a mail account in one click with Google. Its settings are found for you."),
    googleButton,
    status,
    h("div", { class: "or", "aria-hidden": "true" }, "or"),
    usePassword,
    passwordFields);
  signIn.addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthBusy(true);
    status.replaceChildren("Signing in...");
    try {
      const r = await api.signIn({ email: emailInput.value, password: passwordInput.value, name: ctx.accounts[0]?.name || "", brandId: ctx.kits.find((k) => !k.broken)?.id || "" });
      if (!signIn.isConnected) return;
      if (r.ok) {
        await ctx.refresh();
        if (signIn.isConnected) location.hash = `#mail/${r.account.id}/INBOX`;
        return;
      }

      if (r.found?.google) { showGoogle(r); return; }
      const help = r.found?.appPassword;
      status.replaceChildren(
        h("div", { class: "bad" }, r.error),
        r.found?.warning ? h("div", { class: "bad" }, r.found.warning) : "",
        help ? h("div", {}, `${help.note} `, h("a", { href: help.url, target: "_blank", rel: "noopener noreferrer" }, "Make an app password")) : "",
        h("button", { type: "button", class: "link-button", onclick: () => showManual(r.found) }, "Enter the server settings yourself"));
    } catch (err) {
      if (signIn.isConnected) status.replaceChildren(h("div", { class: "bad" }, err.message));
    } finally {
      setAuthBusy(false);
    }
  });

  async function googleSignIn() {
    setAuthBusy(true);
    status.replaceChildren(
      "Finish signing in on the Google page that opened in your browser, then come back here. ",
      h("button", { type: "button", class: "link-button", onclick: () => api.cancelGoogleSignIn?.().catch(() => {}) }, "Cancel"),
    );
    try {
      const g = await api.googleSignIn({ email: emailInput.value, name: ctx.accounts[0]?.name || "", brandId: ctx.kits.find((k) => !k.broken)?.id || "" });
      if (!signIn.isConnected) return;
      if (g.ok) {
        await ctx.refresh();
        if (signIn.isConnected) location.hash = `#mail/${g.account.id}/INBOX`;
        return;
      }
      status.replaceChildren(h("div", { class: "bad" }, g.error));
    } catch (err) {
      if (signIn.isConnected) status.replaceChildren(h("div", { class: "bad" }, err.message));
    } finally {
      setAuthBusy(false);
    }
  }

  function showGoogle(r) {
    const help = r.found.appPassword;
    googleButton.classList.add("nudge");
    googleButton.focus();
    status.replaceChildren(
      h("div", {}, "Google does not take your password from mail apps. Use the Google button below; your password stays with Google."),
      help ? h("div", { class: "hint" }, "Or use an app password: ", h("a", { href: help.url, target: "_blank", rel: "noopener noreferrer" }, "make one"), " and type it as the password.") : "");
  }

  queueMicrotask(() => emailInput.focus());

  const brand = h("div", { class: "sign-in-brand", "aria-hidden": "true" },
    h("div", { class: "brand-mark" }, h("img", { src: "logo.png", alt: "", width: "36", height: "36" }), h("span", {}, "Mail")),
    h("h2", {}, "Welcome to Mail"),
    h("p", {}, "All your inboxes in one place, and every mail you write in your own style."));
  return h("div", { class: "page sign-in-page" }, brand, h("div", { class: "sign-in-side" }, signIn, manual));
}

async function removeAccount(ctx, a) {
  if (!confirm(`Remove ${a.email} from Mail? This only removes it from this app; no mail is deleted on the server.`)) return;
  try { await api.removeAccount(a.id); await ctx.refresh(); ctx.rerender(); } catch (e) { alert(e.message); }
}

function serverFields(prefix, title, s) {
  return h("div", {},
    h("h2", {}, title),
    h("div", { class: "row3" },
      h("label", {}, h("span", {}, "Server"), h("input", { name: `${prefix}Host`, value: s.host, autocomplete: "off", spellcheck: "false" })),
      h("label", {}, h("span", {}, "Port"), h("input", { name: `${prefix}Port`, value: String(s.port), inputmode: "numeric" })),
      h("label", {}, h("span", {}, "Security"),
        h("select", { name: `${prefix}Secure` },
          h("option", { value: "1", selected: s.secure }, "SSL/TLS"),
          h("option", { value: "0", selected: !s.secure }, "STARTTLS"))),
    ),
  );
}

function accountForm(ctx, acc) {
  const { presets } = ctx;
  const start = acc ?? { name: "", email: "", user: "", preset: "spacemail", ...presets.spacemail };
  const form = h("form", { class: "card", autocomplete: "off" });
  const status = h("div", { class: "status" });
  const presetNote = h("p", { class: "note" });

  const presetSelect = h("select", { name: "preset" },
    ...Object.entries(presets).map(([k, p]) => h("option", { value: k, selected: k === start.preset }, p.label)));
  const advanced = h("details", { open: start.preset === "custom" || undefined },
    h("summary", {}, "Server settings"),
    serverFields("imap", "Incoming mail (IMAP)", start.imap),
    serverFields("smtp", "Outgoing mail (SMTP)", start.smtp),
    h("label", {}, h("span", {}, "Login name (leave empty to use the email address)"), h("input", { name: "user", value: start.user === start.email ? "" : start.user, autocomplete: "off" })),
  );

  const applyPreset = () => {
    const p = presets[presetSelect.value];
    presetNote.textContent = p?.note || "";
    if (!p || presetSelect.value === "custom") { advanced.open = true; return; }
    for (const side of ["imap", "smtp"]) {
      form.elements[`${side}Host`].value = p[side].host;
      form.elements[`${side}Port`].value = String(p[side].port);
      form.elements[`${side}Secure`].value = p[side].secure ? "1" : "0";
    }
  };
  presetSelect.addEventListener("change", applyPreset);

  const read = () => {
    const f = form.elements;
    return {
      id: acc?.id,
      name: f.name.value, email: f.email.value, user: f.user.value, preset: presetSelect.value,
      password: f.password.value,
      brandId: f.brandId.value,
      imap: { host: f.imapHost.value, port: f.imapPort.value, secure: f.imapSecure.value === "1" },
      smtp: { host: f.smtpHost.value, port: f.smtpPort.value, secure: f.smtpSecure.value === "1" },
    };
  };

  const busy = (on, text) => {
    for (const b of form.querySelectorAll("button")) b.disabled = on;
    if (text !== undefined) status.replaceChildren(text);
  };

  const showTest = (r) => {
    const line = (label, x) => h("div", { class: x.ok ? "good" : "bad" }, `${label}: ${x.ok ? "connected" : x.error}`);
    status.replaceChildren(line("Incoming mail", r.imap), line("Outgoing mail", r.smtp));
    return r.imap.ok && r.smtp.ok;
  };

  const test = async () => {
    busy(true, "Testing the connection...");
    try { showTest(await api.testAccount(read())); }
    catch (e) { status.replaceChildren(h("div", { class: "bad" }, e.message)); }
    finally { busy(false); }
  };

  const save = async (e) => {
    e.preventDefault();
    busy(true, "Testing the connection before saving...");
    try {
      const draft = read();
      const ok = showTest(await api.testAccount(draft));
      if (!ok && !confirm("The connection test did not fully pass. Save the account anyway?")) return;
      const saved = await api.saveAccount(draft);
      await ctx.refresh();
      location.hash = acc ? "#settings" : `#mail/${saved.id}/INBOX`;
    } catch (err) {
      status.replaceChildren(h("div", { class: "bad" }, err.message));
    } finally { busy(false); }
  };
  form.addEventListener("submit", save);

  form.append(
    h("div", { class: "row" },
      h("label", {}, h("span", {}, "Your name, as people will see it"), h("input", { name: "name", value: start.name, required: true })),
      h("label", {}, h("span", {}, "Email address"), h("input", { name: "email", type: "email", value: start.email, required: true, autocomplete: "off" })),
    ),
    h("div", { class: "row" },
      h("label", {}, h("span", {}, "Mail provider"), presetSelect),
      h("label", {}, h("span", {}, "Password"), h("input", { name: "password", type: "password", autocomplete: "new-password", placeholder: acc ? "Saved (leave empty to keep)" : "" })),
    ),
    presetNote,
    h("label", {}, h("span", {}, "Brand kit for mails from this account"),
      h("select", { name: "brandId" },
        h("option", { value: "" }, "None (plain mail)"),
        ...ctx.kits.filter((k) => !k.broken).map((k) => h("option", { value: k.id, selected: k.id === (acc?.brandId ?? ctx.kits[0]?.id) }, k.name)))),
    advanced,
    h("div", { class: "actions" },
      h("button", { type: "button", onclick: test }, "Test connection"),
      acc?.auth === "google" ? h("button", { type: "button", onclick: async () => {
        busy(true, "Finish signing in with Google in your browser...");
        try {
          const g = await api.googleSignIn({ email: acc.email, expectedEmail: acc.email, name: acc.name, brandId: acc.brandId });
          if (g.ok) { await ctx.refresh(); location.hash = "#settings"; return; }
          status.replaceChildren(h("div", { class: "bad" }, g.error));
        } catch (err) { status.replaceChildren(h("div", { class: "bad" }, err.message)); }
        finally { busy(false); }
      } }, "Sign in with Google again") : null,
      h("button", { type: "submit", class: "primary" }, acc ? "Save changes" : "Save account"),
      acc ? h("button", { type: "button", onclick: () => (location.hash = "#settings") }, "Cancel") : null,
    ),
    status,
  );
  presetNote.textContent = presets[start.preset]?.note || "";

  form.applyFound = (email, r) => {
    const f = form.elements;
    f.email.value = email;

    f.email.closest("label").hidden = Boolean(email);
    presetSelect.closest("label").hidden = Boolean(r.found);
    if (!r.found) {
      presetSelect.value = "custom";
      advanced.open = true;
      presetNote.replaceChildren();
      f.name.focus();
      return;
    }
    presetSelect.value = presets[r.preset] ? r.preset : "custom";
    for (const side of ["imap", "smtp"]) {
      f[`${side}Host`].value = r[side].host;
      f[`${side}Port`].value = String(r[side].port);
      f[`${side}Secure`].value = r[side].secure ? "1" : "0";
    }
    f.user.value = r.user && r.user !== email ? r.user : "";
    advanced.open = false;
    presetNote.replaceChildren(...[
      r.warning ? h("span", { class: "bad" }, `${r.warning} `) : null,
      r.appPassword ? h("span", {}, `${r.appPassword.note} `) : null,
      r.appPassword ? h("a", { href: r.appPassword.url, target: "_blank", rel: "noopener noreferrer" }, "Make an app password") : null,
    ].filter(Boolean));
    (f.name.value ? f.password : f.name).focus();
  };
  return form;
}
