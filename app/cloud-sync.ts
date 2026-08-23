import type { AppState, OrderSubmission } from "./data";

const CONFIG_KEY = "jiafan-google-sync-v1";
const INVITE_HASH_KEY = "family";

export type CloudConfig = {
  scriptUrl: string;
  familyId: string;
  familyKey: string;
  enabled: boolean;
};

export type CloudSyncResult = {
  created: boolean;
  revision: number;
  state: AppState;
  uploadedPhotos?: number;
};

export type CloudSyncOptions = {
  claimCollector?: boolean;
};

type CloudResponse = {
  ok: boolean;
  error?: string;
  created?: boolean;
  revision?: number;
  state?: AppState;
  uploadedPhotos?: number;
};

export function loadCloudConfig(): CloudConfig {
  const fallback: CloudConfig = { scriptUrl: "", familyId: "", familyKey: "", enabled: false };
  try {
    const inviteToken = new URLSearchParams(window.location.hash.slice(1)).get(INVITE_HASH_KEY);
    if (inviteToken) {
      try {
        const normalized = inviteToken.replace(/-/g, "+").replace(/_/g, "/");
        const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
        const invited = JSON.parse(atob(padded)) as { s?: string; i?: string; k?: string };
        const scriptUrl = String(invited.s || "");
        const familyId = String(invited.i || "");
        const familyKey = String(invited.k || "");
        if (
          /^https:\/\/script\.google\.com\/macros\/s\//i.test(scriptUrl) &&
          familyId.length > 0 && familyKey.length >= 8
        ) {
          const config: CloudConfig = {
            scriptUrl,
            familyId: familyId.toUpperCase(),
            familyKey,
            enabled: true,
          };
          localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
          window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
          return config;
        }
      } catch {
        // Ignore a damaged invite and keep any valid configuration already saved on this device.
      }
    }
    const saved = localStorage.getItem(CONFIG_KEY);
    return saved ? { ...fallback, ...(JSON.parse(saved) as Partial<CloudConfig>) } : fallback;
  } catch {
    return fallback;
  }
}

export function saveCloudConfig(config: CloudConfig) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

export function createFamilyId() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

export function createFamilyKey() {
  const values = new Uint32Array(4);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => value.toString(36)).join("").slice(0, 24);
}

export function createFamilyInviteLink(config: CloudConfig) {
  const payload = btoa(JSON.stringify({
    s: config.scriptUrl.trim(),
    i: config.familyId.trim().toUpperCase(),
    k: config.familyKey.trim(),
  })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = `${INVITE_HASH_KEY}=${payload}`;
  return url.toString();
}

function cloudState(state: AppState): AppState {
  const ownSubmission: OrderSubmission = {
    id: `${state.currentRound.id}:${state.deviceId}`,
    deviceId: state.deviceId,
    member: state.memberName.trim() || "家人",
    dishIds: state.currentRound.localDishIds,
    note: state.currentRound.note,
    createdAt: state.currentRound.updatedAt,
  };
  const submissions = state.currentRound.submissions.some((item) => item.id === ownSubmission.id)
    ? state.currentRound.submissions.map((item) => item.id === ownSubmission.id ? ownSubmission : item)
    : [...state.currentRound.submissions, ownSubmission];
  return {
    ...state,
    currentRound: { ...state.currentRound, submissions },
  };
}

export function applyCloudState(local: AppState, cloud: AppState): AppState {
  const sameRound = local.currentRound.id === cloud.currentRound.id;
  return {
    ...cloud,
    deviceId: local.deviceId,
    memberName: local.memberName,
    currentRound: {
      ...cloud.currentRound,
      localDishIds: sameRound ? local.currentRound.localDishIds : cloud.currentRound.localDishIds,
    },
  };
}

export async function syncWithCloud(
  config: CloudConfig,
  state: AppState,
  options: CloudSyncOptions = {},
): Promise<CloudSyncResult> {
  const scriptUrl = config.scriptUrl.trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\//i.test(scriptUrl)) {
    throw new Error("请填写正确的 Google Apps Script 网页应用地址");
  }
  if (!config.familyId.trim() || !config.familyKey.trim()) {
    throw new Error("家庭码和同步密钥不能为空");
  }
  const outgoingState = cloudState(state);
  if (options.claimCollector) {
    const now = new Date().toISOString();
    // The family key is the shared authorization. Present the current collector
    // identity for this one transfer, while assigning the role to this device.
    outgoingState.deviceId = state.currentRound.collectorDeviceId || state.deviceId;
    outgoingState.currentRound.collectorDeviceId = state.deviceId;
    outgoingState.currentRound.updatedAt = now;
    outgoingState.updatedAt = now;
  }
  const response = await fetch(scriptUrl, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({
      action: "sync",
      familyId: config.familyId.trim().toUpperCase(),
      familyKey: config.familyKey.trim(),
      state: outgoingState,
    }),
  });
  if (!response.ok) throw new Error(`同步服务暂时不可用（${response.status}）`);
  const payload = await response.json() as CloudResponse;
  if (!payload.ok || !payload.state || typeof payload.revision !== "number") {
    throw new Error(payload.error || "同步服务返回了无法识别的数据");
  }
  return {
    created: Boolean(payload.created),
    revision: payload.revision,
    state: payload.state,
    uploadedPhotos: payload.uploadedPhotos,
  };
}
