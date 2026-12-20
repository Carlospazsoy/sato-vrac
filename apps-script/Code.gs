const ROOT_FOLDER_NAME_ = "Traçabilité Vrac";
const SPREADSHEET_NAME_ = "Traçabilité Vrac — Suivi";
const TRACE_SHEET_NAME_ = "Traçabilité";
const CATALOG_SHEET_NAME_ = "Catalogue";
const PHOTO_MAX_BYTES_ = 8 * 1024 * 1024;
const TRACE_HEADERS_ = [
  "ID suivi",
  "ID produit",
  "Produit",
  "Catégorie",
  "Créé le",
  "Enregistré le",
  "Boîte terminée",
  "Date de fin",
  "Nom de la photo",
  "ID photo Drive",
  "Lien photo Drive",
  "Plus de boîtes en stock"
];
const CATALOG_HEADERS_ = ["Type", "ID produit", "Nom", "Catégorie", "Créé le"];

function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("Vrac — Traçabilité des produits")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function verifyAdminPassword(adminPassword) {
  requireAdmin_(adminPassword);
  return true;
}

function requireAdmin_(adminPassword) {
  const expected = PropertiesService.getScriptProperties().getProperty("adminPassword");
  if (!expected) {
    throw new Error("Le mot de passe admin n’est pas configuré dans les propriétés du script.");
  }
  if (expected.length < 8) {
    throw new Error("Le mot de passe admin doit contenir au moins 8 caractères.");
  }
  if (typeof adminPassword !== "string" || adminPassword !== expected) {
    throw new Error("Mot de passe incorrect.");
  }
}

function getCloudData(defaultCategories, defaultProducts) {
  const storage = getStorage_();
  const catalog = initializeCatalog_(storage.spreadsheet, defaultCategories, defaultProducts);
  catalog.categories.forEach(category => getCategoryFolder_(storage.rootFolder, category));
  return {
    spreadsheetUrl: storage.spreadsheet.getUrl(),
    traces: readTraces_(storage.sheet),
    categories: catalog.categories,
    products: catalog.products
  };
}

function addCategory(categoryName, adminPassword) {
  requireAdmin_(adminPassword);
  const name = normalizeCatalogName_(categoryName, "Le nom de la catégorie", 80);
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(storage.spreadsheet);
    const catalog = readCatalog_(sheet);
    if (catalog.categories.some(category => category.toLowerCase() === name.toLowerCase())) {
      throw new Error("Cette catégorie existe déjà.");
    }
    appendCatalogRow_(sheet, ["category", "", name, "", ""]);
    return name;
  } finally {
    lock.releaseLock();
  }
}

function addProduct(productName, category, adminPassword) {
  requireAdmin_(adminPassword);
  const name = normalizeCatalogName_(productName, "Le nom du produit", 100);
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(storage.spreadsheet);
    const catalog = readCatalog_(sheet);
    if (catalog.categories.indexOf(category) === -1) throw new Error("Catégorie de produit inconnue.");
    if (catalog.products.some(product => product.category === category
      && product.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("Ce produit existe déjà dans cette catégorie.");
    }
    const highestId = catalog.products.reduce((highest, product) => {
      const match = /^product-(\d+)$/.exec(product.id);
      return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0);
    const product = { id: `product-${highestId + 1}`, category, name, createdAt: new Date().toISOString(), traces: [] };
    appendCatalogRow_(sheet, ["product", product.id, product.name, product.category, product.createdAt]);
    return product;
  } finally {
    lock.releaseLock();
  }
}

function updateCategory(previousName, categoryName, adminPassword) {
  requireAdmin_(adminPassword);
  const oldName = normalizeCatalogName_(previousName, "Le nom de la catégorie", 80);
  const newName = normalizeCatalogName_(categoryName, "Le nom de la catégorie", 80);
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(storage.spreadsheet);
    const catalog = readCatalog_(sheet);
    if (catalog.categories.indexOf(oldName) === -1) throw new Error("Cette catégorie est introuvable.");
    if (catalog.categories.some(category => category !== oldName
      && category.toLowerCase() === newName.toLowerCase())) {
      throw new Error("Cette catégorie existe déjà.");
    }
    const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATALOG_HEADERS_.length);
    const rows = range.getDisplayValues();
    rows.forEach(row => {
      if (row[0] === "category" && row[2] === oldName) row[2] = newName;
      if (row[0] === "product" && row[3] === oldName) row[3] = newName;
    });
    range.setNumberFormat("@");
    range.setValues(rows);
    return newName;
  } finally {
    lock.releaseLock();
  }
}

function updateProduct(productId, productName, category, adminPassword) {
  requireAdmin_(adminPassword);
  if (!/^product-\d+$/.test(productId || "")) throw new Error("Le produit sélectionné est invalide.");
  const name = normalizeCatalogName_(productName, "Le nom du produit", 100);
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(storage.spreadsheet);
    const catalog = readCatalog_(sheet);
    const existing = catalog.products.find(product => product.id === productId);
    if (!existing) throw new Error("Le produit sélectionné est introuvable.");
    if (catalog.categories.indexOf(category) === -1) throw new Error("Catégorie de produit inconnue.");
    if (catalog.products.some(product => product.id !== productId && product.category === category
      && product.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("Ce produit existe déjà dans cette catégorie.");
    }
    const range = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATALOG_HEADERS_.length);
    const rows = range.getDisplayValues();
    const rowIndex = rows.findIndex(row => row[0] === "product" && row[1] === productId);
    if (rowIndex < 0) throw new Error("Le produit sélectionné est introuvable.");
    rows[rowIndex][2] = name;
    rows[rowIndex][3] = category;
    range.setNumberFormat("@");
    range.setValues(rows);
    return { id: productId, name, category, createdAt: existing.createdAt, traces: [] };
  } finally {
    lock.releaseLock();
  }
}

function deleteProduct(productId, adminPassword) {
  requireAdmin_(adminPassword);
  if (!/^product-\d+$/.test(productId || "")) throw new Error("Le produit sélectionné est invalide.");
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(storage.spreadsheet);
    const catalog = readCatalog_(sheet);
    if (!catalog.products.some(product => product.id === productId)) {
      throw new Error("Le produit sélectionné est introuvable.");
    }
    if (readTraces_(storage.sheet).some(trace => trace.productId === productId)) {
      throw new Error("La suppression est bloquée car ce produit possède un historique.");
    }
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATALOG_HEADERS_.length).getDisplayValues();
    const rowIndex = rows.findIndex(row => row[0] === "product" && row[1] === productId);
    if (rowIndex < 0) throw new Error("Le produit sélectionné est introuvable.");
    sheet.deleteRow(rowIndex + 2);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function deleteCategory(categoryName, adminPassword) {
  requireAdmin_(adminPassword);
  const name = normalizeCatalogName_(categoryName, "Le nom de la catégorie", 80);
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(storage.spreadsheet);
    const catalog = readCatalog_(sheet);
    if (catalog.categories.indexOf(name) === -1) throw new Error("Cette catégorie est introuvable.");
    if (catalog.products.some(product => product.category === name)) {
      throw new Error("Supprimez ou déplacez d’abord les produits de cette catégorie.");
    }
    if (readTraces_(storage.sheet).some(trace => trace.category === name)) {
      throw new Error("La catégorie est encore associée à un historique.");
    }
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, CATALOG_HEADERS_.length).getDisplayValues();
    const rowIndex = rows.findIndex(row => row[0] === "category" && row[2] === name);
    if (rowIndex < 0) throw new Error("Cette catégorie est introuvable.");
    sheet.deleteRow(rowIndex + 2);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function getTracePhotoData(traceId) {
  const storage = getStorage_();
  const rowNumber = findTraceRow_(storage.sheet, traceId);
  if (!rowNumber) throw new Error("La fiche de traçabilité est introuvable.");

  const row = storage.sheet.getRange(rowNumber, 1, 1, TRACE_HEADERS_.length).getDisplayValues()[0];
  if (!row[9]) throw new Error("Aucune photo n’est associée à cette fiche.");

  const file = DriveApp.getFileById(row[9]);
  if (file.isTrashed()) throw new Error("La photo n’existe plus dans Google Drive.");
  const blob = file.getBlob();
  const mimeType = blob.getContentType();
  if (["image/jpeg", "image/png", "image/webp"].indexOf(mimeType) === -1) {
    throw new Error("Le format de cette photo n’est pas pris en charge.");
  }
  return `data:${mimeType};base64,${Utilities.base64Encode(blob.getBytes())}`;
}

function addTrace(payload) {
  const lock = LockService.getUserLock();
  lock.waitLock(30000);
  try {
    return addTraceLocked_(payload);
  } finally {
    lock.releaseLock();
  }
}

function addTraceLocked_(payload) {
  const storage = getStorage_();
  const catalog = readCatalog_(getCatalogSheet_(storage.spreadsheet));
  validateTrace_(payload, catalog);
  const existingRowNumber = findTraceRow_(storage.sheet, payload.id);
  if (existingRowNumber) {
    const existingRow = storage.sheet.getRange(existingRowNumber, 1, 1, TRACE_HEADERS_.length).getDisplayValues()[0];
    const expectedStock = payload.outOfStock === true ? "TRUE" : "FALSE";
    if (existingRow[1] === payload.productId
      && existingRow[2] === payload.productName
      && existingRow[3] === payload.category
      && existingRow[5] === payload.recordedOn
      && existingRow[6] === payload.status
      && existingRow[7] === payload.finished
      && existingRow[11] === expectedStock
      && existingRow[9]) {
      return traceFromRow_(existingRow);
    }
    throw new Error("Cette fiche de traçabilité existe déjà.");
  }

  const photoFile = payload.photoDataUrl
    ? createPhotoFile_(payload.category, payload.productName, payload.photoName, payload.photoDataUrl)
    : null;
  const row = [
    payload.id,
    payload.productId,
    payload.productName,
    payload.category,
    payload.createdAt,
    payload.recordedOn,
    payload.status,
    payload.finished,
    photoFile ? photoFile.getName() : "",
    photoFile ? photoFile.getId() : "",
    photoFile ? photoFile.getUrl() : "",
    payload.outOfStock === true ? "TRUE" : "FALSE"
  ];

  try {
    appendTextRow_(storage.sheet, row);
  } catch (error) {
    if (photoFile) photoFile.setTrashed(true);
    throw error;
  }
  return traceFromRow_(row);
}

function finishTrace(productId, traceId, finished, photoDataUrl, photoName, outOfStock) {
  const lock = LockService.getUserLock();
  lock.waitLock(30000);
  try {
    return finishTraceLocked_(productId, traceId, finished, photoDataUrl, photoName, outOfStock);
  } finally {
    lock.releaseLock();
  }
}

function finishTraceLocked_(productId, traceId, finished, photoDataUrl, photoName, outOfStock) {
  if (!isIsoDate_(finished)) throw new Error("La date de fin est invalide.");
  const storage = getStorage_();
  const rowNumber = findTraceRow_(storage.sheet, traceId);
  if (!rowNumber) throw new Error("La fiche de traçabilité est introuvable.");

  const row = storage.sheet.getRange(rowNumber, 1, 1, TRACE_HEADERS_.length).getDisplayValues()[0];
  if (row[1] !== productId) throw new Error("Cette fiche ne correspond pas au produit sélectionné.");
  if (row[6] === "finished") {
    const expectedStock = outOfStock === true ? "TRUE" : "FALSE";
    const storedStock = row[11] ? row[11].toUpperCase() : "TRUE";
    const samePhoto = !photoDataUrl || (row[9] && photoNameMatchesRequest_(row[8], photoName));
    if (row[7] === finished && storedStock === expectedStock && samePhoto) return traceFromRow_(row);
    throw new Error("Ce lot est déjà terminé.");
  }
  if (!photoDataUrl && !row[9]) throw new Error("Une photo de l’étiquette est obligatoire pour terminer cette boîte.");

  const replacement = photoDataUrl
    ? createPhotoFile_(row[3], row[2], photoName, photoDataUrl)
    : null;
  const previousFile = replacement && row[9] ? DriveApp.getFileById(row[9]) : null;
  if (previousFile) previousFile.setTrashed(true);

  const updatedRow = row.slice();
  updatedRow[6] = "finished";
  updatedRow[7] = finished;
  updatedRow[11] = outOfStock === true ? "TRUE" : "FALSE";
  if (replacement) {
    updatedRow[8] = replacement.getName();
    updatedRow[9] = replacement.getId();
    updatedRow[10] = replacement.getUrl();
  }

  try {
    writeTextRow_(storage.sheet, rowNumber, updatedRow);
  } catch (error) {
    if (replacement) replacement.setTrashed(true);
    if (previousFile) previousFile.setTrashed(false);
    throw error;
  }
  return traceFromRow_(updatedRow);
}

function photoNameMatchesRequest_(storedName, requestedName) {
  if (storedName === requestedName) return true;
  const extensionIndex = (requestedName || "").lastIndexOf(".");
  if (extensionIndex < 1) return false;
  const baseName = requestedName.slice(0, extensionIndex);
  const extension = requestedName.slice(extensionIndex);
  const uniqueNamePattern = new RegExp(`^${baseName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(\\d+\\)${extension.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return uniqueNamePattern.test(storedName || "");
}

function deleteTracePhoto(traceId, today) {
  if (!isIsoDate_(today)) throw new Error("La date de suppression est invalide.");
  const storage = getStorage_();
  const rowNumber = findTraceRow_(storage.sheet, traceId);
  if (!rowNumber) throw new Error("La fiche de traçabilité est introuvable.");

  const row = storage.sheet.getRange(rowNumber, 1, 1, TRACE_HEADERS_.length).getDisplayValues()[0];
  if (!row[8] || photoDateFromName_(row[8]) !== today) {
    throw new Error("Seules les photos enregistrées aujourd’hui peuvent être supprimées.");
  }

  const file = row[9] ? DriveApp.getFileById(row[9]) : null;
  if (file) file.setTrashed(true);
  row[8] = "";
  row[9] = "";
  row[10] = "";
  try {
    writeTextRow_(storage.sheet, rowNumber, row);
  } catch (error) {
    if (file) file.setTrashed(false);
    throw error;
  }
  return true;
}

function deleteTrace(productId, traceId, today) {
  if (!isIsoDate_(today)) throw new Error("La date de suppression est invalide.");
  const storage = getStorage_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const rowNumber = findTraceRow_(storage.sheet, traceId);
    if (!rowNumber) throw new Error("La fiche de traçabilité est introuvable.");
    const row = storage.sheet.getRange(rowNumber, 1, 1, TRACE_HEADERS_.length).getDisplayValues()[0];
    if (row[1] !== productId) throw new Error("Cette fiche ne correspond pas au produit sélectionné.");
    if (row[5] !== today) throw new Error("Seuls les suivis créés aujourd’hui peuvent être supprimés.");
    const file = row[9] ? DriveApp.getFileById(row[9]) : null;
    if (file) file.setTrashed(true);
    try {
      storage.sheet.deleteRow(rowNumber);
    } catch (error) {
      if (file) file.setTrashed(false);
      throw error;
    }
    return true;
  } finally {
    lock.releaseLock();
  }
}

function getStorage_() {
  const properties = PropertiesService.getScriptProperties();
  let rootFolder;
  const rootFolderId = properties.getProperty("rootFolderId");
  if (rootFolderId) {
    rootFolder = DriveApp.getFolderById(rootFolderId);
  } else {
    rootFolder = DriveApp.createFolder(ROOT_FOLDER_NAME_);
    properties.setProperty("rootFolderId", rootFolder.getId());
  }

  let spreadsheetId = properties.getProperty("spreadsheetId");
  if (!spreadsheetId) {
    const newSpreadsheet = SpreadsheetApp.create(SPREADSHEET_NAME_);
    DriveApp.getFileById(newSpreadsheet.getId()).moveTo(rootFolder);
    spreadsheetId = newSpreadsheet.getId();
    properties.setProperty("spreadsheetId", spreadsheetId);
  }

  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  let sheet = spreadsheet.getSheetByName(TRACE_SHEET_NAME_);
  if (!sheet) {
    const firstSheet = spreadsheet.getSheets()[0];
    if (firstSheet && firstSheet.getLastRow() === 0) {
      firstSheet.setName(TRACE_SHEET_NAME_);
      sheet = firstSheet;
    } else {
      sheet = spreadsheet.insertSheet(TRACE_SHEET_NAME_);
    }
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, TRACE_HEADERS_.length).setValues([TRACE_HEADERS_]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, TRACE_HEADERS_.length).setFontWeight("bold");
  } else {
    const boxHeader = sheet.getRange(1, 7);
    if (boxHeader.getDisplayValue() === "Produit terminé") {
      boxHeader.setValue("Boîte terminée");
    }

    const stockHeader = sheet.getRange(1, TRACE_HEADERS_.length);
    const existingStockHeader = stockHeader.getDisplayValue();
    if (!existingStockHeader) {
      stockHeader.setValue(TRACE_HEADERS_[TRACE_HEADERS_.length - 1]);
      stockHeader.setNumberFormat("@");
      stockHeader.setFontWeight("bold");
      migrateLegacyStock_(sheet);
    } else if (existingStockHeader !== TRACE_HEADERS_[TRACE_HEADERS_.length - 1]) {
      throw new Error("La structure de la feuille Traçabilité est inattendue.");
    }
  }

  return { rootFolder, spreadsheet, sheet };
}

function migrateLegacyStock_(sheet) {
  const rowCount = sheet.getLastRow() - 1;
  if (rowCount < 1) return;

  const statuses = sheet.getRange(2, 7, rowCount, 1).getDisplayValues();
  const stockValues = statuses.map(row => [row[0] === "finished" ? "TRUE" : "FALSE"]);
  const stockRange = sheet.getRange(2, TRACE_HEADERS_.length, rowCount, 1);
  stockRange.setNumberFormat("@");
  stockRange.setValues(stockValues);
}

function getCatalogSheet_(spreadsheet) {
  let sheet = spreadsheet.getSheetByName(CATALOG_SHEET_NAME_);
  if (!sheet) sheet = spreadsheet.insertSheet(CATALOG_SHEET_NAME_);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, CATALOG_HEADERS_.length).setValues([CATALOG_HEADERS_]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, CATALOG_HEADERS_.length).setFontWeight("bold");
  } else {
    const headerRange = sheet.getRange(1, 1, 1, CATALOG_HEADERS_.length);
    const headers = headerRange.getDisplayValues()[0];
    const lastIndex = CATALOG_HEADERS_.length - 1;
    if (!headers[lastIndex]
      && headers.slice(0, lastIndex).join("|") === CATALOG_HEADERS_.slice(0, lastIndex).join("|")) {
      headerRange.setValues([CATALOG_HEADERS_]);
      headerRange.setFontWeight("bold");
      headers[lastIndex] = CATALOG_HEADERS_[lastIndex];
    }
    if (headers.join("|") !== CATALOG_HEADERS_.join("|")) {
      throw new Error("La structure de la feuille Catalogue est inattendue.");
    }
  }
  return sheet;
}

function initializeCatalog_(spreadsheet, defaultCategories, defaultProducts) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getCatalogSheet_(spreadsheet);
    if (sheet.getLastRow() < 2) {
      const categories = [];
      (Array.isArray(defaultCategories) ? defaultCategories : []).forEach(category => {
        const name = normalizeCatalogName_(category, "Le nom de la catégorie", 80);
        if (!categories.some(existing => existing.toLowerCase() === name.toLowerCase())) categories.push(name);
      });
      const rows = categories.map(category => ["category", "", category, "", ""]);
      (Array.isArray(defaultProducts) ? defaultProducts : []).forEach(product => {
        if (!product || !/^product-\d+$/.test(product.id || "")) {
          throw new Error("Un produit initial du catalogue est invalide.");
        }
        const name = normalizeCatalogName_(product.name, "Le nom du produit", 100);
        if (categories.indexOf(product.category) === -1) {
          throw new Error("La catégorie d’un produit initial est inconnue.");
        }
        rows.push(["product", product.id, name, product.category, product.createdAt || ""]);
      });
      if (rows.length) {
        sheet.getRange(2, 1, rows.length, CATALOG_HEADERS_.length).setNumberFormat("@");
        sheet.getRange(2, 1, rows.length, CATALOG_HEADERS_.length).setValues(rows);
      }
    }
    migrateCatalog_(sheet, defaultCategories);
    return readCatalog_(sheet);
  } finally {
    lock.releaseLock();
  }
}

function migrateCatalog_(sheet, defaultCategories) {
  const legacyCategories = new Set([
    "Boulangerie / Pâtisseries",
    "Flocons / Muesli / Krounchy",
    "Flocons et Mueslis",
    "Biscuits / Chocolats",
    "Biscuits / Chocolat / Sucre",
    "Graines / Légumineuses"
  ]);
  const desiredCategories = [];
  (Array.isArray(defaultCategories) ? defaultCategories : []).forEach(category => {
    const name = normalizeCatalogName_(category, "Le nom de la catégorie", 80);
    if (desiredCategories.indexOf(name) === -1) desiredCategories.push(name);
  });

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    desiredCategories.forEach(category => appendCatalogRow_(sheet, ["category", "", category, "", ""]));
    return;
  }
  const rows = sheet.getRange(2, 1, lastRow - 1, CATALOG_HEADERS_.length).getDisplayValues();
  const categoryRowsToDelete = [];
  const remainingCategories = new Set();
  let changed = false;
  rows.forEach((row, index) => {
    if (row[0] === "category") {
      if (legacyCategories.has(row[2])) {
        categoryRowsToDelete.push(index + 2);
        changed = true;
      } else {
        remainingCategories.add(row[2]);
      }
    } else if (row[0] === "product") {
      const category = migrateProductCategory_(row[3], row[2]);
      if (category !== row[3]) {
        row[3] = category;
        changed = true;
      }
      remainingCategories.add(category);
    }
  });

  if (changed) {
    const range = sheet.getRange(2, 1, rows.length, CATALOG_HEADERS_.length);
    range.setNumberFormat("@");
    range.setValues(rows);
    categoryRowsToDelete.reverse().forEach(rowNumber => sheet.deleteRow(rowNumber));
  }
  desiredCategories.forEach(category => {
    if (!remainingCategories.has(category)) {
      appendCatalogRow_(sheet, ["category", "", category, "", ""]);
      remainingCategories.add(category);
    }
  });
}

function migrateProductCategory_(category, productName) {
  if (category === "Boulangerie / Pâtisseries") return "Boulangerie et pâtisseries";
  if (category === "Flocons / Muesli / Krounchy" || category === "Flocons et Mueslis") {
    return "Flocons et mueslis";
  }
  if (category === "Biscuits / Chocolats") return "Biscuits et chocolats";
  if (category === "Graines / Légumineuses") return "Céréales et graines";
  if (category === "Biscuits / Chocolat / Sucre") {
    return /sucre|bonbon/i.test(productName || "") ? "Sucres" : "Biscuits et chocolats";
  }
  return category;
}

function readCatalog_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { categories: [], products: [] };
  const rows = sheet.getRange(2, 1, lastRow - 1, CATALOG_HEADERS_.length).getDisplayValues();
  const categories = [];
  const products = [];
  rows.forEach(row => {
    if (row[0] === "category" && row[2] && categories.indexOf(row[2]) === -1) {
      categories.push(row[2]);
    } else if (row[0] === "product" && row[1] && row[2] && row[3]) {
      products.push({ id: row[1], name: row[2], category: row[3], createdAt: row[4] || "", traces: [] });
    }
  });
  return { categories, products };
}

function appendCatalogRow_(sheet, values) {
  const range = sheet.getRange(sheet.getLastRow() + 1, 1, 1, CATALOG_HEADERS_.length);
  range.setNumberFormat("@");
  range.setValues([values]);
}

function normalizeCatalogName_(value, label, maxLength) {
  if (typeof value !== "string") throw new Error(`${label} est invalide.`);
  const name = value.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!name || name.length > maxLength || /[\u0000-\u001f]/.test(name)) {
    throw new Error(`${label} est invalide.`);
  }
  return name;
}

function getCategoryFolder_(rootFolder, category) {
  const properties = PropertiesService.getScriptProperties();
  const propertyKey = `categoryFolder_${category}`;
  const folderId = properties.getProperty(propertyKey);
  if (folderId) return DriveApp.getFolderById(folderId);

  const folderName = category.replace(/\s*\/\s*/g, " - ");
  const folder = rootFolder.createFolder(folderName);
  properties.setProperty(propertyKey, folder.getId());
  return folder;
}

function createPhotoFile_(category, productName, photoName, photoDataUrl) {
  validatePhotoName_(productName, photoName);
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(photoDataUrl);
  if (!match) throw new Error("Le fichier doit être une image JPG, PNG ou WEBP.");
  const bytes = Utilities.base64Decode(match[2]);
  if (bytes.length > PHOTO_MAX_BYTES_) throw new Error("La photo dépasse la taille maximale de 8 Mo.");

  const expectedExtension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[match[1]];
  if (!photoName.endsWith(`.${expectedExtension}`)) throw new Error("Le nom de la photo ne correspond pas à son format.");
  const folder = getCategoryFolder_(
    DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty("rootFolderId")),
    category
  );
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const uniqueName = uniquePhotoName_(folder, photoName);
    const blob = Utilities.newBlob(bytes, match[1], uniqueName);
    return folder.createFile(blob);
  } finally {
    lock.releaseLock();
  }
}

function validateTrace_(payload, catalog) {
  if (!payload || !/^[a-zA-Z0-9_-]+$/.test(payload.id || "")) {
    throw new Error("L’identifiant du suivi est invalide.");
  }
  const product = catalog.products.find(item => item.id === payload.productId);
  if (!/^product-\d+$/.test(payload.productId || "") || !product) {
    throw new Error("Le produit sélectionné est invalide.");
  }
  if (product.name !== payload.productName || product.category !== payload.category) {
    throw new Error("Les informations du produit sélectionné sont invalides.");
  }
  if (catalog.categories.indexOf(payload.category) === -1) throw new Error("Catégorie de produit inconnue.");
  if (!isIsoDate_(payload.recordedOn) || !payload.createdAt) throw new Error("La date du suivi est invalide.");
  if (payload.status !== "open" && payload.status !== "finished") throw new Error("L’état du suivi est invalide.");
  if (!isIsoDate_(payload.finished)) {
    throw new Error("La date de fin est obligatoire pour enregistrer ce suivi.");
  }
  if (!payload.photoDataUrl) throw new Error("Une photo de l’étiquette est obligatoire pour enregistrer ce suivi.");
  if (!payload.photoName) throw new Error("Le nom de la photo est manquant.");
}

function validatePhotoName_(productName, photoName) {
  const productPart = productName.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  const escapedProductPart = productPart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const productFirstPattern = new RegExp(`^${escapedProductPart}_\\d{4}-\\d{2}-\\d{2}(?:_\\d{6})?\\.(jpg|png|webp)$`);
  const legacyPattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}_${escapedProductPart}\\.(jpg|png|webp)$`);
  if (!productFirstPattern.test(photoName || "") && !legacyPattern.test(photoName || "")) {
    throw new Error("Le nom de la photo est invalide.");
  }
}

function uniquePhotoName_(folder, requestedName) {
  const extensionIndex = requestedName.lastIndexOf(".");
  const baseName = requestedName.slice(0, extensionIndex);
  const extension = requestedName.slice(extensionIndex);
  let candidate = requestedName;
  let suffix = 1;
  while (folder.getFilesByName(candidate).hasNext()) {
    candidate = `${baseName} (${suffix})${extension}`;
    suffix += 1;
  }
  return candidate;
}

function photoDateFromName_(photoName) {
  const legacyMatch = /^(\d{4}-\d{2}-\d{2})_/.exec(photoName || "");
  if (legacyMatch) return legacyMatch[1];
  const currentMatch = /_(\d{4}-\d{2}-\d{2})(?:_\d{6})?(?: \(\d+\))?\.(?:jpg|png|webp)$/.exec(photoName || "");
  return currentMatch ? currentMatch[1] : "";
}

function isIsoDate_(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function appendTextRow_(sheet, values) {
  const rowNumber = sheet.getLastRow() + 1;
  writeTextRow_(sheet, rowNumber, values);
}

function writeTextRow_(sheet, rowNumber, values) {
  const row = sheet.getRange(rowNumber, 1, 1, TRACE_HEADERS_.length);
  row.setNumberFormat("@");
  row.setValues([values]);
}

function findTraceRow_(sheet, traceId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
  const index = ids.findIndex(row => row[0] === traceId);
  return index < 0 ? null : index + 2;
}

function readTraces_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  return sheet.getRange(2, 1, lastRow - 1, TRACE_HEADERS_.length)
    .getDisplayValues()
    .filter(row => row[0])
    .map(traceFromRow_);
}

function traceFromRow_(row) {
  const outOfStock = row[11]
    ? row[11].toUpperCase() === "TRUE"
    : row[6] === "finished";
  return {
    id: row[0],
    productId: row[1],
    productName: row[2],
    category: row[3],
    createdAt: row[4],
    recordedOn: row[5],
    status: row[6],
    finished: row[7],
    outOfStock,
    photoName: row[8],
    drivePhotoId: row[9],
    drivePhotoUrl: row[10]
  };
}
