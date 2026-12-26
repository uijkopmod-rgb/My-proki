(() => {
  "use strict";

  const config = window.APP_CONFIG || {};
  const client = window.__MY_PROKI_SUPABASE__;
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const MAX_BAN_SECONDS = 5 * 24 * 60 * 60;
  const unitSeconds = { seconds: 1, minutes: 60, hours: 3600, days: 86400 };
  const unitLabels = { seconds: "วินาที", minutes: "นาที", hours: "ชั่วโมง", days: "วัน" };

  let isOfficial = false;
  let currentSession = null;
  let adminScripts = [];
  let activePage = "dashboard";
  let banTarget = null;
  let banCountdownTimer = null;
  let accessRefreshTimer = null;
  let currentBan = null;
  let selectWidgets = [];
  let selectedDurationUnit = "minutes";

  function makeIcon(name, className = "") {
    const node = document.createElement("iconify-icon");
    node.setAttribute("icon", name);
    if (className) node.className = className;
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function showNotice(message, tone = "info") {
    let notice = $("#opNotice");
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "opNotice";
      notice.className = "op-notice";
      document.body.appendChild(notice);
    }
    notice.textContent = message;
    notice.dataset.tone = tone;
    notice.classList.add("is-visible");
    clearTimeout(notice._timer);
    notice._timer = setTimeout(() => notice.classList.remove("is-visible"), 3600);
  }

  function escapeText(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function formatNumber(value) {
    return new Intl.NumberFormat("th-TH").format(Number(value) || 0);
  }

  function formatDate(value) {
    if (!value) return "ไม่ระบุ";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "ไม่ระบุ";
    return new Intl.DateTimeFormat("th-TH", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date);
  }

  async function copyText(value) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(String(value || ""));
      } else {
        const area = document.createElement("textarea");
        area.value = String(value || "");
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const success = document.execCommand("copy");
        area.remove();
        if (!success) throw new Error("copy failed");
      }
      showNotice("คัดลอกโค้ดแล้ว", "success");
    } catch {
      showNotice("คัดลอกไม่สำเร็จ", "error");
    }
  }

  function createRoot() {
    if ($("#officialPanelRoot")) return;
    const root = document.createElement("div");
    root.id = "officialPanelRoot";
    root.hidden = true;
    root.innerHTML = `
      <div class="op-scrim" data-op-close></div>
      <aside class="op-drawer" aria-label="Official control panel">
        <div class="op-drawer-head">
          <div class="op-brand">
            <span class="op-brand-mark"><iconify-icon icon="lucide:shield-check"></iconify-icon></span>
            <span><strong>OFFICIAL CONTROL</strong><small>MY-PROKI ADMIN</small></span>
          </div>
          <button class="op-icon-button" type="button" data-op-close aria-label="ปิดเมนู"><iconify-icon icon="lucide:x"></iconify-icon></button>
        </div>
        <div class="op-role-label"><span class="op-status-dot"></span> OFFICIAL / ADMIN ACCESS</div>
        <nav class="op-nav" aria-label="เมนูผู้ดูแล">
          <button class="op-nav-item is-active" type="button" data-op-page="dashboard"><iconify-icon icon="lucide:layout-dashboard"></iconify-icon><span>หน้าต่าง UI</span></button>
          <button class="op-nav-item" type="button" data-op-page="scripts"><iconify-icon icon="lucide:code-2"></iconify-icon><span>Script</span></button>
          <button class="op-nav-item" type="button" data-op-page="moderation"><iconify-icon icon="lucide:shield-ban"></iconify-icon><span>แบน &amp; ลบ</span></button>
        </nav>
        <div class="op-drawer-foot"><span>ตรวจสิทธิ์จาก Supabase</span><span class="op-secure-mark"><iconify-icon icon="lucide:lock-keyhole"></iconify-icon> SECURE</span></div>
      </aside>
      <section class="op-workspace" aria-live="polite">
        <header class="op-workspace-head">
          <div><span class="op-kicker">OFFICIAL WORKSPACE</span><h2 id="opPageTitle">หน้าต่าง UI</h2></div>
        </header>
        <div class="op-page-content" id="opPageContent"></div>
        <footer class="op-workspace-foot">
          <button class="op-tab-close-button" type="button" data-op-tab-close aria-label="ปิดเฉพาะแท็บที่เปิดอยู่">
            <iconify-icon icon="lucide:x"></iconify-icon><span>ปิดแท็บนี้</span>
          </button>
        </footer>
      </section>
      <section class="op-ban-modal" id="opBanModal" hidden>
        <div class="op-ban-scrim" data-op-ban-close></div>
        <form class="op-ban-dialog" id="opBanForm">
          <div class="op-ban-head">
            <div><span class="op-kicker">ACCOUNT MODERATION</span><h3>แบนบัญชีผู้ใช้</h3></div>
            <button class="op-icon-button" type="button" data-op-ban-close aria-label="ปิด"><iconify-icon icon="lucide:x"></iconify-icon></button>
          </div>
          <div class="op-target-row">
            <span class="op-target-avatar" id="opBanAvatar"><iconify-icon icon="lucide:user-round"></iconify-icon></span>
            <div><small>บัญชีเป้าหมาย</small><strong id="opBanTargetName">สมาชิก</strong></div>
          </div>
          <label class="op-field">
            <span>ระยะเวลาแบน</span>
            <div class="op-duration-row">
              <input id="opBanAmount" type="number" min="1" max="7200" step="1" value="5" inputmode="numeric" required>
              <div class="op-unit-picker" id="opUnitPicker">
                <button class="op-unit-trigger" type="button" aria-expanded="false"><span id="opUnitLabel">นาที</span><iconify-icon icon="lucide:chevron-down"></iconify-icon></button>
                <div class="op-unit-menu" hidden>
                  <button type="button" data-unit="seconds">วินาที</button>
                  <button type="button" data-unit="minutes">นาที</button>
                  <button type="button" data-unit="hours">ชั่วโมง</button>
                  <button type="button" data-unit="days">วัน</button>
                </div>
              </div>
            </div>
            <small class="op-field-hint" id="opDurationHint">ค่าเริ่มต้น 5 นาที · ต่ำสุด 1 วินาที · สูงสุด 5 วัน</small>
          </label>
          <label class="op-field">
            <span>เหตุผล <em>ไม่บังคับ</em></span>
            <textarea id="opBanReason" rows="3" maxlength="500" placeholder="ระบุเหตุผลในการแบน (ไม่จำเป็น)"></textarea>
          </label>
          <div class="op-ban-actions">
            <button class="op-button op-button-quiet" type="button" data-op-ban-close>ยกเลิก</button>
            <button class="op-button op-button-danger" id="opBanSubmit" type="submit"><iconify-icon icon="lucide:ban"></iconify-icon> ยืนยันการแบน</button>
          </div>
        </form>
      </section>
    `;
    document.body.appendChild(root);

    const banScreen = document.createElement("section");
    banScreen.id = "opBanScreen";
    banScreen.hidden = true;
    banScreen.innerHTML = `
      <div class="op-ban-screen-card">
        <div class="op-ban-emblem"><iconify-icon icon="lucide:shield-alert"></iconify-icon></div>
        <span class="op-ban-screen-kicker">ACCOUNT RESTRICTED</span>
        <h1>คุณโดนแบน</h1>
        <p class="op-ban-screen-intro">บัญชีของคุณถูกระงับการใช้งานชั่วคราว</p>
        <div class="op-ban-screen-info">
          <div><small>ผู้ดูแลที่สั่งแบน</small><strong id="opBannedBy">Official Admin</strong></div>
          <div id="opBanReasonRow" hidden><small>เหตุผล</small><p id="opBannedReason"></p></div>
        </div>
        <div class="op-ban-count-box">
          <small>เวลาที่เหลือ</small>
          <strong id="opBanCountdown">00:05:00</strong>
          <span>ระบบจะปลดล็อกบัญชีเมื่อครบกำหนด</span>
        </div>
      </div>
    `;
    document.body.appendChild(banScreen);
  }

  function createHamburgerButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "op-hamburger";
    button.title = "Official menu";
    button.setAttribute("aria-label", "เปิดเมนู Official");
    button.appendChild(makeIcon("lucide:menu"));
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => {
      const root = $("#officialPanelRoot");
      if (root && !root.hidden) closePanel();
      else openPanel(activePage);
    });
    return button;
  }

  function addOfficialButtons() {
    if (!isOfficial) {
      $$(".op-hamburger").forEach((button) => button.remove());
      return;
    }

    const homeBrand = $("#homePage .brand");
    if (homeBrand) {
      let brandGroup = homeBrand.closest(".op-brand-group");
      if (!brandGroup) {
        brandGroup = document.createElement("div");
        brandGroup.className = "op-brand-group";
        homeBrand.parentNode.insertBefore(brandGroup, homeBrand);
        brandGroup.appendChild(homeBrand);
      }
      if (!( $(".op-hamburger", brandGroup) )) {
        brandGroup.prepend(createHamburgerButton());
      }
    }

    const exploreActions = $(".explore-top-actions");
    if (exploreActions && !$(".op-hamburger", exploreActions)) {
      exploreActions.insertBefore(createHamburgerButton(), exploreActions.firstChild);
    }
  }

  function syncHamburgerState(isOpen) {
    $$(".op-hamburger").forEach((button) => {
      button.setAttribute("aria-expanded", isOpen ? "true" : "false");
    });
  }

  function closeWorkspaceTab() {
    const root = $("#officialPanelRoot");
    if (!root || root.hidden) return;
    closeBanModal();
    root.classList.add("op-workspace-tab-closed");
  }

  function closePanel() {
    const root = $("#officialPanelRoot");
    if (!root) return;
    root.hidden = true;
    root.classList.remove("op-workspace-tab-closed");
    document.body.classList.remove("op-panel-open");
    syncHamburgerState(false);
    closeBanModal();
  }

  function openPanel(page = activePage || "dashboard") {
    if (!isOfficial) return;
    const root = $("#officialPanelRoot");
    if (!root) return;
    root.hidden = false;
    document.body.classList.add("op-panel-open");
    syncHamburgerState(true);
    setPage(page);
  }

  function setPage(page) {
    if (!isOfficial) return;
    const root = $("#officialPanelRoot");
    if (root) root.classList.remove("op-workspace-tab-closed");
    activePage = page;
    const titles = {
      dashboard: "หน้าต่าง UI",
      scripts: "Script",
      moderation: "แบน & ลบ"
    };
    $("#opPageTitle").textContent = titles[page] || titles.dashboard;
    $$(".op-nav-item").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.opPage === page);
    });
    if (page === "dashboard") renderDashboard();
    else loadAdminScripts(page);
  }

  function renderDashboard() {
    const content = $("#opPageContent");
    const authors = new Set(adminScripts.map((script) => script.author_id).filter(Boolean));
    content.innerHTML = `
      <div class="op-welcome">
        <span class="op-welcome-icon"><iconify-icon icon="lucide:command"></iconify-icon></span>
        <div><span class="op-kicker">CONTROL CENTER</span><h3>ยินดีต้อนรับสู่หน้าต่าง Official</h3><p>จัดการสคริปต์และดูแลสมาชิกจากพื้นที่เดียว</p></div>
      </div>
      <div class="op-stat-grid">
        <article class="op-stat-card"><span><iconify-icon icon="lucide:files"></iconify-icon></span><small>สคริปต์ในคลังที่โหลดล่าสุด</small><strong>${formatNumber(adminScripts.length)}</strong></article>
        <article class="op-stat-card"><span><iconify-icon icon="lucide:users"></iconify-icon></span><small>โปรไฟล์ผู้เผยแพร่</small><strong>${formatNumber(authors.size)}</strong></article>
      </div>
      <div class="op-shortcuts">
        <h3>เครื่องมือผู้ดูแล</h3>
        <button type="button" data-op-page="scripts"><span><iconify-icon icon="lucide:code-2"></iconify-icon></span><div><strong>Script</strong><small>ดูชื่อผู้เผยแพร่และเนื้อหาสคริปต์</small></div><iconify-icon icon="lucide:chevron-right"></iconify-icon></button>
        <button type="button" data-op-page="moderation"><span><iconify-icon icon="lucide:shield-ban"></iconify-icon></span><div><strong>แบน &amp; ลบ</strong><small>ลบสคริปต์หรือระงับบัญชีสมาชิก</small></div><iconify-icon icon="lucide:chevron-right"></iconify-icon></button>
      </div>
      <p class="op-security-note"><iconify-icon icon="lucide:lock-keyhole"></iconify-icon> คำสั่งผู้ดูแลจะตรวจสิทธิ์จากฐานข้อมูลอีกครั้งทุกครั้งก่อนดำเนินการ</p>
    `;
    if (!adminScripts.length) loadDashboardStats();
  }

  async function loadDashboardStats() {
    const { data, error } = await client.rpc("official_list_scripts_for_moderation", { p_limit: 1000 });
    if (error || !Array.isArray(data)) return;
    adminScripts = data;
    if (activePage === "dashboard") renderDashboard();
  }

  async function loadAdminScripts(page) {
    const content = $("#opPageContent");
    content.innerHTML = `<div class="op-loading"><span class="op-spinner"></span><p>กำลังโหลดข้อมูลสคริปต์...</p></div>`;
    const { data, error } = await client.rpc("official_list_scripts_for_moderation", { p_limit: 1000 });
    if (error) {
      content.innerHTML = `<div class="op-error"><iconify-icon icon="lucide:alert-circle"></iconify-icon><strong>โหลดข้อมูลไม่สำเร็จ</strong><p>${escapeText(error.message)}</p><small>ตรวจสอบว่ารันไฟล์ official-ban.sql ใน Supabase แล้ว</small></div>`;
      return;
    }
    adminScripts = Array.isArray(data) ? data : [];
    if (page === "scripts") renderScriptPage();
    else renderModerationPage();
  }

  function buildScriptCard(script, mode) {
    const card = document.createElement("article");
    card.className = "op-script-card";

    const top = document.createElement("div");
    top.className = "op-script-top";
    const info = document.createElement("div");
    info.className = "op-script-info";
    const category = document.createElement("span");
    category.className = "op-script-category";
    category.textContent = script.category || "ทั่วไป";
    const title = document.createElement("h3");
    title.textContent = script.title || "Untitled Script";
    const author = document.createElement("p");
    author.className = "op-script-author";
    const authorIcon = makeIcon("lucide:user-round");
    const authorName = document.createElement("strong");
    authorName.textContent = script.author_username || "ไม่พบโปรไฟล์ผู้ส่ง";
    author.append(authorIcon, authorName);
    const date = document.createElement("small");
    date.textContent = formatDate(script.created_at);
    info.append(category, title, author, date);
    top.appendChild(info);

    const details = document.createElement("details");
    details.className = "op-code-details";
    const summary = document.createElement("summary");
    summary.textContent = "ดูโค้ดสคริปต์";
    const pre = document.createElement("pre");
    pre.textContent = script.script_code || "ไม่มีโค้ดสคริปต์";
    details.append(summary, pre);
    card.append(top, details);

    if (mode === "scripts") {
      const actions = document.createElement("div");
      actions.className = "op-script-actions";
      const copy = document.createElement("button");
      copy.className = "op-button op-button-quiet";
      copy.type = "button";
      copy.append(makeIcon("lucide:copy"), document.createTextNode("คัดลอกโค้ด"));
      copy.addEventListener("click", () => copyText(script.script_code || ""));
      actions.appendChild(copy);
      card.appendChild(actions);
    } else {
      const actions = document.createElement("div");
      actions.className = "op-script-actions";
      const remove = document.createElement("button");
      remove.className = "op-button op-button-danger";
      remove.type = "button";
      remove.append(makeIcon("lucide:trash-2"), document.createTextNode("ลบ Script"));
      remove.addEventListener("click", () => deleteScript(script));
      const ban = document.createElement("button");
      ban.className = "op-button op-button-ban";
      ban.type = "button";
      ban.append(makeIcon("lucide:ban"), document.createTextNode("แบนบัญชีผู้ใช้"));
      ban.disabled = !script.author_id;
      ban.title = script.author_id ? "แบนบัญชีผู้ส่งสคริปต์" : "รายการนี้ไม่มีรหัสบัญชีผู้ส่ง";
      ban.addEventListener("click", () => openBanModal(script));
      actions.append(remove, ban);
      card.appendChild(actions);
    }
    return card;
  }

  function renderScriptPage() {
    const content = $("#opPageContent");
    content.replaceChildren();
    content.appendChild(makeListHeader("คลัง Script", "ดูชื่อโปรไฟล์และเปิดดูโค้ดสคริปต์ทั้งหมดที่ระบบส่งกลับมา"));
    if (!adminScripts.length) {
      content.appendChild(makeEmptyState("ยังไม่มีสคริปต์ในคลัง"));
      return;
    }
    const list = document.createElement("div");
    list.className = "op-script-list";
    adminScripts.forEach((script) => list.appendChild(buildScriptCard(script, "scripts")));
    content.appendChild(list);
  }

  function renderModerationPage() {
    const content = $("#opPageContent");
    content.replaceChildren();
    content.appendChild(makeListHeader("จัดการสคริปต์และสมาชิก", "ตรวจชื่อผู้เผยแพร่ เปิดดูโค้ด แล้วเลือกแบนบัญชีหรือลบ Script"));
    if (!adminScripts.length) {
      content.appendChild(makeEmptyState("ยังไม่มีสคริปต์ให้จัดการ"));
      return;
    }
    const list = document.createElement("div");
    list.className = "op-script-list";
    adminScripts.forEach((script) => list.appendChild(buildScriptCard(script, "moderation")));
    content.appendChild(list);
  }

  function makeListHeader(title, description) {
    const header = document.createElement("div");
    header.className = "op-list-header";
    const copy = document.createElement("div");
    const heading = document.createElement("h3");
    heading.textContent = title;
    const text = document.createElement("p");
    text.textContent = description;
    copy.append(heading, text);
    const count = document.createElement("span");
    count.className = "op-list-count";
    count.textContent = `${formatNumber(adminScripts.length)} รายการ`;
    header.append(copy, count);
    return header;
  }

  function makeEmptyState(message) {
    const empty = document.createElement("div");
    empty.className = "op-empty";
    empty.append(makeIcon("lucide:inbox"));
    const text = document.createElement("p");
    text.textContent = message;
    empty.appendChild(text);
    return empty;
  }

  async function deleteScript(script) {
    if (!isOfficial) return;
    const title = script.title || "Script";
    if (!window.confirm(`ยืนยันลบ Script "${title}" ใช่ไหม? การลบนี้ไม่สามารถย้อนกลับได้`)) return;
    const { data, error } = await client.rpc("official_delete_script", { p_script_id: script.script_id });
    if (error) {
      showNotice(`ลบ Script ไม่สำเร็จ: ${error.message}`, "error");
      return;
    }
    if (data !== true) {
      showNotice("ไม่พบ Script นี้ หรือถูกลบไปแล้ว", "error");
      return;
    }
    adminScripts = adminScripts.filter((item) => item.script_id !== script.script_id);
    showNotice("ลบ Script แล้ว", "success");
    if (activePage === "moderation") renderModerationPage();
    else if (activePage === "scripts") renderScriptPage();
  }

  function openBanModal(script) {
    if (!isOfficial || !script.author_id) return;
    banTarget = script;
    $("#opBanTargetName").textContent = script.author_username || "สมาชิก";
    $("#opBanAvatar").textContent = (script.author_username || "U").trim().charAt(0).toUpperCase();
    $("#opBanAmount").value = "5";
    selectedDurationUnit = "minutes";
    $("#opUnitLabel").textContent = unitLabels.minutes;
    $("#opBanReason").value = "";
    updateDurationRange();
    $("#opBanModal").hidden = false;
    $("#opBanAmount").focus();
  }

  function closeBanModal() {
    const modal = $("#opBanModal");
    if (modal) modal.hidden = true;
    banTarget = null;
    const menu = $(".op-unit-menu");
    if (menu) menu.hidden = true;
    const trigger = $(".op-unit-trigger");
    if (trigger) trigger.setAttribute("aria-expanded", "false");
  }

  function updateDurationRange() {
    const amount = $("#opBanAmount");
    const max = Math.floor(MAX_BAN_SECONDS / unitSeconds[selectedDurationUnit]);
    amount.min = "1";
    amount.max = String(max);
    amount.step = "1";
    const current = Number(amount.value) || 1;
    if (current > max) amount.value = String(max);
    if (current < 1) amount.value = "1";
    $("#opDurationHint").textContent = `สูงสุด ${formatDuration(MAX_BAN_SECONDS)} · ค่าที่เลือก ${formatDuration((Number(amount.value) || 1) * unitSeconds[selectedDurationUnit])}`;
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.floor(seconds));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const parts = [];
    if (days) parts.push(`${days} วัน`);
    if (hours) parts.push(`${hours} ชั่วโมง`);
    if (minutes) parts.push(`${minutes} นาที`);
    if (secs || !parts.length) parts.push(`${secs} วินาที`);
    return parts.join(" ");
  }

  async function submitBan(event) {
    event.preventDefault();
    if (!isOfficial || !banTarget?.author_id) return;
    const amount = Number($("#opBanAmount").value);
    const seconds = Math.round(amount * unitSeconds[selectedDurationUnit]);
    if (!Number.isInteger(amount) || amount < 1 || !Number.isFinite(seconds) || seconds < 1 || seconds > MAX_BAN_SECONDS) {
      showNotice("เลือกระยะเวลาได้ตั้งแต่ 1 วินาทีถึง 5 วันเท่านั้น", "error");
      return;
    }
    const targetName = banTarget.author_username || "บัญชีผู้ใช้";
    const submit = $("#opBanSubmit");
    submit.disabled = true;
    const original = submit.innerHTML;
    submit.textContent = "กำลังบันทึก...";
    try {
      const { error } = await client.rpc("official_ban_script_user", {
        p_user_id: banTarget.author_id,
        p_duration_seconds: seconds,
        p_reason: $("#opBanReason").value.trim() || null
      });
      if (error) throw error;
      closeBanModal();
      showNotice(`แบน ${targetName} แล้ว`, "success");
    } catch (error) {
      showNotice(`แบนไม่สำเร็จ: ${error.message || "เกิดข้อผิดพลาด"}`, "error");
    } finally {
      submit.disabled = false;
      submit.innerHTML = original;
    }
  }

  function showBanScreen(ban) {
    currentBan = ban;
    const screen = $("#opBanScreen");
    if (!screen) return;
    screen.hidden = false;
    document.body.classList.add("op-banned");
    $("#opBannedBy").textContent = ban.banned_by_username || "Official Admin";
    const reasonRow = $("#opBanReasonRow");
    reasonRow.hidden = !ban.reason;
    $("#opBannedReason").textContent = ban.reason || "";
    updateBanCountdown();
    if (banCountdownTimer) clearInterval(banCountdownTimer);
    banCountdownTimer = setInterval(updateBanCountdown, 1000);
  }

  function hideBanScreen() {
    currentBan = null;
    const screen = $("#opBanScreen");
    if (screen) screen.hidden = true;
    document.body.classList.remove("op-banned");
    if (banCountdownTimer) clearInterval(banCountdownTimer);
    banCountdownTimer = null;
  }

  function updateBanCountdown() {
    if (!currentBan) return;
    const remaining = Math.max(0, Math.ceil((new Date(currentBan.expires_at).getTime() - Date.now()) / 1000));
    const days = Math.floor(remaining / 86400);
    const hours = Math.floor((remaining % 86400) / 3600);
    const minutes = Math.floor((remaining % 3600) / 60);
    const seconds = remaining % 60;
    const pad = (value) => String(value).padStart(2, "0");
    $("#opBanCountdown").textContent = days
      ? `${days} วัน ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
      : `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    if (remaining === 0) refreshBanStatus();
  }

  async function refreshBanStatus() {
    if (!client || !currentSession?.user?.id) {
      hideBanScreen();
      return;
    }
    const { data, error } = await client.rpc("get_my_script_ban");
    if (error) return;
    const ban = Array.isArray(data) ? data[0] : data;
    if (ban?.expires_at && new Date(ban.expires_at).getTime() > Date.now()) {
      showBanScreen(ban);
    } else {
      hideBanScreen();
    }
  }

  async function refreshAccess(session) {
    if (!client) return;
    currentSession = session || (await client.auth.getSession()).data?.session || null;
    if (!currentSession?.user?.id) {
      isOfficial = false;
      addOfficialButtons();
      hideBanScreen();
      return;
    }
    try {
      const [adminResult] = await Promise.all([
        client.rpc("is_script_admin")
      ]);
      isOfficial = adminResult.data === true && !adminResult.error;
      addOfficialButtons();
    } catch {
      isOfficial = false;
      addOfficialButtons();
    }
    await refreshBanStatus();
  }

  function enhanceSelect(select) {
    if (!select || select.dataset.opSelectReady === "true") return;
    select.dataset.opSelectReady = "true";
    select.classList.add("op-native-select-hidden");
    const wrap = document.createElement("div");
    wrap.className = "op-select-wrap";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "op-select-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const label = document.createElement("span");
    const arrow = makeIcon("lucide:chevron-down");
    trigger.append(label, arrow);
    const menu = document.createElement("div");
    menu.className = "op-select-menu";
    menu.setAttribute("role", "listbox");
    menu.hidden = true;
    wrap.append(trigger, menu);
    select.insertAdjacentElement("afterend", wrap);

    function refreshOptions() {
      label.textContent = select.selectedOptions[0]?.textContent || "เลือก";
      menu.replaceChildren();
      Array.from(select.options).forEach((option) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "op-select-option";
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", option.selected ? "true" : "false");
        item.textContent = option.textContent;
        item.addEventListener("click", () => {
          select.value = option.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          refreshOptions();
          menu.hidden = true;
          trigger.setAttribute("aria-expanded", "false");
        });
        menu.appendChild(item);
      });
    }

    trigger.addEventListener("click", () => {
      const opening = menu.hidden;
      $$(".op-select-menu").forEach((other) => { other.hidden = true; });
      $$(".op-select-trigger").forEach((other) => other.setAttribute("aria-expanded", "false"));
      menu.hidden = !opening;
      trigger.setAttribute("aria-expanded", opening ? "true" : "false");
    });
    select.addEventListener("change", refreshOptions);
    const observer = new MutationObserver(refreshOptions);
    observer.observe(select, { childList: true, subtree: true, attributes: true });
    refreshOptions();
    selectWidgets.push({ select, observer });
  }

  function setupCustomSelects() {
    ["#exploreCategory", "#exploreSort", '#submitForm select[name="category"]'].forEach((selector) => {
      enhanceSelect($(selector));
    });
  }

  function setupEvents() {
    const root = $("#officialPanelRoot");
    root.addEventListener("click", (event) => {
      if (event.target.closest("[data-op-close]")) {
        closePanel();
        return;
      }
      if (event.target.closest("[data-op-tab-close]")) {
        closeWorkspaceTab();
        return;
      }
      const pageButton = event.target.closest("[data-op-page]");
      if (pageButton) setPage(pageButton.dataset.opPage);
      if (event.target.closest("[data-op-ban-close]")) closeBanModal();
    });
    $("#opBanForm").addEventListener("submit", submitBan);
    $(".op-unit-trigger").addEventListener("click", () => {
      const menu = $(".op-unit-menu");
      const trigger = $(".op-unit-trigger");
      menu.hidden = !menu.hidden;
      trigger.setAttribute("aria-expanded", menu.hidden ? "false" : "true");
    });
    $$(".op-unit-menu [data-unit]").forEach((button) => {
      button.addEventListener("click", () => {
        selectedDurationUnit = button.dataset.unit;
        $("#opUnitLabel").textContent = unitLabels[selectedDurationUnit];
        $(".op-unit-menu").hidden = true;
        $(".op-unit-trigger").setAttribute("aria-expanded", "false");
        updateDurationRange();
      });
    });
    $("#opBanAmount").addEventListener("input", updateDurationRange);
    document.addEventListener("click", (event) => {
      if (!event.target.closest(".op-select-wrap")) {
        $$(".op-select-menu").forEach((menu) => { menu.hidden = true; });
        $$(".op-select-trigger").forEach((trigger) => trigger.setAttribute("aria-expanded", "false"));
      }
      if (!event.target.closest(".op-unit-picker")) {
        const menu = $(".op-unit-menu");
        if (menu) menu.hidden = true;
        const trigger = $(".op-unit-trigger");
        if (trigger) trigger.setAttribute("aria-expanded", "false");
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!$("#opBanModal").hidden) closeBanModal();
        else closePanel();
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) refreshBanStatus();
    });
  }

  async function boot() {
    createRoot();
    setupEvents();
    setupCustomSelects();

    if (!client) {
      console.error("[My-proki] Supabase client bridge is unavailable.");
      return;
    }

    const { data } = await client.auth.getSession();
    await refreshAccess(data?.session || null);

    client.auth.onAuthStateChange((event, session) => {
      setTimeout(() => refreshAccess(session), 0);
    });

    accessRefreshTimer = setInterval(() => {
      if (!document.hidden) refreshBanStatus();
    }, 8000);
  }

  boot();
})();
