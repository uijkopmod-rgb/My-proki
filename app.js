(() => {
  "use strict";

  const config = window.APP_CONFIG || {};
  const hasConfig = Boolean(
    config.supabaseUrl && config.supabaseAnonKey &&
    !String(config.supabaseUrl).includes("YOUR_") &&
    !String(config.supabaseAnonKey).includes("YOUR_")
  );
  const $ = (selector) => document.querySelector(selector);
  const allowedCategories = ["ทั่วไป", "Utility", "UI", "ระบบผู้เล่น", "อื่น ๆ"];
  const VIEWER_KEY_STORAGE = "scriptVault.viewerKey.v1";
  const SEARCH_HISTORY_STORAGE = "scriptVault.searchHistory.v1";

  const homePage = $("#homePage");
  const explorePage = $("#explorePage");
  const grid = $("#exploreScriptGrid");
  const featuredHost = $("#featuredScript");
  const toast = $("#toast");
  const submitDialog = $("#submitDialog");
  const detailDialog = $("#detailDialog");
  const adminDialog = $("#adminDialog");
  const submitForm = $("#submitForm");
  const searchInput = $("#exploreSearchInput");
  const categoryFilter = $("#exploreCategory");
  const sortFilter = $("#exploreSort");
  const emptyState = $("#exploreEmpty");
  const loadError = $("#exploreLoadError");

  let supabaseClient = null;
  let allScripts = [];
  let selectedScript = null;
  let toastTimer = null;
  let selectedCoverFile = null;
  let coverObjectUrl = "";
  let currentAdmin = false;
  let exploreIsOpen = false;
  let exploreStatePushed = false;
  let pendingSearchTimer = null;
  let lastRecordedSearch = "";

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
  }

  function safeStorageGet(key, fallback = "") {
    try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
  }

  function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); } catch { showToast("อุปกรณ์นี้ไม่อนุญาตให้บันทึกประวัติในเครื่อง"); }
  }

  function makeUuid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (character) => {
      const random = Math.random() * 16 | 0;
      return (character === "x" ? random : (random & 3 | 8)).toString(16);
    });
  }

  function getViewerKey() {
    let key = safeStorageGet(VIEWER_KEY_STORAGE);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
      key = makeUuid();
      safeStorageSet(VIEWER_KEY_STORAGE, key);
    }
    return key;
  }

  const viewerKey = getViewerKey();

  function safeHttpUrl(value) {
    if (!value || typeof value !== "string") return "";
    try {
      const url = new URL(value.trim());
      return ["https:", "http:"].includes(url.protocol) ? url.href : "";
    } catch { return ""; }
  }

  function safeYoutubeUrl(value) {
    const safe = safeHttpUrl(value);
    if (!safe) return "";
    try {
      const url = new URL(safe);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      return ["youtube.com", "m.youtube.com", "youtu.be", "youtube-nocookie.com"].includes(host) ? safe : "";
    } catch { return ""; }
  }

  function youtubeId(value) {
    const safe = safeYoutubeUrl(value);
    if (!safe) return "";
    try {
      const url = new URL(safe);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      if (host === "youtu.be") return url.pathname.split("/").filter(Boolean)[0] || "";
      const parts = url.pathname.split("/").filter(Boolean);
      if (url.searchParams.get("v")) return url.searchParams.get("v");
      if (["embed", "shorts", "live"].includes(parts[0])) return parts[1] || "";
      return "";
    } catch { return ""; }
  }

  function dateLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "วันที่ไม่ระบุ";
    return new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric" }).format(date);
  }

  function numberLabel(value) {
    return new Intl.NumberFormat("th-TH").format(Number(value) || 0);
  }

  function openDialog(dialog) {
    if (dialog && typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
  }

  function closeDialog(dialog) {
    if (dialog?.open) dialog.close();
  }

  function openExplorePage(pushState = true) {
    if (!explorePage || exploreIsOpen) return;
    exploreIsOpen = true;
    homePage.hidden = true;
    explorePage.hidden = false;
    document.body.classList.add("explore-active");
    if (pushState && location.hash !== "#explore") {
      history.pushState({ scriptVaultExplore: true }, "", "#explore");
      exploreStatePushed = true;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    searchInput?.focus({ preventScroll: true });
    renderScripts();
  }

  function closeExplorePage(useHistory = true) {
    if (!exploreIsOpen) return;
    if (useHistory && location.hash === "#explore" && exploreStatePushed) {
      history.back();
      return;
    }
    exploreIsOpen = false;
    exploreStatePushed = false;
    explorePage.hidden = true;
    homePage.hidden = false;
    document.body.classList.remove("explore-active");
    if (location.hash === "#explore") history.replaceState({}, "", `${location.pathname}${location.search}`);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function getInitials(title) {
    const words = String(title || "SC").trim().split(/\s+/).filter(Boolean);
    return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "SC";
  }

  async function copyText(value) {
    const text = String(value || "");
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const success = document.execCommand("copy");
        area.remove();
        if (!success) throw new Error("Copy command failed");
      }
      showToast("คัดลอกแล้ว");
    } catch {
      showToast("คัดลอกไม่สำเร็จ กรุณาลองอีกครั้ง");
    }
  }

  function makeScriptCard(script, featured = false) {
    const card = document.createElement("article");
    card.className = featured ? "script-card featured-card" : "script-card";

    const media = document.createElement("div");
    media.className = "card-media";
    const videoId = youtubeId(script.youtube_url);
    const imageUrl = safeHttpUrl(script.cover_url) || (videoId ? `https://img.youtube.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg` : "");
    const placeholder = document.createElement("div");
    placeholder.className = "media-placeholder";
    placeholder.textContent = getInitials(script.title);
    placeholder.hidden = Boolean(imageUrl);
    if (imageUrl) {
      const image = document.createElement("img");
      image.src = imageUrl;
      image.alt = `ภาพปก ${script.title || "Script"}`;
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => { image.remove(); placeholder.hidden = false; }, { once: true });
      media.appendChild(image);
    }
    media.appendChild(placeholder);

    const category = document.createElement("span");
    category.className = "category-pill";
    category.textContent = script.category || "ทั่วไป";
    media.appendChild(category);

    if (featured) {
      const rank = document.createElement("span");
      rank.className = "featured-rank-chip";
      rank.textContent = "อันดับ 1";
      media.appendChild(rank);
    }

    const body = document.createElement("div");
    body.className = "card-body";
    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = script.title || "Untitled Script";
    const description = document.createElement("p");
    description.className = "card-description";
    description.textContent = script.description || "ไม่มีรายละเอียดเพิ่มเติม";

    const meta = document.createElement("div");
    meta.className = "card-meta card-meta-views";
    const date = document.createElement("span");
    date.textContent = dateLabel(script.created_at);
    const views = document.createElement("span");
    views.className = "view-count-label";
    views.textContent = `◉ ${numberLabel(script.view_count)} ยอดดู`;
    meta.append(date, views);

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const viewButton = document.createElement("button");
    viewButton.type = "button";
    viewButton.className = "view-script";
    viewButton.textContent = "ดู Script";
    viewButton.addEventListener("click", () => showDetails(script));
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "copy-script";
    copyButton.textContent = "คัดลอก";
    copyButton.addEventListener("click", () => copyText(script.script_code || ""));
    actions.append(viewButton, copyButton);

    body.append(title, description, meta, actions);
    card.append(media, body);
    return card;
  }

  function updateHomeStats() {
    $("#totalCount").textContent = numberLabel(allScripts.length);
    $("#exploreTotal").textContent = numberLabel(allScripts.length);
    const categories = new Set(allScripts.map((item) => item.category || "ทั่วไป"));
    $("#categoryCount").textContent = numberLabel(categories.size);
  }

  function setupCategoryFilter() {
    const categories = new Set([...allowedCategories, ...allScripts.map((item) => item.category).filter(Boolean)]);
    const selected = categoryFilter.value;
    categoryFilter.replaceChildren();
    const allOption = document.createElement("option");
    allOption.value = "all";
    allOption.textContent = "ทุกหมวดหมู่";
    categoryFilter.appendChild(allOption);
    [...categories].sort((a, b) => a.localeCompare(b, "th")).forEach((name) => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      categoryFilter.appendChild(option);
    });
    categoryFilter.value = categories.has(selected) ? selected : "all";
  }

  function getSearchHistory() {
    try {
      const parsed = JSON.parse(safeStorageGet(SEARCH_HISTORY_STORAGE, "[]"));
      return Array.isArray(parsed) ? parsed.filter((term) => typeof term === "string").slice(0, 10) : [];
    } catch { return []; }
  }

  function saveSearchHistory(term) {
    const normalized = String(term || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (normalized.length < 2) return;
    const historyItems = getSearchHistory().filter((item) => item.toLocaleLowerCase() !== normalized.toLocaleLowerCase());
    historyItems.unshift(normalized);
    safeStorageSet(SEARCH_HISTORY_STORAGE, JSON.stringify(historyItems.slice(0, 10)));
    renderSearchHistory();
  }

  function makeSearchChip(term, className = "") {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `search-chip ${className}`.trim();
    chip.textContent = term;
    chip.addEventListener("click", () => applySearchTerm(term, true));
    return chip;
  }

  function renderSearchHistory() {
    const host = $("#recentSearches");
    host.replaceChildren();
    const historyItems = getSearchHistory();
    if (!historyItems.length) {
      const empty = document.createElement("span");
      empty.className = "muted-inline";
      empty.textContent = "ยังไม่มีประวัติการค้นหา";
      host.appendChild(empty);
      return;
    }
    historyItems.forEach((term) => host.appendChild(makeSearchChip(term, "history-chip")));
  }

  async function loadPopularSearches() {
    const host = $("#popularSearches");
    if (!supabaseClient) return;
    const { data, error } = await supabaseClient.rpc("get_popular_script_searches", { p_limit: 8 });
    host.replaceChildren();
    if (error || !Array.isArray(data) || data.length === 0) {
      const empty = document.createElement("span");
      empty.className = "muted-inline";
      empty.textContent = "ยังไม่มีคำค้นหายอดนิยม";
      host.appendChild(empty);
      return;
    }
    data.forEach((item) => {
      if (item.search_term) host.appendChild(makeSearchChip(item.search_term, "popular-chip"));
    });
  }

  async function recordSearchTerm(term) {
    const normalized = String(term || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (!supabaseClient || normalized.length < 2 || normalized.toLocaleLowerCase() === lastRecordedSearch) return;
    lastRecordedSearch = normalized.toLocaleLowerCase();
    const { error } = await supabaseClient.rpc("record_script_search", { p_term: normalized });
    if (!error) loadPopularSearches();
  }

  function applySearchTerm(term, record = false) {
    searchInput.value = term;
    renderScripts();
    if (record) {
      saveSearchHistory(term);
      recordSearchTerm(term);
    }
  }

  function renderScripts() {
    if (!grid || !featuredHost) return;
    const query = searchInput.value.trim().toLocaleLowerCase();
    const category = categoryFilter.value;
    const featured = [...allScripts].sort((a, b) => (Number(b.view_count) || 0) - (Number(a.view_count) || 0) || new Date(b.created_at) - new Date(a.created_at))[0] || null;
    featuredHost.replaceChildren();
    if (featured) featuredHost.appendChild(makeScriptCard(featured, true));
    else {
      const emptyFeatured = document.createElement("div");
      emptyFeatured.className = "featured-loading";
      emptyFeatured.textContent = "ยังไม่มีสคริปต์ในคลัง";
      featuredHost.appendChild(emptyFeatured);
    }

    let filtered = allScripts.filter((script) => {
      const searchable = `${script.title || ""} ${script.description || ""} ${script.category || ""} ${script.script_code || ""}`.toLocaleLowerCase();
      const matchesQuery = !query || searchable.includes(query);
      const matchesCategory = category === "all" || script.category === category;
      return matchesQuery && matchesCategory && (!featured || script.id !== featured.id);
    });

    if (sortFilter.value === "newest") filtered.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    else if (sortFilter.value === "oldest") filtered.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    else filtered.sort((a, b) => (Number(b.view_count) || 0) - (Number(a.view_count) || 0) || new Date(b.created_at) - new Date(a.created_at));

    grid.replaceChildren();
    filtered.forEach((script) => grid.appendChild(makeScriptCard(script)));
    $("#exploreResultsLabel").textContent = `พบ ${numberLabel(filtered.length + (featured ? 1 : 0))} รายการ`;
    emptyState.hidden = filtered.length > 0 || Boolean(featured && !query && category === "all");
    if (!featured && !filtered.length) emptyState.hidden = false;
    updateHomeStats();
  }

  async function loadScripts() {
    if (!hasConfig || !window.supabase?.createClient) {
      $("#exploreResultsLabel").textContent = "ยังไม่ได้ตั้งค่าฐานข้อมูล";
      loadError.hidden = false;
      loadError.textContent = "กรุณาตรวจสอบค่า Project URL และ Publishable Key ใน config.js";
      return;
    }

    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    featuredHost.innerHTML = '<div class="featured-loading">กำลังโหลดสคริปต์ยอดนิยม...</div>';
    grid.innerHTML = '<div class="loading-card">กำลังโหลดคลังสคริปต์...</div>';

    const { data, error } = await supabaseClient
      .from("scripts")
      .select("id,title,category,description,youtube_url,cover_url,script_url,script_code,created_at,view_count")
      .eq("status", "approved")
      .order("view_count", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(300);

    if (error) {
      grid.replaceChildren();
      featuredHost.replaceChildren();
      loadError.hidden = false;
      loadError.textContent = `โหลดข้อมูลไม่สำเร็จ: ${error.message} — ตรวจสอบว่าได้รัน supabase.sql เวอร์ชันล่าสุดแล้ว`;
      $("#exploreResultsLabel").textContent = "เกิดข้อผิดพลาดในการโหลด";
      return;
    }

    loadError.hidden = true;
    allScripts = Array.isArray(data) ? data : [];
    setupCategoryFilter();
    updateHomeStats();
    renderScripts();
    renderSearchHistory();
    await loadPopularSearches();
    await refreshAdminState();
  }

  async function countScriptView(script) {
    if (!supabaseClient || !script?.id) return;
    const { data, error } = await supabaseClient.rpc("record_script_view", {
      p_script_id: script.id,
      p_viewer_key: viewerKey
    });
    if (error) return;
    const newCount = Number(data);
    if (Number.isFinite(newCount)) {
      script.view_count = newCount;
      $("#detailViews").textContent = numberLabel(newCount);
      renderScripts();
    }
  }

  function showDetails(script) {
    selectedScript = script;
    $("#detailTitle").textContent = script.title || "Script";
    $("#detailMeta").textContent = `${script.category || "ทั่วไป"} · ${dateLabel(script.created_at)}`;
    $("#detailDescription").textContent = script.description || "ไม่มีรายละเอียดเพิ่มเติม";
    $("#detailCode").textContent = script.script_code || "ไม่มีโค้ดสคริปต์แนบมา";
    $("#detailViews").textContent = numberLabel(script.view_count);

    const coverUrl = safeHttpUrl(script.cover_url);
    const coverWrap = $("#detailCoverWrap");
    if (coverUrl) {
      $("#detailCover").src = coverUrl;
      coverWrap.hidden = false;
    } else {
      $("#detailCover").removeAttribute("src");
      coverWrap.hidden = true;
    }

    const scriptUrl = safeHttpUrl(script.script_url);
    const youtubeUrl = safeYoutubeUrl(script.youtube_url);
    const linksWrap = $("#detailLinks");
    const scriptLink = $("#detailScriptLink");
    const youtubeLink = $("#detailYoutube");
    scriptLink.hidden = !scriptUrl;
    youtubeLink.hidden = !youtubeUrl;
    if (scriptUrl) scriptLink.href = scriptUrl;
    if (youtubeUrl) youtubeLink.href = youtubeUrl;
    linksWrap.hidden = !scriptUrl && !youtubeUrl;

    openDialog(detailDialog);
    countScriptView(script);
  }

  async function uploadCover(file) {
    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowedTypes.includes(file.type)) throw new Error("รองรับเฉพาะ JPG, PNG, WEBP หรือ GIF");
    if (file.size > 5 * 1024 * 1024) throw new Error("รูปภาพต้องมีขนาดไม่เกิน 5 MB");
    const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
    const path = `${viewerKey}/${makeUuid()}.${extensions[file.type]}`;
    const { error } = await supabaseClient.storage.from("script-covers").upload(path, file, {
      cacheControl: "3600",
      contentType: file.type,
      upsert: false
    });
    if (error) throw new Error(`อัปโหลดรูปไม่สำเร็จ: ${error.message}`);
    const result = supabaseClient.storage.from("script-covers").getPublicUrl(path);
    return result?.data?.publicUrl || "";
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!supabaseClient) return showToast("ไม่สามารถเชื่อมต่อฐานข้อมูลได้");

    const formData = new FormData(submitForm);
    if (String(formData.get("website") || "").trim()) return;
    const title = String(formData.get("title") || "").trim();
    const category = String(formData.get("category") || "ทั่วไป").trim();
    const description = String(formData.get("description") || "").trim();
    const scriptCode = String(formData.get("script_code") || "").trim();
    const youtubeInput = String(formData.get("youtube_url") || "").trim();
    const coverInput = String(formData.get("cover_url") || "").trim();
    const scriptInput = String(formData.get("script_url") || "").trim();

    if (title.length < 2 || !scriptCode) return showToast("กรุณากรอกชื่อและโค้ดสคริปต์ให้ครบ");
    if (youtubeInput && !safeYoutubeUrl(youtubeInput)) return showToast("ลิงก์วิดีโอต้องเป็นลิงก์ YouTube");
    if (coverInput && !safeHttpUrl(coverInput)) return showToast("ลิงก์รูปปกต้องเป็น URL ที่ถูกต้อง");
    if (scriptInput && !safeHttpUrl(scriptInput)) return showToast("ลิงก์ Script ต้องขึ้นต้นด้วย http:// หรือ https://");

    const submitButton = $("#submitButton");
    submitButton.disabled = true;
    submitButton.textContent = "กำลังอัปโหลดและเผยแพร่...";

    try {
      let coverUrl = coverInput ? safeHttpUrl(coverInput) : null;
      if (selectedCoverFile) coverUrl = await uploadCover(selectedCoverFile);

      const { error } = await supabaseClient.from("scripts").insert({
        title,
        category,
        description,
        youtube_url: youtubeInput ? safeYoutubeUrl(youtubeInput) : null,
        cover_url: coverUrl,
        script_url: scriptInput ? safeHttpUrl(scriptInput) : null,
        script_code: scriptCode,
        submitter_key: viewerKey,
        status: "approved"
      });
      if (error) throw error;

      submitForm.reset();
      clearCoverSelection();
      closeDialog(submitDialog);
      await loadScripts();
      showToast("ส่งสำเร็จ! สคริปต์เผยแพร่ในคลังแล้ว");
    } catch (error) {
      showToast(error?.message || "ส่งสคริปต์ไม่สำเร็จ กรุณาลองอีกครั้ง");
    } finally {
      submitButton.disabled = false;
      submitButton.innerHTML = 'ส่งและเผยแพร่ <span class="arrow">↗</span>';
    }
  }

  function clearCoverSelection() {
    selectedCoverFile = null;
    $("#coverFile").value = "";
    $("#coverFileName").textContent = "ยังไม่ได้เลือกรูป";
    $("#coverPreview").hidden = true;
    $("#coverPreviewImage").removeAttribute("src");
    if (coverObjectUrl) URL.revokeObjectURL(coverObjectUrl);
    coverObjectUrl = "";
  }

  function handleCoverSelection(file) {
    if (!file) return;
    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowedTypes.includes(file.type)) {
      clearCoverSelection();
      showToast("รองรับเฉพาะไฟล์ JPG, PNG, WEBP หรือ GIF");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      clearCoverSelection();
      showToast("รูปภาพต้องมีขนาดไม่เกิน 5 MB");
      return;
    }
    selectedCoverFile = file;
    $("#coverFileName").textContent = file.name;
    if (coverObjectUrl) URL.revokeObjectURL(coverObjectUrl);
    coverObjectUrl = URL.createObjectURL(file);
    $("#coverPreviewImage").src = coverObjectUrl;
    $("#coverPreview").hidden = false;
  }

  function openSubmit() {
    if (!supabaseClient) return showToast("กรุณาตั้งค่า Supabase ก่อนใช้งาน");
    openDialog(submitDialog);
  }

  async function refreshAdminState() {
    if (!supabaseClient) return;
    const { data: sessionData } = await supabaseClient.auth.getSession();
    const session = sessionData?.session;
    if (!session) {
      currentAdmin = false;
      $("#adminAccessButton").textContent = "Admin";
      $("#adminAccessButton").classList.remove("is-admin");
      return;
    }
    const { data, error } = await supabaseClient.rpc("is_script_admin");
    currentAdmin = !error && data === true;
    if (!currentAdmin) {
      await supabaseClient.auth.signOut();
      $("#adminAccessButton").textContent = "Admin";
      $("#adminAccessButton").classList.remove("is-admin");
      return;
    }
    $("#adminAccessButton").textContent = "Admin · ออกจากระบบ";
    $("#adminAccessButton").classList.add("is-admin");
  }

  async function handleAdminLogin(event) {
    event.preventDefault();
    if (!supabaseClient) return;
    const email = $("#adminEmail").value.trim();
    const password = $("#adminPassword").value;
    const button = $("#adminLoginButton");
    button.disabled = true;
    button.textContent = "กำลังเข้าสู่ระบบ...";
    try {
      const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      const { data, error: roleError } = await supabaseClient.rpc("is_script_admin");
      if (roleError || data !== true) {
        await supabaseClient.auth.signOut();
        throw new Error("บัญชีนี้ยังไม่ได้รับสิทธิ์ Admin");
      }
      currentAdmin = true;
      $("#adminAccessButton").textContent = "Admin · ออกจากระบบ";
      $("#adminAccessButton").classList.add("is-admin");
      $("#adminPassword").value = "";
      closeDialog(adminDialog);
      showToast("เข้าสู่ระบบ Admin แล้ว ยอดดูจากบัญชีนี้จะไม่นับ");
    } catch (error) {
      showToast(error?.message || "เข้าสู่ระบบไม่สำเร็จ");
    } finally {
      button.disabled = false;
      button.textContent = "เข้าสู่ระบบ";
    }
  }

  async function handleAdminButton() {
    if (!supabaseClient) return;
    if (currentAdmin) {
      await supabaseClient.auth.signOut();
      currentAdmin = false;
      $("#adminAccessButton").textContent = "Admin";
      $("#adminAccessButton").classList.remove("is-admin");
      showToast("ออกจากระบบ Admin แล้ว");
      return;
    }
    openDialog(adminDialog);
  }

  function setupEvents() {
    ["#openExploreTop", "#openExploreHero"].forEach((selector) => {
      $(selector).addEventListener("click", () => openExplorePage(true));
    });
    $("#backHome").addEventListener("click", () => closeExplorePage(true));
    $("#exploreBackFooter").addEventListener("click", () => closeExplorePage(true));
    window.addEventListener("popstate", () => {
      if (location.hash !== "#explore" && exploreIsOpen) closeExplorePage(false);
      else if (location.hash === "#explore" && !exploreIsOpen) openExplorePage(false);
    });
    if (location.hash === "#explore") openExplorePage(false);

    ["#openSubmitTop", "#openSubmitHero", "#openSubmitBottom", "#openSubmitExplore"].forEach((selector) => {
      $(selector).addEventListener("click", openSubmit);
    });

    document.querySelectorAll("[data-close]").forEach((button) => {
      button.addEventListener("click", () => closeDialog(document.getElementById(button.dataset.close)));
    });
    [submitDialog, detailDialog, adminDialog].forEach((dialog) => {
      dialog.addEventListener("click", (event) => { if (event.target === dialog) closeDialog(dialog); });
    });

    submitForm.addEventListener("submit", handleSubmit);
    $("#chooseCoverButton").addEventListener("click", () => $("#coverFile").click());
    $("#coverFile").addEventListener("change", (event) => handleCoverSelection(event.target.files?.[0]));
    $("#removeCoverButton").addEventListener("click", clearCoverSelection);

    $("#exploreSearchForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const term = searchInput.value.trim();
      if (term.length >= 2) {
        saveSearchHistory(term);
        recordSearchTerm(term);
      }
      renderScripts();
    });
    searchInput.addEventListener("input", () => {
      clearTimeout(pendingSearchTimer);
      pendingSearchTimer = setTimeout(renderScripts, 120);
    });
    categoryFilter.addEventListener("change", renderScripts);
    sortFilter.addEventListener("change", renderScripts);
    $("#clearSearchHistory").addEventListener("click", () => {
      safeStorageSet(SEARCH_HISTORY_STORAGE, "[]");
      renderSearchHistory();
      showToast("ล้างประวัติการค้นหาแล้ว");
    });

    $("#copyDetailButton").addEventListener("click", () => selectedScript && copyText(selectedScript.script_code || ""));
    $("#copyDetailBottom").addEventListener("click", () => selectedScript && copyText(selectedScript.script_code || ""));
    $("#adminAccessButton").addEventListener("click", handleAdminButton);
    $("#adminLoginForm").addEventListener("submit", handleAdminLogin);

    document.addEventListener("keydown", (event) => {
      if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
        event.preventDefault();
        if (!exploreIsOpen) openExplorePage(true);
        searchInput.focus();
      }
      if (event.key === "Escape" && exploreIsOpen && !submitDialog.open && !detailDialog.open && !adminDialog.open) closeExplorePage(false);
    });
  }

  if (config.siteName) {
    $("#brandName").textContent = config.siteName;
    document.title = `${config.siteName} — คลังสคริปต์`;
  }
  $("#footerCreator").textContent = config.creatorName || "Community";
  $("#yearNow").textContent = String(new Date().getFullYear());

  setupEvents();
  renderSearchHistory();
  loadScripts();
})();
