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
let products = [];
let selectedCategory = "all";
let selectedStatus = "all";
let toastTimer;

const elements = {
  productCount: document.querySelector("#product-count"),
  finishedCount: document.querySelector("#finished-count"),
  resultsCount: document.querySelector("#results-count"),
  filters: document.querySelector("#category-filters"),
  statusFilters: document.querySelector("#status-filters"),
  grid: document.querySelector("#product-grid"),
  emptyState: document.querySelector("#empty-state"),
  search: document.querySelector("#search-input"),
  backdrop: document.querySelector("#modal-backdrop"),
  modal: document.querySelector("#modal"),
  modalContent: document.querySelector("#modal-content"),
  close: document.querySelector("#modal-close"),
  toast: document.querySelector("#toast")
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Impossible d’ouvrir la base de données."));
  });
}

async function loadProducts() {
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
    ["Tous les lots", "all"],
    ["Terminés", "finished"]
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

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function photoWasSavedToday(trace) {
  return Boolean(trace.photoName?.startsWith(`${localDateString()}_`));
}

function makePhotoFileName(productName, mimeType, date = new Date()) {
  const productPart = productName.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  const extension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[mimeType];
  return `${localDateString(date)}_${productPart}.${extension}`;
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
      if (trace.received || trace.opened || !trace.createdAt || !trace.recordedOn || (trace.photo && !trace.photoName)) {
        changed = true;
      }
      return {
        id: trace.id || `trace-${product.id}-${index}`,
        createdAt,
        recordedOn,
        status: trace.status || (trace.finished ? "finished" : "open"),
        finished: trace.finished || "",
        photo: trace.photo || "",
        photoName
      };
    })
  }));
  return { products: migratedProducts, changed };
}

function renderProducts() {
  const query = elements.search.value.trim().toLocaleLowerCase("fr");
  const filtered = products.filter(product => {
    const trace = latestTrace(product);
    const matchesText = product.name.toLocaleLowerCase("fr").includes(query);
    const matchesCategory = selectedCategory === "all" || product.category === selectedCategory;
    const matchesStatus = selectedStatus === "all" || trace?.status === selectedStatus;
    return matchesText && matchesCategory && matchesStatus;
  });

  elements.grid.replaceChildren();
  filtered.forEach(product => {
    const trace = latestTrace(product);
    const card = document.createElement("button");
    card.type = "button";
    card.className = "product-card";
    card.setAttribute("aria-label", `${product.name}, ${trace ? trace.status === "finished" ? "dernier lot terminé" : "lot ouvert" : "aucune traçabilité"}`);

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
    dot.className = `mini-dot${trace && trace.status === "open" ? " active" : ""}`;
    const status = document.createElement("span");
    status.textContent = trace ? trace.status === "open" ? `Lot ouvert · ${formatDate(trace.recordedOn)}` : `Terminé · ${formatDate(trace.finished)}` : "Aucune traçabilité";
    meta.append(dot, status);
    card.append(top, name, meta);
    card.addEventListener("click", () => showHistory(product.id));
    elements.grid.append(card);
  });

  elements.productCount.textContent = String(products.length);
  elements.finishedCount.textContent = String(products.filter(product => latestTrace(product)?.status === "finished").length);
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
    badge.textContent = trace.status === "finished" ? "Lot terminé" : "Lot ouvert";
    top.append(title, badge);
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
      finishButton.textContent = "Marquer le lot comme terminé";
      finishButton.addEventListener("click", () => showFinishForm(product.id, trace.id));
      item.append(finishButton);
    }
    if (trace.photo) {
      const image = document.createElement("img");
      image.className = "history-photo";
      image.src = trace.photo;
      image.alt = `Étiquette de traçabilité de ${product.name}`;
      const photoName = document.createElement("a");
      photoName.className = "download-photo";
      photoName.href = trace.photo;
      photoName.download = trace.photoName;
      photoName.textContent = trace.photoName;
      item.append(image, photoName);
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
  if (!trace?.photo) {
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
      ? { ...entry, photo: "", photoName: "" }
      : entry)
  } : item);
  try {
    await saveProducts(updated);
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
  elements.modalContent.append(heading(product, `Terminez le lot suivi depuis le ${formatDate(trace.recordedOn)}.`));

  const intro = document.createElement("p");
  intro.className = "form-intro";
  intro.textContent = "Indiquez la date à laquelle le produit a été terminé. Ajoutez si besoin une photo de l’étiquette découpée.";
  elements.modalContent.append(intro);

  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const finishedField = makeDateField("Date de fin *", "finished", true);
  const photoUpload = makePhotoUpload();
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
  submit.textContent = "Enregistrer la fin du lot";
  footer.append(cancel, submit);
  form.append(finishedField, photoUpload.field, error, footer);
  elements.modalContent.append(form);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const finished = form.elements.finished.value;
    const file = getSelectedPhoto();
    if (!finished) {
      showFormError(error, "Indiquez la date de fin.");
      return;
    }
    if (file && (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > MAX_PHOTO_BYTES)) {
      showFormError(error, "Choisissez une image JPG, PNG ou WEBP de 8 Mo maximum.");
      return;
    }

    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const photo = file ? await readFileAsDataUrl(file) : trace.photo;
      const photoName = file ? makePhotoFileName(product.name, file.type) : trace.photoName;
      const updated = products.map(item => item.id === productId ? {
        ...item,
        traces: item.traces.map(entry => entry.id === traceId
          ? { ...entry, status: "finished", finished, photo, photoName }
          : entry)
      } : item);
      await saveProducts(updated);
      products = updated;
      renderProducts();
      showHistory(productId);
      showToast("Fin du lot enregistrée.");
    } catch (saveError) {
      showFormError(error, `Impossible d’enregistrer la fin du lot. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Enregistrer la fin du lot";
    }
  });
  openModal();
}

function showTraceForm(productId) {
  const product = products.find(item => item.id === productId);
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, "Ajoutez une photo de l’étiquette et indiquez si le produit est terminé."));

  const intro = document.createElement("p");
  intro.className = "form-intro";
  intro.textContent = "Les dates de réception et d’ouverture restent notées sur l’étiquette. La photo est enregistrée sur cet appareil.";
  elements.modalContent.append(intro);

  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const finishedToggle = document.createElement("label");
  finishedToggle.className = "checkbox-field";
  const finishedCheckbox = document.createElement("input");
  finishedCheckbox.type = "checkbox";
  finishedCheckbox.name = "isFinished";
  finishedCheckbox.id = "trace-is-finished";
  const finishedLabel = document.createElement("span");
  finishedLabel.textContent = "Produit terminé";
  finishedToggle.append(finishedCheckbox, finishedLabel);

  const finishedField = makeDateField("Date de fin *", "finished", false);
  finishedField.hidden = true;
  const hint = document.createElement("p");
  hint.className = "form-hint";
  hint.textContent = "Uniquement si le produit est entièrement épuisé.";
  finishedField.append(hint);

  const photoUpload = makePhotoUpload();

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
  form.append(finishedToggle, finishedField, photoUpload.field, error, footer);
  elements.modalContent.append(form);

  finishedCheckbox.addEventListener("change", () => {
    const isFinished = finishedCheckbox.checked;
    finishedField.hidden = !isFinished;
    finishedField.querySelector("input").required = isFinished;
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const status = finishedCheckbox.checked ? "finished" : "open";
    const finished = form.elements.finished.value;
    const file = getSelectedPhoto();
    if (status === "finished" && !finished) {
      showFormError(error, "Indiquez la date de fin.");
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
      const updated = products.map(item => item.id === productId ? {
        ...item,
        traces: [...item.traces, {
          id: `trace-${Date.now()}`,
          createdAt: savedAt.toISOString(),
          recordedOn: localDateString(savedAt),
          status,
          finished: status === "finished" ? finished : "",
          photo,
          photoName: file ? makePhotoFileName(product.name, file.type, savedAt) : ""
        }]
      } : item);
      await saveProducts(updated);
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

function makePhotoUpload() {
  const field = document.createElement("div");
  field.className = "field";
  const label = document.createElement("span");
  label.className = "upload-label";
  label.textContent = "Photo de l’étiquette";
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
  return { field, inputs: [cameraInput, uploadInput], status };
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
  photoUpload.inputs.forEach(input => input.addEventListener("change", () => {
    selectedFile = input.files[0] || null;
    if (selectedFile) {
      const otherInput = photoUpload.inputs.find(other => other !== input);
      otherInput.value = "";
      photoUpload.status.textContent = makePhotoFileName(productName, selectedFile.type);
    } else {
      photoUpload.status.textContent = "Prenez une photo ou choisissez une image · 8 Mo max.";
    }
    onChange();
  }));
  return () => selectedFile;
}

function makeDateField(labelText, name, required) {
  const wrapper = document.createElement("div");
  wrapper.className = "field";
  const label = document.createElement("label");
  label.htmlFor = `trace-${name}`;
  label.textContent = labelText;
  const input = document.createElement("input");
  input.id = `trace-${name}`;
  input.name = name;
  input.type = "date";
  input.required = required;
  wrapper.append(label, input);
  return wrapper;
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
