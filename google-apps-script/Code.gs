const STATE_SHEET = '家庭数据';
const DISH_SHEET = '菜库索引';
const ARCHIVE_SHEET = '菜单归档';
const PHOTO_FOLDER = '咱家开饭-菜品照片';
const CHUNK_SIZE = 45000;

function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(book, STATE_SHEET, ['家庭码', '云端版本', '更新时间', '密钥摘要', '分块序号', '数据分块']);
  ensureSheet_(book, DISH_SHEET, ['家庭码', '菜品编号', '菜名', '分类', '用时', '难度', '标签', '照片链接', '更新时间', '已删除']);
  ensureSheet_(book, ARCHIVE_SHEET, ['家庭码', '菜单编号', '日期', '标题', '状态', '菜品', '备注', '更新时间']);
  return '初始化完成，可以部署为网页应用。';
}

function doGet() {
  return json_({ ok: true, service: '咱家开饭 Google Sheet 同步服务', version: 1 });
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
  const familyKey = String(body.familyKey || '').trim();
  const incoming = body.state;
  if (!familyId) throw new Error('家庭码不能为空');
  if (familyKey.length < 8) throw new Error('同步密钥至少需要 8 个字符');
  if (!incoming || incoming.schemaVersion !== 1 || !Array.isArray(incoming.dishes)) {
    throw new Error('应用数据格式不正确');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    setup();
    const storedRecord = readFamily_(book, familyId);
    const keyHash = hash_(familyKey);
    if (storedRecord && storedRecord.keyHash !== keyHash) throw new Error('家庭码或同步密钥不正确');

    const photoResult = movePhotosToDrive_(incoming, familyId);
    const created = !storedRecord;
    if (storedRecord && sameCloudState_(storedRecord.state, photoResult.state)) {
      return {
        ok: true,
        created: false,
        revision: storedRecord.revision,
        state: storedRecord.state,
        uploadedPhotos: photoResult.uploaded,
      };
    }
    const merged = storedRecord
      ? mergeState_(storedRecord.state, photoResult.state, body.claimCollector === true)
      : firstState_(photoResult.state);
    const revision = storedRecord ? storedRecord.revision + 1 : 1;
    merged.revision = Math.max(Number(merged.revision || 0), revision);
    merged.updatedAt = new Date().toISOString();
    writeFamily_(book, familyId, revision, keyHash, merged);
    writeIndexes_(book, familyId, merged);
    return {
      ok: true,
      created: created,
      revision: revision,
      state: merged,
      uploadedPhotos: photoResult.uploaded,
    };
  } finally {
    lock.releaseLock();
  }
}

function sameCloudState_(leftValue, rightValue) {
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
  state.deviceId = '';
  state.memberName = '';
  return state;
}

function mergeState_(storedValue, incomingValue, claimCollector) {
  const stored = clone_(storedValue);
  const incoming = clone_(incomingValue);
  const incomingDeviceId = incoming.deviceId;
  const collectorId = stored.currentRound && stored.currentRound.collectorDeviceId;
  const incomingIsCollector = claimCollector || !collectorId || collectorId === incomingDeviceId;

  if (claimCollector && incoming.currentRound) {
    incoming.currentRound.collectorDeviceId = incomingDeviceId;
    incoming.currentRound.updatedAt = new Date().toISOString();
  }

  const dishes = {};
  (stored.dishes || []).forEach(function (dish) { dishes[dish.id] = dish; });
  (incoming.dishes || []).forEach(function (dish) {
    const previous = dishes[dish.id];
    if (!previous || String(dish.updatedAt || '') >= String(previous.updatedAt || '')) dishes[dish.id] = dish;
  });

  let currentRound = stored.currentRound;
  if (!currentRound || (incomingIsCollector && String(incoming.currentRound.updatedAt || '') >= String(currentRound.updatedAt || ''))) {
    currentRound = incoming.currentRound;
  }
  currentRound = clone_(currentRound);
  if (stored.currentRound && incoming.currentRound && stored.currentRound.id === incoming.currentRound.id) {
    const submissions = {};
    (stored.currentRound.submissions || []).forEach(function (item) { submissions[item.id] = item; });
    (incoming.currentRound.submissions || []).forEach(function (item) {
      const previous = submissions[item.id];
      if (!previous || String(item.createdAt || '') >= String(previous.createdAt || '')) submissions[item.id] = item;
    });
    currentRound.submissions = Object.keys(submissions).map(function (id) { return submissions[id]; });
  }
  currentRound.localDishIds = [];
  currentRound.collectorDeviceId = claimCollector
    ? incomingDeviceId
    : (currentRound.collectorDeviceId || collectorId || incomingDeviceId);

  const incomingNewer = String(incoming.updatedAt || '') >= String(stored.updatedAt || '');
  const state = {
    schemaVersion: 1,
    householdId: stored.householdId || incoming.householdId,
    householdName: incomingIsCollector && incomingNewer ? incoming.householdName : stored.householdName,
    deviceId: '',
    memberName: '',
    dishes: Object.keys(dishes).map(function (id) { return dishes[id]; }),
    currentRound: currentRound,
    history: incomingIsCollector && incomingNewer ? (incoming.history || []) : (stored.history || []),
    revision: Math.max(Number(stored.revision || 0), Number(incoming.revision || 0)) + 1,
    updatedAt: new Date().toISOString(),
  };
  return state;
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
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues()
    .filter(function (row) { return cleanId_(row[0]) === familyId; })
    .sort(function (a, b) { return Number(a[4]) - Number(b[4]); });
  if (!rows.length) return null;
  return {
    revision: Number(rows[0][1] || 0),
    keyHash: String(rows[0][3] || ''),
    state: JSON.parse(rows.map(function (row) { return String(row[5] || ''); }).join('')),
  };
}

function writeFamily_(book, familyId, revision, keyHash, state) {
  const sheet = book.getSheetByName(STATE_SHEET);
  deleteFamilyRows_(sheet, familyId);
  const json = JSON.stringify(state);
  const rows = [];
  for (let offset = 0, index = 0; offset < json.length; offset += CHUNK_SIZE, index += 1) {
    rows.push([familyId, revision, state.updatedAt, keyHash, index, json.slice(offset, offset + CHUNK_SIZE)]);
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
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#f5dfd7');
  }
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
