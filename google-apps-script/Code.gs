const STATE_SHEET = '家庭数据';
const DISH_SHEET = '菜库索引';
const ARCHIVE_SHEET = '菜单归档';
const PHOTO_FOLDER = '咱家开饭-菜品照片';
const CHUNK_SIZE = 45000;
const SCHEMA_VERSION = '3';

function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  setupSheets_(book);
  PropertiesService.getScriptProperties().setProperty('JIAFAN_SCHEMA_VERSION', SCHEMA_VERSION);
  return '初始化完成，可以部署为网页应用。';
}

function setupSheets_(book) {
  ensureSheet_(book, STATE_SHEET, [
    '家庭码', '云端版本', '更新时间', '厨师密钥摘要', '分块序号', '数据分块',
    '家人密钥摘要', '点餐密钥摘要',
  ]);
  ensureSheet_(book, DISH_SHEET, ['家庭码', '菜品编号', '菜名', '分类', '用时', '难度', '标签', '照片链接', '更新时间', '已删除']);
  ensureSheet_(book, ARCHIVE_SHEET, ['家庭码', '菜单编号', '日期', '标题', '状态', '菜品', '备注', '更新时间']);
}

function ensureSetup_(book) {
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('JIAFAN_SCHEMA_VERSION') === SCHEMA_VERSION) return;
  const ready = book.getSheetByName(STATE_SHEET) &&
    book.getSheetByName(DISH_SHEET) &&
    book.getSheetByName(ARCHIVE_SHEET);
  if (!ready) setupSheets_(book);
  properties.setProperty('JIAFAN_SCHEMA_VERSION', SCHEMA_VERSION);
}

function doGet() {
  return json_({ ok: true, service: '咱家开饭 Google Sheet 同步服务', version: 3 });
}

function doPost(event) {
  try {
    const body = JSON.parse(event && event.postData && event.postData.contents || '{}');
    if (body.action !== 'sync') throw new Error('不支持的操作');
    return json_(sync_(body));
  } catch (error) {
    return json_({ ok: false, error: error && error.message ? error.message : String(error) });
  }
}

function sync_(body) {
  const familyId = cleanId_(body.familyId);
  const accessKey = String(body.familyKey || '').trim();
  const incoming = body.state;
  const pullOnly = body.pullOnly === true;
  if (!familyId) throw new Error('家庭码不能为空');
  if (accessKey.length < 8) throw new Error('同步密钥至少需要 8 个字符');
  if (!incoming || incoming.schemaVersion !== 1 || !Array.isArray(incoming.dishes) || !incoming.currentRound) {
    throw new Error('应用数据格式不正确');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    ensureSetup_(book);
    const storedRecord = readFamily_(book, familyId);
    const created = !storedRecord;
    let access;
    if (storedRecord) {
      access = resolveAccess_(storedRecord, accessKey);
    } else {
      access = accessHashes_(accessKey);
      access.role = 'chef';
    }

    const photoResult = !pullOnly && access.role !== 'guest'
      ? movePhotosToDrive_(incoming, familyId)
      : { state: clone_(incoming), uploaded: 0 };
    const merged = storedRecord
      ? (pullOnly ? clone_(storedRecord.state) : mergeState_(storedRecord.state, photoResult.state, access.role))
      : firstState_(photoResult.state);
    const accessUpgraded = Boolean(storedRecord) &&
      (!storedRecord.familyKeyHash || !storedRecord.guestKeyHash);
    const stateChanged = !storedRecord || !sameCloudState_(storedRecord.state, merged);

    if (storedRecord && !accessUpgraded && !stateChanged) {
      return {
        ok: true,
        created: false,
        revision: storedRecord.revision,
        role: access.role,
        state: storedRecord.state,
        uploadedPhotos: photoResult.uploaded,
      };
    }

    const revision = storedRecord ? storedRecord.revision + (stateChanged ? 1 : 0) : 1;
    merged.revision = Math.max(Number(merged.revision || 0), revision);
    if (stateChanged) merged.updatedAt = new Date().toISOString();
    writeFamily_(book, familyId, revision, access, merged);
    writeIndexes_(book, familyId, merged);
    return {
      ok: true,
      created: created,
      revision: revision,
      role: access.role,
      state: merged,
      uploadedPhotos: photoResult.uploaded,
    };
  } finally {
    lock.releaseLock();
  }
}

function resolveAccess_(record, accessKey) {
  const keyHash = hash_(accessKey);
  if (record.keyHash === keyHash) {
    const hashes = accessHashes_(accessKey);
    hashes.role = 'chef';
    return hashes;
  }
  if (record.familyKeyHash && record.familyKeyHash === keyHash) {
    return {
      role: 'family',
      keyHash: record.keyHash,
      familyKeyHash: record.familyKeyHash,
      guestKeyHash: record.guestKeyHash || hash_(deriveRoleKey_(accessKey, 'guest')),
    };
  }
  if (record.guestKeyHash && record.guestKeyHash === keyHash) {
    return {
      role: 'guest',
      keyHash: record.keyHash,
      familyKeyHash: record.familyKeyHash,
      guestKeyHash: record.guestKeyHash,
    };
  }
  throw new Error('家庭码或同步密钥不正确');
}

function accessHashes_(chefKey) {
  const familyKey = deriveRoleKey_(chefKey, 'family');
  const guestKey = deriveRoleKey_(familyKey, 'guest');
  return {
    keyHash: hash_(chefKey),
    familyKeyHash: hash_(familyKey),
    guestKeyHash: hash_(guestKey),
  };
}

function deriveRoleKey_(key, role) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    'jiafan:' + role + ':' + key,
    Utilities.Charset.UTF_8,
  );
  return Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, '').slice(0, 24);
}

function sameCloudState_(leftValue, rightValue) {
  if (!leftValue || !rightValue) return false;
  function canonical(value) {
    const state = clone_(value);
    state.deviceId = '';
    state.memberName = '';
    state.revision = 0;
    state.updatedAt = '';
    state.dishes = (state.dishes || []).sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    state.history = (state.history || []).sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    if (state.currentRound) {
      state.currentRound.localDishIds = [];
      state.currentRound.localNote = '';
      state.currentRound.submissions = (state.currentRound.submissions || [])
        .sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    }
    return JSON.stringify(state);
  }
  return canonical(leftValue) === canonical(rightValue);
}

function firstState_(incoming) {
  const state = clone_(incoming);
  state.currentRound.collectorDeviceId = state.currentRound.collectorDeviceId || state.deviceId;
  state.currentRound.localDishIds = [];
  state.currentRound.localNote = '';
  state.deviceId = '';
  state.memberName = '';
  return state;
}

function mergeState_(storedValue, incomingValue, role) {
  const stored = clone_(storedValue);
  const incoming = clone_(incomingValue);
  const incomingDeviceId = String(incoming.deviceId || '');
  const dishes = mergeDishes_(stored.dishes || [], incoming.dishes || [], role);
  const incomingNewer = String(incoming.updatedAt || '') >= String(stored.updatedAt || '');

  let currentRound = clone_(stored.currentRound);
  if (role === 'chef' && incoming.currentRound && (
    incoming.currentRound.id !== stored.currentRound.id ||
    String(incoming.currentRound.updatedAt || '') >= String(stored.currentRound.updatedAt || '')
  )) {
    currentRound = clone_(incoming.currentRound);
  }

  if (stored.currentRound && incoming.currentRound && stored.currentRound.id === incoming.currentRound.id) {
    currentRound.submissions = mergeSubmissions_(
      stored.currentRound,
      incoming.currentRound,
      incomingDeviceId,
      role,
      stored.currentRound.status,
      dishes,
    );
  }
  currentRound.localDishIds = [];
  currentRound.localNote = '';
  currentRound.collectorDeviceId = role === 'chef'
    ? (currentRound.collectorDeviceId || incomingDeviceId || stored.currentRound.collectorDeviceId)
    : stored.currentRound.collectorDeviceId;

  return {
    schemaVersion: 1,
    householdId: stored.householdId || incoming.householdId,
    householdName: role === 'chef' && incomingNewer ? incoming.householdName : stored.householdName,
    deviceId: '',
    memberName: '',
    dishes: dishes,
    currentRound: currentRound,
    history: role === 'chef' && incomingNewer ? (incoming.history || []) : (stored.history || []),
    revision: Math.max(Number(stored.revision || 0), Number(incoming.revision || 0)) + 1,
    updatedAt: new Date().toISOString(),
  };
}

function mergeDishes_(storedDishes, incomingDishes, role) {
  const dishes = {};
  storedDishes.forEach(function (dish) { dishes[dish.id] = dish; });
  if (role === 'guest') return Object.keys(dishes).map(function (id) { return dishes[id]; });

  incomingDishes.forEach(function (dishValue) {
    if (!dishValue || !dishValue.id) return;
    const previous = dishes[dishValue.id];
    const dish = clone_(dishValue);
    if (role === 'family') {
      if (previous && previous.deletedAt) dish.deletedAt = previous.deletedAt;
      else if (dish.deletedAt) delete dish.deletedAt;
      if (!previous && dishValue.deletedAt) return;
    }
    if (!previous || String(dish.updatedAt || '') >= String(previous.updatedAt || '')) dishes[dish.id] = dish;
  });
  return Object.keys(dishes).map(function (id) { return dishes[id]; });
}

function mergeSubmissions_(storedRound, incomingRound, incomingDeviceId, role, roundStatus, dishes) {
  const submissions = {};
  (storedRound.submissions || []).forEach(function (item) { submissions[item.id] = item; });
  if (roundStatus === 'confirmed' && role !== 'chef') {
    return Object.keys(submissions).map(function (id) { return submissions[id]; });
  }
  const activeDishIds = {};
  dishes.forEach(function (dish) { if (!dish.deletedAt) activeDishIds[dish.id] = true; });
  (incomingRound.submissions || []).forEach(function (itemValue) {
    if (!itemValue || !itemValue.id) return;
    if (role !== 'chef' && String(itemValue.deviceId || '') !== incomingDeviceId) return;
    const item = clone_(itemValue);
    item.deviceId = role === 'chef' ? String(item.deviceId || incomingDeviceId) : incomingDeviceId;
    item.id = String(storedRound.id) + ':' + item.deviceId;
    item.member = String(item.member || '家人').trim().slice(0, 12) || '家人';
    item.dishIds = (item.dishIds || []).filter(function (id) { return activeDishIds[id]; });
    item.status = 'submitted';
    item.updatedAt = item.updatedAt || item.createdAt || new Date().toISOString();
    item.createdAt = item.createdAt || item.updatedAt;
    const previous = submissions[item.id];
    const itemTime = String(item.updatedAt || item.createdAt || '');
    const previousTime = previous && String(previous.updatedAt || previous.createdAt || '');
    if (!previous || itemTime >= previousTime) submissions[item.id] = item;
  });
  return Object.keys(submissions).map(function (id) { return submissions[id]; });
}

function movePhotosToDrive_(value, familyId) {
  const state = clone_(value);
  let uploaded = 0;
  const folder = getPhotoFolder_();
  (state.dishes || []).forEach(function (dish) {
    const photo = String(dish.photo || '');
    if (photo.indexOf('data:image/') !== 0) return;
    const match = photo.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) return;
    const extension = match[1].indexOf('png') >= 0 ? 'png' : match[1].indexOf('webp') >= 0 ? 'webp' : 'jpg';
    const blob = Utilities.newBlob(Utilities.base64Decode(match[2]), match[1], familyId + '-' + dish.id + '.' + extension);
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    dish.photo = 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1200';
    uploaded += 1;
  });
  return { state: state, uploaded: uploaded };
}

function getPhotoFolder_() {
  const folders = DriveApp.getFoldersByName(PHOTO_FOLDER);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(PHOTO_FOLDER);
}

function readFamily_(book, familyId) {
  const sheet = book.getSheetByName(STATE_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 8).getValues()
    .filter(function (row) { return cleanId_(row[0]) === familyId; })
    .sort(function (a, b) { return Number(a[4]) - Number(b[4]); });
  if (!rows.length) return null;
  return {
    revision: Number(rows[0][1] || 0),
    keyHash: String(rows[0][3] || ''),
    familyKeyHash: String(rows[0][6] || ''),
    guestKeyHash: String(rows[0][7] || ''),
    state: JSON.parse(rows.map(function (row) { return String(row[5] || ''); }).join('')),
  };
}

function writeFamily_(book, familyId, revision, access, state) {
  const sheet = book.getSheetByName(STATE_SHEET);
  deleteFamilyRows_(sheet, familyId);
  const json = JSON.stringify(state);
  const rows = [];
  for (let offset = 0, index = 0; offset < json.length; offset += CHUNK_SIZE, index += 1) {
    rows.push([
      familyId, revision, state.updatedAt, access.keyHash, index, json.slice(offset, offset + CHUNK_SIZE),
      access.familyKeyHash, access.guestKeyHash,
    ]);
  }
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function writeIndexes_(book, familyId, state) {
  const dishSheet = book.getSheetByName(DISH_SHEET);
  deleteFamilyRows_(dishSheet, familyId);
  const dishRows = (state.dishes || []).map(function (dish) {
    return [familyId, dish.id, dish.name, dish.category, dish.minutes, dish.difficulty,
      (dish.tags || []).join('、'), dish.photo || '', dish.updatedAt || '', dish.deletedAt || ''];
  });
  if (dishRows.length) dishSheet.getRange(dishSheet.getLastRow() + 1, 1, dishRows.length, dishRows[0].length).setValues(dishRows);

  const archiveSheet = book.getSheetByName(ARCHIVE_SHEET);
  deleteFamilyRows_(archiveSheet, familyId);
  const names = {};
  (state.dishes || []).forEach(function (dish) { names[dish.id] = dish.name; });
  const archiveRows = (state.history || []).map(function (round) {
    return [familyId, round.id, round.date, round.title, round.status,
      (round.finalDishIds || []).map(function (id) { return names[id] || id; }).join('、'),
      round.note || '', round.updatedAt || ''];
  });
  if (archiveRows.length) archiveSheet.getRange(archiveSheet.getLastRow() + 1, 1, archiveRows.length, archiveRows[0].length).setValues(archiveRows);
}

function deleteFamilyRows_(sheet, familyId) {
  if (!sheet || sheet.getLastRow() < 2) return;
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if (cleanId_(values[index][0]) === familyId) sheet.deleteRow(index + 2);
  }
}

function ensureSheet_(book, name, headers) {
  const sheet = book.getSheetByName(name) || book.insertSheet(name);
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#f5dfd7');
  return sheet;
}

function hash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(function (byte) { return ('0' + ((byte + 256) % 256).toString(16)).slice(-2); })
    .join('');
}

function cleanId_(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
}

function clone_(value) {
  return JSON.parse(JSON.stringify(value));
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
