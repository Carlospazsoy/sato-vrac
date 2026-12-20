const CATEGORIES = [
  "Fruits secs",
  "Flocons / Muesli / Krounchy",
  "Biscuits / Chocolat / Sucre",
  "Graines / Légumineuses"
];

const SEED_PRODUCTS = [
  ["Fruits secs", "Amandes complètes"],
  ["Fruits secs", "Noisettes grillées"],
  ["Fruits secs", "Noix de cajou"],
  ["Fruits secs", "Raisins secs"],
  ["Fruits secs", "Abricots secs"],
  ["Flocons / Muesli / Krounchy", "Flocons d'avoine"],
  ["Flocons / Muesli / Krounchy", "Muesli fruits rouges"],
  ["Flocons / Muesli / Krounchy", "Krounchy chocolat"],
  ["Flocons / Muesli / Krounchy", "Granola noisette"],
  ["Flocons / Muesli / Krounchy", "Flocons de sarrasin"],
  ["Biscuits / Chocolat / Sucre", "Pépites chocolat noir"],
  ["Biscuits / Chocolat / Sucre", "Bonbons au miel"],
  ["Biscuits / Chocolat / Sucre", "Sucre de canne"],
  ["Biscuits / Chocolat / Sucre", "Biscuits spéculoos"],
  ["Biscuits / Chocolat / Sucre", "Chocolat au lait en pistoles"],
  ["Graines / Légumineuses", "Lentilles corail"],
  ["Graines / Légumineuses", "Pois chiches"],
  ["Graines / Légumineuses", "Graines de chia"],
  ["Graines / Légumineuses", "Graines de courge"],
  ["Graines / Légumineuses", "Haricots rouges"]
].map(([category, name], index) => ({
  id: `product-${index + 1}`,
  category,
  name,
  traces: []
}));

const DB_NAME = "vrac-tracabilite";
const STORE_NAME = "appState";
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_CLOUD_PHOTO_PREVIEWS = 3;
let products = [];
let selectedCategory = "all";
let selectedStatus = "all";
let selectedDateFilter = "all";
let toastTimer;
let spreadsheetUrl = "";

const elements = {
  productCount: document.querySelector("#product-count"),
  outOfStockCount: document.querySelector("#out-of-stock-count"),
  resultsCount: document.querySelector("#results-count"),
  filters: document.querySelector("#category-filters"),
  statusFilters: document.querySelector("#status-filters"),
  dateFilter: document.querySelector("#date-filter"),
  customDateRange: document.querySelector("#custom-date-range"),
  customDateStart: document.querySelector("#custom-date-start"),
  customDateEnd: document.querySelector("#custom-date-end"),
  dateRangeError: document.querySelector("#date-range-error"),
  grid: document.querySelector("#product-grid"),
  emptyState: document.querySelector("#empty-state"),
  search: document.querySelector("#search-input"),
  backdrop: document.querySelector("#modal-backdrop"),
  modal: document.querySelector("#modal"),
  modalContent: document.querySelector("#modal-content"),
  close: document.querySelector("#modal-close"),
  toast: document.querySelector("#toast"),
  storageStatus: document.querySelector("#storage-status"),
  spreadsheetLink: document.querySelector("#spreadsheet-link")
};

function isAppsScript() {
  return typeof google !== "undefined" && Boolean(google.script && google.script.run);
}

function callAppsScript(functionName, ...args) {
  return new Promise((resolve, reject) => {
    const runner = google.script.run
      .withSuccessHandler(resolve)
      .withFailureHandler(error => reject(new Error(error.message || "Erreur Google Apps Script.")));
    runner[functionName](...args);
  });
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Impossible d’ouvrir la base de données."));
  });
}

async function loadProducts() {
  if (isAppsScript()) {
    const cloudData = await callAppsScript("getCloudData");
    spreadsheetUrl = cloudData.spreadsheetUrl;
    return SEED_PRODUCTS.map(product => ({
      ...product,
      traces: cloudData.traces.filter(trace => trace.productId === product.id)
    }));
  }

  const db = await openDatabase();
  let stored;
  try {
    stored = await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get("products");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Impossible de lire les produits."));
    });
  } finally {
    db.close();
  }
  if (!stored) {
    await saveProducts(SEED_PRODUCTS);
    return SEED_PRODUCTS.map(product => ({ ...product, traces: [] }));
  }
  const migrated = normalizeProducts(stored);
  if (migrated.changed) await saveProducts(migrated.products);
  return migrated.products;
}

async function saveProducts(nextProducts) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(nextProducts, "products");
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Impossible d’enregistrer les modifications."));
      transaction.onabort = () => reject(transaction.error || new Error("Impossible d’enregistrer les modifications."));
    });
  } finally {
    db.close();
  }
}

function renderFilters() {
  elements.filters.replaceChildren();
  [["Toutes les catégories", "all"], ...CATEGORIES.map(category => [category, category])].forEach(([label, category]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `filter-chip${selectedCategory === category ? " active" : ""}`;
    button.textContent = label;
    button.setAttribute("aria-pressed", String(selectedCategory === category));
    button.addEventListener("click", () => {
      selectedCategory = category;
      renderFilters();
      renderProducts();
    });
    elements.filters.append(button);
  });
}

function renderStatusFilters() {
  const statuses = [
    ["Tous les produits", "all"],
    ["Sans stock", "outOfStock"]
  ];
  elements.statusFilters.replaceChildren();
  statuses.forEach(([label, status]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `filter-chip${selectedStatus === status ? " active" : ""}`;
    button.textContent = label;
    button.setAttribute("aria-pressed", String(selectedStatus === status));
    button.addEventListener("click", () => {
      selectedStatus = status;
      renderStatusFilters();
      renderProducts();
    });
    elements.statusFilters.append(button);
  });
}

function latestTrace(product) {
  return product.traces.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

function formatDate(value) {
  if (!value) return "—";
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

function parseFrenchDate(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!match) return "";

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (year < 1000 || month < 1 || month > 12) return "";
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > lastDay) return "";

  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function photoWasSavedToday(trace) {
  return photoDateFromName(trace.photoName) === localDateString();
}

function photoDateFromName(photoName) {
  const legacyMatch = /^(\d{4}-\d{2}-\d{2})_/.exec(photoName || "");
  if (legacyMatch) return legacyMatch[1];
  const currentMatch = /_(\d{4}-\d{2}-\d{2})(?:_\d{6})?(?: \(\d+\))?\.(?:jpg|png|webp)$/.exec(photoName || "");
  return currentMatch ? currentMatch[1] : "";
}

function traceHasPhoto(trace) {
  return Boolean(trace.photo || trace.drivePhotoId);
}

function makePhotoFileName(productName, mimeType, date = new Date()) {
  const productPart = productName.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  const extension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[mimeType];
  return `${productPart}_${localDateString(date)}.${extension}`;
}

function makeUniqueLocalPhotoName(category, photoName) {
  const existingNames = new Set();
  products.forEach(product => {
    if (product.category === category) {
      product.traces.forEach(trace => {
        if (trace.photoName) existingNames.add(trace.photoName);
      });
    }
  });

  const extensionIndex = photoName.lastIndexOf(".");
  const baseName = photoName.slice(0, extensionIndex);
  const extension = photoName.slice(extensionIndex);
  let candidate = photoName;
  let suffix = 1;
  while (existingNames.has(candidate)) {
    candidate = `${baseName} (${suffix})${extension}`;
    suffix += 1;
  }
  return candidate;
}

function normalizeProducts(storedProducts) {
  let changed = false;
  const migratedProducts = storedProducts.map(product => ({
    ...product,
    traces: (product.traces || []).map((trace, index) => {
      const createdAt = trace.createdAt || (trace.received ? `${trace.received}T12:00:00` : new Date().toISOString());
      const recordedOn = trace.recordedOn || trace.received || createdAt.slice(0, 10);
      const photoType = trace.photo?.match(/^data:(image\/[^;,]+)/)?.[1] || "image/jpeg";
      const photoName = trace.photoName || (trace.photo
        ? makePhotoFileName(product.name, photoType, new Date(`${recordedOn}T12:00:00`))
        : "");
      const status = trace.status || (trace.finished ? "finished" : "open");
      if (trace.received || trace.opened || !trace.createdAt || !trace.recordedOn
        || typeof trace.outOfStock !== "boolean" || (trace.photo && !trace.photoName)) {
        changed = true;
      }
      return {
        id: trace.id || `trace-${product.id}-${index}`,
        createdAt,
        recordedOn,
        status,
        finished: trace.finished || "",
        outOfStock: typeof trace.outOfStock === "boolean" ? trace.outOfStock : status === "finished",
        photo: trace.photo || "",
        photoName
      };
    })
  }));
  return { products: migratedProducts, changed };
}

function renderProducts() {
  const query = elements.search.value.trim().toLocaleLowerCase("fr");
  const today = localDateString();
  const weekStartDate = new Date();
  weekStartDate.setDate(weekStartDate.getDate() - 6);
  const weekStart = localDateString(weekStartDate);
  const customDateStart = elements.customDateStart.value;
  const customDateEnd = elements.customDateEnd.value;
  const invalidDateRange = selectedDateFilter === "custom"
    && customDateStart
    && customDateEnd
    && customDateStart > customDateEnd;
  elements.dateRangeError.hidden = !invalidDateRange;
  const filtered = products.filter(product => {
    const trace = latestTrace(product);
    const matchesText = product.name.toLocaleLowerCase("fr").includes(query);
    const matchesCategory = selectedCategory === "all" || product.category === selectedCategory;
    const matchesStatus = selectedStatus === "all"
      || (selectedStatus === "outOfStock" && Boolean(trace?.outOfStock));
    const matchesDate = selectedDateFilter === "all" || product.traces.some(entry => {
      if (!entry.recordedOn) return false;
      if (selectedDateFilter === "last-week") return entry.recordedOn >= weekStart && entry.recordedOn <= today;
      return Boolean(customDateStart && customDateEnd && !invalidDateRange
        && entry.recordedOn >= customDateStart && entry.recordedOn <= customDateEnd);
    });
    return matchesText && matchesCategory && matchesStatus && matchesDate;
  });

  elements.grid.replaceChildren();
  filtered.forEach(product => {
    const trace = latestTrace(product);
    const card = document.createElement("button");
    card.type = "button";
    card.className = "product-card";
    card.setAttribute("aria-label", `${product.name}, ${trace ? trace.outOfStock ? "aucun stock" : "en stock" : "aucune traçabilité"}`);

    const top = document.createElement("span");
    top.className = "card-top";
    const category = document.createElement("span");
    category.className = "card-category";
    category.textContent = product.category;
    const arrow = document.createElement("span");
    arrow.className = "card-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↗";
    top.append(category, arrow);

    const name = document.createElement("span");
    name.className = "card-name";
    name.textContent = product.name;
    const meta = document.createElement("span");
    meta.className = "card-meta";
    const dot = document.createElement("span");
    dot.className = `mini-dot${trace && !trace.outOfStock ? " active" : ""}`;
    const status = document.createElement("span");
    status.textContent = trace
      ? `${trace.outOfStock ? "Sans stock" : "En stock"} · boîte terminée le ${formatDate(trace.finished || trace.recordedOn)}`
      : "Aucune traçabilité";
    meta.append(dot, status);
    card.append(top, name, meta);
    card.addEventListener("click", () => showHistory(product.id));
    elements.grid.append(card);
  });

  elements.productCount.textContent = String(products.length);
  elements.outOfStockCount.textContent = String(products.filter(product => latestTrace(product)?.outOfStock).length);
  elements.resultsCount.textContent = `${filtered.length} ${filtered.length === 1 ? "produit" : "produits"}`;
  elements.emptyState.hidden = filtered.length !== 0;
}

function heading(product, subtitle) {
  const wrapper = document.createElement("div");
  wrapper.className = "modal-heading";
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = product.category;
  const title = document.createElement("h2");
  title.id = "modal-title";
  title.textContent = product.name;
  const description = document.createElement("p");
  description.className = "modal-subtitle";
  description.textContent = subtitle;
  wrapper.append(eyebrow, title, description);
  return wrapper;
}

function showHistory(productId) {
  const product = products.find(item => item.id === productId);
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, `${product.traces.length} ${product.traces.length === 1 ? "entrée" : "entrées"} de traçabilité`));

  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const addButton = document.createElement("button");
  addButton.type = "button";
  addButton.className = "primary-button";
  addButton.textContent = "+  Ajouter une traçabilité";
  addButton.addEventListener("click", () => showTraceForm(productId));
  actions.append(addButton);
  elements.modalContent.append(actions);

  const historyTitle = document.createElement("h3");
  historyTitle.className = "history-title";
  historyTitle.textContent = "Historique";
  elements.modalContent.append(historyTitle);

  const history = document.createElement("div");
  history.className = "history-list";
  const traces = product.traces.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let cloudPreviewCount = 0;
  if (!traces.length) {
    const empty = document.createElement("div");
    empty.className = "no-history";
    empty.textContent = "Aucun historique pour le moment. Ajoutez la première fiche de traçabilité de ce produit.";
    history.append(empty);
  }
  traces.forEach(trace => {
    const item = document.createElement("article");
    item.className = "history-item";
    const top = document.createElement("div");
    top.className = "history-item-top";
    const title = document.createElement("strong");
    title.textContent = `Suivi du ${formatDate(trace.recordedOn)}`;
    const badge = document.createElement("span");
    badge.className = `status-pill${trace.status === "finished" ? " finished" : ""}`;
    badge.textContent = trace.status === "finished" ? "Boîte terminée" : "Boîte en cours";
    const stockState = document.createElement("span");
    stockState.className = `status-pill stock-pill${trace.outOfStock ? " out-of-stock" : ""}`;
    stockState.textContent = trace.outOfStock ? "Plus de boîtes en stock" : "Boîtes encore en stock";
    const states = document.createElement("span");
    states.className = "history-state";
    states.append(badge, stockState);
    top.append(title, states);
    const dates = document.createElement("div");
    dates.className = "history-dates";
    [["Suivi", trace.recordedOn], ["Date de fin", trace.finished]].forEach(([label, date]) => {
      const cell = document.createElement("div");
      cell.className = "history-date";
      const caption = document.createElement("span");
      caption.textContent = label;
      const value = document.createElement("strong");
      value.textContent = formatDate(date);
      cell.append(caption, value);
      dates.append(cell);
    });
    item.append(top, dates);
    if (trace.status === "open") {
      const finishButton = document.createElement("button");
      finishButton.type = "button";
      finishButton.className = "secondary-button finish-button";
      finishButton.textContent = "Marquer la boîte comme terminée";
      finishButton.addEventListener("click", () => showFinishForm(product.id, trace.id));
      item.append(finishButton);
    }
    if (traceHasPhoto(trace)) {
      const image = document.createElement("img");
      image.className = "history-photo";
      image.alt = `Étiquette de traçabilité de ${product.name}`;
      if (trace.photo) {
        image.src = trace.photo;
        item.append(image);
      } else if (isAppsScript()) {
        const previewStatus = document.createElement("p");
        previewStatus.className = "photo-preview-status";
        previewStatus.setAttribute("role", "status");
        if (cloudPreviewCount < MAX_CLOUD_PHOTO_PREVIEWS) {
          cloudPreviewCount += 1;
          previewStatus.textContent = "Chargement de l’aperçu…";
          item.append(previewStatus, image);
          callAppsScript("getTracePhotoData", trace.id).then(photoData => {
            image.src = photoData;
            previewStatus.remove();
          }).catch(error => {
            image.hidden = true;
            previewStatus.textContent = `Aperçu indisponible : ${error.message}`;
          });
        } else {
          previewStatus.textContent = "Aperçu non chargé (limite de 3 photos par produit).";
          item.append(previewStatus);
        }
      }
      const photoName = document.createElement("a");
      photoName.className = "download-photo";
      photoName.textContent = trace.photoName;
      if (trace.photo) {
        photoName.href = trace.photo;
        photoName.download = trace.photoName;
      } else {
        photoName.href = trace.drivePhotoUrl;
        photoName.target = "_blank";
        photoName.rel = "noopener noreferrer";
        photoName.textContent = `${trace.photoName} · Ouvrir dans Google Drive`;
      }
      item.append(photoName);
      if (photoWasSavedToday(trace)) {
        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "delete-photo";
        deleteButton.textContent = "Supprimer la photo";
        deleteButton.addEventListener("click", () => deleteTracePhoto(product.id, trace.id));
        item.append(deleteButton);
      }
    }
    history.append(item);
  });
  elements.modalContent.append(history);
  openModal();
}

async function deleteTracePhoto(productId, traceId) {
  const product = products.find(item => item.id === productId);
  const trace = product?.traces.find(item => item.id === traceId);
  if (!traceHasPhoto(trace || {})) {
    showToast("Cette photo n’est plus disponible.");
    return;
  }
  if (!photoWasSavedToday(trace)) {
    showToast("Seules les photos enregistrées aujourd’hui peuvent être supprimées.");
    return;
  }
  if (!window.confirm("Supprimer cette photo ? Cette action est définitive.")) return;

  const updated = products.map(item => item.id === productId ? {
    ...item,
    traces: item.traces.map(entry => entry.id === traceId
      ? { ...entry, photo: "", photoName: "", drivePhotoId: "", drivePhotoUrl: "" }
      : entry)
  } : item);
  try {
    if (isAppsScript()) {
      await callAppsScript("deleteTracePhoto", traceId, localDateString());
    } else {
      await saveProducts(updated);
    }
    products = updated;
    showHistory(productId);
    showToast("Photo supprimée.");
  } catch (error) {
    showToast(`Impossible de supprimer la photo. ${error.message}`);
  }
}

function showFinishForm(productId, traceId) {
  const product = products.find(item => item.id === productId);
  const trace = product.traces.find(item => item.id === traceId);
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, `Terminez la boîte suivie depuis le ${formatDate(trace.recordedOn)}.`));

  const intro = document.createElement("p");
  intro.className = "form-intro";
  intro.textContent = traceHasPhoto(trace)
    ? "Indiquez quand cette boîte a été terminée et si d’autres boîtes restent en stock. Vous pouvez remplacer la photo de l’étiquette."
    : "Indiquez quand cette boîte a été terminée, ajoutez une photo de l’étiquette et précisez s’il reste d’autres boîtes en stock.";
  elements.modalContent.append(intro);

  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const finishedField = makeDateField("Date de fin *", "finished", true);
  const stockToggle = makeOutOfStockToggle(trace.outOfStock);
  const photoUpload = makePhotoUpload(!traceHasPhoto(trace));
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const getSelectedPhoto = bindPhotoSelection(photoUpload, product.name, () => {
    error.hidden = true;
  });
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Retour à l’historique";
  cancel.addEventListener("click", () => showHistory(productId));
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = "Enregistrer la fin de la boîte";
  footer.append(cancel, submit);
  form.append(finishedField, stockToggle.field, photoUpload.field, error, footer);
  elements.modalContent.append(form);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const finished = parseFrenchDate(form.elements.finished.value);
    const file = await getSelectedPhoto();
    if (!finished) {
      showFormError(error, "Indiquez une date valide au format JJ/MM/AAAA.");
      return;
    }
    if (!file && !traceHasPhoto(trace)) {
      showFormError(error, "Ajoutez une photo de l’étiquette pour terminer cette boîte.");
      return;
    }
    if (file && (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > MAX_PHOTO_BYTES)) {
      showFormError(error, "Choisissez une image JPG, PNG ou WEBP de 8 Mo maximum.");
      return;
    }

    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const photo = file ? await readFileAsDataUrl(file) : "";
      const requestedPhotoName = file ? makePhotoFileName(product.name, file.type) : "";
      const photoName = file && !isAppsScript()
        ? makeUniqueLocalPhotoName(product.category, requestedPhotoName)
        : requestedPhotoName;
      let updatedTrace;
      if (isAppsScript()) {
        const savedTrace = await callAppsScript(
          "finishTrace",
          productId,
          traceId,
          finished,
          photo,
          photoName,
          stockToggle.input.checked
        );
        updatedTrace = { ...trace, ...savedTrace, photo: "" };
      } else {
        updatedTrace = {
          ...trace,
          status: "finished",
          finished,
          outOfStock: stockToggle.input.checked,
          photo: file ? photo : trace.photo,
          photoName: file ? photoName : trace.photoName
        };
      }
      const updated = products.map(item => item.id === productId ? {
        ...item,
        traces: item.traces.map(entry => entry.id === traceId
          ? updatedTrace
          : entry)
      } : item);
      if (!isAppsScript()) await saveProducts(updated);
      products = updated;
      renderProducts();
      showHistory(productId);
      showToast("Fin de la boîte enregistrée.");
    } catch (saveError) {
      showFormError(error, `Impossible d’enregistrer la fin du lot. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Enregistrer la fin de la boîte";
    }
  });
  openModal();
}

function showTraceForm(productId) {
  const product = products.find(item => item.id === productId);
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, "Enregistrez une boîte terminée et indiquez s’il reste d’autres boîtes en stock."));

  const intro = document.createElement("p");
  intro.className = "form-intro";
  intro.textContent = isAppsScript()
    ? "Les dates de réception et d’ouverture restent notées sur l’étiquette. Une photo est obligatoire et sera enregistrée dans Google Drive."
    : "Les dates de réception et d’ouverture restent notées sur l’étiquette. Une photo est obligatoire et sera enregistrée sur cet appareil.";
  elements.modalContent.append(intro);

  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const finishedField = makeDateField("Date de fin de cette boîte *", "finished", true);
  const hint = document.createElement("p");
  hint.className = "form-hint";
  hint.textContent = "La date est préremplie avec aujourd’hui et reste modifiable.";
  finishedField.append(hint);
  const stockToggle = makeOutOfStockToggle(false);

  const photoUpload = makePhotoUpload(true);

  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const getSelectedPhoto = bindPhotoSelection(photoUpload, product.name, () => {
    error.hidden = true;
  });
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Retour à l’historique";
  cancel.addEventListener("click", () => showHistory(productId));
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = "Enregistrer le suivi";
  footer.append(cancel, submit);
  form.append(finishedField, stockToggle.field, photoUpload.field, error, footer);
  elements.modalContent.append(form);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const status = "finished";
    const finished = parseFrenchDate(form.elements.finished.value);
    const file = await getSelectedPhoto();
    if (!finished) {
      showFormError(error, "Indiquez une date valide au format JJ/MM/AAAA.");
      return;
    }
    if (!file) {
      showFormError(error, "Ajoutez une photo de l’étiquette pour enregistrer ce suivi.");
      return;
    }
    if (file && (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > MAX_PHOTO_BYTES)) {
      showFormError(error, "Choisissez une image JPG, PNG ou WEBP de 8 Mo maximum.");
      return;
    }

    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const photo = file ? await readFileAsDataUrl(file) : "";
      const savedAt = new Date();
      const requestedPhotoName = file ? makePhotoFileName(product.name, file.type, savedAt) : "";
      const newTrace = {
        id: `trace-${Date.now()}`,
        productId,
        createdAt: savedAt.toISOString(),
        recordedOn: localDateString(savedAt),
        status,
        finished,
        outOfStock: stockToggle.input.checked,
        photoName: file && !isAppsScript()
          ? makeUniqueLocalPhotoName(product.category, requestedPhotoName)
          : requestedPhotoName
      };
      let storedTrace;
      if (isAppsScript()) {
        storedTrace = await callAppsScript("addTrace", {
          ...newTrace,
          productName: product.name,
          category: product.category,
          photoDataUrl: photo
        });
      } else {
        storedTrace = { ...newTrace, photo };
      }
      const updated = products.map(item => item.id === productId ? {
        ...item,
        traces: [...item.traces, storedTrace]
      } : item);
      if (!isAppsScript()) await saveProducts(updated);
      products = updated;
      renderProducts();
      showHistory(productId);
      showToast("Suivi enregistré.");
    } catch (saveError) {
      showFormError(error, `Impossible d’enregistrer le suivi. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Enregistrer le suivi";
    }
  });
  openModal();
}

function makePhotoUpload(required = false) {
  const field = document.createElement("div");
  field.className = "field";
  const label = document.createElement("span");
  label.className = "upload-label";
  label.textContent = required ? "Photo de l’étiquette *" : "Photo de l’étiquette";
  const upload = document.createElement("div");
  upload.className = "upload-box";
  const icon = document.createElement("span");
  icon.className = "upload-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "↥";
  const copy = document.createElement("span");
  copy.className = "upload-copy";
  const title = document.createElement("strong");
  title.textContent = "Ajoutez une photo de l’étiquette";
  const status = document.createElement("span");
  status.textContent = "Prenez une photo ou choisissez une image · 8 Mo max.";
  copy.append(title, status);
  const actions = document.createElement("div");
  actions.className = "upload-actions";
  const cameraInput = makePhotoInput("camera");
  cameraInput.setAttribute("capture", "environment");
  const uploadInput = makePhotoInput("upload");
  const cameraButton = document.createElement("label");
  cameraButton.className = "upload-button";
  cameraButton.htmlFor = cameraInput.id;
  cameraButton.textContent = "Prendre une photo";
  const uploadButton = document.createElement("label");
  uploadButton.className = "upload-button";
  uploadButton.htmlFor = uploadInput.id;
  uploadButton.textContent = "Importer une photo";
  actions.append(cameraButton, uploadButton, cameraInput, uploadInput);
  upload.append(icon, copy, actions);
  field.append(label, upload);
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  return { field, inputs: [cameraInput, uploadInput], cameraInput, status };
}

function makePhotoInput(source) {
  const input = document.createElement("input");
  input.className = "upload-input";
  input.type = "file";
  input.name = "photo";
  input.accept = "image/jpeg,image/png,image/webp";
  input.id = `trace-photo-${source}`;
  return input;
}

function bindPhotoSelection(photoUpload, productName, onChange) {
  let selectedFile = null;
  let photoProcessing = Promise.resolve();
  let selectionVersion = 0;
  photoUpload.inputs.forEach(input => input.addEventListener("change", () => {
    const version = ++selectionVersion;
    selectedFile = input.files[0] || null;
    if (selectedFile) {
      const otherInput = photoUpload.inputs.find(other => other !== input);
      otherInput.value = "";
      if (input === photoUpload.cameraInput) {
        const originalFile = selectedFile;
        photoUpload.status.textContent = "Détection de l’étiquette…";
        photoProcessing = cropLabelFromPhoto(originalFile).then(result => {
          if (version !== selectionVersion) return;
          selectedFile = result.file;
          photoUpload.status.textContent = result.cropped
            ? "Étiquette recadrée automatiquement."
            : "Étiquette non détectée · photo complète conservée.";
        }).catch(() => {
          if (version !== selectionVersion) return;
          selectedFile = originalFile;
          photoUpload.status.textContent = "Recadrage impossible · photo complète conservée.";
        });
      } else {
        photoProcessing = Promise.resolve();
        photoUpload.status.textContent = makePhotoFileName(productName, selectedFile.type);
      }
    } else {
      photoProcessing = Promise.resolve();
      photoUpload.status.textContent = "Prenez une photo ou choisissez une image · 8 Mo max.";
    }
    onChange();
  }));
  return async () => {
    await photoProcessing;
    return selectedFile;
  };
}

function makeDateField(labelText, name, required) {
  const wrapper = document.createElement("div");
  wrapper.className = "field";
  const label = document.createElement("label");
  label.htmlFor = `trace-${name}`;
  label.textContent = labelText;
  const dateControl = document.createElement("div");
  dateControl.className = "date-input-control";
  const input = document.createElement("input");
  input.id = `trace-${name}`;
  input.name = name;
  input.type = "text";
  input.inputMode = "numeric";
  input.placeholder = "JJ/MM/AAAA";
  input.autocomplete = "off";
  input.required = required;
  input.value = formatDate(localDateString());
  const datePicker = document.createElement("input");
  datePicker.type = "date";
  datePicker.className = "date-picker-native";
  datePicker.value = localDateString();
  datePicker.setAttribute("aria-label", "Choisir une date dans le calendrier");
  datePicker.tabIndex = -1;
  input.addEventListener("input", () => {
    datePicker.value = parseFrenchDate(input.value);
  });
  datePicker.addEventListener("change", () => {
    if (datePicker.value) input.value = formatDate(datePicker.value);
  });
  const calendarButton = document.createElement("button");
  calendarButton.type = "button";
  calendarButton.className = "date-calendar-button";
  calendarButton.setAttribute("aria-label", "Ouvrir le calendrier");
  calendarButton.title = "Ouvrir le calendrier";
  const calendarIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  calendarIcon.setAttribute("viewBox", "0 0 24 24");
  calendarIcon.setAttribute("aria-hidden", "true");
  const iconPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  iconPath.setAttribute("d", "M8 3v3m8-3v3M4 9h16M6 5h12a2 2 0 0 1 2 2v12H4V7a2 2 0 0 1 2-2Z");
  calendarIcon.append(iconPath);
  calendarButton.append(calendarIcon);
  calendarButton.addEventListener("click", () => {
    try {
      if (typeof datePicker.showPicker === "function") {
        datePicker.showPicker();
        return;
      }
    } catch (error) {
      // Some browsers reject showPicker() outside a native gesture.
    }
    datePicker.focus();
    if (typeof datePicker.click === "function") {
      datePicker.click();
    }
  });
  dateControl.append(input, calendarButton, datePicker);
  wrapper.append(label, dateControl);
  return wrapper;
}

function makeOutOfStockToggle(checked) {
  const field = document.createElement("label");
  field.className = "checkbox-field";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = "outOfStock";
  input.checked = Boolean(checked);
  const text = document.createElement("span");
  text.textContent = "Il ne reste aucune autre boîte en stock";
  field.append(input, text);
  return { field, input };
}

function showFormError(element, message) {
  element.textContent = message;
  element.hidden = false;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Impossible de lire l’image."));
    reader.onerror = () => reject(reader.error || new Error("Impossible de lire l’image."));
    reader.readAsDataURL(file);
  });
}

async function cropLabelFromPhoto(file) {
  if (typeof createImageBitmap !== "function") {
    throw new Error("La détection de l’étiquette n’est pas prise en charge.");
  }

  const image = await createImageBitmap(file);
  try {
    const analysisScale = Math.min(1, 640 / Math.max(image.width, image.height));
    const analysisWidth = Math.max(1, Math.round(image.width * analysisScale));
    const analysisHeight = Math.max(1, Math.round(image.height * analysisScale));
    const analysisCanvas = document.createElement("canvas");
    analysisCanvas.width = analysisWidth;
    analysisCanvas.height = analysisHeight;
    const analysisContext = analysisCanvas.getContext("2d", { willReadFrequently: true });
    if (!analysisContext) throw new Error("Impossible d’analyser l’image.");
    analysisContext.drawImage(image, 0, 0, analysisWidth, analysisHeight);

    const { data } = analysisContext.getImageData(0, 0, analysisWidth, analysisHeight);
    const pixels = analysisWidth * analysisHeight;
    const cornerColors = [
      averageCornerColor(data, analysisWidth, analysisHeight, 0, 0),
      averageCornerColor(data, analysisWidth, analysisHeight, analysisWidth - 1, 0),
      averageCornerColor(data, analysisWidth, analysisHeight, 0, analysisHeight - 1),
      averageCornerColor(data, analysisWidth, analysisHeight, analysisWidth - 1, analysisHeight - 1)
    ];
    const background = new Uint8Array(pixels);
    const reachable = new Uint8Array(pixels);
    const queue = new Int32Array(pixels);
    const colorThreshold = 58 * 58;
    let head = 0;
    let tail = 0;

    for (let index = 0; index < pixels; index += 1) {
      const offset = index * 4;
      const red = data[offset];
      const green = data[offset + 1];
      const blue = data[offset + 2];
      background[index] = cornerColors.some(color => {
        const dr = red - color[0];
        const dg = green - color[1];
        const db = blue - color[2];
        return dr * dr + dg * dg + db * db <= colorThreshold;
      }) ? 1 : 0;
    }

    const enqueue = index => {
      if (background[index] && !reachable[index]) {
        reachable[index] = 1;
        queue[tail++] = index;
      }
    };
    for (let x = 0; x < analysisWidth; x += 1) {
      enqueue(x);
      enqueue((analysisHeight - 1) * analysisWidth + x);
    }
    for (let y = 0; y < analysisHeight; y += 1) {
      enqueue(y * analysisWidth);
      enqueue(y * analysisWidth + analysisWidth - 1);
    }

    while (head < tail) {
      const index = queue[head++];
      const x = index % analysisWidth;
      const y = Math.floor(index / analysisWidth);
      if (x > 0) enqueue(index - 1);
      if (x + 1 < analysisWidth) enqueue(index + 1);
      if (y > 0) enqueue(index - analysisWidth);
      if (y + 1 < analysisHeight) enqueue(index + analysisWidth);
    }

    let left = analysisWidth;
    let top = analysisHeight;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < analysisHeight; y += 1) {
      for (let x = 0; x < analysisWidth; x += 1) {
        if (!reachable[y * analysisWidth + x]) {
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x);
          bottom = Math.max(bottom, y);
        }
      }
    }

    const cropWidth = right - left + 1;
    const cropHeight = bottom - top + 1;
    if (cropWidth < analysisWidth * 0.2 || cropHeight < analysisHeight * 0.2
      || cropWidth * cropHeight > pixels * 0.88) {
      return { file, cropped: false };
    }

    const paddingX = Math.round(cropWidth * 0.025);
    const paddingY = Math.round(cropHeight * 0.025);
    const sourceLeft = Math.max(0, Math.floor((left - paddingX) / analysisScale));
    const sourceTop = Math.max(0, Math.floor((top - paddingY) / analysisScale));
    const sourceRight = Math.min(image.width, Math.ceil((right + 1 + paddingX) / analysisScale));
    const sourceBottom = Math.min(image.height, Math.ceil((bottom + 1 + paddingY) / analysisScale));
    const outputCanvas = document.createElement("canvas");
    outputCanvas.width = sourceRight - sourceLeft;
    outputCanvas.height = sourceBottom - sourceTop;
    const outputContext = outputCanvas.getContext("2d");
    if (!outputContext) throw new Error("Impossible de créer l’image recadrée.");
    outputContext.drawImage(
      image,
      sourceLeft, sourceTop, outputCanvas.width, outputCanvas.height,
      0, 0, outputCanvas.width, outputCanvas.height
    );
    const croppedBlob = await new Promise(resolve => outputCanvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!croppedBlob) throw new Error("Impossible de créer l’image recadrée.");
    return {
      file: new File([croppedBlob], file.name.replace(/\.[^.]+$/, ".jpg"), {
        type: "image/jpeg",
        lastModified: file.lastModified
      }),
      cropped: true
    };
  } finally {
    image.close();
  }
}

function averageCornerColor(data, width, height, cornerX, cornerY) {
  const patchSize = Math.min(12, width, height);
  const startX = cornerX === 0 ? 0 : width - patchSize;
  const startY = cornerY === 0 ? 0 : height - patchSize;
  const totals = [0, 0, 0];
  let count = 0;
  for (let y = startY; y < startY + patchSize; y += 1) {
    for (let x = startX; x < startX + patchSize; x += 1) {
      const offset = (y * width + x) * 4;
      totals[0] += data[offset];
      totals[1] += data[offset + 1];
      totals[2] += data[offset + 2];
      count += 1;
    }
  }
  return totals.map(total => total / count);
}

function openModal() {
  elements.backdrop.hidden = false;
  document.body.style.overflow = "hidden";
  elements.close.focus();
}

function closeModal() {
  elements.backdrop.hidden = true;
  document.body.style.overflow = "";
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2800);
}

elements.search.addEventListener("input", renderProducts);
elements.dateFilter.addEventListener("change", () => {
  selectedDateFilter = elements.dateFilter.value;
  const isCustomDate = selectedDateFilter === "custom";
  elements.customDateRange.hidden = !isCustomDate;
  if (isCustomDate && !elements.customDateStart.value && !elements.customDateEnd.value) {
    elements.customDateStart.value = localDateString();
    elements.customDateEnd.value = localDateString();
  }
  updateDateRangeBounds();
  renderProducts();
});
elements.customDateStart.addEventListener("change", () => {
  updateDateRangeBounds();
  renderProducts();
});
elements.customDateEnd.addEventListener("change", () => {
  updateDateRangeBounds();
  renderProducts();
});
elements.close.addEventListener("click", closeModal);
elements.backdrop.addEventListener("click", event => {
  if (event.target === elements.backdrop) closeModal();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !elements.backdrop.hidden) closeModal();
  if (event.key === "/" && elements.backdrop.hidden && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    elements.search.focus();
  }
});

async function initialize() {
  try {
    products = await loadProducts();
    if (isAppsScript()) {
      elements.storageStatus.textContent = "Synchronisé avec Google Drive et Sheets";
      elements.spreadsheetLink.href = spreadsheetUrl;
      elements.spreadsheetLink.hidden = false;
    } else {
      elements.storageStatus.textContent = "Enregistré sur cet appareil";
      elements.spreadsheetLink.hidden = true;
    }
    renderFilters();
    renderStatusFilters();
    renderProducts();
  } catch (error) {
    elements.grid.replaceChildren();
    elements.emptyState.hidden = false;
    elements.emptyState.querySelector("h3").textContent = "Impossible de charger le catalogue";
    elements.emptyState.querySelector("p").textContent = error.message;
    elements.resultsCount.textContent = "";
  }
}

initialize();

function updateDateRangeBounds() {
  elements.customDateStart.max = elements.customDateEnd.value;
  elements.customDateEnd.min = elements.customDateStart.value;
}
