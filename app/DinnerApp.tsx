"use client";

import JSZip from "jszip";
import QRCode from "qrcode";
import { Capacitor } from "@capacitor/core";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  activeDishes,
  categories,
  createId,
  createInitialState,
  type AppState,
  type Category,
  type Dish,
  type OrderSubmission,
  type SyncReport,
} from "./data";
import {
  loadLocalState,
  loadPreviousState,
  mergeStates,
  saveLocalState,
  savePreviousState,
  validateImportedState,
} from "./local-store";
import {
  applyCloudState,
  createCurrentRoleInviteLink,
  createFamilyId,
  createFamilyKey,
  createRoleInviteLink,
  loadCloudConfig,
  saveCloudConfig,
  syncWithCloud,
  type CloudConfig,
  type CloudRole,
} from "./cloud-sync";
import { copyTextForMobile, isWechatBrowser } from "./browser-compat";

type ViewName = "home" | "library" | "menu" | "archive" | "sync";

type DishDraft = {
  id?: string;
  name: string;
  category: Exclude<Category, "全部">;
  emoji: string;
  accent: string;
  photo?: string;
  minutes: string;
  difficulty: Dish["difficulty"];
  tags: string;
  ingredients: string;
  steps: string;
  note: string;
};

type QrModalState = {
  title: string;
  subtitle: string;
  imageUrl: string;
  filename: string;
};

type PendingImport = {
  incoming: AppState;
  merged: AppState;
  report: SyncReport;
  filename: string;
};

type InvitePayload = {
  type: "jiafan-invite";
  version: 1;
  householdId: string;
  householdName: string;
  collectorDeviceId?: string;
  libraryRevision: number;
  round: {
    id: string;
    title: string;
    date: string;
  };
};

type OrderPayload = {
  type: "jiafan-order";
  version: 1;
  householdId: string;
  householdName: string;
  roundId: string;
  roundTitle: string;
  libraryRevision: number;
  submission: OrderSubmission;
  dishes: Array<{ id: string; name: string }>;
};

type FinalMenuPayload = {
  type: "jiafan-final";
  version: 1;
  householdId: string;
  householdName: string;
  roundId: string;
  roundTitle: string;
  finalDishIds: string[];
  dishes: Array<Pick<Dish, "id" | "name" | "category" | "emoji" | "accent">>;
  updatedAt: string;
};

type DishPayload = {
  type: "jiafan-dish";
  version: 1;
  householdName: string;
  dish: Dish;
};

type QrPayload = InvitePayload | OrderPayload | FinalMenuPayload | DishPayload;

type ScannerZoom = {
  min: number;
  max: number;
  step: number;
  value: number;
};

type ZoomableCameraTrack = MediaStreamTrack & {
  getCapabilities?: () => { zoom?: { min?: number; max?: number; step?: number } };
  getSettings?: () => { zoom?: number };
};

const blankDraft: DishDraft = {
  name: "",
  category: "肉菜",
  emoji: "🍳",
  accent: "#c7553d",
  minutes: "25",
  difficulty: "家常",
  tags: "家常, 下饭",
  ingredients: "",
  steps: "",
  note: "",
};

function formatDay(date: string) {
  const value = new Date(`${date}T12:00:00`);
  return `${value.getMonth() + 1}月${value.getDate()}日`;
}

function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function shareNativeBlob(blob: Blob, filename: string, title: string, text: string) {
  const [{ Directory, Filesystem }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const saved = await Filesystem.writeFile({
    path: filename,
    data: await blobToBase64(blob),
    directory: Directory.Cache,
    recursive: true,
  });
  await Share.share({
    title,
    text,
    files: [saved.uri],
    dialogTitle: "发送给家人",
  });
}

function bumpState(state: AppState, change: Partial<AppState>): AppState {
  return {
    ...state,
    ...change,
    revision: state.revision + 1,
    updatedAt: new Date().toISOString(),
  };
}

function compressPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      const maxEdge = 1200;
      const ratio = Math.min(1, maxEdge / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * ratio));
      canvas.height = Math.max(1, Math.round(image.height * ratio));
      const context = canvas.getContext("2d");
      if (!context) {
        URL.revokeObjectURL(url);
        reject(new Error("无法处理图片"));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.78));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片读取失败"));
    };
    image.src = url;
  });
}

function DishVisual({ dish, compact = false }: { dish: Dish; compact?: boolean }) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const showPhoto = Boolean(dish.photo) && failedPhoto !== dish.photo;
  return (
    <div
      className={`dish-visual ${compact ? "dish-visual--compact" : ""}`}
      style={{ "--dish-accent": dish.accent } as React.CSSProperties}
    >
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={dish.photo}
          alt={`${dish.name}成品`}
          loading="lazy"
          decoding="async"
          onError={() => setFailedPhoto(dish.photo || null)}
        />
      ) : (
        <>
          <span className="dish-orbit" aria-hidden="true" />
          <span className="dish-emoji" aria-hidden="true">
            {dish.emoji}
          </span>
        </>
      )}
    </div>
  );
}

function Sheet({
  children,
  onClose,
  className = "",
  label,
}: {
  children: React.ReactNode;
  onClose: () => void;
  className?: string;
  label: string;
}) {
  return (
    <div className="sheet-layer" role="presentation" onMouseDown={onClose}>
      <section
        className={`sheet ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <button className="sheet-close" onClick={onClose} aria-label="关闭">
          ×
        </button>
        {children}
      </section>
    </div>
  );
}

function EmptyState({ emoji, title, text }: { emoji: string; title: string; text: string }) {
  return (
    <div className="empty-state">
      <span className="empty-emoji" aria-hidden="true">
        {emoji}
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

export default function DinnerApp() {
  const isNativeApp = Capacitor.isNativePlatform();
  const [state, setState] = useState<AppState>(() => createInitialState());
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<ViewName>("home");
  const [category, setCategory] = useState<Category>("全部");
  const [query, setQuery] = useState("");
  const [selectedDishId, setSelectedDishId] = useState<string | null>(null);
  const [editor, setEditor] = useState<DishDraft | null>(null);
  const [recommendationIds, setRecommendationIds] = useState<string[]>([]);
  const [toast, setToast] = useState("");
  const [qrModal, setQrModal] = useState<QrModalState | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerError, setScannerError] = useState("");
  const [scannerZoom, setScannerZoom] = useState<ScannerZoom | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [installHelpOpen, setInstallHelpOpen] = useState(false);
  const [editingFinalMenu, setEditingFinalMenu] = useState(false);
  const [cloudConfig, setCloudConfig] = useState<CloudConfig>(() => loadCloudConfig());
  const [cloudStatus, setCloudStatus] = useState<"off" | "syncing" | "ok" | "error">("off");
  const [cloudMessage, setCloudMessage] = useState("尚未连接 Google Sheet");
  const [deferredInstall, setDeferredInstall] = useState<Event | null>(null);
  const [wechatBrowser] = useState(() => isWechatBrowser());
  const videoRef = useRef<HTMLVideoElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const qrImageInputRef = useRef<HTMLInputElement>(null);
  const cloudSyncingRef = useRef(false);
  const stateRef = useRef(state);
  const lastSyncedStateRef = useRef<{ revision: number; updatedAt: string } | null>(
    typeof cloudConfig.lastSyncedRevision === "number" && cloudConfig.lastSyncedUpdatedAt
      ? { revision: cloudConfig.lastSyncedRevision, updatedAt: cloudConfig.lastSyncedUpdatedAt }
      : null,
  );

  const dishes = useMemo(() => activeDishes(state), [state]);
  const selectedDish = useMemo(
    () => dishes.find((dish) => dish.id === selectedDishId) ?? null,
    [dishes, selectedDishId],
  );
  const chosenDishes = useMemo(
    () => dishes.filter((dish) => state.currentRound.localDishIds.includes(dish.id)),
    [dishes, state.currentRound.localDishIds],
  );

  const submittedOrders = useMemo(
    () => state.currentRound.submissions.filter((submission) => submission.dishIds.length > 0),
    [state.currentRound.submissions],
  );
  const ownSubmission = useMemo(
    () => state.currentRound.submissions.find((submission) => submission.deviceId === state.deviceId),
    [state.currentRound.submissions, state.deviceId],
  );
  const voteRows = useMemo(() => {
    const votes = new Map<string, { dish: Dish; members: string[] }>();
    const addVote = (dishId: string, member: string) => {
      const dish = dishes.find((candidate) => candidate.id === dishId);
      if (!dish) return;
      const previous = votes.get(dishId) ?? { dish, members: [] };
      if (!previous.members.includes(member)) previous.members.push(member);
      votes.set(dishId, previous);
    };
    submittedOrders.forEach((submission) =>
      submission.dishIds.forEach((id) => addVote(id, submission.member)),
    );
    return Array.from(votes.values()).sort(
      (a, b) => b.members.length - a.members.length || a.dish.name.localeCompare(b.dish.name),
    );
  }, [dishes, submittedOrders]);

  const suggestedDishIds = useMemo(() => voteRows.map((row) => row.dish.id), [voteRows]);
  const editableFinalDishIds = useMemo(
    () => (state.currentRound.menuEdited ? state.currentRound.finalDishIds : suggestedDishIds),
    [state.currentRound.finalDishIds, state.currentRound.menuEdited, suggestedDishIds],
  );
  const editableFinalDishes = useMemo(
    () => editableFinalDishIds.map((id) => dishes.find((dish) => dish.id === id)).filter(Boolean) as Dish[],
    [dishes, editableFinalDishIds],
  );
  const cloudRole: CloudRole = cloudConfig.role;
  const isCollector = cloudConfig.enabled
    ? cloudRole === "chef"
    : (!state.currentRound.collectorDeviceId || state.currentRound.collectorDeviceId === state.deviceId);
  const canEditRecipes = !cloudConfig.enabled || cloudRole === "chef" || cloudRole === "family";
  const canDeleteRecipes = !cloudConfig.enabled || cloudRole === "chef";
  const roleLabel = cloudRole === "chef" ? "厨师" : cloudRole === "family" ? "家人" : "点餐者";
  const isEditingFinalMenu = editingFinalMenu && isCollector && state.currentRound.status === "choosing";

  const finalDishes = useMemo(
    () => dishes.filter((dish) => state.currentRound.finalDishIds.includes(dish.id)),
    [dishes, state.currentRound.finalDishIds],
  );

  const filteredDishes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return dishes.filter((dish) => {
      const categoryMatch = category === "全部" || dish.category === category;
      const queryMatch =
        !needle ||
        dish.name.toLowerCase().includes(needle) ||
        dish.tags.some((tag) => tag.toLowerCase().includes(needle)) ||
        dish.ingredients.some((ingredient) => ingredient.name.toLowerCase().includes(needle));
      return categoryMatch && queryMatch;
    });
  }, [category, dishes, query]);

  const recommendations = useMemo(() => {
    const selected = recommendationIds
      .map((id) => dishes.find((dish) => dish.id === id))
      .filter(Boolean) as Dish[];
    return selected.length ? selected : dishes.slice(0, 3);
  }, [dishes, recommendationIds]);

  useEffect(() => {
    void loadLocalState().then((saved) => {
      if (saved && saved.schemaVersion === 1) setState(saved);
      setReady(true);
    });
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => void saveLocalState(state), 250);
    return () => window.clearTimeout(timer);
  }, [ready, state]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const runCloudSync = useCallback(async (config = cloudConfig, silent = false) => {
    if (!config.enabled) return "failed" as const;
    if (cloudSyncingRef.current) return "busy" as const;
    cloudSyncingRef.current = true;
    setCloudStatus("syncing");
    setCloudMessage("正在同步菜库和点餐…");
    try {
      const requestState = stateRef.current;
      const result = await syncWithCloud(config, requestState);
      const localChangedWhileSyncing =
        stateRef.current.revision !== requestState.revision ||
        stateRef.current.updatedAt !== requestState.updatedAt;
      let synchronizedState = stateRef.current;
      if (!localChangedWhileSyncing) {
        const nextState = applyCloudState(stateRef.current, result.state);
        synchronizedState = nextState;
        if (JSON.stringify(nextState) !== JSON.stringify(stateRef.current)) {
          stateRef.current = nextState;
          setState(nextState);
        }
      }
      const syncMarker = localChangedWhileSyncing
        ? null
        : { revision: synchronizedState.revision, updatedAt: synchronizedState.updatedAt };
      if (syncMarker) lastSyncedStateRef.current = syncMarker;
      const markerChanged = Boolean(syncMarker) && (
        config.lastSyncedRevision !== syncMarker?.revision ||
        config.lastSyncedUpdatedAt !== syncMarker?.updatedAt
      );
      const nextConfig = {
        ...config,
        role: result.role,
        pullOnly: false,
        lastSyncedAt: markerChanged || !config.lastSyncedAt ? new Date().toISOString() : config.lastSyncedAt,
        lastSyncedRevision: syncMarker?.revision ?? config.lastSyncedRevision,
        lastSyncedUpdatedAt: syncMarker?.updatedAt ?? config.lastSyncedUpdatedAt,
      };
      if (JSON.stringify(nextConfig) !== JSON.stringify(config)) {
        saveCloudConfig(nextConfig);
        setCloudConfig(nextConfig);
      }
      setCloudStatus("ok");
      setCloudMessage(
        localChangedWhileSyncing
          ? "本机有新修改，将在下一轮继续同步"
          : result.created
            ? "家庭云空间已创建，本机数据已经上传"
            : `${result.role === "chef" ? "厨师" : result.role === "family" ? "家人" : "点餐者"}已同步 · 云端版本 ${result.revision}${result.uploadedPhotos ? ` · 上传 ${result.uploadedPhotos} 张照片` : ""}`,
      );
      if (!silent) {
        setToast(
          localChangedWhileSyncing
            ? "修改已保留，正在继续同步"
            : result.created
              ? "Google Sheet 云同步已启用"
              : "云端数据已同步",
        );
      }
      return localChangedWhileSyncing ? "retry" as const : "done" as const;
    } catch (error) {
      const message = error instanceof Error ? error.message : "同步失败，请稍后重试";
      setCloudStatus("error");
      setCloudMessage(message);
      if (!silent) setToast(message);
      return "failed" as const;
    } finally {
      cloudSyncingRef.current = false;
    }
  }, [cloudConfig]);

  const syncBeforeInvite = async () => {
    const current = stateRef.current;
    const marker = lastSyncedStateRef.current;
    if (marker?.revision === current.revision && marker.updatedAt === current.updatedAt) return true;
    setToast("正在同步最新菜库…");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let waited = 0;
      while (cloudSyncingRef.current && waited < 120) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
        waited += 1;
      }
      if (cloudSyncingRef.current) {
        setToast("菜库仍在同步，请稍后再点一次");
        return false;
      }
      const result = await runCloudSync(cloudConfig, true);
      if (result === "done") return true;
      if (result === "failed") {
        setToast("最新菜库还没同步成功，请检查网络后重试");
        return false;
      }
    }
    setToast("刚刚有新修改，请再点一次分享");
    return false;
  };

  const connectCloud = () => {
    if (cloudConfig.enabled) {
      void runCloudSync(cloudConfig);
      return;
    }
    const nextConfig = {
      ...cloudConfig,
      familyId: cloudConfig.familyId.trim().toUpperCase(),
      familyKey: cloudConfig.familyKey.trim(),
      scriptUrl: cloudConfig.scriptUrl.trim(),
      enabled: true,
      role: "chef" as const,
      pullOnly: false,
      lastSyncedAt: undefined,
      lastSyncedRevision: undefined,
      lastSyncedUpdatedAt: undefined,
    };
    lastSyncedStateRef.current = null;
    saveCloudConfig(nextConfig);
    setCloudConfig(nextConfig);
    void runCloudSync(nextConfig);
  };

  const disconnectCloud = () => {
    const nextConfig = { ...cloudConfig, enabled: false };
    saveCloudConfig(nextConfig);
    setCloudConfig(nextConfig);
    setCloudStatus("off");
    setCloudMessage("已停止云同步，本机数据仍然保留");
  };

  const shareCloudInvite = async (role: "family" | "guest") => {
    try {
      if (!await syncBeforeInvite()) return;
      const url = await createRoleInviteLink(cloudConfig, role);
      const isFamily = role === "family";
      const inviteTitle = isFamily ? "🏠 邀请你加入咱家菜库" : "🥢 来咱家点菜啦";
      const inviteText = isFamily
        ? "点开即可点菜，还可以新增和编辑家里的菜谱。"
        : "点开即可看菜单、查看大家点了什么并直接下单。";
      if (!isWechatBrowser() && navigator.share) {
        try {
          await navigator.share({
            title: inviteTitle,
            text: inviteText,
            url,
          });
          setToast(isFamily ? "家人编辑邀请已分享" : "点餐邀请已分享");
          return;
        } catch (error) {
          if ((error as Error).name === "AbortError") return;
          // Some embedded/system browsers advertise Web Share but reject it.
          // Copying is the reliable fallback for pasting into WeChat.
        }
      }
      await copyTextForMobile(`${inviteTitle}\n${inviteText}\n${url}`);
      setToast(isFamily ? "家人邀请已复制，请粘贴到微信发送" : "点餐链接已复制，请粘贴到微信发送");
    } catch (error) {
      if ((error as Error).name !== "AbortError") setToast("复制失败，请使用下方邀请二维码");
    }
  };

  const copyWechatHandoffLink = async () => {
    try {
      if (!cloudConfig.enabled || cloudRole === "chef") {
        await copyTextForMobile(window.location.href);
        setToast(cloudRole === "chef" ? "已复制网址；厨师需在新浏览器重新连接同步" : "网页地址已复制");
        return;
      }
      await copyTextForMobile(createCurrentRoleInviteLink(cloudConfig));
      setToast(`${roleLabel}身份链接已复制`);
    } catch {
      setToast("复制失败，请使用微信右上角“在浏览器打开”");
    }
  };

  const showCloudInviteQr = async (role: "family" | "guest") => {
    try {
      if (!await syncBeforeInvite()) return;
      const url = await createRoleInviteLink(cloudConfig, role);
      const isFamily = role === "family";
      await showQr(
        isFamily ? "邀请家人编辑菜谱" : "扫码点菜",
        isFamily ? "只发给家人；扫码后可以点菜和编辑菜谱" : "扫码即可看菜单、查看全桌已点并下单",
        url,
        isFamily ? "家人编辑邀请.png" : "咱家点餐码.png",
      );
    } catch (error) {
      setToast(error instanceof Error ? error.message : "邀请二维码生成失败");
    }
  };

  useEffect(() => {
    if (!ready || !cloudConfig.enabled) return;
    const syncNow = () => {
      if (!document.hidden) void runCloudSync(cloudConfig, true);
    };
    const first = window.setTimeout(syncNow, 100);
    const interval = window.setInterval(syncNow, 3000);
    const handleVisibility = () => {
      if (!document.hidden) syncNow();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", syncNow);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", syncNow);
    };
  }, [cloudConfig, ready, runCloudSync]);

  useEffect(() => {
    if (!ready || !cloudConfig.enabled || cloudConfig.pullOnly) return;
    const marker = lastSyncedStateRef.current;
    if (marker?.revision === state.revision && marker.updatedAt === state.updatedAt) return;
    const timer = window.setTimeout(() => void runCloudSync(cloudConfig, true), 700);
    return () => window.clearTimeout(timer);
  }, [cloudConfig, ready, runCloudSync, state.revision, state.updatedAt]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!isNativeApp && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register(new URL("sw.js", document.baseURI).toString()).catch(() => undefined);
    }
    const handler = (event: Event) => {
      event.preventDefault();
      setDeferredInstall(event);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, [isNativeApp]);

  const pickRecommendations = useCallback(() => {
    if (!dishes.length) return;
    const shuffled = [...dishes].sort(() => Math.random() - 0.5);
    const picks: Dish[] = [];
    const preferred = ["肉菜", "素菜", "汤羹"];
    preferred.forEach((target) => {
      const match = shuffled.find(
        (dish) => dish.category === target && !picks.some((picked) => picked.id === dish.id),
      );
      if (match) picks.push(match);
    });
    shuffled.forEach((dish) => {
      if (picks.length < 3 && !picks.some((picked) => picked.id === dish.id)) picks.push(dish);
    });
    setRecommendationIds(picks.map((dish) => dish.id));
  }, [dishes]);

  const updateState = useCallback((recipe: (current: AppState) => AppState) => {
    setState((current) => {
      const nextState = recipe(current);
      stateRef.current = nextState;
      return nextState;
    });
  }, []);

  const toggleDish = useCallback(
    (dishId: string) => {
      updateState((current) => {
        const hasDish = current.currentRound.localDishIds.includes(dishId);
        const now = new Date().toISOString();
        return bumpState(current, {
          currentRound: {
            ...current.currentRound,
            status: "choosing",
            localDishIds: hasDish
              ? current.currentRound.localDishIds.filter((id) => id !== dishId)
              : [...current.currentRound.localDishIds, dishId],
            updatedAt: now,
          },
        });
      });
    },
    [updateState],
  );

  const openNewDish = () => {
    if (!canEditRecipes) {
      setToast("点餐者不能修改家庭菜谱");
      return;
    }
    setEditor({ ...blankDraft });
  };

  const openDishEditor = (dish: Dish) => {
    if (!canEditRecipes) {
      setToast("点餐者只能查看菜谱和点菜");
      return;
    }
    setEditor({
      id: dish.id,
      name: dish.name,
      category: dish.category,
      emoji: dish.emoji,
      accent: dish.accent,
      photo: dish.photo,
      minutes: String(dish.minutes),
      difficulty: dish.difficulty,
      tags: dish.tags.join(", "),
      ingredients: dish.ingredients.map((item) => `${item.name}｜${item.amount}`).join("\n"),
      steps: dish.steps.join("\n"),
      note: dish.note,
    });
    setSelectedDishId(null);
  };

  const saveDish = (event: FormEvent) => {
    event.preventDefault();
    if (!canEditRecipes) {
      setEditor(null);
      setToast("当前身份不能编辑菜谱");
      return;
    }
    if (!editor || !editor.name.trim()) {
      setToast("先给这道菜起个名字");
      return;
    }
    const now = new Date().toISOString();
    const ingredients = editor.ingredients
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, ...amount] = line.split(/[｜|]/);
        return { name: name.trim(), amount: amount.join("｜").trim() || "适量" };
      });
    const steps = editor.steps
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const dish: Dish = {
      id: editor.id ?? createId("dish"),
      name: editor.name.trim(),
      category: editor.category,
      emoji: editor.emoji.trim() || "🍳",
      accent: editor.accent,
      photo: editor.photo,
      minutes: Math.max(1, Number.parseInt(editor.minutes, 10) || 20),
      difficulty: editor.difficulty,
      tags: editor.tags
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
      ingredients,
      steps,
      note: editor.note.trim(),
      updatedAt: now,
    };
    updateState((current) => {
      const exists = current.dishes.some((candidate) => candidate.id === dish.id);
      return bumpState(current, {
        dishes: exists
          ? current.dishes.map((candidate) => (candidate.id === dish.id ? dish : candidate))
          : [dish, ...current.dishes],
      });
    });
    setEditor(null);
    setToast(editor.id ? "菜谱已经更新" : "新菜已经加入菜库");
  };

  const deleteDish = (dish: Dish) => {
    if (!canDeleteRecipes) {
      setToast("只有厨师可以删除菜品");
      return;
    }
    if (!window.confirm(`确定把“${dish.name}”移出菜库吗？备份同步时仍可识别这次删除。`)) return;
    const now = new Date().toISOString();
    updateState((current) =>
      bumpState(current, {
        dishes: current.dishes.map((candidate) =>
          candidate.id === dish.id ? { ...candidate, deletedAt: now, updatedAt: now } : candidate,
        ),
        currentRound: {
          ...current.currentRound,
          localDishIds: current.currentRound.localDishIds.filter((id) => id !== dish.id),
          finalDishIds: current.currentRound.finalDishIds.filter((id) => id !== dish.id),
          updatedAt: now,
        },
      }),
    );
    setSelectedDishId(null);
    setToast("已移出菜库");
  };

  const onPhotoChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !editor) return;
    try {
      const photo = await compressPhoto(file);
      setEditor((current) => (current ? { ...current, photo } : current));
      setToast("照片已压缩并保存在本机");
    } catch {
      setToast("照片处理失败，请换一张试试");
    }
    event.target.value = "";
  };

  const showQr = useCallback(async (title: string, subtitle: string, payload: string, filename: string) => {
    try {
      const imageUrl = await QRCode.toDataURL(payload, {
        // Keep the code visually plain: a centre logo can obscure too many modules
        // when one phone scans another phone's screen.
        // Make the code occupy about the middle of the shared image instead
        // of filling it edge-to-edge, so it fits in another phone's scan box.
        width: 1080,
        margin: 20,
        errorCorrectionLevel: "Q",
        color: { dark: "#000000", light: "#ffffff" },
      });
      setQrModal({ title, subtitle, imageUrl, filename });
    } catch {
      setToast("内容较多，建议改用同步文件发送");
    }
  }, []);

  const showInviteQr = () => {
    if (state.currentRound.collectorDeviceId !== state.deviceId) {
      updateState((current) =>
        bumpState(current, {
          currentRound: { ...current.currentRound, collectorDeviceId: current.deviceId },
        }),
      );
    }
    const payload: InvitePayload = {
      type: "jiafan-invite",
      version: 1,
      householdId: state.householdId,
      householdName: state.householdName,
      collectorDeviceId: state.deviceId,
      libraryRevision: state.revision,
      round: {
        id: state.currentRound.id,
        title: state.currentRound.title,
        date: state.currentRound.date,
      },
    };
    void showQr(
      "邀请家人来点菜",
      "家人用“扫码收单”扫描后，再选择想吃的菜",
      JSON.stringify(payload),
      "今晚点菜邀请.png",
    );
  };

  const inviteToOrder = () => {
    if (cloudConfig.enabled) void showCloudInviteQr("guest");
    else showInviteQr();
  };

  const submitOrder = () => {
    if (!chosenDishes.length) {
      setToast("先选几道想吃的菜");
      return;
    }
    const now = new Date().toISOString();
    const submission: OrderSubmission = {
      id: `${state.currentRound.id}:${state.deviceId}`,
      deviceId: state.deviceId,
      member: state.memberName.trim() || "家人",
      dishIds: chosenDishes.map((dish) => dish.id),
      note: state.currentRound.localNote || "",
      createdAt: ownSubmission?.createdAt || now,
      updatedAt: now,
      status: "submitted",
    };
    updateState((current) => {
      const exists = current.currentRound.submissions.some((item) => item.deviceId === current.deviceId);
      return bumpState(current, {
        currentRound: {
          ...current.currentRound,
          submissions: exists
            ? current.currentRound.submissions.map((item) => item.deviceId === current.deviceId ? submission : item)
            : [...current.currentRound.submissions, submission],
          updatedAt: now,
        },
      });
    });
    setToast(ownSubmission ? "点菜单已更新" : "下单成功，厨师马上能看到");
    if (cloudConfig.enabled) window.setTimeout(() => void runCloudSync(cloudConfig, true), 0);
  };

  const showOrderQr = () => {
    if (!chosenDishes.length) {
      setToast("先选几道想吃的菜");
      return;
    }
    const createdAt = new Date().toISOString();
    const submission: OrderSubmission = {
      id: `${state.currentRound.id}:${state.deviceId}`,
      deviceId: state.deviceId,
      member: state.memberName.trim() || "家人",
      dishIds: chosenDishes.map((dish) => dish.id),
      note: state.currentRound.localNote || "",
      createdAt,
      updatedAt: createdAt,
      status: "submitted",
    };
    const payload: OrderPayload = {
      type: "jiafan-order",
      version: 1,
      householdId: state.householdId,
      householdName: state.householdName,
      roundId: state.currentRound.id,
      roundTitle: state.currentRound.title,
      libraryRevision: state.revision,
      submission,
      dishes: chosenDishes.map((dish) => ({ id: dish.id, name: dish.name })),
    };
    void showQr(
      `${submission.member}的点菜单`,
      `共 ${chosenDishes.length} 道菜，请让主手机扫描`,
      JSON.stringify(payload),
      `${submission.member}的点菜单.png`,
    );
  };

  const showFinalMenuQr = () => {
    if (!finalDishes.length) {
      setToast("先确认今晚菜单");
      return;
    }
    const payload: FinalMenuPayload = {
      type: "jiafan-final",
      version: 1,
      householdId: state.householdId,
      householdName: state.householdName,
      roundId: state.currentRound.id,
      roundTitle: state.currentRound.title,
      finalDishIds: finalDishes.map((dish) => dish.id),
      dishes: finalDishes.map(({ id, name, category: dishCategory, emoji, accent }) => ({
        id,
        name,
        category: dishCategory,
        emoji,
        accent,
      })),
      updatedAt: new Date().toISOString(),
    };
    void showQr(
      "今晚菜单定啦",
      `${finalDishes.map((dish) => dish.name).join("、")}`,
      JSON.stringify(payload),
      "今晚最终菜单.png",
    );
  };

  const showDishQr = (dish: Dish) => {
    const payload: DishPayload = {
      type: "jiafan-dish",
      version: 1,
      householdName: state.householdName,
      dish: { ...dish, photo: undefined },
    };
    void showQr(
      `分享菜谱：${dish.name}`,
      "扫码后可以直接加入对方菜库，照片请使用完整同步文件发送",
      JSON.stringify(payload),
      `${dish.name}-菜谱二维码.png`,
    );
  };

  const showInstallQr = () => {
    void showQr(
      "把应用送给家人",
      "扫码打开后，选择浏览器菜单里的“添加到主屏幕”",
      window.location.href,
      "咱家开饭-安装二维码.png",
    );
  };

  const handleQrText = useCallback(
    (raw: string) => {
      if (/^https?:\/\//i.test(raw)) {
        if (window.confirm("这是一个应用链接，要现在打开吗？")) window.location.href = raw;
        return;
      }
      let payload: QrPayload;
      try {
        payload = JSON.parse(raw) as QrPayload;
      } catch {
        setToast("这个二维码不是“咱家开饭”的数据码");
        return;
      }
      if (!payload || payload.version !== 1 || typeof payload.type !== "string") {
        setToast("暂时无法识别这个二维码版本");
        return;
      }

      if (payload.type === "jiafan-invite") {
        updateState((current) => {
          const now = new Date().toISOString();
          const shouldArchive =
            current.currentRound.id !== payload.round.id &&
            (current.currentRound.localDishIds.length > 0 || current.currentRound.submissions.length > 0);
          return bumpState(current, {
            householdId: payload.householdId,
            householdName: payload.householdName,
            history: shouldArchive
              ? [current.currentRound, ...current.history].slice(0, 20)
              : current.history,
            currentRound: {
              id: payload.round.id,
              title: payload.round.title,
              date: payload.round.date,
              status: "choosing",
              collectorDeviceId: payload.collectorDeviceId,
              localDishIds: [],
              localNote: "",
              submissions: [],
              menuEdited: false,
              finalDishIds: [],
              note: "",
              updatedAt: now,
            },
          });
        });
        setView("library");
        setToast(
          payload.libraryRevision === state.revision
            ? "已加入这轮点餐，开始选菜吧"
            : "已加入点餐；两边菜库版本不同，稍后可同步完整菜库",
        );
        return;
      }

      if (payload.type === "jiafan-order") {
        if (payload.roundId !== state.currentRound.id) {
          setToast("这张点菜单不属于当前这一轮，请先扫描邀请二维码");
          return;
        }
        updateState((current) => {
          const exists = current.currentRound.submissions.some(
            (submission) => submission.id === payload.submission.id,
          );
          const submissions = exists
            ? current.currentRound.submissions.map((submission) =>
                submission.id === payload.submission.id ? payload.submission : submission,
              )
            : [...current.currentRound.submissions, payload.submission];
          return bumpState(current, {
            currentRound: {
              ...current.currentRound,
              collectorDeviceId: current.currentRound.collectorDeviceId ?? current.deviceId,
              submissions,
              updatedAt: new Date().toISOString(),
            },
          });
        });
        setView("menu");
        setToast(`收到 ${payload.submission.member} 的 ${payload.submission.dishIds.length} 道菜`);
        return;
      }

      if (payload.type === "jiafan-final") {
        updateState((current) => {
          const knownIds = new Set(current.dishes.map((dish) => dish.id));
          const placeholders: Dish[] = payload.dishes
            .filter((dish) => !knownIds.has(dish.id))
            .map((dish) => ({
              ...dish,
              minutes: 20,
              difficulty: "家常",
              tags: ["来自家人"],
              ingredients: [],
              steps: ["请通过完整菜库同步包获取详细做法。"],
              note: "",
              updatedAt: payload.updatedAt,
            }));
          return bumpState(current, {
            householdId: payload.householdId,
            householdName: payload.householdName,
            dishes: [...placeholders, ...current.dishes],
            currentRound: {
              ...current.currentRound,
              id: payload.roundId,
              title: payload.roundTitle,
              status: "confirmed",
              finalDishIds: payload.finalDishIds,
              updatedAt: payload.updatedAt,
            },
          });
        });
        setView("menu");
        setToast("最终菜单已经保存");
        return;
      }

      if (payload.type === "jiafan-dish") {
        updateState((current) => {
          const previous = current.dishes.find((dish) => dish.id === payload.dish.id);
          const nextDish = previous
            ? { ...payload.dish, photo: previous.photo || payload.dish.photo }
            : payload.dish;
          return bumpState(current, {
            dishes: previous
              ? current.dishes.map((dish) => (dish.id === payload.dish.id ? nextDish : dish))
              : [nextDish, ...current.dishes],
          });
        });
        setView("library");
        setToast(`“${payload.dish.name}”已经加入菜库`);
      }
    },
    [state.currentRound.id, state.revision, updateState],
  );

  const changeScannerZoom = async (direction: -1 | 1) => {
    const stream = videoRef.current?.srcObject;
    const track = stream instanceof MediaStream
      ? stream.getVideoTracks()[0] as ZoomableCameraTrack | undefined
      : undefined;
    if (!track || !scannerZoom) return;
    const target = Math.min(
      scannerZoom.max,
      Math.max(scannerZoom.min, scannerZoom.value + direction * scannerZoom.step),
    );
    if (target === scannerZoom.value) return;
    try {
      await track.applyConstraints({ advanced: [{ zoom: target } as unknown as MediaTrackConstraintSet] });
      setScannerZoom({ ...scannerZoom, value: target });
    } catch {
      setToast("这台手机的相机暂时不能调整焦距");
    }
  };

  useEffect(() => {
    if (!scannerOpen || !videoRef.current) return;
    let destroyed = false;
    let scanner: { start: () => Promise<void>; destroy: () => void } | null = null;
    setScannerError("");
    setScannerZoom(null);
    void import("qr-scanner")
      .then(async ({ default: QrScanner }) => {
        if (destroyed || !videoRef.current) return;
        scanner = new QrScanner(
          videoRef.current,
          (result) => {
            handleQrText(typeof result === "string" ? result : result.data);
            setScannerOpen(false);
          },
          {
            preferredCamera: "environment",
            returnDetailedScanResult: true,
            // The library defaults to a small centre square. Use the whole
            // camera frame so a nearby phone screen does not get cropped out.
            calculateScanRegion: (video) => {
              const width = video.videoWidth || 1280;
              const height = video.videoHeight || 720;
              const scale = Math.min(1, 960 / Math.max(width, height));
              return {
                x: 0,
                y: 0,
                width,
                height,
                downScaledWidth: Math.round(width * scale),
                downScaledHeight: Math.round(height * scale),
              };
            },
            maxScansPerSecond: 8,
            highlightScanRegion: false,
            highlightCodeOutline: false,
          },
        );
        try {
          await scanner.start();
          const stream = videoRef.current?.srcObject;
          const track = stream instanceof MediaStream
            ? stream.getVideoTracks()[0] as ZoomableCameraTrack | undefined
            : undefined;
          const zoom = (track as unknown as {
            getCapabilities?: () => { zoom?: { min?: number; max?: number; step?: number } };
          } | undefined)?.getCapabilities?.().zoom;
          if (track && zoom && typeof zoom.min === "number" && typeof zoom.max === "number") {
            const settingsZoom = track.getSettings?.().zoom;
            setScannerZoom({
              min: zoom.min,
              max: zoom.max,
              step: zoom.step && zoom.step > 0 ? zoom.step : 0.2,
              value: typeof settingsZoom === "number" ? settingsZoom : zoom.min,
            });
          }
        } catch {
          setScannerError("无法打开相机，可以上传二维码截图识别");
        }
      })
      .catch(() => setScannerError("扫码功能加载失败，请上传二维码截图"));
    return () => {
      destroyed = true;
      scanner?.destroy();
    };
  }, [handleQrText, scannerOpen]);

  const scanQrImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const { default: QrScanner } = await import("qr-scanner");
      const scanOptions = {
        // Scan the complete image at its own resolution; received screenshots
        // often place the code outside the library's usual centre crop.
        scanRegion: null,
        alsoTryWithoutScanRegion: true,
        returnDetailedScanResult: true as const,
      };
      let result;
      try {
        result = await QrScanner.scanImage(file, scanOptions);
      } catch {
        // Some Android WebViews expose a BarcodeDetector that is less reliable
        // for dense screen captures. Retry once with qr-scanner's worker.
        const scannerWithWorkerFallback = QrScanner as unknown as { _disableBarcodeDetector: boolean };
        scannerWithWorkerFallback._disableBarcodeDetector = true;
        result = await QrScanner.scanImage(file, scanOptions);
      }
      handleQrText(typeof result === "string" ? result : result.data);
      setScannerOpen(false);
    } catch {
      setToast("没有在图片里识别到二维码");
    }
    event.target.value = "";
  };

  const exportBackup = async () => {
    const zip = new JSZip();
    const now = new Date();
    zip.file(
      "manifest.json",
      JSON.stringify(
        {
          app: "咱家开饭",
          format: "jiafan-backup",
          schemaVersion: state.schemaVersion,
          householdName: state.householdName,
          exportedAt: now.toISOString(),
          dishCount: dishes.length,
        },
        null,
        2,
      ),
    );
    zip.file("data.json", JSON.stringify(state));
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
    const filename = `${state.householdName}菜库-${now.toISOString().slice(0, 10)}.zip`;
    const file = new File([blob], filename, { type: "application/zip" });
    const shareNavigator = navigator as Navigator & {
      canShare?: (data: ShareData) => boolean;
      share?: (data: ShareData) => Promise<void>;
    };
    try {
      if (isNativeApp) {
        await shareNativeBlob(
          blob,
          filename,
          `${state.householdName}菜库`,
          "用“咱家开饭”的导入功能打开这个菜库同步包",
        );
      } else if (shareNavigator.share && shareNavigator.canShare?.({ files: [file] })) {
        await shareNavigator.share({
          title: `${state.householdName}菜库`,
          text: "用“咱家开饭”的导入功能打开这个菜库同步包",
          files: [file],
        });
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setToast("同步文件已经准备好");
    } catch (error) {
      if ((error as Error).name !== "AbortError") setToast("导出失败，请再试一次");
    }
  };

  const saveQrImage = async () => {
    if (!qrModal) return;
    if (!isNativeApp) {
      const link = document.createElement("a");
      link.href = qrModal.imageUrl;
      link.download = qrModal.filename;
      link.click();
      return;
    }
    try {
      const response = await fetch(qrModal.imageUrl);
      await shareNativeBlob(
        await response.blob(),
        qrModal.filename,
        qrModal.title,
        qrModal.subtitle,
      );
    } catch {
      setToast("二维码发送失败，请让家人直接扫描屏幕");
    }
  };

  const readImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      let raw = "";
      if (file.name.toLowerCase().endsWith(".json")) {
        raw = await file.text();
      } else {
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const entry = zip.file("data.json");
        if (!entry) throw new Error("missing data");
        raw = await entry.async("string");
      }
      const incoming = JSON.parse(raw) as unknown;
      if (!validateImportedState(incoming)) throw new Error("invalid format");
      const { state: merged, report } = mergeStates(state, incoming);
      setPendingImport({ incoming, merged, report, filename: file.name });
    } catch {
      setToast("这个文件不是有效的菜库同步包");
    }
    event.target.value = "";
  };

  const applyImport = async (mode: "merge" | "replace") => {
    if (!pendingImport) return;
    await savePreviousState(state);
    const nextState = mode === "merge"
      ? pendingImport.merged
      : {
        ...cloneState(pendingImport.incoming),
        deviceId: state.deviceId,
        memberName: state.memberName,
        revision: pendingImport.incoming.revision + 1,
        updatedAt: new Date().toISOString(),
      };
    stateRef.current = nextState;
    setState(nextState);
    setPendingImport(null);
    setView("library");
    setToast(mode === "merge" ? "菜库已经合并" : "菜库已经完整替换");
  };

  const restorePrevious = async () => {
    const previous = await loadPreviousState();
    if (!previous) {
      setToast("暂时没有可以恢复的导入前版本");
      return;
    }
    await savePreviousState(state);
    setState(previous);
    setToast("已恢复到上一次导入前");
  };

  const confirmMenu = () => {
    if (!isCollector) {
      setToast("请由主手机确认最终菜单");
      return;
    }
    if (!editableFinalDishIds.length) {
      setToast("最终菜单至少保留一道菜");
      return;
    }
    updateState((current) =>
      bumpState(current, {
        currentRound: {
          ...current.currentRound,
          status: "confirmed",
          menuEdited: true,
          finalDishIds: editableFinalDishIds,
          updatedAt: new Date().toISOString(),
        },
      }),
    );
    setToast("今晚菜单已经确认");
  };

  const toggleFinalDish = (dishId: string) => {
    if (!isCollector) return;
    updateState((current) => {
      const baseIds = current.currentRound.menuEdited
        ? current.currentRound.finalDishIds
        : suggestedDishIds;
      const hasDish = baseIds.includes(dishId);
      return bumpState(current, {
        currentRound: {
          ...current.currentRound,
          menuEdited: true,
          finalDishIds: hasDish
            ? baseIds.filter((id) => id !== dishId)
            : [...baseIds, dishId],
          updatedAt: new Date().toISOString(),
        },
      });
    });
  };

  const reuseArchivedMenu = (round: AppState["history"][number]) => {
    if (!isCollector) {
      setToast("只有厨师可以重新发起这份菜单");
      return;
    }
    if (!window.confirm(`再点“${round.title}”的菜单？会带入当时确认的菜，方便再调整。`)) return;
    const now = new Date().toISOString();
    updateState((current) => {
      const usableDishIds = round.finalDishIds.filter((id) =>
        current.dishes.some((dish) => dish.id === id && !dish.deletedAt),
      );
      const currentHasContent =
        current.currentRound.localDishIds.length > 0 ||
        current.currentRound.submissions.length > 0 ||
        current.currentRound.status === "confirmed";
      return bumpState(current, {
        history: currentHasContent
          ? [current.currentRound, ...current.history].slice(0, 20)
          : current.history,
        currentRound: {
          id: createId("meal"),
          title: `再点：${round.title}`,
          date: now.slice(0, 10),
          status: "choosing",
          collectorDeviceId: current.deviceId,
          localDishIds: usableDishIds,
          localNote: "",
          submissions: [],
          menuEdited: false,
          finalDishIds: [],
          note: round.note,
          updatedAt: now,
        },
      });
    });
    setEditingFinalMenu(false);
    setView("menu");
    setToast("已带入这份菜单，可以直接调整或邀请家人再点");
  };

  const clearArchivedMenu = (round: AppState["history"][number]) => {
    if (!isCollector) {
      setToast("只有厨师可以清除归档");
      return;
    }
    if (!window.confirm(`清除“${round.title}”这条归档记录？菜库和菜谱不会受影响。`)) return;
    updateState((current) =>
      bumpState(current, {
        history: current.history.filter((item) => item.id !== round.id),
      }),
    );
    setToast("归档记录已清除");
  };

  const startNewRound = () => {
    if (!isCollector) {
      setToast("请等厨师开始新一轮点餐");
      return;
    }
    if (!window.confirm("开始新一轮点菜？当前菜单会保存在历史记录中。")) return;
    const now = new Date().toISOString();
    updateState((current) =>
      bumpState(current, {
        history: [current.currentRound, ...current.history].slice(0, 20),
        currentRound: {
          id: createId("meal"),
          title: "今天晚餐",
          date: now.slice(0, 10),
          status: "choosing",
          collectorDeviceId: current.deviceId,
          localDishIds: [],
          localNote: "",
          submissions: [],
          menuEdited: false,
          finalDishIds: [],
          note: "",
          updatedAt: now,
        },
      }),
    );
    setView("home");
    setToast("新一轮点菜开始啦");
  };

  const installApp = async () => {
    const promptEvent = deferredInstall as Event & {
      prompt?: () => Promise<void>;
      userChoice?: Promise<{ outcome: string }>;
    };
    if (promptEvent?.prompt) {
      await promptEvent.prompt();
      await promptEvent.userChoice;
      setDeferredInstall(null);
    } else {
      setInstallHelpOpen(true);
    }
  };

  if (!ready) {
    return (
      <main className="app-loading">
        <div className="loading-bowl" aria-hidden="true">
          <span>🍚</span>
        </div>
        <p>正在打开咱家菜库…</p>
      </main>
    );
  }

  if (cloudConfig.enabled && cloudConfig.pullOnly) {
    const failed = cloudStatus === "error";
    return (
      <main className="app-loading cloud-join-loading">
        <div className="loading-bowl" aria-hidden="true">
          <span>{failed ? "📡" : "🍚"}</span>
        </div>
        <h1>{failed ? "还没连上家庭菜库" : "正在加载咱家菜库…"}</h1>
        <p>
          {failed
            ? (wechatBrowser ? "微信没有连上同步服务，请点右上角“…”并选择“在浏览器打开”。" : cloudMessage)
            : "正在获取家里的真实菜谱，请稍等几秒。"}
        </p>
        {failed && (
          <button className="primary-button" type="button" onClick={() => void runCloudSync(cloudConfig)}>
            重新加载菜库
          </button>
        )}
        {failed && wechatBrowser && <small>转到系统浏览器后，家人或点餐者身份会一起带过去。</small>}
      </main>
    );
  }

  return (
    <main className="app-shell">
      <div className="desktop-glow desktop-glow--one" aria-hidden="true" />
      <div className="desktop-glow desktop-glow--two" aria-hidden="true" />
      <div className="phone-app">
        <header className="topbar">
          <button className="brand" onClick={() => setView("home")} aria-label="返回首页">
            <span className="brand-mark" aria-hidden="true">
              饭
            </span>
            <span>
              <strong>咱家开饭</strong>
              <small>{state.householdName}的家庭菜库</small>
            </span>
          </button>
          <button className="local-pill" onClick={() => setView("sync")}> 
            <span className="status-dot" aria-hidden="true" />
            {cloudConfig.enabled ? cloudStatus === "syncing" ? "同步中" : cloudStatus === "error" ? "同步待重试" : `云同步 · ${roleLabel}` : "本机保存"}
          </button>
        </header>

        {wechatBrowser && (
          <aside className="wechat-browser-notice" aria-label="微信浏览器使用提示">
            <span className="wechat-browser-icon" aria-hidden="true">微</span>
            <div>
              <strong>正在微信里打开</strong>
              <p>
                可以直接点菜；想长期使用，请点右上角“…”→“在浏览器打开”，身份会一起带过去。
              </p>
              {cloudConfig.enabled && cloudRole === "chef" && (
                <small>厨师权限不会放进分享链接；换浏览器时需要重新连接一次家庭同步。</small>
              )}
            </div>
            <button type="button" onClick={() => void copyWechatHandoffLink()}>
              复制链接
            </button>
          </aside>
        )}

        <div className="view-wrap">
          {view === "home" && (
            <section className="view-panel home-view" aria-label="首页">
              <div className="hero-card">
                <div className="hero-copy">
                  <span className="eyebrow">{formatDay(state.currentRound.date)} · 一起点菜</span>
                  <h1>今晚想吃点什么？</h1>
                  <p>不知道吃啥，就让家里的拿手菜替你做决定。</p>
                  <button className="primary-button hero-button" onClick={pickRecommendations}>
                    <span aria-hidden="true">✦</span>
                    换一桌试试
                  </button>
                </div>
                <div className="hero-dish" aria-hidden="true">
                  <span className="hero-steam hero-steam--one" />
                  <span className="hero-steam hero-steam--two" />
                  <span className="hero-plate">🍲</span>
                </div>
              </div>

              <div className="section-heading">
                <div>
                  <span className="section-kicker">今日灵感</span>
                  <h2>荤素汤，刚刚好</h2>
                </div>
                <button className="text-button" onClick={pickRecommendations}>
                  再换一组
                </button>
              </div>

              <div className="recommend-grid">
                {recommendations.map((dish) => {
                  const chosen = state.currentRound.localDishIds.includes(dish.id);
                  return (
                    <article className="recommend-card" key={dish.id}>
                      <button className="card-main" onClick={() => setSelectedDishId(dish.id)}>
                        <DishVisual dish={dish} />
                        <span className="dish-category">{dish.category}</span>
                        <h3>{dish.name}</h3>
                        <p>
                          {dish.minutes} 分钟 · {dish.difficulty}
                        </p>
                      </button>
                      <button
                        className={`quick-add ${chosen ? "quick-add--active" : ""}`}
                        onClick={() => toggleDish(dish.id)}
                        aria-label={chosen ? `取消点${dish.name}` : `点${dish.name}`}
                      >
                        {chosen ? "✓" : "+"}
                      </button>
                    </article>
                  );
                })}
              </div>

              <button className="menu-summary" onClick={() => setView("menu")}>
                <span className="menu-summary-icon" aria-hidden="true">
                  🥢
                </span>
                <span>
                  <small>我的点菜单</small>
                  <strong>
                    {chosenDishes.length
                      ? chosenDishes.map((dish) => dish.name).join("、")
                      : "还没点菜，去菜库逛逛"}
                  </strong>
                </span>
                <b>{chosenDishes.length}</b>
              </button>

              {isCollector && (
                <div className="home-actions">
                  <button className="soft-action" onClick={inviteToOrder}>
                    <span aria-hidden="true">⌁</span>
                    <strong>{cloudConfig.enabled ? "扫码点菜" : "邀请家人"}</strong>
                    <small>{cloudConfig.enabled ? "像店里一样扫码下单" : "扫码加入这轮点餐"}</small>
                  </button>
                  {cloudConfig.enabled ? (
                    <button className="soft-action" onClick={() => void shareCloudInvite("guest")}>
                      <span aria-hidden="true">↗</span>
                      <strong>发送点餐链接</strong>
                      <small>家人点开就能点菜</small>
                    </button>
                  ) : (
                    <button className="soft-action" onClick={() => setScannerOpen(true)}>
                      <span aria-hidden="true">▦</span>
                      <strong>扫码收单</strong>
                      <small>面对面汇总想吃的菜</small>
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

          {view === "library" && (
            <section className="view-panel library-view" aria-label="家庭菜库">
              <div className="page-title-row">
                <div>
                  <span className="section-kicker">{dishes.length} 道家常味</span>
                  <h1>{isEditingFinalMenu ? "加入待确认菜单" : "家庭菜库"}</h1>
                </div>
                {isEditingFinalMenu ? (
                  <button
                    className="subtle-button"
                    onClick={() => {
                      setEditingFinalMenu(false);
                      setView("menu");
                    }}
                  >
                    完成调整
                  </button>
                ) : canEditRecipes ? (
                  <button className="round-add" onClick={openNewDish} aria-label="新增菜品">
                    +
                  </button>
                ) : <span className="role-badge">{roleLabel}模式</span>}
              </div>

              {isEditingFinalMenu && (
                <div className="library-edit-banner">点“＋”加入待确认菜单；已加入的菜可以再点一次移除。</div>
              )}

              <label className="search-box">
                <span aria-hidden="true">⌕</span>
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜菜名、食材或口味"
                />
                {query && (
                  <button onClick={() => setQuery("")} aria-label="清除搜索">
                    ×
                  </button>
                )}
              </label>

              <div className="category-scroll" role="tablist" aria-label="菜品分类">
                {categories.map((item) => (
                  <button
                    key={item}
                    className={category === item ? "category-chip category-chip--active" : "category-chip"}
                    onClick={() => setCategory(item)}
                    role="tab"
                    aria-selected={category === item}
                  >
                    {item}
                  </button>
                ))}
              </div>

              {filteredDishes.length ? (
                <div className="library-grid">
                  {filteredDishes.map((dish) => {
                    const chosen = isEditingFinalMenu
                      ? editableFinalDishIds.includes(dish.id)
                      : state.currentRound.localDishIds.includes(dish.id);
                    return (
                      <article className="dish-card" key={dish.id}>
                        <button className="dish-card-open" onClick={() => setSelectedDishId(dish.id)}>
                          <DishVisual dish={dish} compact />
                          <span className="dish-card-body">
                            <span className="dish-card-meta">
                              {dish.category} · {dish.minutes} 分钟
                            </span>
                            <strong>{dish.name}</strong>
                            <small>{dish.tags.slice(0, 2).join(" · ") || dish.difficulty}</small>
                          </span>
                        </button>
                        <button
                          className={`select-dot ${chosen ? "select-dot--active" : ""}`}
                          onClick={() => (isEditingFinalMenu ? toggleFinalDish(dish.id) : toggleDish(dish.id))}
                          aria-label={chosen ? `移除${dish.name}` : `加入${dish.name}`}
                        >
                          {chosen ? "✓" : "+"}
                        </button>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <EmptyState emoji="🥬" title="没有找到这道菜" text="换个关键词，或者把它加入咱家菜库。" />
              )}

              {canEditRecipes && (
                <button className="floating-add" onClick={openNewDish}>
                  <span aria-hidden="true">＋</span>
                  记一道新菜
                </button>
              )}
            </section>
          )}

          {view === "menu" && (
            <section className="view-panel menu-view" aria-label="今日菜单">
              <div className="page-title-row menu-title-row">
                <div>
                  <span className="section-kicker">{formatDay(state.currentRound.date)}</span>
                  <h1>{state.currentRound.status === "confirmed" ? "今晚开饭" : "今日点餐"}</h1>
                </div>
                {isCollector && <button className="subtle-button" onClick={startNewRound}>新一轮</button>}
              </div>

              {state.currentRound.status === "confirmed" ? (
                <>
                  <div className="confirmed-banner">
                    <span aria-hidden="true">✓</span>
                    <div>
                      <strong>菜单已经定好啦</strong>
                      <p>共 {finalDishes.length} 道菜，按顺序查看做法就能开饭。</p>
                    </div>
                  </div>
                  <div className="cook-list">
                    {finalDishes.map((dish, index) => (
                      <button className="cook-row" key={dish.id} onClick={() => setSelectedDishId(dish.id)}>
                        <span className="cook-index">{String(index + 1).padStart(2, "0")}</span>
                        <DishVisual dish={dish} compact />
                        <span>
                          <strong>{dish.name}</strong>
                          <small>
                            {dish.minutes} 分钟 · {dish.steps.length} 个步骤
                          </small>
                        </span>
                        <b>›</b>
                      </button>
                    ))}
                  </div>
                  <div className="button-row">
                    <button className="secondary-button" onClick={showFinalMenuQr}>
                      出示最终菜单码
                    </button>
                    {isCollector && (
                      <button
                        className="ghost-button"
                        onClick={() =>
                          updateState((current) =>
                            bumpState(current, {
                              currentRound: {
                                ...current.currentRound,
                                status: "choosing",
                                menuEdited: true,
                              },
                            }),
                          )
                        }
                      >
                        继续调整
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="member-card">
                    <label>
                      <span>我的名字</span>
                      <input
                        value={state.memberName}
                        maxLength={12}
                        onChange={(event) =>
                          updateState((current) => bumpState(current, { memberName: event.target.value }))
                        }
                      />
                    </label>
                    <span className="member-avatar" aria-hidden="true">
                      {(state.memberName || "我").slice(0, 1)}
                    </span>
                  </div>

                  <div className="section-heading compact-heading">
                    <div>
                      <span className="section-kicker">我想吃</span>
                      <h2>{chosenDishes.length ? `已经选了 ${chosenDishes.length} 道` : "先选几道菜"}</h2>
                    </div>
                    <button className="text-button" onClick={() => setView("library")}>去菜库</button>
                  </div>

                  {chosenDishes.length ? (
                    <div className="chosen-strip">
                      {chosenDishes.map((dish) => (
                        <button key={dish.id} onClick={() => toggleDish(dish.id)}>
                          <span>{dish.emoji}</span>
                          {dish.name}
                          <b>×</b>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <EmptyState emoji="🥢" title="点菜单还是空的" text="去菜库点几道，或者让首页替你随机搭配。" />
                  )}

                  <label className="note-box">
                    <span>口味备注</span>
                    <input
                      value={state.currentRound.localNote || ""}
                      onChange={(event) =>
                        updateState((current) =>
                          bumpState(current, {
                            currentRound: {
                              ...current.currentRound,
                              localNote: event.target.value,
                              updatedAt: new Date().toISOString(),
                            },
                          }),
                        )
                      }
                      placeholder="例如：少辣、不要香菜"
                    />
                  </label>

                  <button className="primary-button full-button" onClick={cloudConfig.enabled ? submitOrder : showOrderQr}>
                    <span aria-hidden="true">{cloudConfig.enabled ? "✓" : "▦"}</span>
                    {cloudConfig.enabled
                      ? ownSubmission ? "更新我的点菜单" : "提交点菜单"
                      : "生成我的点菜单二维码"}
                  </button>

                  <div className="divider-label"><span>全桌已经点了什么</span></div>
                  {voteRows.length ? (
                    <>
                      <div className="section-heading compact-heading votes-heading">
                        <div>
                          <span className="section-kicker">实时点餐看板</span>
                          <h2>{submittedOrders.length} 人已下单 · {voteRows.length} 道菜</h2>
                        </div>
                      </div>
                      <div className="vote-list family-order-board">
                        {voteRows.map(({ dish, members }) => (
                          <div className="vote-row" key={dish.id}>
                            <DishVisual dish={dish} compact />
                            <span>
                              <strong>{dish.name}</strong>
                              <small>{members.join("、")}想吃</small>
                            </span>
                            <b>{members.length}人</b>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="waiting-card">
                      <span aria-hidden="true">🥢</span>
                      <p>还没有人提交点菜单。下单后，全家几秒内都能在这里看到。</p>
                    </div>
                  )}

                  {isCollector ? (
                    <>
                      <div className="divider-label"><span>主手机收单区</span></div>

                      <div className="collect-actions">
                        <button onClick={inviteToOrder}>
                          <span aria-hidden="true">⌁</span>
                          <strong>邀请点菜</strong>
                          <small>{cloudConfig.enabled ? "扫码或点链接" : "先让家人扫描"}</small>
                        </button>
                        {cloudConfig.enabled ? (
                          <button onClick={() => void shareCloudInvite("guest")}>
                            <span aria-hidden="true">↗</span>
                            <strong>发送点餐链接</strong>
                            <small>不用填写同步信息</small>
                          </button>
                        ) : (
                          <button onClick={() => setScannerOpen(true)}>
                            <span aria-hidden="true">▦</span>
                            <strong>扫码收单</strong>
                            <small>再收每个人的选择</small>
                          </button>
                        )}
                      </div>

                      <div className="section-heading compact-heading votes-heading">
                        <div>
                          <span className="section-kicker">收单人最后调整</span>
                          <h2>{editableFinalDishes.length ? `待确认 ${editableFinalDishes.length} 道菜` : "从菜库补一道菜"}</h2>
                        </div>
                        <button
                          className="text-button"
                          onClick={() => {
                            setEditingFinalMenu(true);
                            setView("library");
                          }}
                        >
                          从菜库添加
                        </button>
                      </div>

                      {editableFinalDishes.length ? (
                        <div className="vote-list menu-draft-list">
                          {editableFinalDishes.map((dish) => (
                            <button className="vote-row" key={dish.id} onClick={() => toggleFinalDish(dish.id)}>
                              <DishVisual dish={dish} compact />
                              <span>
                                <strong>{dish.name}</strong>
                                <small>{dish.category} · {dish.minutes} 分钟</small>
                              </span>
                              <b>移除</b>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="waiting-card">
                          <span aria-hidden="true">＋</span>
                          <p>收单人可以从菜库补菜；也可以在下方把大家点过的菜加回来。</p>
                        </div>
                      )}

                      <button className="primary-button full-button confirm-button" onClick={confirmMenu}>
                        确认今晚菜单
                      </button>
                    </>
                  ) : (
                    <div className="waiting-card collector-waiting-card">
                      <span aria-hidden="true">👨‍🍳</span>
                      <p>厨师会根据全桌点单整理最终菜单；确认后这里会自动显示今晚要做的菜。</p>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          {view === "archive" && (
            <section className="view-panel archive-view" aria-label="菜单归档">
              <div className="page-title-row">
                <div>
                  <span className="section-kicker">已经确认过的菜单</span>
                  <h1>菜单归档</h1>
                </div>
                <span className="archive-count">{state.history.length} 份</span>
              </div>

              {state.history.length ? (
                <div className="archive-list">
                  {state.history.map((round) => {
                    const archivedDishes = round.finalDishIds
                      .map((id) => dishes.find((dish) => dish.id === id))
                      .filter(Boolean) as Dish[];
                    return (
                      <article className="archive-card" key={round.id}>
                        <span className="section-kicker">{formatDay(round.date)} · {round.status === "confirmed" ? "已确认" : "点餐草稿"}</span>
                        <h2>{round.title}</h2>
                        <p>
                          {archivedDishes.length
                            ? archivedDishes.map((dish) => `${dish.emoji} ${dish.name}`).join(" · ")
                            : "菜库中对应的菜已被移除"}
                        </p>
                        {round.note && <small>备注：{round.note}</small>}
                        {isCollector && (
                          <div className="archive-actions">
                            <button className="secondary-button" onClick={() => reuseArchivedMenu(round)}>再次点这桌</button>
                            <button className="ghost-button" onClick={() => clearArchivedMenu(round)}>清除记录</button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <EmptyState emoji="📚" title="还没有归档菜单" text="确认菜单后，点“新一轮”就会自动归档到这里。" />
              )}
            </section>
          )}

          {view === "sync" && (
            <section className="view-panel sync-view" aria-label="同步与备份">
              <div className="page-title-row">
                <div>
                  <span className="section-kicker">本地可用 · 可选家庭云同步</span>
                  <h1>同步与备份</h1>
                </div>
              </div>

              <div className="privacy-card">
                <span className="privacy-lock" aria-hidden="true">⌂</span>
                <div>
                  <strong>{cloudConfig.enabled ? "家庭云同步已开启" : "默认仍保存在本机"}</strong>
                  <p>{cloudConfig.enabled ? "菜谱、压缩照片和点餐会同步到你自己的 Google Sheet 与 Drive。" : "连接 Google Sheet 前，照片、做法和点餐仍只保存在这台设备。"}</p>
                </div>
              </div>

              <div className="sync-section">
                <div className="sync-title">
                  <span>01</span>
                  <div><strong>Google Sheet 家庭同步</strong><small>几秒内同步菜库、照片和点餐</small></div>
                </div>
                <div className={`cloud-card cloud-card--${cloudStatus}`}>
                  <div className="cloud-status-line">
                    <span aria-hidden="true">☁</span>
                    <div><strong>{cloudConfig.enabled ? `${roleLabel}身份已连接` : "等待配置"}</strong><small>{cloudMessage}</small></div>
                  </div>
                  {!cloudConfig.enabled ? (
                    <>
                      <label><span>Apps Script 地址</span><input value={cloudConfig.scriptUrl} onChange={(event) => setCloudConfig({ ...cloudConfig, scriptUrl: event.target.value })} placeholder="https://script.google.com/macros/s/…/exec" /></label>
                      <div className="cloud-two-columns">
                        <label><span>家庭码</span><input value={cloudConfig.familyId} maxLength={12} onChange={(event) => setCloudConfig({ ...cloudConfig, familyId: event.target.value.toUpperCase() })} placeholder="例如 JIA123" /></label>
                        <label><span>厨师密钥</span><input value={cloudConfig.familyKey} onChange={(event) => setCloudConfig({ ...cloudConfig, familyKey: event.target.value })} placeholder="仅厨师保存" /></label>
                      </div>
                      {!cloudConfig.familyId && !cloudConfig.familyKey && (
                        <button
                          className="cloud-generate-button"
                          onClick={() => setCloudConfig({ ...cloudConfig, familyId: createFamilyId(), familyKey: createFamilyKey() })}
                        >
                          自动生成家庭码和厨师密钥
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="role-summary">
                      <span>{cloudRole === "chef" ? "👨‍🍳" : cloudRole === "family" ? "🏠" : "🥢"}</span>
                      <div><strong>{roleLabel}</strong><small>{cloudRole === "chef" ? "管理菜谱、收单和确认菜单" : cloudRole === "family" ? "点菜并新增、编辑菜谱" : "查看全桌点单并提交自己的菜"}</small></div>
                    </div>
                  )}
                  <div className="cloud-actions">
                    <button className="primary-button" onClick={connectCloud}>{cloudConfig.enabled ? "立即同步" : "连接并迁移本机数据"}</button>
                    {cloudConfig.enabled && cloudRole !== "guest" && (
                      <button className="secondary-button" onClick={() => void shareCloudInvite("guest")}>
                        分享点餐链接
                      </button>
                    )}
                    {cloudConfig.enabled && cloudRole === "chef" && (
                      <button className="secondary-button" onClick={() => void shareCloudInvite("family")}>
                        邀请家人编辑
                      </button>
                    )}
                    {cloudConfig.enabled && <button className="ghost-button" onClick={disconnectCloud}>暂停同步</button>}
                  </div>
                  <p>{cloudConfig.enabled ? "点餐链接只能下单；家人编辑链接可以修改菜谱；厨师权限不会包含在任何分享链接里。" : "首次由厨师连接会迁移现有菜库和照片；之后通过不同邀请链接分配权限。"}</p>
                </div>
              </div>

              <div className="sync-section">
                <div className="sync-title">
                  <span>02</span>
                  <div><strong>面对面二维码</strong><small>点餐、菜谱和最终菜单</small></div>
                </div>
                <div className="sync-grid">
                  <button className="sync-action-card sync-action-card--warm" onClick={cloudConfig.enabled ? () => void showCloudInviteQr("guest") : showInviteQr}>
                    <span aria-hidden="true">⌁</span>
                    <strong>{cloudConfig.enabled ? "生成点餐二维码" : "邀请点菜"}</strong>
                    <small>{cloudConfig.enabled ? "扫码即可看菜单和下单" : "创建这一轮的邀请二维码"}</small>
                  </button>
                  {cloudConfig.enabled && cloudRole === "chef" ? (
                    <button className="sync-action-card" onClick={() => void showCloudInviteQr("family")}>
                      <span aria-hidden="true">🏠</span>
                      <strong>家人编辑二维码</strong>
                      <small>只给可以维护菜谱的家人</small>
                    </button>
                  ) : cloudConfig.enabled && cloudRole === "guest" ? (
                    <button className="sync-action-card" onClick={() => void shareCloudInvite("guest")}>
                      <span aria-hidden="true">↗</span>
                      <strong>转发点餐链接</strong>
                      <small>邀请同桌的人一起点菜</small>
                    </button>
                  ) : (
                    <button className="sync-action-card" onClick={() => setScannerOpen(true)}>
                      <span aria-hidden="true">▦</span>
                      <strong>扫描离线二维码</strong>
                      <small>接收菜谱或离线点菜单</small>
                    </button>
                  )}
                </div>
              </div>

              {canEditRecipes && <div className="sync-section">
                <div className="sync-title">
                  <span>03</span>
                  <div><strong>完整菜库同步</strong><small>包含压缩照片与所有做法</small></div>
                </div>
                <div className="file-actions">
                  <button onClick={() => void exportBackup()}>
                    <span className="file-action-icon" aria-hidden="true">↑</span>
                    <span><strong>导出并发送</strong><small>{dishes.length} 道菜 · 同步包</small></span>
                    <b>›</b>
                  </button>
                  <button onClick={() => importInputRef.current?.click()}>
                    <span className="file-action-icon file-action-icon--green" aria-hidden="true">↓</span>
                    <span><strong>导入并合并</strong><small>不会直接覆盖本机菜谱</small></span>
                    <b>›</b>
                  </button>
                  <button onClick={() => void restorePrevious()}>
                    <span className="file-action-icon file-action-icon--sand" aria-hidden="true">↶</span>
                    <span><strong>恢复导入前版本</strong><small>撤销最近一次导入或替换</small></span>
                    <b>›</b>
                  </button>
                </div>
                <input
                  ref={importInputRef}
                  className="visually-hidden"
                  type="file"
                  accept=".zip,.json,application/zip,application/json"
                  onChange={readImportFile}
                />
              </div>}

              <div className="sync-section">
                <div className="sync-title">
                  <span>04</span>
                  <div><strong>把应用给家人</strong><small>分享的只是程序，不含你的数据</small></div>
                </div>
                {isNativeApp ? (
                  <div className="install-card">
                    <div className="mini-phone" aria-hidden="true"><span>饭</span></div>
                    <div><strong>这是独立安卓安装版</strong><small>应用可以完全离线运行；把电脑上的 APK 文件发送给家人即可安装。</small></div>
                    <span className="native-badge">APK</span>
                  </div>
                ) : (
                  <>
                    <div className="install-card">
                      <div className="mini-phone" aria-hidden="true"><span>饭</span></div>
                      <div><strong>添加到手机桌面</strong><small>安装后像普通 App 一样打开，也能离线使用。</small></div>
                      <button onClick={() => void installApp()}>添加</button>
                    </div>
                    <button className="share-link-button" onClick={showInstallQr}>
                      <span aria-hidden="true">▦</span>
                      生成应用安装二维码
                    </button>
                  </>
                )}
              </div>

              <div className="device-card">
                <label>
                  <span>家庭名称</span>
                  <input
                    value={state.householdName}
                    maxLength={16}
                    readOnly={cloudConfig.enabled && !isCollector}
                    onChange={(event) =>
                      isCollector && updateState((current) => bumpState(current, { householdName: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span>这部手机上的名字</span>
                  <input
                    value={state.memberName}
                    maxLength={12}
                    onChange={(event) =>
                      updateState((current) => bumpState(current, { memberName: event.target.value }))
                    }
                  />
                </label>
                <p>本机编号 · {state.deviceId.slice(-8)}</p>
              </div>
            </section>
          )}
        </div>

        <nav className="bottom-nav" aria-label="主要导航">
          {([
            ["home", "⌂", "今天吃啥"],
            ["library", "菜", "家庭菜库"],
            ["menu", "单", "今日菜单"],
            ["archive", "档", "菜单归档"],
            ["sync", "▦", "同步备份"],
          ] as Array<[ViewName, string, string]>).map(([target, icon, label]) => (
            <button
              key={target}
              className={view === target ? "nav-item nav-item--active" : "nav-item"}
              onClick={() => {
                setEditingFinalMenu(false);
                setView(target);
              }}
              aria-current={view === target ? "page" : undefined}
            >
              <span aria-hidden="true">{icon}</span>
              {label}
              {target === "menu" && chosenDishes.length > 0 && <b>{chosenDishes.length}</b>}
            </button>
          ))}
        </nav>
      </div>

      {selectedDish && (
        <Sheet onClose={() => setSelectedDishId(null)} label={`${selectedDish.name}菜谱`} className="recipe-sheet">
          <div className="recipe-hero">
            <DishVisual dish={selectedDish} />
            <span className="recipe-category">{selectedDish.category}</span>
          </div>
          <div className="recipe-heading">
            <div>
              <h2>{selectedDish.name}</h2>
              <p>{selectedDish.tags.join(" · ")}</p>
            </div>
            <button
              className={
                (isEditingFinalMenu
                  ? editableFinalDishIds.includes(selectedDish.id)
                  : state.currentRound.localDishIds.includes(selectedDish.id))
                  ? "recipe-add recipe-add--active"
                  : "recipe-add"
              }
              onClick={() => (isEditingFinalMenu ? toggleFinalDish(selectedDish.id) : toggleDish(selectedDish.id))}
            >
              {isEditingFinalMenu
                ? editableFinalDishIds.includes(selectedDish.id) ? "已加入 ✓" : "+ 加入菜单"
                : state.currentRound.localDishIds.includes(selectedDish.id) ? "已点 ✓" : "+ 点这道"}
            </button>
          </div>
          <div className="recipe-facts">
            <span><b>{selectedDish.minutes}</b><small>分钟</small></span>
            <span><b>{selectedDish.difficulty}</b><small>难度</small></span>
            <span><b>{selectedDish.ingredients.length}</b><small>样食材</small></span>
          </div>
          <section className="recipe-section">
            <h3>准备食材</h3>
            {selectedDish.ingredients.length ? (
              <div className="ingredient-list">
                {selectedDish.ingredients.map((ingredient, index) => (
                  <div key={`${ingredient.name}-${index}`}><span>{ingredient.name}</span><b>{ingredient.amount}</b></div>
                ))}
              </div>
            ) : <p className="recipe-placeholder">还没有记录食材用量。</p>}
          </section>
          <section className="recipe-section">
            <h3>照着做</h3>
            {selectedDish.steps.length ? (
              <ol className="step-list">
                {selectedDish.steps.map((step, index) => (
                  <li key={`${step}-${index}`}><span>{index + 1}</span><p>{step}</p></li>
                ))}
              </ol>
            ) : <p className="recipe-placeholder">还没有记录做法，点“编辑菜谱”补上吧。</p>}
          </section>
          {selectedDish.note && <div className="family-note"><span aria-hidden="true">♥</span><p><strong>咱家小贴士</strong>{selectedDish.note}</p></div>}
          <div className="recipe-actions">
            <button onClick={() => showDishQr(selectedDish)}>菜谱二维码</button>
            {canEditRecipes && <button onClick={() => openDishEditor(selectedDish)}>编辑菜谱</button>}
            {canDeleteRecipes && <button className="danger-text" onClick={() => deleteDish(selectedDish)}>删除</button>}
          </div>
        </Sheet>
      )}

      {editor && (
        <Sheet onClose={() => setEditor(null)} label={editor.id ? "编辑菜谱" : "新增菜谱"} className="editor-sheet">
          <form onSubmit={saveDish}>
            <div className="editor-title"><span className="section-kicker">记住家的味道</span><h2>{editor.id ? "编辑这道菜" : "记一道新菜"}</h2></div>
            <label className="photo-picker" style={{ "--draft-accent": editor.accent } as React.CSSProperties}>
              {editor.photo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={editor.photo} alt="菜品预览" />
              ) : <span><b>{editor.emoji || "🍳"}</b><small>拍照或选图</small></span>}
              <input type="file" accept="image/*" onChange={(event) => void onPhotoChange(event)} />
            </label>
            <div className="form-grid two-columns">
              <label><span>菜名 *</span><input value={editor.name} onChange={(event) => setEditor({ ...editor, name: event.target.value })} placeholder="例如：糖醋排骨" /></label>
              <label><span>小图标</span><input value={editor.emoji} onChange={(event) => setEditor({ ...editor, emoji: event.target.value })} maxLength={4} /></label>
            </div>
            <div className="form-grid two-columns">
              <label><span>分类</span><select value={editor.category} onChange={(event) => setEditor({ ...editor, category: event.target.value as DishDraft["category"] })}>{categories.filter((item) => item !== "全部").map((item) => <option key={item}>{item}</option>)}</select></label>
              <label><span>大约用时</span><div className="input-suffix"><input type="number" min="1" value={editor.minutes} onChange={(event) => setEditor({ ...editor, minutes: event.target.value })} /><b>分钟</b></div></label>
            </div>
            <div className="form-grid two-columns">
              <label><span>难度</span><select value={editor.difficulty} onChange={(event) => setEditor({ ...editor, difficulty: event.target.value as DishDraft["difficulty"] })}><option>简单</option><option>家常</option><option>拿手菜</option></select></label>
              <label><span>卡片颜色</span><input className="color-input" type="color" value={editor.accent} onChange={(event) => setEditor({ ...editor, accent: event.target.value })} /></label>
            </div>
            <label className="form-field"><span>标签</span><input value={editor.tags} onChange={(event) => setEditor({ ...editor, tags: event.target.value })} placeholder="下饭, 快手, 孩子爱吃" /><small>用逗号分开</small></label>
            <label className="form-field"><span>食材与用量</span><textarea value={editor.ingredients} onChange={(event) => setEditor({ ...editor, ingredients: event.target.value })} rows={5} placeholder={"五花肉｜500克\n冰糖｜20克\n生抽｜2勺"} /><small>每行一种，用“｜”隔开食材和用量</small></label>
            <label className="form-field"><span>做法步骤</span><textarea value={editor.steps} onChange={(event) => setEditor({ ...editor, steps: event.target.value })} rows={7} placeholder={"先把食材洗净切好\n热锅下油，炒香配料\n加入主料翻炒调味"} /><small>每行一个步骤，保存后自动编号</small></label>
            <label className="form-field"><span>咱家小贴士</span><textarea value={editor.note} onChange={(event) => setEditor({ ...editor, note: event.target.value })} rows={3} placeholder="例如：爸爸不吃香菜，孩子那份少辣" /></label>
            <button className="primary-button full-button save-dish-button" type="submit">保存这道菜</button>
          </form>
        </Sheet>
      )}

      {qrModal && (
        <Sheet onClose={() => setQrModal(null)} label={qrModal.title} className="qr-sheet">
          <div className="qr-heading"><span className="section-kicker">面对面扫一扫</span><h2>{qrModal.title}</h2><p>{qrModal.subtitle}</p></div>
          <div className="qr-frame">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrModal.imageUrl} alt={`${qrModal.title}二维码`} />
          </div>
          <p className="qr-tip">提高手机亮度，完整露出二维码，距离镜头约 20 厘米</p>
          <button className="secondary-button qr-download" onClick={() => void saveQrImage()}>{isNativeApp ? "发送二维码图片" : "保存二维码图片"}</button>
        </Sheet>
      )}

      {scannerOpen && (
        <Sheet onClose={() => setScannerOpen(false)} label="扫描二维码" className="scanner-sheet">
          <div className="qr-heading"><span className="section-kicker">接收家人的选择</span><h2>扫码收单</h2><p>可以识别邀请、点菜单、最终菜单和单道菜谱。</p></div>
          <div className="camera-wrap">
            <video ref={videoRef} muted playsInline />
            <span className="scan-corner scan-corner--one" /><span className="scan-corner scan-corner--two" /><span className="scan-corner scan-corner--three" /><span className="scan-corner scan-corner--four" />
            <span className="scan-status">自动识别中</span>
            {scannerError && <div className="camera-error"><span>📷</span><p>{scannerError}</p></div>}
          </div>
          {scannerZoom && (
            <div className="scanner-zoom" aria-label="相机缩放">
              <button onClick={() => void changeScannerZoom(-1)} disabled={scannerZoom.value <= scannerZoom.min}>−</button>
              <span>镜头缩放 {scannerZoom.value.toFixed(1)}×</span>
              <button onClick={() => void changeScannerZoom(1)} disabled={scannerZoom.value >= scannerZoom.max}>＋</button>
            </div>
          )}
          <button className="secondary-button full-button" onClick={() => qrImageInputRef.current?.click()}>从相册选择二维码截图</button>
          <input ref={qrImageInputRef} className="visually-hidden" type="file" accept="image/*" onChange={(event) => void scanQrImage(event)} />
        </Sheet>
      )}

      {pendingImport && (
        <Sheet onClose={() => setPendingImport(null)} label="确认导入菜库" className="import-sheet">
          <div className="import-heading"><span className="section-kicker">导入前先核对</span><h2>发现一份菜库同步包</h2><p>{pendingImport.filename}</p></div>
          <div className="import-stats">
            <span><b>+{pendingImport.report.added}</b><small>新增</small></span>
            <span><b>{pendingImport.report.updated}</b><small>更新</small></span>
            <span><b>{pendingImport.report.deleted}</b><small>删除</small></span>
            <span className={pendingImport.report.conflicts ? "has-conflict" : ""}><b>{pendingImport.report.conflicts}</b><small>冲突</small></span>
          </div>
          <div className="import-explain"><strong>推荐“合并到本机”</strong><p>相同菜品保留修改时间较新的版本；导入前会自动保存当前菜库，随时可以撤回。</p></div>
          <button className="primary-button full-button" onClick={() => void applyImport("merge")}>合并到本机菜库</button>
          <button className="ghost-button full-button" onClick={() => void applyImport("replace")}>用同步包完全替换</button>
        </Sheet>
      )}

      {installHelpOpen && (
        <Sheet onClose={() => setInstallHelpOpen(false)} label="添加到手机桌面" className="install-sheet">
          <div className="install-help-icon" aria-hidden="true">饭</div>
          <div className="import-heading"><span className="section-kicker">安装后可以离线用</span><h2>添加到手机桌面</h2></div>
          <ol className="install-steps">
            <li><span>1</span><p><strong>iPhone</strong>用 Safari 打开，点底部“分享”，再选“添加到主屏幕”。</p></li>
            <li><span>2</span><p><strong>安卓</strong>点浏览器右上角菜单，选择“添加到主屏幕”或“安装应用”。</p></li>
            <li><span>3</span><p>以后直接点桌面的“咱家开饭”，没有网络也能查看菜谱。</p></li>
          </ol>
          <button className="primary-button full-button" onClick={() => setInstallHelpOpen(false)}>知道了</button>
        </Sheet>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}
