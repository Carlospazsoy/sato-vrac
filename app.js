const CATEGORIES = [
  "Boulangerie et pâtisseries",
  "Riz",
  "Céréales et graines",
  "Fruits secs",
  "Pâtes",
  "Thé et café",
  "Flocons et mueslis",
  "Biscuits et chocolats",
  "Sucres"
];

const SEED_PRODUCTS = [
  ["Fruits secs", "Amandes complètes"],
  ["Fruits secs", "Noisettes grillées"],
  ["Fruits secs", "Noix de cajou"],
  ["Fruits secs", "Raisins secs"],
  ["Fruits secs", "Abricots secs"],
  ["Flocons et mueslis", "Flocons d'avoine"],
  ["Flocons et mueslis", "Muesli fruits rouges"],
  ["Flocons et mueslis", "Krounchy chocolat"],
  ["Flocons et mueslis", "Granola noisette"],
  ["Flocons et mueslis", "Flocons de sarrasin"],
  ["Biscuits et chocolats", "Pépites chocolat noir"],
  ["Sucres", "Bonbons au miel"],
  ["Sucres", "Sucre de canne"],
  ["Biscuits et chocolats", "Biscuits spéculoos"],
  ["Biscuits et chocolats", "Chocolat au lait en pistoles"],
  ["Céréales et graines", "Lentilles corail"],
  ["Céréales et graines", "Pois chiches"],
  ["Céréales et graines", "Graines de chia"],
  ["Céréales et graines", "Graines de courge"],
  ["Céréales et graines", "Haricots rouges"]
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
const NEW_PRODUCT_DAYS = 7;
const CATEGORY_SORT_STORAGE_KEY = "vrac-category-sort";
const LOCAL_ADMIN_PASSWORD_STORAGE_KEY = "catalogPasswordHash";
const CLOUD_CACHE_KEY = "cloudCache";
const PENDING_CLOUD_OPERATIONS_KEY = "pendingCloudOperations";
const PHOTO_JPEG_QUALITY = 0.85;
const PHOTO_MAX_DIMENSION = 2048;
const PHOTO_CACHE_PREFIX = "photo:";
const PHOTO_CACHE_INDEX_KEY = "photoCacheIndex";
const PHOTO_CACHE_LIMIT = 60;
let products = [];
let categories = CATEGORIES.slice();
let selectedCategory = "all";
let selectedStatus = "all";
let selectedDateFilter = "all";
let adminPassword = "";
let categorySort = readCategorySort();
let toastTimer;
let spreadsheetUrl = "";
let photoPreviewCleanup = null;
let cloudSyncTask = null;
let cloudSyncRunning = false;
let cloudConnectionError = "";
let cloudCacheError = "";
let cloudUsingCachedData = false;
let cloudRefreshing = false;
let cloudInFlightOperationId = "";
const cancelledCloudTraceIds = new Set();
const drivePhotoMemo = new Map();

const elements = {
  productCount: document.querySelector("#product-count"),
  outOfStockCount: document.querySelector("#out-of-stock-count"),
  resultsCount: document.querySelector("#results-count"),
  filters: document.querySelector("#category-filters"),
  addProduct: document.querySelector("#add-product-button"),
  addCategory: document.querySelector("#add-category-button"),
  manageCategories: document.querySelector("#manage-categories-button"),
  statusFilters: document.querySelector("#status-filters"),
  categorySort: document.querySelector("#category-sort"),
  categorySortButton: document.querySelector("#category-sort-button"),
  categoryActionsButton: document.querySelector("#category-actions-button"),
  categoryActionsMenu: document.querySelector("#category-actions-menu"),
  filtersButton: document.querySelector("#filters-button"),
  filtersCount: document.querySelector("#filters-count"),
  filterPanel: document.querySelector("#filter-panel"),
  resetFilters: document.querySelector("#reset-filters-button"),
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

async function readAppStateValue(key) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Impossible de lire les données locales."));
    });
  } finally {
    db.close();
  }
}

async function writeAppStateValues(values) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      Object.entries(values).forEach(([key, value]) => store.put(value, key));
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Impossible d’enregistrer les données locales."));
      transaction.onabort = () => reject(transaction.error || new Error("Impossible d’enregistrer les données locales."));
    });
  } finally {
    db.close();
  }
}

async function readPendingCloudOperations() {
  const operations = await readAppStateValue(PENDING_CLOUD_OPERATIONS_KEY);
  if (operations === undefined) return [];
  if (!Array.isArray(operations)) throw new Error("La file d’attente de synchronisation est invalide.");
  return operations;
}

async function mutatePendingCloudOperations(update) {
  const db = await openDatabase();
  let updateError;
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(PENDING_CLOUD_OPERATIONS_KEY);
      request.onsuccess = () => {
        try {
          const operations = Array.isArray(request.result) ? request.result : [];
          store.put(update(operations), PENDING_CLOUD_OPERATIONS_KEY);
        } catch (error) {
          updateError = error;
          transaction.abort();
        }
      };
      request.onerror = () => {
        updateError = request.error || new Error("Impossible de lire la file de synchronisation.");
        transaction.abort();
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(updateError || transaction.error || new Error("Impossible de mettre à jour la file de synchronisation."));
      transaction.onabort = () => reject(updateError || transaction.error || new Error("Impossible de mettre à jour la file de synchronisation."));
    });
  } finally {
    db.close();
  }
}

function putCachedPhotoInStore(store, index, traceId, dataUrl) {
  const nextIndex = index.filter(entry => entry.traceId !== traceId);
  nextIndex.push({ traceId, savedAt: new Date().toISOString() });
  while (nextIndex.length > PHOTO_CACHE_LIMIT) {
    store.delete(`${PHOTO_CACHE_PREFIX}${nextIndex.shift().traceId}`);
  }
  store.put(dataUrl, `${PHOTO_CACHE_PREFIX}${traceId}`);
  return nextIndex;
}

async function readCachedTracePhoto(traceId) {
  try {
    const dataUrl = await readAppStateValue(`${PHOTO_CACHE_PREFIX}${traceId}`);
    return typeof dataUrl === "string" ? dataUrl : "";
  } catch (error) {
    return "";
  }
}

async function deleteCachedTracePhoto(traceId) {
  drivePhotoMemo.delete(traceId);
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(PHOTO_CACHE_INDEX_KEY);
      request.onsuccess = () => {
        const index = Array.isArray(request.result) ? request.result : [];
        store.put(index.filter(entry => entry.traceId !== traceId), PHOTO_CACHE_INDEX_KEY);
        store.delete(`${PHOTO_CACHE_PREFIX}${traceId}`);
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Impossible de supprimer la photo locale."));
      transaction.onabort = () => reject(transaction.error || new Error("Impossible de supprimer la photo locale."));
    });
  } finally {
    db.close();
  }
}

function makeCloudCache(nextProducts) {
  return {
    categories: categories.slice(),
    products: nextProducts.map(product => ({
      ...product,
      traces: product.traces.map(trace => {
        const { photo, syncStatus, syncError, ...cachedTrace } = trace;
        return cachedTrace;
      })
    })),
    spreadsheetUrl
  };
}

async function cacheCloudCatalog(nextProducts) {
  try {
    await writeAppStateValues({ [CLOUD_CACHE_KEY]: makeCloudCache(nextProducts) });
    cloudCacheError = "";
  } catch (error) {
    cloudCacheError = error.message;
  }
}

async function fetchCloudProducts() {
  const cloudData = await callAppsScript("getCloudData", CATEGORIES, SEED_PRODUCTS);
  spreadsheetUrl = cloudData.spreadsheetUrl;
  categories = cloudData.categories;
  const cloudProducts = cloudData.products.map(product => ({
    ...product,
    traces: cloudData.traces.filter(trace => trace.productId === product.id)
  }));
  await cacheCloudCatalog(cloudProducts);
  return cloudProducts;
}

function mergePendingCloudOperations(cloudProducts, pendingOperations) {
  const mergedProducts = cloudProducts.map(product => ({
    ...product,
    traces: product.traces.map(trace => ({ ...trace }))
  }));
  pendingOperations.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).forEach(operation => {
    if (!operation.optimisticTrace) return;
    let product = mergedProducts.find(item => item.id === operation.productId);
    if (!product && operation.productSnapshot) {
      product = { ...operation.productSnapshot, traces: [] };
      mergedProducts.push(product);
      if (!categories.includes(product.category)) categories.push(product.category);
    }
    if (!product) return;
    const optimisticTrace = {
      ...operation.optimisticTrace,
      photo: operation.payload?.photoDataUrl || operation.optimisticTrace.photo || "",
      syncStatus: operation.lastError ? "failed" : "pending",
      syncError: operation.lastError || ""
    };
    const traceIndex = product.traces.findIndex(trace => trace.id === optimisticTrace.id);
    if (traceIndex < 0) product.traces.push(optimisticTrace);
    else product.traces[traceIndex] = optimisticTrace;
  });
  return mergedProducts;
}

async function loadProducts() {
  if (isAppsScript()) {
    let cachedCatalog;
    try {
      cachedCatalog = await readAppStateValue(CLOUD_CACHE_KEY);
    } catch (error) {
      cloudCacheError = error.message;
    }
    if (cachedCatalog) {
      categories = cachedCatalog.categories;
      spreadsheetUrl = cachedCatalog.spreadsheetUrl || "";
      cloudUsingCachedData = true;
      return mergePendingCloudOperations(
        cachedCatalog.products,
        await readPendingCloudOperations()
      );
    }
    let cloudProducts;
    try {
      cloudProducts = await fetchCloudProducts();
      cloudConnectionError = "";
    } catch (error) {
      cloudConnectionError = error.message;
      const cachedCatalog = await readAppStateValue(CLOUD_CACHE_KEY);
      if (!cachedCatalog) throw error;
      categories = cachedCatalog.categories;
      spreadsheetUrl = cachedCatalog.spreadsheetUrl || "";
      cloudProducts = cachedCatalog.products;
    }
    return mergePendingCloudOperations(cloudProducts, await readPendingCloudOperations());
  }

  const db = await openDatabase();
  let stored;
  let storedCategories;
  try {
    const store = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME);
    [stored, storedCategories] = await Promise.all([
      new Promise((resolve, reject) => {
        const request = store.get("products");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Impossible de lire les produits."));
      }),
      new Promise((resolve, reject) => {
        const request = store.get("categories");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Impossible de lire les catégories."));
      })
    ]);
  } finally {
    db.close();
  }
  if (!stored) {
    const catalog = migrateLocalCatalog(
      Array.isArray(storedCategories) ? storedCategories : CATEGORIES,
      SEED_PRODUCTS
    );
    categories = catalog.categories;
    await saveCatalog(catalog.products, categories);
    return catalog.products.map(product => ({ ...product, traces: [] }));
  }
  const normalized = normalizeProducts(stored);
  const catalog = migrateLocalCatalog(
    Array.isArray(storedCategories) ? storedCategories : CATEGORIES,
    normalized.products
  );
  categories = catalog.categories;
  if (normalized.changed || catalog.changed || !storedCategories) {
    await saveCatalog(catalog.products, categories);
  }
  return catalog.products;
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

async function saveCategories(nextCategories) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(nextCategories, "categories");
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Impossible d’enregistrer les catégories."));
      transaction.onabort = () => reject(transaction.error || new Error("Impossible d’enregistrer les catégories."));
    });
  } finally {
    db.close();
  }
}

async function saveCatalog(nextProducts, nextCategories) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      store.put(nextProducts, "products");
      store.put(nextCategories, "categories");
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Impossible d’enregistrer le catalogue."));
      transaction.onabort = () => reject(transaction.error || new Error("Impossible d’enregistrer le catalogue."));
    });
  } finally {
    db.close();
  }
}

async function enqueueCloudOperation(operation) {
  await mutatePendingCloudOperations(operations => [
    ...operations.filter(item => item.id !== operation.id),
    operation
  ]);
}

async function rememberCloudOperationError(operationId, error) {
  await mutatePendingCloudOperations(operations => operations.map(operation => (
    operation.id === operationId
      ? { ...operation, lastError: error.message, attempts: (operation.attempts || 0) + 1 }
      : operation
  )));
}

async function commitCloudOperation(operationId, nextProducts, cachedPhoto = null) {
  const cache = makeCloudCache(nextProducts);
  const db = await openDatabase();
  let readError;
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(PENDING_CLOUD_OPERATIONS_KEY);
      request.onsuccess = () => {
        const operations = Array.isArray(request.result) ? request.result : [];
        store.put(operations.filter(operation => operation.id !== operationId), PENDING_CLOUD_OPERATIONS_KEY);
        store.put(cache, CLOUD_CACHE_KEY);
        if (cachedPhoto && cachedPhoto.dataUrl) {
          const indexRequest = store.get(PHOTO_CACHE_INDEX_KEY);
          indexRequest.onsuccess = () => {
            const index = Array.isArray(indexRequest.result) ? indexRequest.result : [];
            store.put(
              putCachedPhotoInStore(store, index, cachedPhoto.traceId, cachedPhoto.dataUrl),
              PHOTO_CACHE_INDEX_KEY
            );
          };
        }
      };
      request.onerror = () => {
        readError = request.error || new Error("Impossible de lire la file de synchronisation.");
        transaction.abort();
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(readError || transaction.error || new Error("Impossible de confirmer la synchronisation locale."));
      transaction.onabort = () => reject(readError || transaction.error || new Error("Impossible de confirmer la synchronisation locale."));
    });
    cloudCacheError = "";
  } finally {
    db.close();
  }
}

function applyCloudOperationResult(operation, savedTrace) {
  const previousTrace = products.find(product => product.id === operation.productId)
    ?.traces.find(item => item.id === savedTrace.id);
  const photo = operation.payload?.photoDataUrl || previousTrace?.photo || "";
  const trace = { ...savedTrace, photo, syncStatus: "", syncError: "" };
  let productExists = false;
  const nextProducts = products.map(product => {
    if (product.id !== operation.productId) return product;
    productExists = true;
    const traceIndex = product.traces.findIndex(item => item.id === trace.id);
    const traces = product.traces.slice();
    if (traceIndex < 0) traces.push(trace);
    else traces[traceIndex] = trace;
    return { ...product, traces };
  });
  if (!productExists && operation.productSnapshot) {
    nextProducts.push({ ...operation.productSnapshot, traces: [trace] });
  }
  return nextProducts;
}

function markCloudTraceFailed(productId, traceId, error) {
  products = products.map(product => product.id !== productId ? product : {
    ...product,
    traces: product.traces.map(trace => trace.id === traceId
      ? { ...trace, syncStatus: "failed", syncError: error.message }
      : trace)
  });
}

function refreshVisibleHistory(productId) {
  const history = elements.modalContent.querySelector(".history-list");
  if (history && history.dataset.productId === productId) showHistory(productId);
}

async function updateCloudStorageStatus() {
  if (!isAppsScript()) return;
  try {
    const pending = await readPendingCloudOperations();
    const failedCount = pending.filter(operation => operation.lastError).length;
    if (cloudConnectionError) {
      elements.storageStatus.textContent = pending.length
        ? `Google indisponible · ${pending.length} élément(s) conservé(s) ici`
        : "Google indisponible · données mises en cache";
    } else if (cloudSyncRunning && pending.length) {
      elements.storageStatus.textContent = `Synchronisation en cours · ${pending.length} en attente`;
    } else if (pending.length) {
      elements.storageStatus.textContent = failedCount
        ? `${pending.length} en attente · ${failedCount} échec(s)`
        : `${pending.length} en attente d’envoi`;
    } else if (cloudRefreshing || cloudUsingCachedData) {
      elements.storageStatus.textContent = "Actualisation depuis Google…";
    } else if (cloudCacheError) {
      elements.storageStatus.textContent = "Synchronisé · copie locale indisponible";
    } else {
      elements.storageStatus.textContent = "Synchronisé avec Google Drive et Sheets";
    }
  } catch (error) {
    elements.storageStatus.textContent = "État local de synchronisation indisponible";
    showToast(`Impossible de vérifier les photos en attente. ${error.message}`);
  }
}

async function deleteCloudTraceQuietly(productId, traceId, recordedOn) {
  try {
    await callAppsScript("deleteTrace", productId, traceId, recordedOn);
  } catch (error) {
    if (!/introuvable/i.test(error.message)) {
      showToast(`Le suivi annulé n’a pas pu être retiré de Google. ${error.message}`);
    }
  }
}

async function processPendingCloudOperations() {
  cloudSyncRunning = true;
  let uploadedCount = 0;
  await updateCloudStorageStatus();
  try {
    while (true) {
      const operations = await readPendingCloudOperations();
      if (!operations.length) break;
      const operation = operations[0];
      const traceId = operation.optimisticTrace?.id;
      cloudInFlightOperationId = operation.id;
      try {
        let savedTrace;
        if (operation.type === "addTrace") {
          savedTrace = await callAppsScript("addTrace", operation.payload);
        } else if (operation.type === "finishTrace") {
          savedTrace = await callAppsScript(
            "finishTrace",
            operation.payload.productId,
            operation.payload.traceId,
            operation.payload.finished,
            operation.payload.photoDataUrl,
            operation.payload.photoName,
            operation.payload.outOfStock
          );
        } else {
          throw new Error("Type d’opération de synchronisation inconnu.");
        }
        cloudConnectionError = "";
        if (cancelledCloudTraceIds.has(traceId)) {
          await deleteCloudTraceQuietly(operation.productId, traceId, savedTrace.recordedOn);
          cancelledCloudTraceIds.delete(traceId);
          await commitCloudOperation(operation.id, products);
          continue;
        }
        const nextProducts = applyCloudOperationResult(operation, savedTrace);
        const cachedPhoto = operation.payload?.photoDataUrl
          ? { traceId: savedTrace.id, dataUrl: operation.payload.photoDataUrl }
          : null;
        await commitCloudOperation(operation.id, nextProducts, cachedPhoto);
        products = nextProducts;
        uploadedCount += 1;
        renderProducts();
        refreshVisibleHistory(operation.productId);
      } catch (error) {
        if (cancelledCloudTraceIds.has(traceId)) {
          cancelledCloudTraceIds.delete(traceId);
          if (operation.type === "finishTrace") {
            await deleteCloudTraceQuietly(operation.productId, traceId, operation.optimisticTrace.recordedOn);
          }
          await commitCloudOperation(operation.id, products);
          continue;
        }
        cloudConnectionError = error.message;
        try {
          await rememberCloudOperationError(operation.id, error);
        } catch (queueError) {
          error.message += ` La file locale n’a pas pu enregistrer l’erreur : ${queueError.message}`;
        }
        markCloudTraceFailed(operation.productId, traceId, error);
        renderProducts();
        refreshVisibleHistory(operation.productId);
        showToast(`La photo reste conservée sur cet appareil, mais l’envoi à Google a échoué. ${error.message}`);
        break;
      } finally {
        cloudInFlightOperationId = "";
      }
    }
  } catch (error) {
    cloudConnectionError = error.message;
    showToast(`Impossible de traiter la file de synchronisation. ${error.message}`);
  } finally {
    cloudSyncRunning = false;
    await updateCloudStorageStatus();
  }
  if (uploadedCount && !cloudConnectionError) {
    showToast(uploadedCount === 1
      ? "✓ Envoyé sur Google Drive"
      : `✓ ${uploadedCount} suivis envoyés sur Google Drive`);
  }
}

function syncPendingCloudOperations() {
  if (!isAppsScript()) return Promise.resolve();
  if (cloudSyncTask) return cloudSyncTask;
  cloudSyncTask = processPendingCloudOperations().finally(() => {
    cloudSyncTask = null;
  });
  return cloudSyncTask;
}

async function refreshCloudCatalog() {
  cloudRefreshing = true;
  await updateCloudStorageStatus();
  try {
    const cloudProducts = await fetchCloudProducts();
    cloudConnectionError = "";
    cloudUsingCachedData = false;
    elements.spreadsheetLink.href = spreadsheetUrl;
    elements.spreadsheetLink.hidden = !spreadsheetUrl;
    products = mergePendingCloudOperations(cloudProducts, await readPendingCloudOperations());
    renderFilters();
    renderProducts();
    await updateCloudStorageStatus();
    await syncPendingCloudOperations();
  } catch (error) {
    cloudConnectionError = error.message;
    showToast(`Impossible de recharger les données Google. ${error.message}`);
  } finally {
    cloudRefreshing = false;
    await updateCloudStorageStatus();
  }
}

function renderFilters() {
  elements.filters.replaceChildren();
  [["Toutes les catégories", "all"], ...sortCategoriesForDisplay(categories).map(category => [category, category])].forEach(([label, category]) => {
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

function traceCreatedToday(trace) {
  return trace.recordedOn === localDateString();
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

function migrateProductCategory(category, productName) {
  if (category === "Boulangerie / Pâtisseries") return "Boulangerie et pâtisseries";
  if (category === "Flocons / Muesli / Krounchy" || category === "Flocons et Mueslis") return "Flocons et mueslis";
  if (category === "Biscuits / Chocolats") return "Biscuits et chocolats";
  if (category === "Graines / Légumineuses") return "Céréales et graines";
  if (category === "Biscuits / Chocolat / Sucre") {
    return /sucre|bonbon/i.test(productName) ? "Sucres" : "Biscuits et chocolats";
  }
  return category;
}

function migrateLocalCatalog(storedCategories, storedProducts) {
  const legacyCategories = new Set([
    "Boulangerie / Pâtisseries",
    "Flocons / Muesli / Krounchy",
    "Flocons et Mueslis",
    "Biscuits / Chocolats",
    "Biscuits / Chocolat / Sucre",
    "Graines / Légumineuses"
  ]);
  const migratedCategories = CATEGORIES.slice();
  let changed = false;
  storedCategories.forEach(category => {
    if (legacyCategories.has(category)) {
      changed = true;
    } else if (!migratedCategories.includes(category)) {
      migratedCategories.push(category);
    }
  });
  const migratedProducts = storedProducts.map(product => {
    const category = migrateProductCategory(product.category, product.name);
    if (category !== product.category) changed = true;
    if (!migratedCategories.includes(category)) migratedCategories.push(category);
    return category === product.category ? product : { ...product, category };
  });
  return { categories: migratedCategories, products: migratedProducts, changed };
}

function renderProducts() {
  if (categorySort === "activity") renderFilters();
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
  const groupOrder = [...categories, ...new Set(filtered.map(product => product.category))]
    .filter((category, index, list) => list.indexOf(category) === index);
  sortCategoriesForDisplay(groupOrder).forEach(categoryName => {
    const groupProducts = filtered
      .filter(product => product.category === categoryName)
      .sort((a, b) => compareNames(a.name, b.name));
    const showEmptyCategory = !query
      && selectedStatus === "all"
      && selectedDateFilter === "all"
      && (selectedCategory === "all" || selectedCategory === categoryName);
    if (!groupProducts.length && !showEmptyCategory) return;
    const group = document.createElement("section");
    group.className = "category-group";
    const groupHeading = document.createElement("h3");
    groupHeading.className = "category-group-title";
    const groupName = document.createElement("span");
    groupName.textContent = categoryName;
    const groupCount = document.createElement("span");
    groupCount.className = "category-group-count";
    groupCount.textContent = `${groupProducts.length} ${groupProducts.length === 1 ? "produit" : "produits"}`;
    if (categorySort === "activity") {
      const { traceCount } = categoryActivity(categoryName);
      groupCount.textContent += ` · ${traceCount} ${traceCount <= 1 ? "suivi" : "suivis"}`;
    }
    groupHeading.append(groupName, groupCount);
    const groupGrid = document.createElement("div");
    groupGrid.className = "product-grid";
    groupProducts.forEach(product => groupGrid.append(makeProductCard(product)));
    group.append(groupHeading, groupGrid);
    elements.grid.append(group);
  });

  elements.productCount.textContent = String(products.length);
  elements.outOfStockCount.textContent = String(products.filter(product => latestTrace(product)?.outOfStock).length);
  elements.resultsCount.textContent = `${filtered.length} ${filtered.length === 1 ? "produit" : "produits"}`;
  elements.emptyState.hidden = filtered.length !== 0;
  updateFilterIndicator();
}

function compareNames(a, b) {
  return a.localeCompare(b, "fr", { sensitivity: "base", numeric: true });
}

function sortedCategories() {
  return categories.slice().sort(compareNames);
}

function categoryActivity(category) {
  let traceCount = 0;
  let lastTraceAt = "";
  products.forEach(product => {
    if (product.category !== category) return;
    traceCount += product.traces.length;
    product.traces.forEach(trace => {
      if ((trace.createdAt || "") > lastTraceAt) lastTraceAt = trace.createdAt;
    });
  });
  return { traceCount, lastTraceAt };
}

function sortCategoriesForDisplay(list) {
  if (categorySort !== "activity") return list.slice().sort(compareNames);
  const activity = new Map(list.map(category => [category, categoryActivity(category)]));
  return list.slice().sort((a, b) => {
    const activityA = activity.get(a);
    const activityB = activity.get(b);
    return activityB.traceCount - activityA.traceCount
      || activityB.lastTraceAt.localeCompare(activityA.lastTraceAt)
      || compareNames(a, b);
  });
}

function readCategorySort() {
  try {
    return localStorage.getItem(CATEGORY_SORT_STORAGE_KEY) === "activity" ? "activity" : "alpha";
  } catch {
    return "alpha";
  }
}

function renderCategorySort() {
  const options = [
    ["Ordre alphabétique (A → Z)", "alpha"],
    ["Plus actives d’abord", "activity"]
  ];
  elements.categorySort.replaceChildren();
  const caption = document.createElement("p");
  caption.className = "sort-menu-caption";
  caption.textContent = "Ordre des catégories";
  elements.categorySort.append(caption);
  options.forEach(([label, value]) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `sort-menu-item${categorySort === value ? " active" : ""}`;
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String(categorySort === value));
    const check = document.createElement("span");
    check.className = "sort-menu-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = categorySort === value ? "✓" : "";
    item.append(check, document.createTextNode(label));
    if (value === "activity") item.title = "Catégories avec le plus de suivis en premier";
    item.addEventListener("click", () => {
      categorySort = value;
      try {
        localStorage.setItem(CATEGORY_SORT_STORAGE_KEY, value);
      } catch {
        // Le choix reste valable pour cette session.
      }
      renderCategorySort();
      renderFilters();
      renderProducts();
      toggleSortMenu(false);
    });
    elements.categorySort.append(item);
  });
  elements.categorySortButton.classList.toggle("active", categorySort !== "alpha");
}

function dropdownMenus() {
  return [
    { button: elements.categorySortButton, list: elements.categorySort },
    { button: elements.categoryActionsButton, list: elements.categoryActionsMenu }
  ];
}

function setMenuOpen(menu, open) {
  if (open) dropdownMenus().forEach(other => other !== menu && setMenuOpen(other, false));
  menu.list.hidden = !open;
  menu.button.setAttribute("aria-expanded", String(open));
  if (open) (menu.list.querySelector(".sort-menu-item.active") || menu.list.querySelector(".sort-menu-item"))?.focus();
}

function closeMenus() {
  dropdownMenus().forEach(menu => setMenuOpen(menu, false));
}

function toggleSortMenu(open = elements.categorySort.hidden) {
  setMenuOpen(dropdownMenus()[0], open);
}

function setFilterPanelOpen(open) {
  elements.filterPanel.hidden = !open;
  elements.filtersButton.setAttribute("aria-expanded", String(open));
}

function activeFilterCount() {
  return [selectedCategory !== "all", selectedStatus !== "all", selectedDateFilter !== "all"]
    .filter(Boolean).length;
}

function updateFilterIndicator() {
  const count = activeFilterCount();
  elements.filtersCount.hidden = count === 0;
  elements.filtersCount.textContent = String(count);
  elements.filtersButton.classList.toggle("active", count > 0);
  elements.filtersButton.setAttribute("aria-label", count ? `Filtres, ${count} actif${count > 1 ? "s" : ""}` : "Filtres");
  elements.resetFilters.disabled = count === 0;
}

function resetFilters() {
  selectedCategory = "all";
  selectedStatus = "all";
  selectedDateFilter = "all";
  elements.dateFilter.value = "all";
  elements.customDateRange.hidden = true;
  renderFilters();
  renderStatusFilters();
  renderProducts();
}

function isNewProduct(product) {
  const createdAt = Date.parse(product.createdAt || "");
  return Number.isFinite(createdAt) && Date.now() - createdAt < NEW_PRODUCT_DAYS * 24 * 60 * 60 * 1000;
}

function makeProductCard(product) {
  const trace = latestTrace(product);
  const isNew = isNewProduct(product);
  const card = document.createElement("button");
  card.type = "button";
  card.className = `product-card${isNew ? " is-new" : ""}`;
  card.setAttribute("aria-label", `${product.name}${isNew ? ", nouveau" : ""}, ${trace ? trace.outOfStock ? "aucun stock" : "en stock" : "aucune traçabilité"}`);

  const top = document.createElement("span");
  top.className = "card-top";
  if (isNew) {
    const badge = document.createElement("span");
    badge.className = "card-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.textContent = "Nouveau";
    top.append(badge);
  }
  const arrow = document.createElement("span");
  arrow.className = "card-arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "↗";
  top.append(arrow);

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
  return card;
}

function catalogFormHeading(titleText, subtitleText) {
  const wrapper = document.createElement("div");
  wrapper.className = "modal-heading";
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "CATALOGUE";
  const title = document.createElement("h2");
  title.id = "modal-title";
  title.textContent = titleText;
  const description = document.createElement("p");
  description.className = "modal-subtitle";
  description.textContent = subtitleText;
  wrapper.append(eyebrow, title, description);
  return wrapper;
}

function makeCatalogTextField(labelText, name, placeholder, maxLength) {
  const wrapper = document.createElement("div");
  wrapper.className = "field";
  const label = document.createElement("label");
  label.htmlFor = `catalog-${name}`;
  label.textContent = labelText;
  const input = document.createElement("input");
  input.id = `catalog-${name}`;
  input.name = name;
  input.type = "text";
  input.placeholder = placeholder;
  input.maxLength = maxLength;
  input.required = true;
  wrapper.append(label, input);
  return wrapper;
}

function makeCategorySelect() {
  const wrapper = document.createElement("div");
  wrapper.className = "field";
  const label = document.createElement("label");
  label.htmlFor = "catalog-category";
  label.textContent = "Catégorie *";
  const select = document.createElement("select");
  select.id = "catalog-category";
  select.name = "category";
  select.required = true;
  sortedCategories().forEach(category => {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    select.append(option);
  });
  wrapper.append(label, select);
  return wrapper;
}

function normalizeCatalogName(value) {
  return value.normalize("NFC").trim().replace(/\s+/g, " ");
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readLocalAdminPasswordHash() {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly")
        .objectStore(STORE_NAME).get(LOCAL_ADMIN_PASSWORD_STORAGE_KEY);
      request.onsuccess = () => resolve(request.result || "");
      request.onerror = () => reject(request.error || new Error("Impossible de lire la configuration du catalogue."));
    });
  } finally {
    db.close();
  }
}

async function saveLocalAdminPasswordHash(hash) {
  const db = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(hash, LOCAL_ADMIN_PASSWORD_STORAGE_KEY);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Impossible d’enregistrer le mot de passe."));
      transaction.onabort = () => reject(transaction.error || new Error("Impossible d’enregistrer le mot de passe."));
    });
  } finally {
    db.close();
  }
}

async function withAdminAccess(action, onCancel = closeModal) {
  if (adminPassword) {
    action();
    return;
  }

  let localPasswordHash = "";
  try {
    if (!isAppsScript()) localPasswordHash = await readLocalAdminPasswordHash();
  } catch (error) {
    showToast(`Impossible d’ouvrir la gestion du catalogue. ${error.message}`);
    return;
  }
  const isSettingPassword = !isAppsScript() && !localPasswordHash;
  elements.modalContent.replaceChildren(catalogFormHeading(
    isSettingPassword ? "Créer un mot de passe" : "Accès protégé",
    isSettingPassword
      ? "Créez un mot de passe d’au moins 8 caractères pour protéger les modifications sur cet appareil."
      : "Saisissez le mot de passe configuré pour modifier les produits et les catégories."
  ));
  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const field = makeCatalogTextField("Mot de passe *", "password", "", 100);
  const input = field.querySelector("input");
  input.type = "password";
  input.autocomplete = isSettingPassword ? "new-password" : "current-password";
  if (isSettingPassword) input.minLength = 8;
  form.append(field);
  let confirmation;
  if (isSettingPassword) {
    confirmation = makeCatalogTextField("Confirmer le mot de passe *", "confirmPassword", "", 100);
    const confirmInput = confirmation.querySelector("input");
    confirmInput.type = "password";
    confirmInput.autocomplete = "new-password";
    confirmInput.minLength = 8;
    form.append(confirmation);
  }
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Annuler";
  cancel.addEventListener("click", onCancel);
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = isSettingPassword ? "Créer le mot de passe" : "Déverrouiller";
  footer.append(cancel, submit);
  form.append(error, footer);
  elements.modalContent.append(form);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const password = input.value;
    if (!password) {
      showFormError(error, "Saisissez le mot de passe.");
      return;
    }
    if (isSettingPassword && password.length < 8) {
      showFormError(error, "Le mot de passe doit contenir au moins 8 caractères.");
      return;
    }
    if (isSettingPassword && password !== confirmation.querySelector("input").value) {
      showFormError(error, "Les deux mots de passe ne correspondent pas.");
      return;
    }

    submit.disabled = true;
    submit.textContent = isSettingPassword ? "Création…" : "Vérification…";
    try {
      let authorized;
      if (isSettingPassword) {
        await saveLocalAdminPasswordHash(await sha256Hex(password));
        authorized = true;
      } else if (isAppsScript()) {
        try {
          authorized = await callAppsScript("verifyAdminPassword", password);
        } catch (verifyError) {
          if (verifyError.message === "Mot de passe incorrect.") authorized = false;
          else throw verifyError;
        }
      } else {
        authorized = await sha256Hex(password) === localPasswordHash;
      }
      if (authorized) {
        adminPassword = password;
        action();
        return;
      }
      showFormError(error, "Mot de passe incorrect.");
      input.select();
    } catch (verifyError) {
      showFormError(error, `Impossible de vérifier le mot de passe. ${verifyError.message}`);
    }
    submit.disabled = false;
    submit.textContent = isSettingPassword ? "Créer le mot de passe" : "Déverrouiller";
  });
  openModal();
  input.focus();
}

function showAddCategoryForm() {
  elements.modalContent.replaceChildren(catalogFormHeading(
    "Ajouter une catégorie",
    "Créez une catégorie pour organiser vos produits."
  ));
  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const nameField = makeCatalogTextField("Nom de la catégorie *", "name", "Ex. Épices", 80);
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Annuler";
  cancel.addEventListener("click", closeModal);
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = "Ajouter la catégorie";
  footer.append(cancel, submit);
  form.append(nameField, error, footer);
  elements.modalContent.append(form);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const name = normalizeCatalogName(form.elements.name.value);
    if (!name) {
      showFormError(error, "Indiquez le nom de la catégorie.");
      return;
    }
    if (categories.some(category => category.toLocaleLowerCase("fr") === name.toLocaleLowerCase("fr"))) {
      showFormError(error, "Cette catégorie existe déjà.");
      return;
    }
    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const savedCategory = isAppsScript()
        ? await callAppsScript("addCategory", name, adminPassword)
        : name;
      const updatedCategories = [...categories, savedCategory];
      if (!isAppsScript()) await saveCategories(updatedCategories);
      categories = updatedCategories;
      renderFilters();
      renderProducts();
      closeModal();
      showToast("Catégorie ajoutée.");
    } catch (saveError) {
      showFormError(error, `Impossible d’ajouter la catégorie. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Ajouter la catégorie";
    }
  });
  openModal();
}

function showAddProductForm() {
  elements.modalContent.replaceChildren(catalogFormHeading(
    "Ajouter un produit",
    "Ajoutez un produit au catalogue et choisissez sa catégorie."
  ));
  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const nameField = makeCatalogTextField("Nom du produit *", "name", "Ex. Noix de pécan", 100);
  const categoryField = makeCategorySelect();
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Annuler";
  cancel.addEventListener("click", closeModal);
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = "Ajouter le produit";
  footer.append(cancel, submit);
  form.append(nameField, categoryField, error, footer);
  elements.modalContent.append(form);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const name = normalizeCatalogName(form.elements.name.value);
    const category = form.elements.category.value;
    if (!name) {
      showFormError(error, "Indiquez le nom du produit.");
      return;
    }
    if (!categories.includes(category)) {
      showFormError(error, "Choisissez une catégorie valide.");
      return;
    }
    if (products.some(product => product.category === category
      && product.name.toLocaleLowerCase("fr") === name.toLocaleLowerCase("fr"))) {
      showFormError(error, "Ce produit existe déjà dans cette catégorie.");
      return;
    }
    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const addedProduct = isAppsScript()
        ? await callAppsScript("addProduct", name, category, adminPassword)
        : { id: nextProductId(), category, name, createdAt: new Date().toISOString(), traces: [] };
      const updatedProducts = [...products, addedProduct];
      if (!isAppsScript()) await saveProducts(updatedProducts);
      products = updatedProducts;
      elements.search.value = "";
      selectedCategory = "all";
      selectedStatus = "all";
      selectedDateFilter = "all";
      elements.dateFilter.value = "all";
      elements.customDateRange.hidden = true;
      renderFilters();
      renderStatusFilters();
      renderProducts();
      closeModal();
      showToast("Produit ajouté.");
    } catch (saveError) {
      showFormError(error, `Impossible d’ajouter le produit. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Ajouter le produit";
    }
  });
  openModal();
}

function nextProductId() {
  const lastId = products.reduce((highest, product) => {
    const match = /^product-(\d+)$/.exec(product.id);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  return `product-${lastId + 1}`;
}

function showEditProductForm(productId) {
  const product = products.find(item => item.id === productId);
  if (!product) return;
  elements.modalContent.replaceChildren(catalogFormHeading(
    "Modifier le produit",
    "Les informations des anciennes traçabilités resteront inchangées."
  ));
  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const nameField = makeCatalogTextField("Nom du produit *", "name", "Ex. Noix de pécan", 100);
  nameField.querySelector("input").value = product.name;
  const categoryField = makeCategorySelect();
  categoryField.querySelector("select").value = product.category;
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Annuler";
  cancel.addEventListener("click", () => showHistory(productId));
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = "Enregistrer";
  footer.append(cancel, submit);
  form.append(nameField, categoryField, error, footer);
  elements.modalContent.append(form);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const name = normalizeCatalogName(form.elements.name.value);
    const category = form.elements.category.value;
    if (!name) {
      showFormError(error, "Indiquez le nom du produit.");
      return;
    }
    if (!categories.includes(category)) {
      showFormError(error, "Choisissez une catégorie valide.");
      return;
    }
    if (products.some(item => item.id !== productId && item.category === category
      && item.name.toLocaleLowerCase("fr") === name.toLocaleLowerCase("fr"))) {
      showFormError(error, "Ce produit existe déjà dans cette catégorie.");
      return;
    }
    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const savedProduct = isAppsScript()
        ? await callAppsScript("updateProduct", productId, name, category, adminPassword)
        : { id: productId, name, category };
      products = products.map(item => item.id === productId
        ? { ...item, name: savedProduct.name, category: savedProduct.category }
        : item);
      if (!isAppsScript()) await saveProducts(products);
      renderProducts();
      showHistory(productId);
      showToast("Produit modifié.");
    } catch (saveError) {
      showFormError(error, `Impossible de modifier le produit. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Enregistrer";
    }
  });
  openModal();
}

function showManageCategories() {
  elements.modalContent.replaceChildren(catalogFormHeading(
    "Gérer les catégories",
    "Modifiez une catégorie ou supprimez celles qui ne contiennent aucun produit."
  ));
  const list = document.createElement("div");
  list.className = "catalog-manager-list";
  sortedCategories().forEach(category => {
    const productCount = products.filter(product => product.category === category).length;
    const item = document.createElement("div");
    item.className = "catalog-manager-item";
    const details = document.createElement("div");
    details.className = "catalog-manager-details";
    const name = document.createElement("strong");
    name.textContent = category;
    const count = document.createElement("span");
    count.textContent = `${productCount} ${productCount === 1 ? "produit" : "produits"}`;
    details.append(name, count);
    const actions = document.createElement("div");
    actions.className = "catalog-manager-row-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "secondary-button";
    edit.textContent = "Modifier";
    const pendingSync = products.some(product => product.category === category
      && product.traces.some(trace => trace.syncStatus));
    edit.disabled = pendingSync;
    edit.title = pendingSync ? "Attendez la synchronisation des suivis de cette catégorie." : "";
    edit.addEventListener("click", () => showEditCategoryForm(category));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary-button catalog-danger-button";
    remove.textContent = "Supprimer";
    remove.disabled = productCount > 0;
    remove.title = productCount ? "Supprimez ou déplacez d’abord les produits de cette catégorie." : "";
    remove.addEventListener("click", () => deleteCategory(category));
    actions.append(edit, remove);
    item.append(details, actions);
    list.append(item);
  });
  elements.modalContent.append(list);
  openModal();
}

function showEditCategoryForm(category) {
  elements.modalContent.replaceChildren(catalogFormHeading(
    "Modifier la catégorie",
    "Les produits seront déplacés dans la nouvelle catégorie; les anciennes traçabilités resteront inchangées."
  ));
  const form = document.createElement("form");
  form.className = "trace-form";
  form.noValidate = true;
  const nameField = makeCatalogTextField("Nom de la catégorie *", "name", "Ex. Épices", 80);
  nameField.querySelector("input").value = category;
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  error.setAttribute("role", "alert");
  const footer = document.createElement("div");
  footer.className = "form-footer";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary-button";
  cancel.textContent = "Annuler";
  cancel.addEventListener("click", showManageCategories);
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary-button";
  submit.textContent = "Enregistrer";
  footer.append(cancel, submit);
  form.append(nameField, error, footer);
  elements.modalContent.append(form);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    error.hidden = true;
    const name = normalizeCatalogName(form.elements.name.value);
    if (!name) {
      showFormError(error, "Indiquez le nom de la catégorie.");
      return;
    }
    if (categories.some(existing => existing !== category
      && existing.toLocaleLowerCase("fr") === name.toLocaleLowerCase("fr"))) {
      showFormError(error, "Cette catégorie existe déjà.");
      return;
    }
    submit.disabled = true;
    submit.textContent = "Enregistrement…";
    try {
      const savedName = isAppsScript()
        ? await callAppsScript("updateCategory", category, name, adminPassword)
        : name;
      const updatedCategories = categories.map(existing => existing === category ? savedName : existing);
      const updatedProducts = products.map(product => product.category === category
        ? { ...product, category: savedName }
        : product);
      if (!isAppsScript()) await saveCatalog(updatedProducts, updatedCategories);
      categories = updatedCategories;
      products = updatedProducts;
      if (selectedCategory === category) selectedCategory = savedName;
      renderFilters();
      renderProducts();
      showManageCategories();
      showToast("Catégorie modifiée.");
    } catch (saveError) {
      showFormError(error, `Impossible de modifier la catégorie. ${saveError.message}`);
      submit.disabled = false;
      submit.textContent = "Enregistrer";
    }
  });
  openModal();
}

async function deleteProduct(productId) {
  const product = products.find(item => item.id === productId);
  if (!product) return;
  if (product.traces.length) {
    showToast("La suppression est bloquée car ce produit possède un historique.");
    return;
  }
  if (!window.confirm(`Supprimer le produit « ${product.name} » ?`)) return;
  const updatedProducts = products.filter(item => item.id !== productId);
  try {
    if (isAppsScript()) {
      await callAppsScript("deleteProduct", productId, adminPassword);
    } else {
      await saveProducts(updatedProducts);
    }
    products = updatedProducts;
    renderProducts();
    closeModal();
    showToast("Produit supprimé.");
  } catch (error) {
    showToast(`Impossible de supprimer le produit. ${error.message}`);
  }
}

async function deleteCategory(category) {
  if (products.some(product => product.category === category)) {
    showToast("Supprimez ou déplacez d’abord les produits de cette catégorie.");
    return;
  }
  if (!window.confirm(`Supprimer la catégorie « ${category} » ?`)) return;
  const updatedCategories = categories.filter(item => item !== category);
  try {
    if (isAppsScript()) {
      await callAppsScript("deleteCategory", category, adminPassword);
    } else {
      await saveCategories(updatedCategories);
    }
    categories = updatedCategories;
    if (selectedCategory === category) selectedCategory = "all";
    renderFilters();
    renderProducts();
    showManageCategories();
    showToast("Catégorie supprimée.");
  } catch (error) {
    showToast(`Impossible de supprimer la catégorie. ${error.message}`);
  }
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
  clearPhotoPreview();
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, `${product.traces.length} ${product.traces.length === 1 ? "entrée" : "entrées"} de traçabilité`));

  const actions = document.createElement("div");
  actions.className = "catalog-manager-actions";
  const addButton = document.createElement("button");
  addButton.type = "button";
  addButton.className = "primary-button";
  addButton.textContent = "+  Ajouter une traçabilité";
  addButton.addEventListener("click", () => showTraceForm(productId));
  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.className = "secondary-button";
  editButton.textContent = "Modifier le produit";
  const pendingSync = product.traces.some(trace => trace.syncStatus);
  editButton.disabled = pendingSync;
  editButton.title = pendingSync ? "Attendez la synchronisation des suivis avant de modifier ce produit." : "";
  editButton.addEventListener("click", () => withAdminAccess(
    () => showEditProductForm(productId),
    () => showHistory(productId)
  ));
  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "secondary-button catalog-danger-button";
  deleteButton.textContent = "Supprimer le produit";
  deleteButton.disabled = product.traces.length > 0;
  deleteButton.title = product.traces.length ? "Suppression impossible tant que l’historique existe." : "";
  deleteButton.addEventListener("click", () => withAdminAccess(() => {
    showHistory(productId);
    deleteProduct(productId);
  }, () => showHistory(productId)));
  actions.append(addButton, editButton, deleteButton);
  elements.modalContent.append(actions);
  if (product.traces.length) {
    const deleteNote = document.createElement("p");
    deleteNote.className = "catalog-manager-note";
    deleteNote.textContent = "La suppression est bloquée car ce produit possède un historique.";
    elements.modalContent.append(deleteNote);
  }

  const historyTitle = document.createElement("h3");
  historyTitle.className = "history-title";
  historyTitle.textContent = "Historique";
  elements.modalContent.append(historyTitle);

  const history = document.createElement("div");
  history.className = "history-list";
  history.dataset.productId = productId;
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
    if (trace.syncStatus) {
      const syncBadge = document.createElement("span");
      syncBadge.className = `status-pill sync-pill${trace.syncStatus === "failed" ? " failed" : ""}`;
      syncBadge.textContent = trace.syncStatus === "failed" ? "Échec de synchronisation" : "En attente d’envoi";
      if (trace.syncError) syncBadge.title = trace.syncError;
      states.append(syncBadge);
    }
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
      if (trace.photo || drivePhotoMemo.has(trace.id)) {
        image.src = trace.photo || drivePhotoMemo.get(trace.id);
        item.append(image);
      } else if (isAppsScript()) {
        const previewStatus = document.createElement("p");
        previewStatus.className = "photo-preview-status";
        previewStatus.setAttribute("role", "status");
        if (cloudPreviewCount < MAX_CLOUD_PHOTO_PREVIEWS) {
          cloudPreviewCount += 1;
          previewStatus.textContent = "Chargement de l’aperçu…";
          item.append(previewStatus, image);
          readCachedTracePhoto(trace.id)
            .then(cachedPhoto => cachedPhoto || callAppsScript("getTracePhotoData", trace.id))
            .then(photoData => {
              drivePhotoMemo.set(trace.id, photoData);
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
      if (trace.photo && !trace.drivePhotoUrl) {
        photoName.href = trace.photo;
        photoName.download = trace.photoName;
      } else {
        photoName.href = trace.drivePhotoUrl;
        photoName.target = "_blank";
        photoName.rel = "noopener noreferrer";
        photoName.textContent = `${trace.photoName} · Ouvrir dans Google Drive`;
      }
      item.append(photoName);
      if (photoWasSavedToday(trace) && !trace.syncStatus) {
        const deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "delete-photo";
        deleteButton.textContent = "Supprimer la photo";
        deleteButton.addEventListener("click", () => deleteTracePhoto(product.id, trace.id));
        item.append(deleteButton);
      }
    }
    if (traceCreatedToday(trace)) {
      const deleteTraceButton = document.createElement("button");
      deleteTraceButton.type = "button";
      deleteTraceButton.className = "secondary-button catalog-danger-button delete-trace-button";
      deleteTraceButton.textContent = "Supprimer ce suivi et sa photo";
      deleteTraceButton.title = "Possible uniquement le jour de sa création.";
      deleteTraceButton.addEventListener("click", () => deleteTrace(product.id, trace.id));
      item.append(deleteTraceButton);
    }
    if (trace.syncStatus === "failed") {
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.className = "secondary-button finish-button";
      retryButton.textContent = "Réessayer l’envoi à Google";
      retryButton.addEventListener("click", () => { void syncPendingCloudOperations(); });
      item.append(retryButton);
    }
    history.append(item);
  });
  elements.modalContent.append(history);
  openModal();
}

async function deleteTrace(productId, traceId) {
  const product = products.find(item => item.id === productId);
  const trace = product?.traces.find(item => item.id === traceId);
  if (!trace) {
    showToast("Cette fiche de traçabilité est introuvable.");
    return;
  }
  if (!traceCreatedToday(trace)) {
    showToast("Seuls les suivis créés aujourd’hui peuvent être supprimés.");
    return;
  }
  if (!window.confirm(`Supprimer le suivi du ${formatDate(trace.recordedOn)} et sa photo ? Cette action est définitive.`)) return;

  const updatedProducts = products.map(item => item.id === productId
    ? { ...item, traces: item.traces.filter(entry => entry.id !== traceId) }
    : item);
  try {
    if (isAppsScript()) {
      await deleteCloudTrace(productId, trace, updatedProducts);
    } else {
      await saveProducts(updatedProducts);
    }
    products = updatedProducts;
    renderProducts();
    showHistory(productId);
    showToast("Suivi supprimé.");
  } catch (error) {
    showToast(`Impossible de supprimer le suivi. ${error.message}`);
  }
}

async function deleteCloudTrace(productId, trace, updatedProducts) {
  if (!trace.syncStatus) {
    await callAppsScript("deleteTrace", productId, trace.id, localDateString());
    await cacheCloudCatalog(updatedProducts);
    await deleteCachedTracePhoto(trace.id).catch(() => {});
    return;
  }
  // Trace still waiting for Google: cancel its queued upload instead of waiting.
  const operations = await readPendingCloudOperations();
  const traceOperations = operations.filter(operation => operation.optimisticTrace?.id === trace.id);
  const inFlight = traceOperations.some(operation => operation.id === cloudInFlightOperationId);
  const existsOnGoogle = !traceOperations.some(operation => operation.type === "addTrace");
  await mutatePendingCloudOperations(queue => queue.filter(operation => (
    operation.optimisticTrace?.id !== trace.id || operation.id === cloudInFlightOperationId
  )));
  if (inFlight) {
    cancelledCloudTraceIds.add(trace.id);
  } else if (existsOnGoogle) {
    await callAppsScript("deleteTrace", productId, trace.id, localDateString());
  }
  await cacheCloudCatalog(updatedProducts);
  await deleteCachedTracePhoto(trace.id).catch(() => {});
  await updateCloudStorageStatus();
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
      await deleteCachedTracePhoto(traceId).catch(() => {});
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
  clearPhotoPreview();
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, `Terminez la boîte suivie depuis le ${formatDate(trace.recordedOn)}.`));

  const intro = document.createElement("p");
  intro.className = "form-intro";
  const finishDescription = traceHasPhoto(trace)
    ? "Indiquez quand cette boîte a été terminée et si d’autres boîtes restent en stock. Vous pouvez remplacer la photo de l’étiquette."
    : "Indiquez quand cette boîte a été terminée, ajoutez une photo de l’étiquette et précisez s’il reste d’autres boîtes en stock.";
  intro.textContent = isAppsScript()
    ? `${finishDescription} Les modifications sont enregistrées ici avant l’envoi à Google.`
    : finishDescription;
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
    let file;
    try {
      file = await getSelectedPhoto();
    } catch (photoError) {
      showFormError(error, `Impossible de préparer la photo. ${photoError.message}`);
      return;
    }
    if (!photoUpload.manualCrop.hidden) {
      showFormError(error, "Appliquez ou annulez le recadrage manuel avant d’enregistrer.");
      return;
    }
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
        updatedTrace = {
          ...trace,
          status: "finished",
          finished,
          outOfStock: stockToggle.input.checked,
          photo: photo || trace.photo || "",
          photoName: file ? photoName : trace.photoName,
          syncStatus: "pending",
          syncError: ""
        };
        const optimisticTrace = { ...updatedTrace };
        delete optimisticTrace.photo;
        const operation = {
          id: `finish:${traceId}`,
          type: "finishTrace",
          createdAt: new Date().toISOString(),
          productId,
          productSnapshot: { id: product.id, name: product.name, category: product.category },
          optimisticTrace,
          payload: {
            productId,
            traceId,
            finished,
            photoDataUrl: photo,
            photoName,
            outOfStock: stockToggle.input.checked
          }
        };
        await enqueueCloudOperation(operation);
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
      if (isAppsScript()) {
        void syncPendingCloudOperations();
      } else {
        showToast("Fin de la boîte enregistrée.");
      }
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
  clearPhotoPreview();
  elements.modalContent.replaceChildren();
  elements.modalContent.append(heading(product, "Enregistrez une boîte terminée et indiquez s’il reste d’autres boîtes en stock."));

  const intro = document.createElement("p");
  intro.className = "form-intro";
  intro.textContent = isAppsScript()
    ? "Les dates de réception et d’ouverture restent notées sur l’étiquette. La photo est enregistrée ici d’abord, puis envoyée automatiquement dans Google Drive."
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
    let file;
    try {
      file = await getSelectedPhoto();
    } catch (photoError) {
      showFormError(error, `Impossible de préparer la photo. ${photoError.message}`);
      return;
    }
    if (!photoUpload.manualCrop.hidden) {
      showFormError(error, "Appliquez ou annulez le recadrage manuel avant d’enregistrer.");
      return;
    }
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
        storedTrace = {
          ...newTrace,
          photo,
          syncStatus: "pending",
          syncError: ""
        };
        const optimisticTrace = { ...storedTrace };
        delete optimisticTrace.photo;
        const operation = {
          id: `add:${newTrace.id}`,
          type: "addTrace",
          createdAt: newTrace.createdAt,
          productId,
          productSnapshot: { id: product.id, name: product.name, category: product.category },
          optimisticTrace,
          payload: {
            ...newTrace,
            productName: product.name,
            category: product.category,
            photoDataUrl: photo
          }
        };
        await enqueueCloudOperation(operation);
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
      if (isAppsScript()) {
        closeModal();
        elements.modalContent.replaceChildren();
        void syncPendingCloudOperations();
      } else {
        showHistory(productId);
        showToast("Suivi enregistré.");
      }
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
  status.textContent = "Compression JPEG haute qualité · 8 Mo maximum après préparation.";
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
  const preview = document.createElement("figure");
  preview.className = "photo-preview";
  preview.hidden = true;
  const previewImage = document.createElement("img");
  const previewCaption = document.createElement("figcaption");
  previewCaption.textContent = "Aperçu avant enregistrement";
  preview.append(previewImage, previewCaption);
  const manualCropButton = document.createElement("button");
  manualCropButton.type = "button";
  manualCropButton.className = "secondary-button crop-manual-button";
  manualCropButton.textContent = "Recadrer manuellement";
  manualCropButton.hidden = true;
  const manualCrop = document.createElement("div");
  manualCrop.className = "manual-crop";
  manualCrop.hidden = true;
  const cropHint = document.createElement("p");
  cropHint.className = "manual-crop-hint";
  cropHint.textContent = "Faites glisser un côté pour ajuster un bord, ou une poignée d’angle pour ajuster deux côtés. Déplacez l’intérieur pour repositionner le cadre.";
  const cropCanvas = document.createElement("canvas");
  cropCanvas.className = "manual-crop-canvas";
  cropCanvas.setAttribute("aria-label", "Zone de recadrage avec côtés et coins déplaçables");
  const cropError = document.createElement("p");
  cropError.className = "form-error";
  cropError.hidden = true;
  cropError.setAttribute("role", "alert");
  const cropActions = document.createElement("div");
  cropActions.className = "manual-crop-actions";
  const cancelCropButton = document.createElement("button");
  cancelCropButton.type = "button";
  cancelCropButton.className = "secondary-button";
  cancelCropButton.textContent = "Annuler";
  const applyCropButton = document.createElement("button");
  applyCropButton.type = "button";
  applyCropButton.className = "primary-button";
  applyCropButton.textContent = "Appliquer le recadrage";
  applyCropButton.disabled = true;
  cropActions.append(cancelCropButton, applyCropButton);
  manualCrop.append(cropHint, cropCanvas, cropError, cropActions);
  actions.append(cameraButton, uploadButton, cameraInput, uploadInput);
  upload.append(icon, copy, actions);
  field.append(label, upload, preview, manualCropButton, manualCrop);
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  let previewUrl = "";
  const clearPreview = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
    previewImage.removeAttribute("src");
    preview.hidden = true;
  };
  const showPreview = file => {
    clearPreview();
    if (!file || !file.type.startsWith("image/")) return;
    previewUrl = URL.createObjectURL(file);
    previewImage.src = previewUrl;
    preview.hidden = false;
  };
  return {
    field,
    inputs: [cameraInput, uploadInput],
    cameraInput,
    status,
    showPreview,
    clearPreview,
    previewImage,
    manualCropButton,
    manualCrop,
    cropCanvas,
    cropError,
    cancelCropButton,
    applyCropButton
  };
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
  let sourceFile = null;
  let photoProcessing = Promise.resolve();
  let photoProcessingError = null;
  let selectionVersion = 0;
  let cropImage = null;
  let cropSelection = null;
  let cropDrag = null;
  const cropContext = photoUpload.cropCanvas.getContext("2d");
  const closeManualCrop = () => {
    if (cropImage) cropImage.close();
    cropImage = null;
    cropSelection = null;
    cropDrag = null;
    photoUpload.cropCanvas.style.pointerEvents = "";
    photoUpload.manualCrop.hidden = true;
    photoUpload.applyCropButton.disabled = true;
    photoUpload.cropCanvas.width = 0;
    photoUpload.cropCanvas.height = 0;
  };
  const drawCropSelection = () => {
    if (!cropImage || !cropContext) return;
    const { width, height } = photoUpload.cropCanvas;
    cropContext.drawImage(cropImage, 0, 0, width, height);
    if (!cropSelection) return;
    const { left, top, right, bottom } = cropSelection;
    const selectionWidth = right - left;
    const selectionHeight = bottom - top;
    cropContext.fillStyle = "rgba(0, 0, 0, 0.42)";
    cropContext.fillRect(0, 0, width, top);
    cropContext.fillRect(0, bottom, width, height - bottom);
    cropContext.fillRect(0, top, left, selectionHeight);
    cropContext.fillRect(right, top, width - right, selectionHeight);
    cropContext.strokeStyle = "#fff";
    cropContext.lineWidth = Math.max(2, width / 500);
    cropContext.strokeRect(left, top, selectionWidth, selectionHeight);
    cropContext.beginPath();
    cropContext.lineWidth = Math.max(1, width / 800);
    for (let division = 1; division < 3; division += 1) {
      const x = left + selectionWidth * division / 3;
      const y = top + selectionHeight * division / 3;
      cropContext.moveTo(x, top);
      cropContext.lineTo(x, bottom);
      cropContext.moveTo(left, y);
      cropContext.lineTo(right, y);
    }
    cropContext.stroke();
    const bounds = photoUpload.cropCanvas.getBoundingClientRect();
    const handleLengthX = Math.max(24, width * 24 / bounds.width);
    const handleLengthY = Math.max(24, height * 24 / bounds.height);
    const handleThicknessX = Math.max(8, width * 8 / bounds.width);
    const handleThicknessY = Math.max(8, height * 8 / bounds.height);
    cropContext.fillStyle = "#fff";
    cropContext.strokeStyle = "#2f6048";
    cropContext.lineWidth = Math.max(2, width / 500);
    [
      [Math.min(right, left + handleThicknessX / 2), top + selectionHeight / 2, handleThicknessX, handleLengthY],
      [Math.max(left, right - handleThicknessX / 2), top + selectionHeight / 2, handleThicknessX, handleLengthY],
      [left + selectionWidth / 2, Math.min(bottom, top + handleThicknessY / 2), handleLengthX, handleThicknessY],
      [left + selectionWidth / 2, Math.max(top, bottom - handleThicknessY / 2), handleLengthX, handleThicknessY]
    ].forEach(([x, y, handleWidth, handleHeight]) => {
      cropContext.fillRect(x - handleWidth / 2, y - handleHeight / 2, handleWidth, handleHeight);
      cropContext.strokeRect(x - handleWidth / 2, y - handleHeight / 2, handleWidth, handleHeight);
    });
    const cornerRadiusX = Math.max(6, width * 6 / bounds.width);
    const cornerRadiusY = Math.max(6, height * 6 / bounds.height);
    cropContext.fillStyle = "#2f6048";
    cropContext.strokeStyle = "#fff";
    [
      [Math.min(right - cornerRadiusX, left + cornerRadiusX), Math.min(bottom - cornerRadiusY, top + cornerRadiusY)],
      [Math.max(left + cornerRadiusX, right - cornerRadiusX), Math.min(bottom - cornerRadiusY, top + cornerRadiusY)],
      [Math.min(right - cornerRadiusX, left + cornerRadiusX), Math.max(top + cornerRadiusY, bottom - cornerRadiusY)],
      [Math.max(left + cornerRadiusX, right - cornerRadiusX), Math.max(top + cornerRadiusY, bottom - cornerRadiusY)]
    ].forEach(([x, y]) => {
      cropContext.beginPath();
      cropContext.arc(x, y, cornerRadiusX, 0, Math.PI * 2);
      cropContext.fill();
      cropContext.stroke();
    });
  };
  const cropPoint = event => {
    const bounds = photoUpload.cropCanvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(photoUpload.cropCanvas.width, (event.clientX - bounds.left) * photoUpload.cropCanvas.width / bounds.width)),
      y: Math.max(0, Math.min(photoUpload.cropCanvas.height, (event.clientY - bounds.top) * photoUpload.cropCanvas.height / bounds.height))
    };
  };
  const selectionIsLargeEnough = selection => {
    if (!selection) return false;
    const minimumWidth = Math.max(20, photoUpload.cropCanvas.width * 0.04);
    const minimumHeight = Math.max(20, photoUpload.cropCanvas.height * 0.04);
    return selection.right - selection.left >= minimumWidth
      && selection.bottom - selection.top >= minimumHeight;
  };
  const cropDragTarget = point => {
    if (!cropSelection) return null;
    const canvas = photoUpload.cropCanvas;
    const bounds = canvas.getBoundingClientRect();
    const hitX = Math.max(18, canvas.width * 18 / bounds.width);
    const hitY = Math.max(18, canvas.height * 18 / bounds.height);
    const { left, top, right, bottom } = cropSelection;
    const cornerHitRadius = 24;
    const corners = [
      { edgeX: "left", edgeY: "top", x: left, y: top },
      { edgeX: "right", edgeY: "top", x: right, y: top },
      { edgeX: "left", edgeY: "bottom", x: left, y: bottom },
      { edgeX: "right", edgeY: "bottom", x: right, y: bottom }
    ];
    const corner = corners
      .map(item => ({
        ...item,
        distance: Math.hypot((point.x - item.x) * bounds.width / canvas.width, (point.y - item.y) * bounds.height / canvas.height)
      }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (corner && corner.distance <= cornerHitRadius) {
      return { mode: "corner", edgeX: corner.edgeX, edgeY: corner.edgeY };
    }
    const edges = [];
    if (point.y >= top - hitY && point.y <= bottom + hitY) {
      edges.push({ mode: "edge", edge: "left", distance: Math.abs(point.x - left), limit: hitX });
      edges.push({ mode: "edge", edge: "right", distance: Math.abs(point.x - right), limit: hitX });
    }
    if (point.x >= left - hitX && point.x <= right + hitX) {
      edges.push({ mode: "edge", edge: "top", distance: Math.abs(point.y - top), limit: hitY });
      edges.push({ mode: "edge", edge: "bottom", distance: Math.abs(point.y - bottom), limit: hitY });
    }
    const closestEdge = edges.sort((a, b) => a.distance - b.distance)[0];
    if (closestEdge && closestEdge.distance <= closestEdge.limit) return closestEdge;
    if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) {
      return { mode: "move" };
    }
    return null;
  };
  const updateCropSelection = event => {
    if (!cropDrag) return;
    const point = cropPoint(event);
    const initial = cropDrag.initial;
    const width = photoUpload.cropCanvas.width;
    const height = photoUpload.cropCanvas.height;
    const minimumWidth = Math.max(20, width * 0.04);
    const minimumHeight = Math.max(20, height * 0.04);
    const deltaX = point.x - cropDrag.start.x;
    const deltaY = point.y - cropDrag.start.y;
    const updated = { ...initial };
    if (cropDrag.mode === "move") {
      const cropWidth = initial.right - initial.left;
      const cropHeight = initial.bottom - initial.top;
      updated.left = Math.max(0, Math.min(width - cropWidth, initial.left + deltaX));
      updated.right = updated.left + cropWidth;
      updated.top = Math.max(0, Math.min(height - cropHeight, initial.top + deltaY));
      updated.bottom = updated.top + cropHeight;
    } else {
      const horizontalEdge = cropDrag.mode === "corner" ? cropDrag.edgeX : cropDrag.edge;
      const verticalEdge = cropDrag.mode === "corner" ? cropDrag.edgeY : cropDrag.edge;
      if (horizontalEdge === "left") {
        updated.left = Math.max(0, Math.min(initial.right - minimumWidth, initial.left + deltaX));
      } else if (horizontalEdge === "right") {
        updated.right = Math.min(width, Math.max(initial.left + minimumWidth, initial.right + deltaX));
      }
      if (verticalEdge === "top") {
        updated.top = Math.max(0, Math.min(initial.bottom - minimumHeight, initial.top + deltaY));
      } else if (verticalEdge === "bottom") {
        updated.bottom = Math.min(height, Math.max(initial.top + minimumHeight, initial.bottom + deltaY));
      }
    }
    cropSelection = updated;
    photoUpload.applyCropButton.disabled = !selectionIsLargeEnough(cropSelection);
    drawCropSelection();
  };
  photoPreviewCleanup = () => {
    selectionVersion += 1;
    closeManualCrop();
    photoUpload.clearPreview();
    photoUpload.manualCropButton.hidden = true;
  };
  photoUpload.previewImage.alt = `Aperçu de l’étiquette de traçabilité pour ${productName}`;
  photoUpload.cropCanvas.addEventListener("pointerdown", event => {
    if (!cropImage || !cropSelection) return;
    event.preventDefault();
    const point = cropPoint(event);
    const target = cropDragTarget(point);
    if (!target) return;
    cropDrag = {
      ...target,
      start: point,
      initial: { ...cropSelection }
    };
    photoUpload.cropCanvas.setPointerCapture(event.pointerId);
    photoUpload.cropError.hidden = true;
    updateCropSelection(event);
  });
  photoUpload.cropCanvas.addEventListener("pointermove", event => {
    if (cropDrag) {
      updateCropSelection(event);
      return;
    }
    const target = cropDragTarget(cropPoint(event));
    photoUpload.cropCanvas.style.cursor = target?.mode === "corner"
      ? (target.edgeX === "left" && target.edgeY === "top")
        || (target.edgeX === "right" && target.edgeY === "bottom")
        ? "nwse-resize" : "nesw-resize"
      : target?.mode === "edge"
        ? target.edge === "left" || target.edge === "right" ? "ew-resize" : "ns-resize"
      : target?.mode === "move" ? "move" : "default";
  });
  photoUpload.cropCanvas.addEventListener("pointerup", event => {
    if (!cropDrag) return;
    updateCropSelection(event);
    cropDrag = null;
  });
  photoUpload.cropCanvas.addEventListener("pointercancel", () => {
    cropDrag = null;
  });
  photoUpload.cancelCropButton.addEventListener("click", () => {
    closeManualCrop();
    photoUpload.manualCropButton.hidden = false;
  });
  photoUpload.manualCropButton.addEventListener("click", async () => {
    const version = selectionVersion;
    try {
      await photoProcessing;
      if (version !== selectionVersion || !selectedFile) return;
      closeManualCrop();
      photoUpload.cropError.hidden = true;
      photoUpload.manualCrop.hidden = false;
      photoUpload.manualCropButton.hidden = true;
      cropImage = await createImageBitmap(sourceFile || selectedFile);
      if (version !== selectionVersion) {
        closeManualCrop();
        return;
      }
      const scale = Math.min(1, 1000 / Math.max(cropImage.width, cropImage.height));
      photoUpload.cropCanvas.width = Math.max(1, Math.round(cropImage.width * scale));
      photoUpload.cropCanvas.height = Math.max(1, Math.round(cropImage.height * scale));
      cropSelection = {
        left: 0,
        top: 0,
        right: photoUpload.cropCanvas.width,
        bottom: photoUpload.cropCanvas.height
      };
      photoUpload.applyCropButton.disabled = false;
      drawCropSelection();
      photoUpload.cropCanvas.scrollIntoView({ block: "center" });
    } catch (error) {
      closeManualCrop();
      if (version !== selectionVersion) return;
      photoUpload.manualCropButton.hidden = false;
      photoUpload.cropError.textContent = `Impossible d’ouvrir l’outil de recadrage. ${error.message}`;
      photoUpload.cropError.hidden = false;
      photoUpload.manualCrop.hidden = false;
    }
  });
  photoUpload.applyCropButton.addEventListener("click", async () => {
    if (!selectionIsLargeEnough(cropSelection) || !selectedFile) return;
    const version = selectionVersion;
    const cropSourceFile = sourceFile || selectedFile;
    photoUpload.applyCropButton.disabled = true;
    photoUpload.cropCanvas.style.pointerEvents = "none";
    photoUpload.cropError.hidden = true;
    try {
      const croppedFile = await cropPhotoToRectangle(
        cropSourceFile,
        cropImage,
        cropSelection,
        photoUpload.cropCanvas.width,
        photoUpload.cropCanvas.height
      );
      if (version !== selectionVersion) return;
      selectedFile = croppedFile;
      photoProcessingError = null;
      photoUpload.showPreview(selectedFile);
      photoUpload.status.textContent = "Recadrage manuel appliqué.";
      photoUpload.manualCropButton.textContent = "Modifier le recadrage";
      closeManualCrop();
      photoUpload.manualCropButton.hidden = false;
      onChange();
    } catch (error) {
      if (version !== selectionVersion) return;
      photoUpload.cropError.textContent = `Impossible de recadrer la photo. ${error.message}`;
      photoUpload.cropError.hidden = false;
      photoUpload.applyCropButton.disabled = false;
      photoUpload.cropCanvas.style.pointerEvents = "";
    }
  });
  photoUpload.inputs.forEach(input => input.addEventListener("change", () => {
    const version = ++selectionVersion;
    closeManualCrop();
    photoUpload.manualCropButton.hidden = true;
    photoUpload.manualCropButton.textContent = "Recadrer manuellement";
    selectedFile = input.files[0] || null;
    sourceFile = selectedFile;
    photoProcessingError = null;
    if (selectedFile) {
      const otherInput = photoUpload.inputs.find(other => other !== input);
      otherInput.value = "";
      photoUpload.showPreview(selectedFile);
      const originalFile = selectedFile;
      if (input === photoUpload.cameraInput) {
        photoUpload.status.textContent = "Détection et compression de l’étiquette…";
        photoProcessing = cropLabelFromPhoto(originalFile).then(result => {
          if (version !== selectionVersion) return;
          selectedFile = result.file;
          photoUpload.showPreview(selectedFile);
          photoUpload.status.textContent = result.cropped
            ? "Étiquette recadrée automatiquement."
            : "Étiquette non détectée · photo complète conservée.";
          photoUpload.manualCropButton.hidden = result.cropped;
        }).catch(async error => {
          if (version !== selectionVersion) return;
          try {
            selectedFile = await compressPhotoToJpeg(originalFile);
            if (version !== selectionVersion) return;
            photoUpload.status.textContent = "Détection impossible · photo complète compressée.";
          } catch (compressionError) {
            if (version !== selectionVersion) return;
            selectedFile = originalFile;
            photoProcessingError = compressionError;
            photoUpload.status.textContent = `Compression impossible : ${compressionError.message}`;
          }
          photoUpload.showPreview(selectedFile);
          photoUpload.manualCropButton.hidden = false;
        });
      } else {
        photoUpload.status.textContent = "Compression de la photo…";
        photoProcessing = compressPhotoToJpeg(originalFile).then(compressedFile => {
          if (version !== selectionVersion) return;
          selectedFile = compressedFile;
          photoUpload.showPreview(selectedFile);
          photoUpload.status.textContent = makePhotoFileName(productName, selectedFile.type);
          photoUpload.manualCropButton.hidden = false;
        }).catch(error => {
          if (version !== selectionVersion) return;
          selectedFile = originalFile;
          photoProcessingError = error;
          photoUpload.status.textContent = `Compression impossible : ${error.message}`;
          photoUpload.manualCropButton.hidden = false;
        });
      }
    } else {
      photoProcessing = Promise.resolve();
      sourceFile = null;
      photoProcessingError = null;
      photoUpload.clearPreview();
      photoUpload.status.textContent = "Compression JPEG haute qualité · 8 Mo maximum après préparation.";
    }
    onChange();
  }));
  return async () => {
    await photoProcessing;
    if (photoProcessingError) throw photoProcessingError;
    return selectedFile;
  };
}

async function cropPhotoToRectangle(file, image, selection, canvasWidth, canvasHeight) {
  const left = Math.max(0, Math.floor(selection.left * image.width / canvasWidth));
  const top = Math.max(0, Math.floor(selection.top * image.height / canvasHeight));
  const right = Math.min(image.width, Math.ceil(selection.right * image.width / canvasWidth));
  const bottom = Math.min(image.height, Math.ceil(selection.bottom * image.height / canvasHeight));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) throw new Error("La zone sélectionnée n’est pas valide.");
  return encodeImageRegionAsJpeg(image, file, left, top, width, height, false);
}

async function encodeImageRegionAsJpeg(image, file, left, top, width, height, keepOriginalIfLarger) {
  const scale = Math.min(1, PHOTO_MAX_DIMENSION / Math.max(width, height));
  const outputWidth = Math.max(1, Math.round(width * scale));
  const outputHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Impossible de préparer la photo.");
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, outputWidth, outputHeight);
  context.drawImage(image, left, top, width, height, 0, 0, outputWidth, outputHeight);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", PHOTO_JPEG_QUALITY));
  if (!blob) throw new Error("Impossible de compresser la photo.");
  if (keepOriginalIfLarger && scale === 1 && blob.size >= file.size) return file;
  return new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
    type: "image/jpeg",
    lastModified: file.lastModified
  });
}

async function compressPhotoToJpeg(file) {
  if (typeof createImageBitmap !== "function") {
    throw new Error("La compression des photos n’est pas prise en charge par ce navigateur.");
  }
  const image = await createImageBitmap(file);
  try {
    return await encodeImageRegionAsJpeg(image, file, 0, 0, image.width, image.height, true);
  } finally {
    image.close();
  }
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
      return {
        file: await encodeImageRegionAsJpeg(image, file, 0, 0, image.width, image.height, true),
        cropped: false
      };
    }

    const paddingX = Math.round(cropWidth * 0.025);
    const paddingY = Math.round(cropHeight * 0.025);
    const sourceLeft = Math.max(0, Math.floor((left - paddingX) / analysisScale));
    const sourceTop = Math.max(0, Math.floor((top - paddingY) / analysisScale));
    const sourceRight = Math.min(image.width, Math.ceil((right + 1 + paddingX) / analysisScale));
    const sourceBottom = Math.min(image.height, Math.ceil((bottom + 1 + paddingY) / analysisScale));
    return {
      file: await encodeImageRegionAsJpeg(
        image,
        file,
        sourceLeft,
        sourceTop,
        sourceRight - sourceLeft,
        sourceBottom - sourceTop,
        false
      ),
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
  clearPhotoPreview();
  elements.backdrop.hidden = true;
  document.body.style.overflow = "";
}

function clearPhotoPreview() {
  if (!photoPreviewCleanup) return;
  photoPreviewCleanup();
  photoPreviewCleanup = null;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2800);
}

elements.search.addEventListener("input", renderProducts);
elements.addProduct.addEventListener("click", () => withAdminAccess(showAddProductForm));
elements.addCategory.addEventListener("click", () => {
  closeMenus();
  withAdminAccess(showAddCategoryForm);
});
elements.manageCategories.addEventListener("click", () => {
  closeMenus();
  withAdminAccess(showManageCategories);
});
elements.filtersButton.addEventListener("click", () => setFilterPanelOpen(elements.filterPanel.hidden));
elements.resetFilters.addEventListener("click", resetFilters);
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
dropdownMenus().forEach(menu => menu.button.addEventListener("click", event => {
  event.stopPropagation();
  setMenuOpen(menu, menu.list.hidden);
}));
document.addEventListener("click", event => {
  dropdownMenus().forEach(menu => {
    if (!menu.list.hidden && !menu.list.contains(event.target)) setMenuOpen(menu, false);
  });
});
document.addEventListener("keydown", event => {
  const openMenu = dropdownMenus().find(menu => !menu.list.hidden);
  if (event.key === "Escape" && openMenu) {
    setMenuOpen(openMenu, false);
    openMenu.button.focus();
    return;
  }
  if (event.key === "Escape" && !elements.backdrop.hidden) closeModal();
  if (event.key === "/" && elements.backdrop.hidden && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    elements.search.focus();
  }
});

window.addEventListener("online", () => {
  if (isAppsScript()) void refreshCloudCatalog();
});

async function initialize() {
  try {
    products = await loadProducts();
    if (isAppsScript()) {
      elements.spreadsheetLink.href = spreadsheetUrl;
      elements.spreadsheetLink.hidden = !spreadsheetUrl;
    } else {
      elements.storageStatus.textContent = "Enregistré sur cet appareil";
      elements.spreadsheetLink.hidden = true;
    }
    renderFilters();
    renderCategorySort();
    renderStatusFilters();
    renderProducts();
    if (isAppsScript()) {
      await updateCloudStorageStatus();
      if (cloudCacheError) {
        showToast(`La copie locale du catalogue est indisponible. ${cloudCacheError}`);
      }
      if (cloudUsingCachedData) {
        void refreshCloudCatalog();
      } else if (cloudConnectionError) {
        showToast(`Connexion à Google indisponible; les données en attente restent sur cet appareil. ${cloudConnectionError}`);
        void syncPendingCloudOperations();
      } else {
        void syncPendingCloudOperations();
      }
    }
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
