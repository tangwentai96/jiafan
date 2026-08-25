import type { AppState } from "./data";
import { isWechatBrowser } from "./browser-compat";

const CONFIG_KEY = "jiafan-google-sync-v1";
const INVITE_HASH_KEY = "join";
const FAMILY_INVITE_HASH_KEY = "f";
const GUEST_INVITE_HASH_KEY = "o";
const DEFAULT_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbzwLm_edX2sTeLeweOF7kVfMgOpmZYzDWxaadDBwhfhofUltS_X67kbxfMpyBWATZs/exec";

export type CloudRole = "chef" | "family" | "guest";

export type CloudConfig = {
  scriptUrl: string;
  familyId: string;
  familyKey: string;
  enabled: boolean;
  role: CloudRole;
  pullOnly?: boolean;
  lastSyncedAt?: string;
  lastSyncedRevision?: number;
  lastSyncedUpdatedAt?: string;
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

function compactInviteFromHash(params: URLSearchParams): InvitePayload | null {
  const familyToken = params.get(FAMILY_INVITE_HASH_KEY);
  const guestToken = params.get(GUEST_INVITE_HASH_KEY);
  const token = familyToken || guestToken;
  if (!token) return null;
  const separator = token.indexOf(".");
  if (separator < 1) return null;
  return {
    s: DEFAULT_SCRIPT_URL,
    i: token.slice(0, separator),
    k: token.slice(separator + 1),
    r: familyToken ? "family" : "guest",
  };
}

function inviteFromHash() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const compact = compactInviteFromHash(params);
  if (compact) return compact;
  const legacyToken = params.get(INVITE_HASH_KEY);
  return legacyToken ? decodeInvite(legacyToken) : null;
}

function setInviteHash(url: URL, config: CloudConfig, accessKey: string, role: "family" | "guest") {
  const scriptUrl = config.scriptUrl.trim().replace(/\/$/, "");
  const familyId = config.familyId.trim().toUpperCase();
  if (scriptUrl === DEFAULT_SCRIPT_URL) {
    url.hash = `${role === "family" ? FAMILY_INVITE_HASH_KEY : GUEST_INVITE_HASH_KEY}=${familyId}.${accessKey}`;
    return;
  }
  const payload = btoa(JSON.stringify({
    s: scriptUrl,
    i: familyId,
    k: accessKey,
    r: role,
  })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  url.hash = `${INVITE_HASH_KEY}=${payload}`;
}

export function loadCloudConfig(): CloudConfig {
  const fallback = fallbackConfig();
  try {
    const savedRaw = localStorage.getItem(CONFIG_KEY);
    const savedParsed = savedRaw ? JSON.parse(savedRaw) as Partial<CloudConfig> : null;
    const savedConfig: CloudConfig | null = savedParsed
      ? {
        ...fallback,
        ...savedParsed,
        // Configurations created before roles existed contain the chef key.
        role: savedParsed.role || "chef",
      }
      : null;
    const invited = inviteFromHash();
    if (invited) {
      try {
        const scriptUrl = String(invited.s || "");
        const familyId = String(invited.i || "");
        const familyKey = String(invited.k || "");
        const role = invited.r === "family" ? "family" : "guest";
        if (
          /^https:\/\/script\.google\.com\/macros\/s\//i.test(scriptUrl) &&
          familyId.length > 0 && familyKey.length >= 8
        ) {
          const normalizedScriptUrl = scriptUrl.trim().replace(/\/$/, "");
          const normalizedFamilyId = familyId.toUpperCase();
          const reusingCachedFamily = Boolean(
            savedConfig?.lastSyncedAt &&
            savedConfig.scriptUrl.trim().replace(/\/$/, "") === normalizedScriptUrl &&
            savedConfig.familyId.trim().toUpperCase() === normalizedFamilyId &&
            savedConfig.familyKey === familyKey &&
            savedConfig.role === role,
          );
          const config: CloudConfig = {
            scriptUrl: normalizedScriptUrl,
            familyId: normalizedFamilyId,
            familyKey,
            enabled: true,
            role,
            pullOnly: !reusingCachedFamily,
            lastSyncedAt: reusingCachedFamily ? savedConfig?.lastSyncedAt : undefined,
            lastSyncedRevision: reusingCachedFamily ? savedConfig?.lastSyncedRevision : undefined,
            lastSyncedUpdatedAt: reusingCachedFamily ? savedConfig?.lastSyncedUpdatedAt : undefined,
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
    return savedConfig || fallback;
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
  const url = new URL(window.location.href);
  url.search = "";
  setInviteHash(url, config, accessKey, role);
  return url.toString();
}

export function createCurrentRoleInviteLink(config: CloudConfig) {
  if (config.role === "chef") {
    throw new Error("厨师权限不能通过链接转移");
  }
  const url = new URL(window.location.href);
  url.search = "";
  setInviteHash(url, config, config.familyKey.trim(), config.role);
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
