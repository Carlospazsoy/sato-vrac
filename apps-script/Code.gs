const ROOT_FOLDER_NAME_ = "Traçabilité Vrac";
const SPREADSHEET_NAME_ = "Traçabilité Vrac — Suivi";
const TRACE_SHEET_NAME_ = "Traçabilité";
const PHOTO_MAX_BYTES_ = 8 * 1024 * 1024;
const CATEGORY_NAMES_ = [
  "Fruits secs",
  "Flocons / Muesli / Krounchy",
  "Biscuits / Chocolat / Sucre",
  "Graines / Légumineuses"
];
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

function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("Vrac — Traçabilité des produits")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function getCloudData() {
  const storage = getStorage_();
  return {
    spreadsheetUrl: storage.spreadsheet.getUrl(),
    traces: readTraces_(storage.sheet)
  };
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
  validateTrace_(payload);
  const storage = getStorage_();
  if (findTraceRow_(storage.sheet, payload.id)) {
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
  if (!isIsoDate_(finished)) throw new Error("La date de fin est invalide.");
  const storage = getStorage_();
  const rowNumber = findTraceRow_(storage.sheet, traceId);
  if (!rowNumber) throw new Error("La fiche de traçabilité est introuvable.");

  const row = storage.sheet.getRange(rowNumber, 1, 1, TRACE_HEADERS_.length).getDisplayValues()[0];
  if (row[1] !== productId) throw new Error("Cette fiche ne correspond pas au produit sélectionné.");
  if (row[6] === "finished") throw new Error("Ce lot est déjà terminé.");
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

  CATEGORY_NAMES_.forEach(category => getCategoryFolder_(rootFolder, category));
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

function getCategoryFolder_(rootFolder, category) {
  if (CATEGORY_NAMES_.indexOf(category) === -1) throw new Error("Catégorie de produit inconnue.");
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

function validateTrace_(payload) {
  if (!payload || !/^[a-zA-Z0-9_-]+$/.test(payload.id || "")) {
    throw new Error("L’identifiant du suivi est invalide.");
  }
  if (!/^product-\d+$/.test(payload.productId || "") || !payload.productName) {
    throw new Error("Le produit sélectionné est invalide.");
  }
  if (CATEGORY_NAMES_.indexOf(payload.category) === -1) throw new Error("Catégorie de produit inconnue.");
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
