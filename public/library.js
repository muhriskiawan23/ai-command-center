(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const controls = byId("libraryControls"), status = byId("libraryStatus"), list = byId("libraryFiles");
  const search = byId("librarySearch"), upload = byId("libraryUpload"), retry = byId("libraryRetry");
  const more = byId("libraryMore"), uploadButton = byId("libraryUploadButton"), find = byId("libraryFind");
  const t = value => window.BORLocale?.translate(value) || value;
  const language = window.BORLocale?.current || "en";
  const number = new Intl.NumberFormat(language, {maximumFractionDigits: 2});
  let busy = false, offset = 0, query = "", dokuMode = false, retryPage;

  function formatSize(bytes) {
    const [scale, unit] = bytes >= 1e9 ? [1e9, "GB"] : bytes >= 1e6 ? [1e6, "MB"] : bytes >= 1e3 ? [1e3, "KB"] : [1, "B"];
    return number.format(bytes / scale) + " " + unit;
  }

  function setBusy(value) {
    busy = value;
    find.disabled = more.disabled = retry.disabled = uploadButton.disabled = value;
    list.setAttribute("aria-busy", String(value));
  }

  function icon(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg"), use = document.createElementNS(ns, "use");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("aria-hidden", "true");
    use.setAttribute("href", "/workspace-icons.svg?v=2#" + name);
    svg.append(use);
    return svg;
  }

  function action(tag, symbol, label, filename) {
    const el = document.createElement(tag);
    if (tag === "button") el.type = "button";
    el.className = "library-row-action";
    el.title = t(label);
    el.setAttribute("aria-label", el.title + ": " + filename);
    el.dataset.noTranslateAttributes = "";
    el.append(icon(symbol));
    return el;
  }

  class LibraryResponseError extends Error {}

  async function request(url, options = {}) {
    const response = await fetch(url, {credentials: "same-origin", cache: "no-store", ...options});
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const messages = {
        login_required: "Masuk dengan akun Google di halaman chat dulu.",
        quota: "Ruang penyimpanan Library tidak cukup.",
        busy: "File masih diproses. Coba lagi.",
        file_too_large: "Ukuran file maksimal 20 MB.",
        rate_limited: "Terlalu banyak permintaan. Tunggu sebentar.",
        invalid: "File atau nama file tidak valid.",
        blocked: "File APK dan EXE tidak bisa diunggah."
      };
      throw new LibraryResponseError(t(Object.hasOwn(messages, data.error) ? messages[data.error] : "Library belum tersedia atau sesi perlu diperbarui."));
    }
    return response;
  }

  async function previewImage(file, url, row, button) {
    button.disabled = true;
    let objectUrl;
    try {
      const response = await request(url);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== file.sizeBytes) throw Error("size mismatch");
      const ascii = (start, end) => String.fromCharCode(...bytes.slice(start, end));
      let type;
      if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((v, i) => bytes[i] === v)) type = "image/png";
      else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) type = "image/jpeg";
      else if (["GIF87a","GIF89a"].includes(ascii(0,6))) type = "image/gif";
      else if (ascii(0,4) === "RIFF" && ascii(8,12) === "WEBP") type = "image/webp";
      else throw Error("unsupported image");
      if (!row.isConnected || document.querySelector(".library-preview[open]")) return;
      const dialog = document.createElement("dialog"), img = document.createElement("img"), close = document.createElement("button");
      objectUrl = URL.createObjectURL(new Blob([bytes], {type}));
      dialog.className = "library-preview";
      dialog.setAttribute("aria-label", file.displayName);
      dialog.dataset.noTranslateAttributes = "";
      img.src = objectUrl;
      img.alt = file.displayName;
      close.type = "button";
      close.textContent = t("Tutup");
      const cleanup = () => {
        URL.revokeObjectURL(objectUrl);
        dialog.remove();
        window.removeEventListener("pagehide", cleanup);
        if (button.isConnected) button.focus();
      };
      close.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", cleanup, {once: true});
      window.addEventListener("pagehide", cleanup, {once: true});
      dialog.append(img, close);
      document.body.append(dialog);
      dialog.showModal();
    } catch {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      status.textContent = t("Preview gambar tidak tersedia.");
    } finally {
      button.disabled = false;
    }
  }

  function renderRow(file) {
    const row = document.createElement("li"), text = document.createElement("span");
    const name = document.createElement("strong"), size = document.createElement("small");
    const actions = document.createElement("div");
    row.className = "library-file-row";
    text.className = "library-file-text";
    name.textContent = file.displayName;
    size.textContent = formatSize(file.sizeBytes);
    text.append(name, size);
    actions.className = "library-file-actions";
    const image = /\.(png|jpe?g|webp|gif)$/i.test(file.displayName) && file.sizeBytes <= 20000000;
    const url = "/api/account/library/files/" + file.fileId;
    if (image) {
      const preview = action("button", "image", "Pratinjau gambar", file.displayName);
      preview.addEventListener("click", () => previewImage(file, url, row, preview));
      actions.append(preview);
    }
    const download = action("a", "download", "Unduh", file.displayName);
    download.href = url;
    download.download = file.displayName;
    const remove = action("button", "trash", "Hapus", file.displayName);
    remove.classList.add("library-delete");
    remove.addEventListener("click", async () => {
      if (busy || !window.confirm(t("Hapus file ini?") + "\n" + file.displayName)) return;
      setBusy(true);
      remove.disabled = true;
      status.textContent = t("Menghapus file…");
      try {
        await request(url, {method: "DELETE"});
        row.remove();
        setBusy(false);
        await load();
        if (document.activeElement === document.body) search.focus();
      } catch {
        status.textContent = t("Penghapusan belum terkonfirmasi.");
      } finally {
        setBusy(false);
        remove.disabled = false;
      }
    });
    actions.append(download, remove);
    row.append(icon(image ? "image" : "file"), text, actions);
    return row;
  }

  async function load(reset = true) {
    if (busy) return;
    setBusy(true);
    const pageOffset = reset ? 0 : offset;
    const pageQuery = reset ? search.value.trim() : query;
    retry.hidden = true;
    status.textContent = t("Memuat Library…");
    try {
      const params = new URLSearchParams({search: pageQuery, offset: String(pageOffset), limit: "30"});
      const response = await request("/api/account/library?" + params);
      const data = await response.json();
      const nextDokuMode = Object.hasOwn(data, "availableBytes");
      const remaining = Math.max(0, data.quotaBytes - data.usedBytes);
      const available = nextDokuMode ? data.availableBytes : remaining;
      if (![100000000,2000000000,5000000000].includes(data.quotaBytes) ||
          ![data.usedBytes, available].every(n => Number.isSafeInteger(n) && n >= 0) || available !== remaining ||
          !Array.isArray(data.files) || data.files.length > 30 ||
          !data.files.every(f => f && /^[a-f0-9]{32}$/.test(f.fileId) && typeof f.displayName === "string" && Number.isSafeInteger(f.sizeBytes) && f.sizeBytes > 0) ||
          (data.nextOffset !== null && data.nextOffset !== pageOffset + 30)) throw Error("invalid library");
      const rows = data.files.map(renderRow);
      if (reset) list.replaceChildren(...rows);
      else list.append(...rows);
      dokuMode = nextDokuMode;
      query = pageQuery;
      offset = data.nextOffset;
      byId("libraryUsage").textContent = window.BORLocale.format("{used} dari {total} terpakai", {used: formatSize(data.usedBytes), total: formatSize(data.quotaBytes)});
      byId("libraryAvailable").textContent = window.BORLocale.format("{size} tersedia", {size: formatSize(available)});
      const meter = byId("libraryMeter");
      meter.max = data.quotaBytes;
      meter.value = Math.min(data.usedBytes, data.quotaBytes);
      byId("libraryStorage").hidden = controls.hidden = false;
      more.hidden = offset === null;
      status.textContent = data.usedBytes > data.quotaBytes ? t("Penyimpanan melebihi kuota. Hapus file sebelum mengunggah lagi.")
        : list.children.length ? "" : t(query ? "Tidak ada file yang cocok." : "Belum ada file. Unggah file untuk mulai.");
    } catch (error) {
      status.textContent = error instanceof LibraryResponseError
        ? error.message : t("Library tidak dapat dimuat. Coba lagi.");
      retryPage = reset;
      retry.hidden = false;
    } finally {
      setBusy(false);
    }
  }

  byId("librarySearchForm").addEventListener("submit", event => {
    event.preventDefault();
    void load();
  });
  more.addEventListener("click", () => load(false));
  retry.addEventListener("click", () => load(retryPage));
  uploadButton.addEventListener("click", () => upload.click());
  upload.addEventListener("change", async () => {
    const file = upload.files?.[0];
    upload.value = "";
    if (!file || busy) return;
    if (file.size < 1 || file.size > 20000000 || (dokuMode && /[^\x20-\x7e]/.test(file.name))) {
      status.textContent = t(file.size < 1 || file.size > 20000000 ? "File kosong atau melebihi 20 MB." : "Nama file harus menggunakan karakter ASCII.");
      return;
    }
    setBusy(true);
    status.textContent = t("Mengunggah file…");
    try {
      await request("/api/account/library/files", {
        method: "POST",
        headers: {"X-Library-Filename": dokuMode ? file.name : encodeURIComponent(file.name), "Content-Type": "application/octet-stream"},
        body: file
      });
      search.value = "";
      setBusy(false);
      await load();
    } catch (error) {
      status.textContent = error instanceof LibraryResponseError ? error.message + " " + t("Unggahan belum terkonfirmasi. Periksa Library sebelum mencoba lagi.")
        : t("Unggahan belum terkonfirmasi. Periksa Library sebelum mencoba lagi.");
    } finally {
      setBusy(false);
    }
  });
  void load();
  window.addEventListener("pagehide", () => {
    list.replaceChildren();
    byId("libraryStorage").hidden = controls.hidden = more.hidden = true;
  });
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
})();
