"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  // 新版只保留登录会话，旧配置只迁移服务地址。
  const nativeClient = location.protocol === "file:" || globalThis.Capacitor?.isNativePlatform?.() === true;
  const storageKey = "ai-assistant.connection.v2";
  let saved = {};
  let storageAvailable = true;
  try {
    const current = localStorage.getItem(storageKey);
    const legacy = JSON.parse(localStorage.getItem("ai-assistant.connection.v1") || localStorage.getItem("xiaozhan.connection.v1") || "{}");
    saved = current ? JSON.parse(current) || {} : { baseUrl: legacy?.baseUrl };
    localStorage.removeItem?.("ai-assistant.connection.v1"); localStorage.removeItem?.("xiaozhan.connection.v1");
  } catch { storageAvailable = false; }
  const state = {
    baseUrl: nativeClient ? (typeof saved.baseUrl === "string" ? saved.baseUrl : "") : location.origin,
    token: typeof saved.token === "string" && (nativeClient || saved.baseUrl === location.origin) ? saved.token : "",
    connected: false, connecting: false, authBusy: false, sessions: [], sessionId: null, run: null,
    generation: 0, connectionGeneration: 0, timer: null, sending: false, approving: false, cancelling: false,
    currentModel: null, draftModels: [], switchingModel: false, modelRevision: 0, settingsDirty: false, savingModel: false,
    loadingSession: false, modelListGeneration: 0, loadingModels: false, drafts: new Map(), draft: { text: "", images: [] }
  };
  function draftKey(id) { return JSON.stringify([state.baseUrl, state.token, id || null]); }
  state.drafts.set(draftKey(null), state.draft);
  const terminal = new Set(["completed", "complete", "succeeded", "success", "failed", "error", "cancelled", "canceled", "interrupted"]);
  const statusLabels = { queued: "任务排队中", pending: "准备开始", running: "AI助手正在处理", awaiting_approval: "等待你的确认", waiting_approval: "等待你的确认", completed: "任务已完成", complete: "任务已完成", succeeded: "任务已完成", success: "任务已完成", failed: "任务失败", error: "任务失败", cancelled: "任务已停止", canceled: "任务已停止", interrupted: "任务已中断，可发送新消息继续" };
  const isActive = () => Boolean(state.run && !terminal.has(state.run.status));
  function notify(message = "") { $("notice").textContent = message; $("notice").hidden = !message; }
  function feedback(message, error = false) { const target = state.connected ? $("settings-feedback") : $("login-feedback"); target.textContent = message; target.classList.toggle("error", error); }
  function showAuthenticated(value) {
    $("login-page").hidden = value; $("app-shell").hidden = !value;
    if (!value) { $("settings-dialog").close(); menu(false); }
  }
  function errorText(error) { return error instanceof Error ? error.message : String(error); }
  async function api(path, options = {}, publicRequest = false) {
    if (!state.baseUrl) throw new Error("请先填写AI助手服务地址。");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), path.startsWith("/api/sessions/") ? 120000 : 20000);
    const requestBase = state.baseUrl; const requestToken = state.token;
    const headers = { Accept: "application/json" };
    if (!publicRequest && state.token) headers.Authorization = `Bearer ${state.token}`;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const response = await fetch(state.baseUrl + path, { ...options, headers, signal: controller.signal, cache: "no-store" });
      const text = await response.text();
      let data;
      try { data = text ? JSON.parse(text) : {}; } catch { throw new Error(`服务返回了无法识别的响应（HTTP ${response.status}）。请检查服务地址。`); }
      if (!response.ok) {
        if (response.status === 401 && !publicRequest && path !== "/api/auth/password" && requestBase === state.baseUrl && requestToken === state.token) {
          forgetSession(); feedback("登录已失效，请重新输入管理密码。", true);
        }
        throw new Error(typeof data.error === "string" ? data.error : `请求失败（HTTP ${response.status}）`);
      }
      return data;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("连接超时，请检查服务是否可用。");
      if (error instanceof TypeError) throw new Error("无法访问服务，请检查地址、网络、HTTPS 与跨域设置。");
      throw error;
    } finally { clearTimeout(timeout); }
  }
  const post = (path, body) => api(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const maxImageBytes = 4 * 1024 * 1024;
  const imageTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
  function validImageUrl(url) {
    if (typeof url !== "string" || url.length > Math.ceil(maxImageBytes / 3) * 4 + 32) return false;
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
    if (!match || match[2].length % 4 !== 0) return false;
    const bytes = match[2].length / 4 * 3 - (match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0);
    return bytes > 0 && bytes <= maxImageBytes;
  }
  function imageElement(url, alt) {
    if (!validImageUrl(url)) return null;
    const image = document.createElement("img"); image.src = url; image.alt = alt; image.loading = "lazy";
    return image;
  }
  function renderAttachments() {
    const list = $("image-previews"); list.replaceChildren(); list.hidden = !state.draft.images.length;
    for (const attachment of state.draft.images) {
      const item = document.createElement("div"); item.className = "image-preview";
      const image = imageElement(attachment.dataUrl, attachment.name);
      if (image) item.append(image);
      const label = document.createElement("span"); label.textContent = attachment.reading ? `正在读取 ${attachment.name}…` : attachment.name; item.append(label);
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "移除"; remove.setAttribute("aria-label", `移除 ${attachment.name}`); remove.disabled = state.sending;
      remove.addEventListener("click", () => { if (state.sending) return; state.draft.images = state.draft.images.filter((entry) => entry !== attachment); renderAttachments(); updateControls(); });
      item.append(remove); list.append(item);
    }
  }
  function selectDraft(id) {
    state.draft.text = $("message-input").value;
    const key = draftKey(id);
    if (!state.drafts.has(key)) state.drafts.set(key, { text: "", images: [] });
    state.draft = state.drafts.get(key); $("message-input").value = state.draft.text;
    $("image-input").value = ""; renderAttachments(); resizeComposer();
  }
  function addImages(files) {
    if (state.sending || state.loadingSession) return;
    const draft = state.draft; const errors = [];
    for (const file of files) {
      if (!imageTypes.has(file.type)) { errors.push(`${file.name || "图片"}：仅支持 PNG、JPEG 和 WebP。`); continue; }
      if (!file.size || file.size > maxImageBytes) { errors.push(`${file.name || "图片"}：文件必须非空且不超过 4 MiB。`); continue; }
      if (draft.images.length >= 4) { errors.push("每条消息最多添加 4 张图片。"); break; }
      const attachment = { name: file.name || "粘贴的图片", reading: true, dataUrl: null };
      draft.images.push(attachment);
      const reader = new FileReader();
      const fail = () => {
        draft.images = draft.images.filter((entry) => entry !== attachment);
        if (state.draft === draft) { notify(`${attachment.name}：图片读取失败，请重新添加。`); renderAttachments(); updateControls(); }
      };
      reader.onload = () => {
        if (!validImageUrl(reader.result)) { fail(); return; }
        attachment.dataUrl = reader.result; attachment.reading = false;
        if (state.draft === draft) { renderAttachments(); updateControls(); }
      };
      reader.onerror = fail; reader.onabort = fail;
      try { reader.readAsDataURL(file); } catch { fail(); }
    }
    if (errors.length) notify(errors.join(" "));
    renderAttachments(); updateControls();
  }
  function updateControls() {
    const reading = state.draft.images.some((image) => image.reading);
    $("send-message").disabled = !state.connected || state.loadingSession || state.sending || state.authBusy || state.switchingModel || state.savingModel || reading || isActive() || (!$("message-input").value.trim() && !state.draft.images.length);
    $("image-input").disabled = state.sending || state.loadingSession || state.draft.images.length >= 4;
    $("attach-image").disabled = $("image-input").disabled;
    $("message-input").disabled = state.sending || state.loadingSession;
    $("image-previews").querySelectorAll("button").forEach((button) => { button.disabled = state.sending; });
    $("new-session").disabled = state.sending;
    $("save-connection").disabled = state.sending || state.authBusy || state.connecting || state.loadingSession || state.switchingModel || state.savingModel;
    $("logout").disabled = !state.token || state.authBusy || state.connecting || state.sending || state.loadingSession || state.switchingModel || state.savingModel;
    $("change-password").disabled = !state.connected || state.authBusy || state.connecting || state.sending || state.loadingSession || state.switchingModel || state.savingModel;
    document.querySelectorAll("[data-prompt]").forEach((button) => { button.disabled = state.sending || state.loadingSession; });
    $("chat-model").disabled = !state.connected || state.loadingSession || state.sending || state.authBusy || state.switchingModel || state.savingModel || isActive() || !state.currentModel?.model;
    $("save-model").disabled = !state.connected || state.sending || state.authBusy || state.switchingModel || state.savingModel || isActive();
    $("fetch-models").disabled = !state.connected || state.authBusy || state.loadingModels;
    $("fetch-models").textContent = state.loadingModels ? "正在获取…" : "获取模型列表";
    $("cancel-run").disabled = state.cancelling;
    $("accept-approval").disabled = state.approving || state.cancelling;
    $("reject-approval").disabled = state.approving || state.cancelling;
  }
  function connected(value) {
    state.connected = value;
    if (!value) invalidateModelList();
    $("connection-status").classList.toggle("connected", value);
    $("connection-label").textContent = value ? "服务已连接" : "未连接";
    $("save-model").disabled = !value;
    updateControls();
  }
  function menu(open) { $("sidebar").classList.toggle("open", open); $("scrim").hidden = !open; $("menu-toggle").setAttribute("aria-expanded", String(open)); }
  function settings() { if (!state.connected) return; menu(false); if (!$("settings-dialog").open) $("settings-dialog").showModal(); }
  function clearPolling() { clearTimeout(state.timer); state.timer = null; state.generation++; }
  function nearBottom() { const el = $("conversation"); return el.scrollHeight - el.scrollTop - el.clientHeight < 140; }
  function scrollBottom() { $("conversation").scrollTop = $("conversation").scrollHeight; }
  function renderSessions() {
    const list = $("session-list"); list.replaceChildren();
    $("session-count").textContent = String(state.sessions.length);
    if (!state.sessions.length) { const p = document.createElement("p"); p.className = "sidebar-empty"; p.textContent = "还没有对话。从下方输入框开始，让AI助手帮你处理第一件事。"; list.append(p); }
    for (const session of state.sessions) {
      const button = document.createElement("button"); button.className = "session-item"; button.classList.toggle("active", session.id === state.sessionId);
      if (session.id === state.sessionId) button.setAttribute("aria-current", "true");
      const title = document.createElement("strong"); title.textContent = session.title || "未命名对话";
      const time = document.createElement("time"); const date = new Date(session.updatedAt); time.textContent = Number.isNaN(date.getTime()) ? "" : date.toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      button.append(title, time); button.addEventListener("click", () => { if (!state.sending) openSession(session.id); }); list.append(button);
    }
  }
  async function loadSessions() {
    const generation = state.connectionGeneration;
    const sessions = await api("/api/sessions");
    if (generation !== state.connectionGeneration) return;
    if (!Array.isArray(sessions)) throw new Error("服务返回的会话列表格式不正确。");
    state.sessions = sessions; renderSessions();
  }
  function renderMessages(messages) {
    $("messages").replaceChildren();
    $("welcome").hidden = messages.length > 0;
    for (const message of messages) {
      const article = document.createElement("article"); article.className = "message"; if (message.role === "user") article.classList.add("user");
      const label = document.createElement("div"); label.className = "message-label";
      const avatar = document.createElement("span"); avatar.className = "avatar"; avatar.textContent = message.role === "user" ? "你" : "AI";
      const name = document.createElement("span"); name.textContent = ({ user: "你", assistant: "AI助手", system: "系统", tool: "工具结果" })[message.role] || String(message.role);
      label.append(avatar, name);
      const content = document.createElement("div"); content.className = "message-content";
      if (typeof message.content === "string") content.textContent = message.content;
      else if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part?.type === "text" && typeof part.text === "string") {
            const text = document.createElement("div"); text.textContent = part.text; content.append(text);
          } else if (part?.type === "image_url") {
            const image = imageElement(part.image_url?.url, "消息中的图片");
            if (image) { image.className = "message-image"; content.append(image); }
            else { const unavailable = document.createElement("p"); unavailable.textContent = "图片格式无效或超过大小限制，无法显示。"; content.append(unavailable); }
          }
        }
      }
      article.append(label, content); $("messages").append(article);
    }
  }
  function renderRun(run) {
    const shouldScroll = nearBottom(); state.run = run;
    $("run-panel").hidden = !run;
    if (!run) { updateControls(); return; }
    const done = terminal.has(run.status);
    $("run-status").textContent = statusLabels[run.status] || (run.approval ? "等待你的确认" : `任务状态：${run.status}`);
    $("run-indicator").classList.toggle("finished", done);
    $("cancel-run").hidden = done;
    $("partial-output").textContent = typeof run.output === "string" ? run.output : "";
    $("approval").hidden = done || !run.approval;
    if (run.approval) {
      $("approval-tool").textContent = String(run.approval.tool || "未知工具");
      $("approval-args").textContent = JSON.stringify(run.approval.args ?? {}, null, 2);
    }
    $("run-error").hidden = !run.error;
    $("run-error").textContent = run.error ? (typeof run.error === "string" ? run.error : JSON.stringify(run.error)) : "";
    updateControls(); if (shouldScroll) scrollBottom();
  }
  function newConversation() {
    if (state.sending) return;
    clearPolling(); state.loadingSession = false; selectDraft(null); state.sessionId = null; renderRun(null); renderMessages([]); renderSessions();
    $("conversation-title").textContent = "新的开始"; resizeComposer(); notify(); menu(false); $("message-input").focus();
  }
  async function openSession(id) {
    if (state.sending) return;
    clearPolling(); const generation = state.generation; state.loadingSession = true; selectDraft(id); state.sessionId = id;
    renderSessions(); renderMessages([]); $("welcome").hidden = true; renderRun(null); menu(false); notify("正在读取对话…");
    try {
      const session = await api(`/api/sessions/${encodeURIComponent(id)}`);
      if (generation !== state.generation) return;
      $("conversation-title").textContent = session.title || "未命名对话";
      renderMessages(session.messages || []); renderRun(session.run && terminal.has(session.run.status) ? { ...session.run, output: "" } : session.run); notify(); scrollBottom();
      if (session.run && !terminal.has(session.run.status)) pollRun(session.run.id, generation);
      refreshCurrentModel().catch((error) => { if (generation === state.generation) notify(errorText(error)); });
    } catch (error) { if (generation === state.generation) { notify(errorText(error)); connected(false); } }
    finally { if (generation === state.generation) { state.loadingSession = false; updateControls(); } }
  }
  async function finishRun(run, generation) {
    const session = await api(`/api/sessions/${encodeURIComponent(state.sessionId)}`);
    if (generation !== state.generation) return;
    const shouldScroll = nearBottom(); renderMessages(session.messages || []);
    // The saved assistant message is authoritative after completion.
    renderRun({ ...run, output: "" });
    if (shouldScroll) scrollBottom();
    await loadSessions();
  }
  async function pollRun(id, generation) {
    if (generation !== state.generation) return;
    try {
      const run = await api(`/api/runs/${encodeURIComponent(id)}`);
      if (generation !== state.generation) return;
      renderRun(run); notify();
      if (terminal.has(run.status)) { await finishRun(run, generation); return; }
    } catch (error) {
      if (generation !== state.generation) return;
      notify(`${errorText(error)} 将自动重试；已有任务仍可能在服务端运行。`);
    }
    if (generation === state.generation) state.timer = setTimeout(() => pollRun(id, generation), 1000);
  }
  function modelListFeedback(message = "", error = false) {
    $("model-list-feedback").textContent = message;
    $("model-list-feedback").classList.toggle("error", error);
  }
  function invalidateModelList() {
    state.modelListGeneration++;
    state.loadingModels = false;
    state.draftModels = [];
    renderSettingsModels();
    modelListFeedback();
    updateControls();
  }
  async function fetchModels() {
    if (!state.connected || state.authBusy || state.loadingModels) return;
    const generation = ++state.modelListGeneration;
    const connectionGeneration = state.connectionGeneration;
    const baseUrl = $("model-base-url").value;
    const apiKey = $("model-api-key").value;
    const current = () => state.connected && generation === state.modelListGeneration && connectionGeneration === state.connectionGeneration && baseUrl === $("model-base-url").value && apiKey === $("model-api-key").value;
    state.loadingModels = true; updateControls();
    modelListFeedback("正在获取模型列表，仍可手动填写模型名称…");
    try {
      const result = await post("/api/models", { baseUrl, apiKey: apiKey || "" });
      if (!current()) return;
      if (!Array.isArray(result?.models) || result.models.some((model) => typeof model !== "string")) throw new Error("服务返回的模型列表格式不正确。");
      const models = [...new Set(result.models.filter((model) => model.trim()))];
      state.draftModels = models; state.settingsDirty = true;
      renderSettingsModels();
      refreshCurrentModel().catch(() => {});
      modelListFeedback(models.length ? `已获取 ${models.length} 个模型，可在模型名称中选择或继续手动输入。` : "服务未返回可用模型，请手动填写模型名称，或检查 API 地址与密钥后重试。");
    } catch (error) {
      if (current()) modelListFeedback(`获取模型列表失败：${errorText(error)} 请检查模型 API 地址与密钥，或继续手动填写模型名称。`, true);
    } finally {
      if (generation === state.modelListGeneration) { state.loadingModels = false; updateControls(); }
    }
  }
  function modelOptions(select, models, current, placeholder) {
    select.replaceChildren();
    if (placeholder) { const option = document.createElement("option"); option.value = ""; option.textContent = placeholder; select.append(option); }
    for (const model of [...new Set(models.filter(value => typeof value === "string" && value))]) {
      const option = document.createElement("option"); option.value = model; option.textContent = model; select.append(option);
    }
    select.value = current || "";
  }
  function renderSettingsModels() {
    const current = $("model-name").value;
    modelOptions($("model-select"), state.draftModels, state.draftModels.includes(current) ? current : "", "手动输入模型 ID");
    modelOptions($("model-suggestions"), state.draftModels, "");
  }
  function renderCurrentModel(data) {
    state.currentModel = data;
    $("model-label").textContent = data.model || "尚未设置模型";
    modelOptions($("chat-model"), [...(Array.isArray(data.models) ? data.models : []), data.model], data.model, data.model ? "" : "尚未设置模型");
    updateControls();
  }
  async function refreshCurrentModel() {
    const connection = state.connectionGeneration; const revision = state.modelRevision;
    const data = await api("/api/settings");
    if (connection !== state.connectionGeneration || revision !== state.modelRevision || state.switchingModel || state.savingModel) return;
    renderCurrentModel(data);
    if (!state.settingsDirty) applyModel(data);
  }
  async function switchModel() {
    const model = $("chat-model").value;
    if (!state.connected || state.authBusy || state.connecting || state.sending || state.loadingSession || state.switchingModel || state.savingModel || isActive() || !model || model === state.currentModel?.model) { if (state.currentModel) renderCurrentModel(state.currentModel); return; }
    const connection = state.connectionGeneration;
    state.switchingModel = true; state.modelRevision++; updateControls();
    try {
      const data = await post("/api/model", { model });
      if (connection !== state.connectionGeneration) return;
      renderCurrentModel(data); if (!state.settingsDirty) applyModel(data); notify();
    } catch (error) {
      if (connection === state.connectionGeneration) { if (state.currentModel) renderCurrentModel(state.currentModel); notify(errorText(error)); }
    } finally { if (connection === state.connectionGeneration) { state.switchingModel = false; updateControls(); } }
  }
  function applyModel(data) {
    invalidateModelList();
    renderCurrentModel(data);
    state.settingsDirty = false;
    state.draftModels = Array.isArray(data.models) ? data.models : [];
    $("model-base-url").value = data.baseUrl || "";
    $("model-name").value = data.model || "";
    $("model-api-key").value = "";
    $("key-status").textContent = data.hasApiKey ? "已配置" : "尚未配置";
    renderSettingsModels();
  }
  async function connect() {
    state.connecting = true;
    state.switchingModel = false; state.savingModel = false; state.modelRevision++; state.currentModel = null;
    const generation = ++state.connectionGeneration; clearPolling(); connected(false); state.loadingSession = false; selectDraft(null); state.sessionId = null;
    state.sessions = []; renderSessions(); renderMessages([]); renderRun(null); $("conversation-title").textContent = "新的开始";
    $("model-label").textContent = "正在连接…"; feedback("正在检查服务…");
    try {
      await api("/api/auth/me");
      if (generation !== state.connectionGeneration) return;
      const [model] = await Promise.all([api("/api/settings"), loadSessions()]);
      if (generation !== state.connectionGeneration) return;
      applyModel(model); connected(true); showAuthenticated(true); notify(); feedback(storageAvailable ? "连接成功。可以开始与AI助手对话。" : "连接成功，但浏览器不允许持久保存配置；关闭后需要重新填写。");
    } catch (error) {
      if (generation !== state.connectionGeneration) return;
      connected(false); showAuthenticated(false); $("model-label").textContent = "请先登录"; feedback(errorText(error), true); notify(errorText(error));
    } finally { if (generation === state.connectionGeneration) { state.connecting = false; updateControls(); } }
  }
  function persistConnection() {
    try { localStorage.setItem(storageKey, JSON.stringify({ baseUrl: state.baseUrl, token: state.token })); storageAvailable = true; }
    catch { storageAvailable = false; }
  }
  function forgetSession() {
    showAuthenticated(false);
    state.token = ""; state.connecting = false; persistConnection(); state.connectionGeneration++; state.generation++; clearPolling(); connected(false);
    state.sessions = []; state.sessionId = null; state.run = null; state.currentModel = null;
    state.drafts.clear(); state.draft = { text: "", images: [] }; state.drafts.set(draftKey(null), state.draft);
    $("message-input").value = ""; renderAttachments(); renderSessions(); renderMessages([]); renderRun(null);
    $("model-label").textContent = "请先登录"; $("chat-model").replaceChildren();
    $("model-api-key").value = ""; $("server-password").value = "";
    for (const id of ["current-password", "new-password", "confirm-password"]) $(id).value = "";
  }
  async function login() {
    if (state.authBusy || state.connecting || state.sending || state.loadingSession || state.switchingModel || state.savingModel) return;
    state.authBusy = true; updateControls();
    try {
      const url = new URL(nativeClient ? $("server-url").value.trim() : location.origin);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("请使用不含用户名、密码、查询参数或片段的 HTTP / HTTPS 服务地址。");
      const baseUrl = url.href.replace(/\/+$/, ""); const password = $("server-password").value;
      if (!password && (baseUrl !== state.baseUrl || !state.token)) throw new Error("请输入管理密码。");
      if (password || baseUrl !== state.baseUrl) { forgetSession(); state.baseUrl = baseUrl; }
      if (password) {
        const data = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) }, true);
        state.token = data.token;
      }
      $("server-password").value = ""; persistConnection(); await connect();
    } catch (error) { feedback(errorText(error), true); }
    finally { $("server-password").value = ""; state.authBusy = false; updateControls(); }
  }
  async function logout() {
    if (state.authBusy || state.connecting || state.sending || state.loadingSession || state.switchingModel || state.savingModel) return;
    state.authBusy = true; updateControls();
    try { if (state.token) await post("/api/auth/logout"); forgetSession(); feedback("已退出登录。"); }
    catch (error) { feedback(`退出未完成：${errorText(error)}。请恢复连接后重试。`, true); }
    finally { state.authBusy = false; updateControls(); }
  }
  async function changePassword() {
    if (!state.connected || state.authBusy || state.connecting || state.sending || state.loadingSession || state.switchingModel || state.savingModel) return;
    const currentPassword = $("current-password").value; const newPassword = $("new-password").value;
    const output = $("password-feedback"); output.textContent = "";
    if (newPassword.length < 8 || newPassword.length > 128) { output.textContent = "新密码须为 8–128 个字符。"; return; }
    if (newPassword !== $("confirm-password").value) { output.textContent = "两次新密码不一致。"; return; }
    state.authBusy = true; updateControls();
    try {
      const data = await api("/api/auth/password", { method: "PUT", body: JSON.stringify({ currentPassword, newPassword }) });
      const oldToken = state.token;
      for (const [key, draft] of [...state.drafts]) {
        const parts = JSON.parse(key);
        if (parts[0] === state.baseUrl && parts[1] === oldToken) { parts[1] = data.token; state.drafts.delete(key); state.drafts.set(JSON.stringify(parts), draft); }
      }
      state.token = data.token; state.modelRevision++; persistConnection();
      output.textContent = "密码已修改，其他设备需要重新登录。";
    } catch (error) { output.textContent = errorText(error); }
    finally { for (const id of ["current-password", "new-password", "confirm-password"]) $(id).value = ""; state.authBusy = false; updateControls(); }
  }
  function resizeComposer() {
    const input = $("message-input");
    const columns = Math.max(20, Math.floor(input.clientWidth / 14));
    input.rows = Math.min(6, Math.max(1, input.value.split("\n").reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / columns)), 0)));
    updateControls();
  }
  function initializeLogin() {
    $("server-address-field").hidden = !nativeClient;
    $("server-url").disabled = !nativeClient; $("server-url").required = nativeClient;
    $("server-url").value = state.baseUrl;
    $("login-description").textContent = nativeClient ? "填写服务器地址和管理密码后开始使用。" : "输入管理密码后开始使用。";
    showAuthenticated(false);
    if (state.token && state.baseUrl) return connect();
    feedback(nativeClient && !state.baseUrl ? "请填写服务器地址和管理密码。" : "请输入管理密码登录。");
  }
  $("fetch-models").addEventListener("click", fetchModels);
  $("model-base-url").addEventListener("input", () => { state.settingsDirty = true; invalidateModelList(); });
  $("model-api-key").addEventListener("input", () => { state.settingsDirty = true; invalidateModelList(); });
  $("model-name").addEventListener("input", () => { state.settingsDirty = true; renderSettingsModels(); });
  $("model-select").addEventListener("change", () => { state.settingsDirty = true; if ($("model-select").value) $("model-name").value = $("model-select").value; });
  $("chat-model").addEventListener("change", switchModel);
  $("attach-image").addEventListener("click", () => $("image-input").click());
  $("image-input").addEventListener("change", () => { addImages(Array.from($("image-input").files || [])); $("image-input").value = ""; });
  $("message-input").addEventListener("paste", (event) => {
    const files = Array.from(event.clipboardData?.items || []).filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter(Boolean);
    if (files.length) { if (!event.clipboardData.getData("text/plain")) event.preventDefault(); addImages(files); }
  });
  $("message-input").addEventListener("input", resizeComposer);
  $("message-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !matchMedia("(pointer: coarse)").matches) { event.preventDefault(); $("message-form").requestSubmit(); }
  });
  $("message-form").addEventListener("submit", async (event) => {
    event.preventDefault(); const content = $("message-input").value.trim();
    if ((!content && !state.draft.images.length) || !state.connected || state.loadingSession || state.sending || state.authBusy || state.switchingModel || state.savingModel || state.draft.images.some((image) => image.reading) || isActive()) return;
    const draft = state.draft; const images = draft.images.map(({ dataUrl }) => ({ dataUrl }));
    state.sending = true; updateControls(); notify(); const generation = state.generation;
    try {
      if (!state.sessionId) {
        const title = content.slice(0, 32) || "图片对话";
        const session = await post("/api/sessions", { title });
        if (generation !== state.generation) return;
        state.sessionId = session.id; state.drafts.set(draftKey(session.id), draft); state.drafts.delete(draftKey(null));
        $("conversation-title").textContent = session.title || title;
      }
      const result = await post(`/api/sessions/${encodeURIComponent(state.sessionId)}/messages`, { content, ...(images.length ? { images } : {}) });
      if (generation !== state.generation) return;
      draft.text = ""; draft.images = []; $("message-input").value = ""; renderAttachments(); resizeComposer();
      renderRun({ id: result.runId, status: "running", output: "" });
      try {
        const session = await api(`/api/sessions/${encodeURIComponent(state.sessionId)}`);
        if (generation !== state.generation) return;
        renderMessages(session.messages || []); scrollBottom();
      } catch (error) { notify(errorText(error)); }
      if (generation === state.generation) { pollRun(result.runId, generation); loadSessions().catch((error) => notify(errorText(error))); }
    } catch (error) {
      if (generation === state.generation) notify(`${errorText(error)} 若请求已发送但响应中断，请重新打开此对话确认状态，再决定是否重发。`);
    } finally { state.sending = false; updateControls(); }
  });
  async function approve(approved) {
    if (!state.run?.approval || state.approving || state.cancelling) return;
    const runId = state.run.id; const approvalId = state.run.approval.id; const generation = state.generation;
    state.approving = true; updateControls();
    try {
      await post(`/api/runs/${encodeURIComponent(runId)}/approval`, { approved, approvalId });
      if (generation === state.generation && state.run?.id === runId && state.run.approval?.id === approvalId) { renderRun({ ...state.run, approval: null, status: "running" }); notify(); }
    } catch (error) { if (generation === state.generation) notify(errorText(error)); }
    finally { state.approving = false; updateControls(); }
  }
  $("accept-approval").addEventListener("click", () => approve(true));
  $("reject-approval").addEventListener("click", () => approve(false));
  $("cancel-run").addEventListener("click", async () => {
    if (!isActive() || state.cancelling) return;
    const generation = state.generation; const id = state.run.id; state.cancelling = true; updateControls();
    try { await post(`/api/runs/${encodeURIComponent(id)}/cancel`); if (generation === state.generation) notify("已请求停止，正在等待服务端确认。"); }
    catch (error) { if (generation === state.generation) notify(errorText(error)); }
    finally { state.cancelling = false; updateControls(); }
  });
  $("connection-form").addEventListener("submit", (event) => { event.preventDefault(); login(); });
  $("logout").addEventListener("click", logout);
  $("password-form").addEventListener("submit", (event) => { event.preventDefault(); changePassword(); });
  $("model-form").addEventListener("submit", async (event) => {
    event.preventDefault(); if (!state.connected || state.authBusy || state.sending || state.savingModel || state.switchingModel || isActive()) return;
    const generation = state.connectionGeneration;
    state.savingModel = true; state.modelRevision++; updateControls();
    const body = { baseUrl: $("model-base-url").value.trim(), model: $("model-name").value.trim(), models: state.draftModels };
    const key = $("model-api-key").value.trim(); if (key) body.apiKey = key;
    $("save-model").disabled = true;
    try {
      const result = await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
      if (generation !== state.connectionGeneration) return;
      applyModel(result); feedback("模型设置已保存。");
    } catch (error) { if (generation === state.connectionGeneration) feedback(errorText(error), true); }
    finally { if (generation === state.connectionGeneration) { state.savingModel = false; updateControls(); } }
  });
  $("new-session").addEventListener("click", newConversation);
  $("open-settings").addEventListener("click", settings);
  $("connection-status").addEventListener("click", settings);
  $("close-settings").addEventListener("click", () => $("settings-dialog").close());
  $("menu-toggle").addEventListener("click", () => menu(!$("sidebar").classList.contains("open")));
  $("scrim").addEventListener("click", () => menu(false));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") menu(false); });
  document.querySelectorAll("[data-prompt]").forEach((button) => button.addEventListener("click", () => { $("message-input").value = button.dataset.prompt; resizeComposer(); $("message-input").focus(); }));
  initializeLogin();
})();
