(() => {
  "use strict";

  const config = window.APP_CONFIG || {};
  const requiredConfigPresent = Boolean(
    config.supabaseUrl &&
    config.supabaseAnonKey &&
    !config.supabaseUrl.includes("YOUR_") &&
    !config.supabaseAnonKey.includes("YOUR_")
  );

  const $ = (selector) => document.querySelector(selector);
  const grid = $("#scriptGrid");
  const emptyState = $("#emptyState");
  const loadError = $("#loadError");
  const toast = $("#toast");
  const submitDialog = $("#submitDialog");
  const detailDialog = $("#detailDialog");
  const searchInput = $("#searchInput");
  const categoryFilter = $("#categoryFilter");
  const resultsLabel = $("#resultsLabel");
  let supabaseClient = null;
  let allScripts = [];
  let newestFirst = true;
  let selectedScript = null;
  let toastTimer = null;

  const allowedCategories = ["ทั่วไป", "Utility", "UI", "ระบบผู้เล่น", "อื่น ๆ"];

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
  }

  function safeHttpUrl(value) {
    if (!value || typeof value !== "string") return "";
    try {
      const url = new URL(value.trim());
      return ["https:", "http:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  }

  function safeYoutubeUrl(value) {
    const safe = safeHttpUrl(value);
    if (!safe) return "";
    try {
      const url = new URL(safe);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      return ["youtube.com", "m.youtube.com", "youtu.be", "youtube-nocookie.com"].includes(host) ? safe : "";
    } catch {
      return "";
    }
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
    } catch {
      return "";
    }
  }

  function dateLabel(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "วันที่ไม่ระบุ";
    return new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "numeric" }).format(date);
  }

  function openDialog(dialog) {
    if (dialog && typeof dialog.showModal === "function") dialog.showModal();
  }

  function closeDialog(dialog) {
    if (dialog && dialog.open) dialog.close();
  }

  function getInitials(title) {
    const words = String(title || "SC").trim().split(/\s+/).filter(Boolean);
    return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase() || "SC";
  }

  async function copyText(value) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const area = document.createElement("textarea");
        area.value = value;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.focus();
        area.select();
        const success = document.execCommand("copy");
        area.remove();
        if (!success) throw new Error("Copy command failed");
      }
      showToast("คัดลอกสคริปต์แล้ว");
    } catch (error) {
      showToast("คัดลอกไม่สำเร็จ กรุณาลองอีกครั้ง");
    }
  }

  function makeCard(script) {
    const card = document.createElement("article");
    card.className = "script-card";

    const media = document.createElement("div");
    media.className = "card-media";
    const imageUrl = safeHttpUrl(script.cover_url) || (youtubeId(script.youtube_url) ? `https://img.youtube.com/vi/${encodeURIComponent(youtubeId(script.youtube_url))}/hqdefault.jpg` : "");
    if (imageUrl) {
      const image = document.createElement("img");
      image.src = imageUrl;
      image.alt = `ภาพปก ${script.title}`;
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.addEventListener("error", () => {
        image.remove();
        placeholder.hidden = false;
      }, { once: true });
      media.appendChild(image);
    }
    const placeholder = document.createElement("div");
    placeholder.className = "media-placeholder";
    placeholder.textContent = getInitials(script.title);
    placeholder.hidden = Boolean(imageUrl);
    media.appendChild(placeholder);

    const category = document.createElement("span");
    category.className = "category-pill";
    category.textContent = script.category || "ทั่วไป";
    media.appendChild(category);

    const body = document.createElement("div");
    body.className = "card-body";
    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = script.title;
    const description = document.createElement("p");
    description.className = "card-description";
    description.textContent = script.description || "ไม่มีรายละเอียดเพิ่มเติม";
    const meta = document.createElement("div");
    meta.className = "card-meta";
    const codeLabel = document.createElement("span");
    codeLabel.textContent = "LUA / SCRIPT";
    const date = document.createElement("span");
    date.textContent = dateLabel(script.created_at);
    meta.append(codeLabel, date);

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const viewButton = document.createElement("button");
    viewButton.type = "button";
    viewButton.className = "view-script";
    viewButton.textContent = "ดูโค้ด";
    viewButton.addEventListener("click", () => showDetails(script));
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "copy-script";
    copyButton.textContent = "คัดลอก";
    copyButton.addEventListener("click", () => copyText(script.script_code || ""));
    actions.append(viewButton, copyButton);

    const videoUrl = safeYoutubeUrl(script.youtube_url);
    if (videoUrl) {
      const videoButton = document.createElement("a");
      videoButton.className = "watch-video";
      videoButton.href = videoUrl;
      videoButton.target = "_blank";
      videoButton.rel = "noopener noreferrer";
      videoButton.textContent = "▶";
      videoButton.setAttribute("aria-label", "เปิดวิดีโอ YouTube");
      actions.appendChild(videoButton);
    }

    body.append(title, description, meta, actions);
    card.append(media, body);
    return card;
  }

  function renderScripts() {
    const query = searchInput.value.trim().toLocaleLowerCase();
    const category = categoryFilter.value;
    const filtered = allScripts.filter((script) => {
      const text = `${script.title || ""} ${script.description || ""} ${script.category || ""}`.toLocaleLowerCase();
      const matchesQuery = !query || text.includes(query);
      const matchesCategory = category === "all" || script.category === category;
      return matchesQuery && matchesCategory;
    });
    filtered.sort((a, b) => {
      const aTime = new Date(a.created_at).getTime() || 0;
      const bTime = new Date(b.created_at).getTime() || 0;
      return newestFirst ? bTime - aTime : aTime - bTime;
    });

    grid.replaceChildren();
    filtered.forEach((script) => grid.appendChild(makeCard(script)));
    resultsLabel.textContent = `แสดง ${filtered.length} จาก ${allScripts.length} สคริปต์`;
    emptyState.hidden = filtered.length > 0;
    if (filtered.length === 0) {
      $("#emptyTitle").textContent = allScripts.length ? "ไม่พบสคริปต์ที่ค้นหา" : "ยังไม่มีสคริปต์ที่เผยแพร่";
      $("#emptyMessage").textContent = allScripts.length ? "ลองเปลี่ยนคำค้นหาหรือเลือกหมวดหมู่อื่น" : "ส่งสคริปต์เข้ามาได้เลย หลังผ่านการตรวจสอบจะปรากฏที่นี่";
    }
    $("#totalCount").textContent = String(allScripts.length);
    const categories = new Set(allScripts.map((item) => item.category || "ทั่วไป"));
    $("#categoryCount").textContent = String(categories.size);
  }

  function showDetails(script) {
    selectedScript = script;
    $("#detailTitle").textContent = script.title || "Script";
    $("#detailMeta").textContent = `${script.category || "ทั่วไป"} · ${dateLabel(script.created_at)}`;
    $("#detailDescription").textContent = script.description || "ไม่มีรายละเอียดเพิ่มเติม";
    $("#detailCode").textContent = script.script_code || "";
    const coverUrl = safeHttpUrl(script.cover_url);
    const coverWrap = $("#detailCoverWrap");
    if (coverUrl) {
      $("#detailCover").src = coverUrl;
      coverWrap.hidden = false;
    } else {
      $("#detailCover").removeAttribute("src");
      coverWrap.hidden = true;
    }
    const youtubeUrl = safeYoutubeUrl(script.youtube_url);
    const youtubeButton = $("#detailYoutube");
    youtubeButton.hidden = !youtubeUrl;
    if (youtubeUrl) youtubeButton.href = youtubeUrl;
    openDialog(detailDialog);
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

  async function loadScripts() {
    if (!requiredConfigPresent || !window.supabase?.createClient) {
      resultsLabel.textContent = "ยังไม่ได้ตั้งค่าฐานข้อมูล";
      emptyState.hidden = false;
      $("#emptyTitle").textContent = "ตั้งค่า Supabase ก่อนเริ่มใช้งาน";
      $("#emptyMessage").textContent = "เปิดไฟล์ config.js แล้วใส่ Project URL และ Publishable Key ของโปรเจกต์คุณ";
      $("#openSubmitEmpty").hidden = true;
      $("#totalCount").textContent = "0";
      $("#categoryCount").textContent = "0";
      return;
    }

    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    grid.innerHTML = '<div class="loading-card">กำลังโหลดคลังสคริปต์...</div>';
    const { data, error } = await supabaseClient
      .from("scripts")
      .select("id,title,category,description,youtube_url,cover_url,script_code,created_at")
      .eq("status", "approved")
      .order("created_at", { ascending: false })
      .limit(200);

    if (error) {
      grid.replaceChildren();
      loadError.hidden = false;
      loadError.textContent = `โหลดข้อมูลไม่สำเร็จ: ${error.message} — ตรวจสอบว่าได้รันไฟล์ supabase.sql และใส่ค่าถูกต้องใน config.js แล้ว`;
      resultsLabel.textContent = "เกิดข้อผิดพลาดในการโหลด";
      emptyState.hidden = true;
      return;
    }

    loadError.hidden = true;
    allScripts = Array.isArray(data) ? data : [];
    setupCategoryFilter();
    renderScripts();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!supabaseClient) {
      showToast("กรุณาตั้งค่าฐานข้อมูลก่อนส่งสคริปต์");
      return;
    }

    const form = event.currentTarget;
    const formData = new FormData(form);
    if (String(formData.get("website") || "").trim()) return;

    const title = String(formData.get("title") || "").trim();
    const category = String(formData.get("category") || "ทั่วไป").trim();
    const description = String(formData.get("description") || "").trim();
    const scriptCode = String(formData.get("script_code") || "").trim();
    const youtubeInput = String(formData.get("youtube_url") || "").trim();
    const coverInput = String(formData.get("cover_url") || "").trim();

    if (title.length < 2 || !scriptCode) {
      showToast("กรุณากรอกชื่อและโค้ดสคริปต์ให้ครบ");
      return;
    }
    if (youtubeInput && !safeYoutubeUrl(youtubeInput)) {
      showToast("ลิงก์วิดีโอต้องเป็นลิงก์ YouTube");
      return;
    }
    if (coverInput && !safeHttpUrl(coverInput)) {
      showToast("ลิงก์รูปปกต้องเป็น URL ที่ขึ้นต้นด้วย http หรือ https");
      return;
    }

    const submitButton = $("#submitButton");
    submitButton.disabled = true;
    submitButton.textContent = "กำลังส่ง...";

    const { error } = await supabaseClient.from("scripts").insert({
      title,
      category,
      description,
      youtube_url: youtubeInput ? safeYoutubeUrl(youtubeInput) : null,
      cover_url: coverInput ? safeHttpUrl(coverInput) : null,
      script_code: scriptCode,
      status: "pending"
    });

    submitButton.disabled = false;
    submitButton.innerHTML = 'ส่งสคริปต์ <span class="arrow">↗</span>';

    if (error) {
      showToast(`ส่งไม่สำเร็จ: ${error.message}`);
      return;
    }

    form.reset();
    closeDialog(submitDialog);
    showToast("ส่งสคริปต์แล้ว รอผู้ดูแลตรวจสอบก่อนเผยแพร่");
  }

  ["#openSubmitTop", "#openSubmitHero", "#openSubmitLibrary", "#openSubmitBottom", "#openSubmitEmpty"].forEach((selector) => {
    const button = $(selector);
    if (button) button.addEventListener("click", () => {
      if (!requiredConfigPresent) {
        showToast("ต้องตั้งค่า Supabase ใน config.js ก่อน");
        return;
      }
      openDialog(submitDialog);
    });
  });

  document.querySelectorAll("[data-close]").forEach((button) => {
    button.addEventListener("click", () => closeDialog(document.getElementById(button.dataset.close)));
  });

  [submitDialog, detailDialog].forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeDialog(dialog);
    });
  });

  $("#submitForm").addEventListener("submit", handleSubmit);
  searchInput.addEventListener("input", renderScripts);
  categoryFilter.addEventListener("change", renderScripts);
  $("#sortButton").addEventListener("click", () => {
    newestFirst = !newestFirst;
    $("#sortButton span:first-child").textContent = newestFirst ? "ล่าสุด" : "เก่าที่สุด";
    renderScripts();
  });
  $("#clearFilters").addEventListener("click", () => {
    searchInput.value = "";
    categoryFilter.value = "all";
    newestFirst = true;
    $("#sortButton span:first-child").textContent = "ล่าสุด";
    renderScripts();
  });
  $("#copyDetailButton").addEventListener("click", () => selectedScript && copyText(selectedScript.script_code || ""));
  $("#copyDetailBottom").addEventListener("click", () => selectedScript && copyText(selectedScript.script_code || ""));
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      searchInput.focus();
    }
  });

  if (config.siteName) {
    $("#brandName").textContent = config.siteName;
    document.title = `${config.siteName} — คลังสคริปต์`;
  }
  $("#footerCreator").textContent = config.creatorName || "Community";
  $("#yearNow").textContent = String(new Date().getFullYear());

  loadScripts();
})();
