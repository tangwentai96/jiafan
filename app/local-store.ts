import type { AppState, Dish, SyncReport } from "./data";

const DB_NAME = "jiafan-local-v1";
const STORE_NAME = "app-data";
const STATE_KEY = "state";
const PREVIOUS_KEY = "previous-state";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readKey<T>(key: string): Promise<T | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const request = tx.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve((request.result as T | undefined) ?? null);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

async function writeKey<T>(key: string, value: T): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadLocalState(): Promise<AppState | null> {
  try {
    return await readKey<AppState>(STATE_KEY);
  } catch {
    const fallback = localStorage.getItem(STATE_KEY);
    return fallback ? (JSON.parse(fallback) as AppState) : null;
  }
}

export async function saveLocalState(state: AppState): Promise<void> {
  try {
    await writeKey(STATE_KEY, state);
  } catch {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  }
}

export async function savePreviousState(state: AppState): Promise<void> {
  await writeKey(PREVIOUS_KEY, state);
}

export async function loadPreviousState(): Promise<AppState | null> {
  return readKey<AppState>(PREVIOUS_KEY);
}

function sameDish(a: Dish, b: Dish) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function mergeStates(local: AppState, incoming: AppState) {
  const report: SyncReport = { added: 0, updated: 0, deleted: 0, conflicts: 0 };
  const merged = new Map(local.dishes.map((dish) => [dish.id, dish]));

  for (const nextDish of incoming.dishes) {
    const current = merged.get(nextDish.id);
    if (!current) {
      merged.set(nextDish.id, nextDish);
      if (nextDish.deletedAt) report.deleted += 1;
      else report.added += 1;
      continue;
    }
    if (sameDish(current, nextDish)) continue;
    const currentTime = new Date(current.updatedAt).getTime();
    const nextTime = new Date(nextDish.updatedAt).getTime();
    if (nextTime > currentTime) {
      merged.set(nextDish.id, {
        ...nextDish,
        photo: nextDish.photo || current.photo,
      });
      if (nextDish.deletedAt && !current.deletedAt) report.deleted += 1;
      else report.updated += 1;
    } else if (nextTime === currentTime) {
      report.conflicts += 1;
    }
  }

  const localRound = local.currentRound;
  const incomingRound = incoming.currentRound;
  let currentRound = localRound;
  if (localRound.id === incomingRound.id) {
    const submissions = new Map(
      localRound.submissions.map((submission) => [submission.id, submission]),
    );
    incomingRound.submissions.forEach((submission) => {
      const previous = submissions.get(submission.id);
      if (!previous || submission.createdAt > previous.createdAt) {
        submissions.set(submission.id, submission);
      }
    });
    const incomingIsNewer = incomingRound.updatedAt > localRound.updatedAt;
    currentRound = {
      ...(incomingIsNewer ? incomingRound : localRound),
      localDishIds: localRound.localDishIds,
      submissions: Array.from(submissions.values()),
    };
  } else if (incomingRound.updatedAt > localRound.updatedAt) {
    currentRound = incomingRound;
  }

  const now = new Date().toISOString();
  return {
    state: {
      ...local,
      dishes: Array.from(merged.values()),
      currentRound,
      revision: Math.max(local.revision, incoming.revision) + 1,
      updatedAt: now,
    } satisfies AppState,
    report,
  };
}

export function validateImportedState(value: unknown): value is AppState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AppState>;
  return (
    candidate.schemaVersion === 1 &&
    typeof candidate.householdId === "string" &&
    typeof candidate.deviceId === "string" &&
    Array.isArray(candidate.dishes) &&
    Boolean(candidate.currentRound)
  );
}

