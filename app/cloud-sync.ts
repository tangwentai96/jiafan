import type { AppState } from "./data";
import { isWechatBrowser } from "./browser-compat";

const CONFIG_KEY = "jiafan-google-sync-v1";
const INVITE_HASH_KEY = "join";

export type CloudRole = "chef" | "family" | "guest";

export type CloudConfig = {
  scriptUrl: string;
  familyId: string;
  familyKey: string;
  enabled: boolean;
  role: CloudRole;
  pullOnly?: boolean;
};

export type CloudSyncResult = {
  created: boolean;
  revision: number;
  role: CloudRole;
  state: AppState;
  uploadedPhotos?: number;
};

type CloudResponse = {
  ok: boolean;
  error?: string;
  created?: boolean;
  revision?: number;
  role?: CloudRole;
  state?: AppState;
  uploadedPhotos?: number;
};

type InvitePayload = {
  s?: string;
  i?: string;
  k?: string;
  r?: CloudRole;
};

function fallbackConfig(): CloudConfig {
  return { scriptUrl: "", familyId: "", familyKey: "", enabled: false, role: "chef" };
}

function decodeInvite(token: string): InvitePayload {
  const normalized = token.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return JSON.parse(atob(padded)) as InvitePayload;
}

export function loadCloudConfig(): CloudConfig {
  const fallback = fallbackConfig();
  try {
    const inviteToken = new URLSearchParams(window.location.hash.slice(1)).get(INVITE_HASH_KEY);
    if (inviteToken) {
      try {
        const invited = decodeInvite(inviteToken);
        const scriptUrl = String(invited.s || "");
        const familyId = String(invited.i || "");
        const familyKey = String(invited.k || "");
        const role = invited.r === "family" ? "family" : "guest";
        if (
          /^https:\/\/script\.google\.com\/macros\/s\//i.test(scriptUrl) &&
          familyId.length > 0 && familyKey.length >= 8
        ) {
          const config: CloudConfig = {
            scriptUrl,
            familyId: familyId.toUpperCase(),
            familyKey,
            enabled: true,
            role,
            pullOnly: true,
          };
          localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
          // Keep the invitation token in WeChat so “Open in browser” carries
          // the same role into Chrome/the system browser. Normal browsers can
          // remove it after saving the role locally.
          if (!isWechatBrowser()) {
            window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
          }
          return config;
        }
      } catch {
        // A damaged invitation must not overwrite a valid device configuration.
      }
    }
    const saved = localStorage.getItem(CONFIG_KEY);
    if (!saved) return fallback;
    const parsed = JSON.parse(saved) as Partial<CloudConfig>;
    return {
      ...fallback,
      ...parsed,
      // Configurations created before roles existed contain the chef key.
      role: parsed.role || "chef",
    };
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

async function deriveRoleKey(key: string, role: "family" | "guest") {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`jiafan:${role}:${key}`),
  );
  const bytes = new Uint8Array(digest);
  let binary = "";
  bytes.forEach((value) => { binary += String.fromCharCode(value); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "").slice(0, 24);
}

export async function createRoleInviteLink(config: CloudConfig, role: "family" | "guest") {
  let accessKey = config.familyKey.trim();
  if (role === "family") {
    if (config.role !== "chef") throw new Error("只有厨师可以邀请家人编辑菜谱");
    accessKey = await deriveRoleKey(accessKey, "family");
  } else if (config.role === "chef") {
    accessKey = await deriveRoleKey(await deriveRoleKey(accessKey, "family"), "guest");
  } else if (config.role === "family") {
    accessKey = await deriveRoleKey(accessKey, "guest");
  }
  const payload = btoa(JSON.stringify({
    s: config.scriptUrl.trim(),
    i: config.familyId.trim().toUpperCase(),
    k: accessKey,
    r: role,
  })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = `${INVITE_HASH_KEY}=${payload}`;
  return url.toString();
}

export function createCurrentRoleInviteLink(config: CloudConfig) {
  if (config.role === "chef") {
    throw new Error("厨师权限不能通过链接转移");
  }
  const payload = btoa(JSON.stringify({
    s: config.scriptUrl.trim(),
    i: config.familyId.trim().toUpperCase(),
    k: config.familyKey.trim(),
    r: config.role,
  })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = `${INVITE_HASH_KEY}=${payload}`;
  return url.toString();
}

function cloudState(state: AppState): AppState {
  return JSON.parse(JSON.stringify(state)) as AppState;
}

export function applyCloudState(local: AppState, cloud: AppState): AppState {
  const sameRound = local.currentRound.id === cloud.currentRound.id;
  return {
    ...cloud,
    deviceId: local.deviceId,
    memberName: local.memberName,
    currentRound: {
      ...cloud.currentRound,
      localDishIds: sameRound ? local.currentRound.localDishIds : [],
      localNote: sameRound ? (local.currentRound.localNote || "") : "",
    },
  };
}

export async function syncWithCloud(config: CloudConfig, state: AppState): Promise<CloudSyncResult> {
  const scriptUrl = config.scriptUrl.trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\//i.test(scriptUrl)) {
    throw new Error("请填写正确的 Google Apps Script 网页应用地址");
  }
  if (!config.familyId.trim() || !config.familyKey.trim()) {
    throw new Error("家庭码和同步密钥不能为空");
  }
  const response = await fetch(scriptUrl, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({
      action: "sync",
      pullOnly: Boolean(config.pullOnly),
      familyId: config.familyId.trim().toUpperCase(),
      familyKey: config.familyKey.trim(),
      state: cloudState(state),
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
    role: payload.role || config.role,
    state: payload.state,
    uploadedPhotos: payload.uploadedPhotos,
  };
}
