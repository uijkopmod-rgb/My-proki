(() => {
  "use strict";

  const config = window.APP_CONFIG || {};
  const $ = (selector) => document.querySelector(selector);
  const allowedCategories = ["ทั่วไป", "Utility", "UI", "ระบบผู้เล่น", "อื่น ๆ"];
  const VIEWER_KEY_STORAGE = "scriptVault.viewerKey.v3";
  const SEARCH_HISTORY_STORAGE = "scriptVault.searchHistory.v1";
  const hasConfig = Boolean(config.supabaseUrl && config.supabaseAnonKey &&
    !String(config.supabaseUrl).includes("YOUR_") && !String(config.supabaseAnonKey).includes("YOUR_"));

  const homePage = $("#homePage");
  const explorePage = $("#explorePage");
  const grid = $("#exploreScriptGrid");
  const featuredHost = $("#featuredScript");
  const toast = $("#toast");
  const submitDialog = $("#submitDialog");
  const detailDialog = $("#detailDialog");
  const accountDialog = $("#accountDialog");
  const profileDialog = $("#profileDialog");
  const publicProfileDialog = $("#publicProfileDialog");
  const searchInput = $("#exploreSearchInput");
  const categoryFilter = $("#exploreCategory");
  const sortFilter = $("#exploreSort");
  const emptyState = $("#exploreEmpty");
  const loadError = $("#exploreLoadError");
  const submitForm = $("#submitForm");

  let supabaseClient = null;
  let currentSession = null;
  let currentUser = null;
  let currentProfile = null;
  let currentAdmin = false;
  let allScripts = [];
  let selectedScript = null;
  let selectedCoverFile = null;
  let coverObjectUrl = "";
  let toastTimer = null;
  let exploreIsOpen = false;
  let exploreStatePushed = false;
  let pendingSearchTimer = null;
  let lastRecordedSearch = "";

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
  }

  function safeStorageGet(key, fallback = "") {
    try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
  }

  function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); } catch { showToast("อุปกรณ์นี้ไม่สามารถบันทึกข้อมูลในเครื่องได้"); }
  }

  function makeUuid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 3 | 8)).toString(16);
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

  function safeCoverUrl(value) {
    if (typeof value !== "string") return "";
    const normalized = value.trim();
    if (
      normalized.length <= 600000 &&
      /^data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(normalized)
    ) {
      return normalized;
    }
    return safeHttpUrl(normalized);
  }

  function safeYoutubeUrl(value) {
    const safe = safeHttpUrl(value);
    if (!safe) return "";
    try {
      const host = new URL(safe).hostname.toLowerCase().replace(/^www\./, "");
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
      return url.searchParams.get("v") || (["embed", "shorts", "live"].includes(parts[0]) ? parts[1] || "" : "");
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
    if (dialog && !dialog.open) dialog.showModal();
  }

  function closeDialog(dialog) {
    if (dialog?.open) dialog.close();
  }

  function roleLabel(role) {
    return role === "admin" ? "OFFICIAL ADMIN" : "สมาชิก";
  }

  function createRoleBadge(role) {
    const badge = document.createElement("span");
    badge.className = role === "admin" ? "official-badge" : "member-badge";
    badge.textContent = roleLabel(role);
    return badge;
  }

  function openExplorePage(pushState = true) {
    if (exploreIsOpen) return;
    exploreIsOpen = true;
    homePage.hidden = true;
    explorePage.hidden = false;
    document.body.classList.add("explore-active");
    if (pushState && location.hash !== "#explore") {
      history.pushState({ scriptVaultExplore: true }, "", "#explore");
      exploreStatePushed = true;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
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

  function createAuthorButton(profileId, username, role = "member", prefix = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "profile-author-button";
    const name = document.createElement("span");
    name.textContent = `${prefix}${username || "สมาชิกคลัง"}`;
    button.append(name, createRoleBadge(role));
    button.disabled = !profileId;
    if (profileId) button.addEventListener("click", () => showPublicProfile(profileId, username));
    return button;
  }

  function makeScriptCard(script, featured = false) {
    const card = document.createElement("article");
    card.className = featured ? "script-card featured-card" : "script-card";

    const media = document.createElement("div");
    media.className = "card-media";
    const videoId = youtubeId(script.youtube_url);
    const imageUrl = safeCoverUrl(script.cover_url) || (videoId ? `https://img.youtube.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg` : "");
    const placeholder = document.createElement("div");
    placeholder.className = "media-placeholder";
    placeholder.textContent = String(script.title || "SC").trim().slice(0, 2).toUpperCase();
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
    const author = createAuthorButton(script.submitter_id, script.profiles?.username, script.profiles?.role, "โดย ");
    author.classList.add("card-author");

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

    if (currentAdmin) {
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "delete-script";
      deleteButton.textContent = "ลบ";
      deleteButton.addEventListener("click", () => deleteScript(script));
      actions.appendChild(deleteButton);
    }

    body.append(title, description, author, meta, actions);
    card.append(media, body);
    return card;
  }

  async function copyText(value) {
    const text = String(value || "");
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) throw new Error("Copy failed");
      }
      showToast("คัดลอกแล้ว");
    } catch { showToast("คัดลอกไม่สำเร็จ กรุณาลองอีกครั้ง"); }
  }

  function updateStats() {
    $("#totalCount").textContent = numberLabel(allScripts.length);
    $("#exploreTotal").textContent = numberLabel(allScripts.length);
    const categories = new Set(allScripts.map((script) => script.category || "ทั่วไป"));
    $("#categoryCount").textContent = numberLabel(categories.size);
  }

  function setupCategoryFilter() {
    const categories = new Set([...allowedCategories, ...allScripts.map((script) => script.category).filter(Boolean)]);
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
      const items = JSON.parse(safeStorageGet(SEARCH_HISTORY_STORAGE, "[]"));
      return Array.isArray(items) ? items.filter((term) => typeof term === "string").slice(0, 10) : [];
    } catch { return []; }
  }

  function saveSearchHistory(term) {
    const normalized = String(term || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (normalized.length < 2) return;
    const items = getSearchHistory().filter((item) => item.toLocaleLowerCase() !== normalized.toLocaleLowerCase());
    items.unshift(normalized);
    safeStorageSet(SEARCH_HISTORY_STORAGE, JSON.stringify(items.slice(0, 10)));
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
    const items = getSearchHistory();
    if (!items.length) {
      const empty = document.createElement("span");
      empty.className = "muted-inline";
      empty.textContent = "ยังไม่มีประวัติการค้นหา";
      host.appendChild(empty);
      return;
    }
    items.forEach((term) => host.appendChild(makeSearchChip(term, "history-chip")));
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
    if (!error) await loadPopularSearches();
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
    const isSearching = query.length > 0 || category !== "all";
    const featuredSection = $("#featuredSection");
    const featured = isSearching ? null : [...allScripts].sort((a, b) =>
      (Number(b.view_count) || 0) - (Number(a.view_count) || 0) ||
      new Date(b.created_at) - new Date(a.created_at))[0] || null;

    featuredSection.hidden = isSearching || !featured;
    featuredHost.replaceChildren();
    if (featured) featuredHost.appendChild(makeScriptCard(featured, true));

    let filtered = allScripts.filter((script) => {
      const searchable = `${script.title || ""} ${script.description || ""} ${script.category || ""} ${script.script_code || ""} ${script.profiles?.username || ""}`.toLocaleLowerCase();
      const matchesQuery = !query || searchable.includes(query);
      const matchesCategory = category === "all" || script.category === category;
      return matchesQuery && matchesCategory && (!featured || script.id !== featured.id);
    });

    if (sortFilter.value === "newest") filtered.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    else if (sortFilter.value === "oldest") filtered.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    else filtered.sort((a, b) => (Number(b.view_count) || 0) - (Number(a.view_count) || 0) || new Date(b.created_at) - new Date(a.created_at));

    grid.replaceChildren();
    filtered.forEach((script) => grid.appendChild(makeScriptCard(script)));
    $("#exploreResultsLabel").textContent = isSearching
      ? `ผลการค้นหา ${numberLabel(filtered.length)} รายการ`
      : `ทั้งหมด ${numberLabel(allScripts.length)} สคริปต์`;
    emptyState.hidden = filtered.length > 0;
    updateStats();
  }

  async function loadScripts() {
    if (!hasConfig || !window.supabase?.createClient) {
      $("#exploreResultsLabel").textContent = "ยังไม่ได้ตั้งค่าฐานข้อมูล";
      loadError.hidden = false;
      loadError.textContent = "กรุณาตรวจสอบ Project URL และ Publishable Key ใน config.js";
      return;
    }

    const { data, error } = await supabaseClient.from("scripts")
      .select("id,title,category,description,youtube_url,cover_url,script_url,script_code,created_at,view_count,submitter_id,profiles(username,role)")
      .eq("status", "approved")
      .order("view_count", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(300);

    if (error) {
      grid.replaceChildren();
      featuredHost.replaceChildren();
      loadError.hidden = false;
      loadError.textContent = `โหลดข้อมูลไม่สำเร็จ: ${error.message} — ตรวจสอบว่ารัน anonymous-profile-system.sql แล้ว`;
      $("#exploreResultsLabel").textContent = "เกิดข้อผิดพลาดในการโหลด";
      return;
    }

    loadError.hidden = true;
    allScripts = Array.isArray(data) ? data : [];
    setupCategoryFilter();
    renderScripts();
    await loadPopularSearches();
  }

  async function countScriptView(script) {
    if (!supabaseClient || !script?.id) return;
    const { data, error } = await supabaseClient.rpc("record_script_view", {
      p_script_id: script.id,
      p_viewer_key: viewerKey
    });
    if (error) return;
    const nextCount = Number(data);
    if (Number.isFinite(nextCount)) {
      script.view_count = nextCount;
      $("#detailViews").textContent = numberLabel(nextCount);
      renderScripts();
    }
  }

  async function showPublicProfile(profileId, fallbackUsername = "") {
    if (!profileId) return;
    const { data: profile, error } = await supabaseClient.from("profiles")
      .select("id,username,role,created_at").eq("id", profileId).maybeSingle();
    if (error) return showToast("โหลดโปรไฟล์ไม่สำเร็จ");
    const username = profile?.username || fallbackUsername || "สมาชิกคลัง";
    $("#publicProfileName").textContent = username;
    $("#publicProfileAvatar").textContent = username.slice(0, 1).toLocaleUpperCase();
    const publicRoleBadge = $("#publicProfileBadge");
    publicRoleBadge.hidden = false;
    publicRoleBadge.className = profile?.role === "admin" ? "official-badge" : "member-badge";
    publicRoleBadge.textContent = roleLabel(profile?.role);
    $("#publicProfileScripts").replaceChildren();
    const { data: scripts, error: scriptsError } = await supabaseClient.from("scripts")
      .select("id,title,category,created_at,view_count")
      .eq("submitter_id", profileId).eq("status", "approved")
      .order("created_at", { ascending: false }).limit(100);
    if (scriptsError) {
      $("#publicProfileCount").textContent = "ไม่สามารถโหลดรายการสคริปต์ได้";
    } else {
      const items = Array.isArray(scripts) ? scripts : [];
      $("#publicProfileCount").textContent = `สคริปต์ที่เผยแพร่ ${numberLabel(items.length)} รายการ`;
      if (!items.length) {
        const empty = document.createElement("p");
        empty.className = "profile-empty";
        empty.textContent = "สมาชิกคนนี้ยังไม่มีสคริปต์ที่เผยแพร่";
        $("#publicProfileScripts").appendChild(empty);
      } else {
        items.forEach((item) => {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "profile-script-item";
          const title = document.createElement("strong");
          title.textContent = item.title || "Untitled Script";
          const meta = document.createElement("span");
          meta.textContent = `${item.category || "ทั่วไป"} · ${numberLabel(item.view_count)} ยอดดู`;
          row.append(title, meta);
          row.addEventListener("click", () => {
            closeDialog(publicProfileDialog);
            const fullScript = allScripts.find((entry) => entry.id === item.id);
            if (fullScript) showDetails(fullScript);
            else showToast("สคริปต์นี้ไม่อยู่ในรายการที่โหลดอยู่ กรุณารีเฟรชหน้า");
          });
          $("#publicProfileScripts").appendChild(row);
        });
      }
    }
    openDialog(publicProfileDialog);
  }

  function showDetails(script) {
    selectedScript = script;
    $("#detailTitle").textContent = script.title || "Script";
    $("#detailMeta").textContent = `${script.category || "ทั่วไป"} · ${dateLabel(script.created_at)}`;
    $("#detailDescription").textContent = script.description || "ไม่มีรายละเอียดเพิ่มเติม";
    $("#detailCode").textContent = script.script_code || "ไม่มีโค้ดสคริปต์แนบมา";
    $("#detailViews").textContent = numberLabel(script.view_count);
    $("#detailAuthor").replaceChildren(createAuthorButton(script.submitter_id, script.profiles?.username, script.profiles?.role, "สร้างโดย "));

    const coverUrl = safeCoverUrl(script.cover_url);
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
    $("#detailScriptLink").hidden = !scriptUrl;
    $("#detailYoutube").hidden = !youtubeUrl;
    if (scriptUrl) $("#detailScriptLink").href = scriptUrl;
    if (youtubeUrl) $("#detailYoutube").href = youtubeUrl;
    $("#detailLinks").hidden = !scriptUrl && !youtubeUrl;
    $("#deleteDetailButton").hidden = !currentAdmin;

    openDialog(detailDialog);
    countScriptView(script);
  }

  async function deleteScript(script) {
    if (!currentAdmin) return showToast("บัญชีนี้ไม่มีสิทธิ์ลบสคริปต์");
    const title = script?.title || "สคริปต์นี้";
    if (!window.confirm(`ต้องการลบ "${title}" ออกจากคลังใช่ไหม? รายการนี้จะไม่แสดงแก่ผู้ใช้อื่นอีก`)) return;
    const { error } = await supabaseClient.from("scripts").delete().eq("id", script.id);
    if (error) return showToast(`ลบไม่สำเร็จ: ${error.message}`);
    allScripts = allScripts.filter((item) => item.id !== script.id);
    if (selectedScript?.id === script.id) closeDialog(detailDialog);
    renderScripts();
    showToast("ลบสคริปต์ออกจากคลังแล้ว");
  }

  function getImageInfo(file) {
    const byExtension = {
      jpg: { mime: "image/jpeg", ext: "jpg" },
      jpeg: { mime: "image/jpeg", ext: "jpg" },
      png: { mime: "image/png", ext: "png" },
      webp: { mime: "image/webp", ext: "webp" },
      gif: { mime: "image/gif", ext: "gif" }
    };
    const byMime = {
      "image/jpeg": { mime: "image/jpeg", ext: "jpg" },
      "image/png": { mime: "image/png", ext: "png" },
      "image/webp": { mime: "image/webp", ext: "webp" },
      "image/gif": { mime: "image/gif", ext: "gif" }
    };
    const ext = String(file?.name || "").split(".").pop().toLowerCase();
    return byMime[file?.type] || byExtension[ext] || null;
  }

  async function compressCoverForDatabase(file) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const image = new Image();

      image.onload = () => {
        try {
          let width = Math.min(image.naturalWidth || image.width, 1000);
          let height = Math.max(1, Math.round(width * (image.naturalHeight || image.height) /
            Math.max(1, image.naturalWidth || image.width)));

          for (let attempt = 0; attempt < 9; attempt += 1) {
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(width));
            canvas.height = Math.max(1, Math.round(height));

            const context = canvas.getContext("2d");
            if (!context) throw new Error("เบราว์เซอร์ไม่สามารถประมวลผลรูปภาพได้");

            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);

            for (const quality of [0.76, 0.66, 0.56]) {
              const dataUrl = canvas.toDataURL("image/jpeg", quality);
              if (dataUrl.length <= 600000) {
                URL.revokeObjectURL(objectUrl);
                resolve(dataUrl);
                return;
              }
            }

            width *= 0.82;
            height *= 0.82;
          }

          throw new Error("รูปมีขนาดใหญ่เกินไป แม้บีบอัดแล้วก็ยังบันทึกไม่ได้");
        } catch (error) {
          URL.revokeObjectURL(objectUrl);
          reject(error);
        }
      };

      image.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("เปิดรูปภาพเพื่อบีบอัดไม่สำเร็จ"));
      };

      image.src = objectUrl;
    });
  }

  async function uploadCover(file) {
    const imageInfo = getImageInfo(file);
    if (!imageInfo) throw new Error("รองรับเฉพาะไฟล์ JPG, PNG, WEBP หรือ GIF");
    if (!file.size || file.size > 5 * 1024 * 1024) {
      throw new Error("รูปภาพต้องมีขนาดมากกว่า 0 และไม่เกิน 5 MB");
    }

    // Ask Supabase Auth for the current user instead of trusting a potentially stale UI variable.
    const { data: authData, error: authError } = await supabaseClient.auth.getUser();
    if (authError || !authData?.user?.id) {
      throw new Error(`เซสชันโปรไฟล์ไม่พร้อมใช้งาน: ${authError?.message || "ไม่พบผู้ใช้"} กรุณารีเฟรชหน้าเว็บ`);
    }
    if (!currentUser?.id || authData.user.id !== currentUser.id) {
      throw new Error("เซสชันโปรไฟล์ไม่ตรงกับหน้าจอ กรุณารีเฟรชหน้าเว็บก่อนอัปโหลด");
    }

    const userId = authData.user.id;
    const path = `${userId}/${makeUuid()}.${imageInfo.ext}`;
    const bucket = supabaseClient.storage.from("script-covers");

    try {
      const { data, error } = await bucket.upload(path, file, {
        cacheControl: "3600",
        contentType: imageInfo.mime,
        upsert: false
      });
      if (error) throw error;

      const publicUrl = bucket.getPublicUrl(data?.path || path)?.data?.publicUrl;
      if (!publicUrl) throw new Error("อัปโหลดแล้วแต่สร้างลิงก์รูปไม่สำเร็จ");
      return { url: publicUrl, usedDatabaseFallback: false };
    } catch (storageError) {
      console.warn(
        "[My-proki] Supabase Storage upload failed; saving a compressed image fallback.",
        storageError
      );

      const dataUrl = await compressCoverForDatabase(file);
      return { url: dataUrl, usedDatabaseFallback: true };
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
    if (!getImageInfo(file)) {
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

  function requireMember() {
    if (!currentSession || !currentUser) {
      showToast("กำลังเชื่อมต่อโปรไฟล์ กรุณาลองอีกครั้ง");
      return false;
    }
    if (!currentProfile) {
      showToast("ตั้งชื่อโปรไฟล์ก่อนส่งสคริปต์");
      openDialog(profileDialog);
      return false;
    }
    return true;
  }

  function openSubmit() {
    if (!requireMember()) return;
    openDialog(submitDialog);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!requireMember()) return;
    const data = new FormData(event.currentTarget);
    if (String(data.get("website") || "").trim()) return;

    const title = String(data.get("title") || "").trim().replace(/\s+/g, " ");
    const category = String(data.get("category") || "ทั่วไป").trim();
    const description = String(data.get("description") || "").trim();
    const scriptCode = String(data.get("script_code") || "").trim();
    const youtubeInput = String(data.get("youtube_url") || "").trim();
    const coverInput = String(data.get("cover_url") || "").trim();
    const scriptInput = String(data.get("script_url") || "").trim();

    if (title.length < 2 || !scriptCode) return showToast("กรุณากรอกชื่อและโค้ดสคริปต์ให้ครบ");
    if (youtubeInput && !safeYoutubeUrl(youtubeInput)) return showToast("ลิงก์วิดีโอต้องเป็นลิงก์ YouTube");
    if (coverInput && !safeHttpUrl(coverInput)) return showToast("ลิงก์รูปปกต้องเป็น URL ที่ถูกต้อง");
    if (scriptInput && !safeHttpUrl(scriptInput)) return showToast("ลิงก์ Script ต้องขึ้นต้นด้วย http:// หรือ https://");

    const button = $("#submitButton");
    button.disabled = true;
    button.textContent = "กำลังส่งสคริปต์...";
    try {
      let coverUrl = coverInput ? safeHttpUrl(coverInput) : null;
      let coverSavedInDatabase = false;

      if (selectedCoverFile) {
        const coverResult = await uploadCover(selectedCoverFile);
        coverUrl = coverResult.url;
        coverSavedInDatabase = coverResult.usedDatabaseFallback;
      }

      const { error } = await supabaseClient.from("scripts").insert({
        title, category, description,
        youtube_url: youtubeInput ? safeYoutubeUrl(youtubeInput) : null,
        cover_url: coverUrl,
        script_url: scriptInput ? safeHttpUrl(scriptInput) : null,
        script_code: scriptCode,
        submitter_id: currentUser.id,
        submitter_key: viewerKey,
        status: "approved"
      });
      if (error) {
        if (error.code === "23505" || /duplicate|ชื่อซ้ำ|ชื่อนี้อยู่แล้ว/i.test(error.message || "")) {
          throw new Error("มีสคริปต์ชื่อนี้อยู่แล้ว กรุณาใช้ชื่ออื่น");
        }
        throw error;
      }

      submitForm.reset();
      clearCoverSelection();
      closeDialog(submitDialog);
      await loadScripts();
      showToast(coverSavedInDatabase
        ? "ส่งสคริปต์พร้อมรูปปกแล้ว (บันทึกรูปแบบสำรอง)"
        : "ส่งสำเร็จ! สคริปต์เผยแพร่ในคลังแล้ว");
    } catch (error) {
      showToast(error?.message || "ส่งสคริปต์ไม่สำเร็จ กรุณาลองอีกครั้ง");
    } finally {
      button.disabled = false;
      button.innerHTML = 'ส่งและเผยแพร่ <span class="arrow">↗</span>';
    }
  }

  async function refreshAccount(session) {
    currentSession = session || null;
    currentUser = session?.user || null;
    currentProfile = null;
    currentAdmin = false;
    if (currentUser) {
      const { data: profile } = await supabaseClient.from("profiles").select("id,username,role").eq("id", currentUser.id).maybeSingle();
      currentProfile = profile || null;
      const { data: isAdmin } = await supabaseClient.rpc("is_script_admin");
      currentAdmin = isAdmin === true;
      if (!currentProfile) {
        $("#profileHeading").textContent = "ตั้งค่าโปรไฟล์";
        $("#profileUsername").value = "";
        openDialog(profileDialog);
      }
    }
    updateAccountUI();
    renderScripts();
  }

  function updateAccountUI() {
    const signedIn = Boolean(currentSession);
    const text = currentProfile?.username || "ตั้งชื่อโปรไฟล์";
    ["#accountButtonHome", "#accountButtonExplore"].forEach((selector) => {
      const button = $(selector);
      button.textContent = currentAdmin ? `${text} · Official` : text;
      button.classList.toggle("is-official", currentAdmin);
    });
    if (signedIn) {
      const username = currentProfile?.username || "ตั้งชื่อโปรไฟล์";
      $("#accountUsername").textContent = username;
      $("#accountStatus").textContent = currentAdmin ? "OFFICIAL ADMIN" : "สมาชิก";
      $("#accountAvatar").textContent = username.slice(0, 1).toUpperCase();
      $("#officialBadge").hidden = !currentAdmin;
      $("#editProfileButton").textContent = currentProfile ? "เปลี่ยนชื่อโปรไฟล์" : "ตั้งชื่อโปรไฟล์";
    }
  }

  async function handleProfileSave(event) {
    event.preventDefault();
    if (!currentUser) return showToast("ยังเชื่อมต่อโปรไฟล์ไม่สำเร็จ กรุณารีเฟรชหน้า");
    const username = $("#profileUsername").value.trim().replace(/\s+/g, " ");
    if (username.length < 2 || username.length > 24) return showToast("ชื่อต้องมีความยาว 2–24 ตัวอักษร");
    const button = $("#saveProfileButton");
    button.disabled = true;
    button.textContent = "กำลังบันทึก...";
    try {
      const { error } = await supabaseClient.rpc("set_my_profile", { p_username: username });
      if (error) {
        if (error.code === "23505" || /already exists|duplicate|ถูกใช้งาน|สงวนไว้/i.test(error.message || "")) {
          throw new Error("ชื่อนี้ถูกใช้แล้วหรือสงวนไว้สำหรับบัญชีทางการ");
        }
        throw error;
      }
      const { data, error: profileError } = await supabaseClient.from("profiles").select("id,username,role").eq("id", currentUser.id).single();
      if (profileError) throw profileError;
      currentProfile = data;
      const { data: isAdmin } = await supabaseClient.rpc("is_script_admin");
      currentAdmin = isAdmin === true;
      closeDialog(profileDialog);
      updateAccountUI();
      renderScripts();
      showToast("บันทึกโปรไฟล์แล้ว");
    } catch (error) {
      showToast(error?.message || "บันทึกโปรไฟล์ไม่สำเร็จ");
    } finally {
      button.disabled = false;
      button.textContent = "บันทึกโปรไฟล์";
    }
  }

  function openAccount() {
    updateAccountUI();
    openDialog(accountDialog);
  }

  function setupEvents() {
    ["#openExploreTop", "#openExploreHero"].forEach((selector) => $(selector).addEventListener("click", () => openExplorePage(true)));
    $("#backHome").addEventListener("click", () => closeExplorePage(true));
    $("#exploreBackFooter").addEventListener("click", () => closeExplorePage(true));
    window.addEventListener("popstate", () => {
      if (location.hash !== "#explore" && exploreIsOpen) closeExplorePage(false);
      else if (location.hash === "#explore" && !exploreIsOpen) openExplorePage(false);
    });
    if (location.hash === "#explore") openExplorePage(false);

    ["#openSubmitTop", "#openSubmitHero", "#openSubmitBottom", "#openSubmitExplore"].forEach((selector) => $(selector).addEventListener("click", openSubmit));
    ["#accountButtonHome", "#accountButtonExplore"].forEach((selector) => $(selector).addEventListener("click", openAccount));

    document.querySelectorAll("[data-close]").forEach((button) => {
      button.addEventListener("click", () => closeDialog(document.getElementById(button.dataset.close)));
    });
    [submitDialog, detailDialog, accountDialog, profileDialog, publicProfileDialog].forEach((dialog) => {
      dialog.addEventListener("click", (event) => { if (event.target === dialog) closeDialog(dialog); });
    });

    $("#profileForm").addEventListener("submit", handleProfileSave);
    $("#editProfileButton").addEventListener("click", () => {
      $("#profileHeading").textContent = "เปลี่ยนชื่อโปรไฟล์";
      $("#profileUsername").value = currentProfile?.username || "";
      closeDialog(accountDialog);
      openDialog(profileDialog);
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
      pendingSearchTimer = setTimeout(renderScripts, 100);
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
    $("#deleteDetailButton").addEventListener("click", () => selectedScript && deleteScript(selectedScript));

    document.addEventListener("keydown", (event) => {
      if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
        event.preventDefault();
        if (!exploreIsOpen) openExplorePage(true);
        searchInput.focus();
      }
      if (event.key === "Escape" && exploreIsOpen &&
          !submitDialog.open && !detailDialog.open && !accountDialog.open && !profileDialog.open && !publicProfileDialog.open) {
        closeExplorePage(false);
      }
    });
  }

  async function init() {
    if (!hasConfig || !window.supabase?.createClient) {
      showToast("กรุณาตรวจสอบ config.js และ Supabase");
      return;
    }
    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    setupEvents();
    renderSearchHistory();

    try {
      const { data, error: sessionError } = await supabaseClient.auth.getSession();
      if (sessionError) throw sessionError;
      let session = data?.session || null;
      if (!session) {
        const { data: anonymousData, error: anonymousError } = await supabaseClient.auth.signInAnonymously();
        if (anonymousError) throw anonymousError;
        session = anonymousData?.session || null;
      }
      if (!session) throw new Error("ไม่สามารถสร้างโปรไฟล์ชั่วคราวได้");
      await refreshAccount(session);
      await loadScripts();
    } catch (error) {
      loadError.hidden = false;
      loadError.textContent = `เริ่มโปรไฟล์อัตโนมัติไม่สำเร็จ: ${error?.message || "เกิดข้อผิดพลาด"} — กรุณาเปิด Anonymous Sign-ins ใน Supabase ก่อน`;
      showToast("ต้องเปิด Anonymous Sign-ins ใน Supabase ก่อนใช้งาน");
      return;
    }

    supabaseClient.auth.onAuthStateChange((event, session) => {
      setTimeout(async () => {
        await refreshAccount(session);
        await loadScripts();
      }, 0);
    });
  }

  init();
})();
